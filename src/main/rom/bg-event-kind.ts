import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'

/**
 * Changing what a background event *is*.
 *
 * A sign, a buried item and a secret base entrance are the same twelve-byte
 * record with a different byte at offset 5, and the four bytes at offset 8 mean
 * something different for each:
 *
 * ```c
 * struct BgEvent {
 *     u16 x, y;
 *     u8 elevation;
 *     u8 kind;                 // decides how to read the union below
 *     union {
 *         const u8 *script;    // kinds 0-4
 *         struct { u16 item; u16 hiddenItemId; } hiddenItem;   // kind 7
 *         u32 secretBaseId;    // kind 8
 *     } bgUnion;
 * };
 * ```
 *
 * The kind was chosen when the event was created and could never be changed
 * afterwards, so a sign placed where an item was wanted had to be deleted and
 * replaced — which renumbers nothing, but throws away its position and its
 * script for no reason.
 *
 * ## Two different edits behind one control
 *
 * **Kinds 0 to 4 are all signs.** They differ only in which way the player must
 * be facing to read one, and they share the same union member, so moving
 * between them is a single byte and nothing is lost.
 *
 * **Crossing between sign, hidden item and secret base** reinterprets those
 * four bytes. A script pointer read as an item id is not a smaller item id, it
 * is nonsense — so the union is cleared rather than carried over, and what was
 * in it is reported. Refusing instead would be worse: the whole point is to
 * change one thing into another, and the author knows what they are giving up
 * better than this does.
 */

export class BgEventKindError extends Error {}

/** Where the kind byte and the union sit in a 12-byte background event. */
const BG_KIND_OFFSET = 5
const BG_UNION_OFFSET = 8

/**
 * The kinds a background event may take, from `include/constants/event_bg.h`.
 *
 * 5 and 6 are deliberately absent: the reference build defines no name for
 * them and the game's `sBgEventScripts`-style dispatch does not handle them, so
 * offering them would be offering a broken map.
 */
export const BG_EVENT_KINDS: readonly {
  readonly value: number
  /**
   * The same kind, named rather than numbered.
   *
   * A ROM stores one byte; a project writes `"type": "hidden_item"` and, for a
   * sign, a separate `player_facing_dir` constant. Neither number means
   * anything to the other, so the key is what the UI selects by and what a
   * request carries — the `TilesetCatalogEntry.key` pattern, for the same
   * reason.
   */
  readonly key: BgEventKindKey
  readonly label: string
  readonly family: 'sign' | 'hidden-item' | 'secret-base'
}[] = [
  { value: 0, key: 'sign-any', label: 'Sign — readable from any side', family: 'sign' },
  { value: 1, key: 'sign-north', label: 'Sign — only facing north', family: 'sign' },
  { value: 2, key: 'sign-south', label: 'Sign — only facing south', family: 'sign' },
  { value: 3, key: 'sign-east', label: 'Sign — only facing east', family: 'sign' },
  { value: 4, key: 'sign-west', label: 'Sign — only facing west', family: 'sign' },
  { value: 7, key: 'hidden-item', label: 'Hidden item', family: 'hidden-item' },
  { value: 8, key: 'secret-base', label: 'Secret base entrance', family: 'secret-base' }
]

export type BgEventKindKey =
  | 'sign-any'
  | 'sign-north'
  | 'sign-south'
  | 'sign-east'
  | 'sign-west'
  | 'hidden-item'
  | 'secret-base'

export function bgEventFamily(kind: number): 'sign' | 'hidden-item' | 'secret-base' | null {
  return BG_EVENT_KINDS.find((entry) => entry.value === kind)?.family ?? null
}

export interface BgEventKindRequest {
  readonly key: MapKey
  readonly index: number
  readonly kind: number
}

export interface PlannedBgEventKind {
  readonly changeSet: ChangeSet
  readonly fromLabel: string
  readonly toLabel: string
  /** True when the four payload bytes had to be cleared. */
  readonly payloadCleared: boolean
  /** What was in them, in the old kind's terms, so the loss is stated. */
  readonly discarded: string
}

export function planBgEventKind(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: BgEventKindRequest
): PlannedBgEventKind {
  const target = BG_EVENT_KINDS.find((entry) => entry.value === request.kind)
  if (!target) {
    throw new BgEventKindError(
      `${request.kind} is not a background event kind this game understands. The reference build ` +
        'defines 0 to 4 for signs, 7 for a hidden item and 8 for a secret base entrance.'
    )
  }

  const descriptor = readMapIndex(rom, profile).get(request.key)
  if (!descriptor) {
    throw new BgEventKindError(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const events = readMapEvents(rom, descriptor.header)
  const event = events.bgEvents[request.index]
  if (!event) {
    throw new BgEventKindError(
      `Map ${mapKeyToString(request.key)} has no sign or hidden item ${request.index}.`
    )
  }
  if (event.kind === request.kind) {
    throw new BgEventKindError('That is already what this event is.')
  }

  const from = BG_EVENT_KINDS.find((entry) => entry.value === event.kind)
  const fromFamily = bgEventFamily(event.kind)
  const crossesFamily = fromFamily !== target.family

  // What the union holds today, said in the terms of the kind it currently is —
  // "its script at 0x8160000" means something, "0x8160000" does not.
  const discarded = !crossesFamily
    ? ''
    : event.type === 'script'
      ? `its script at 0x${event.script.toString(16).toUpperCase()}`
      : event.type === 'hidden-item'
        ? `item ${event.itemId} and hidden-item id ${event.hiddenItemId}`
        : `secret base id ${(event as { secretBaseId?: number }).secretBaseId ?? 0}`

  const builder = new ChangeSetBuilder(
    rom,
    `Make ${mapKeyToString(request.key)} background event ${request.index} a ${target.label.toLowerCase()}`
  )
  builder.patch(
    event.recordOffset + BG_KIND_OFFSET,
    Uint8Array.from([request.kind]),
    `Kind ${request.kind}`
  )
  if (crossesFamily) {
    // Cleared, not carried. Four bytes that meant a script pointer do not mean
    // a smaller item id; they mean nothing at all in the new reading.
    builder.patch(
      event.recordOffset + BG_UNION_OFFSET,
      new Uint8Array(4),
      'Clear what the old kind kept here'
    )
  }
  const changeSet = builder.build()

  // Read back through the ordinary decoder, which is the thing that decides
  // what kind of event this is — not the byte this file just wrote.
  const after = readMapEvents(applyChangeSet(rom, changeSet), descriptor.header).bgEvents[
    request.index
  ]
  if (!after || after.kind !== request.kind) {
    throw new BgEventKindError('Verification failed: the event did not change kind.')
  }
  if (after.x !== event.x || after.y !== event.y || after.elevation !== event.elevation) {
    throw new BgEventKindError('Verification failed: the event moved.')
  }
  if (bgEventFamily(after.kind) !== target.family) {
    throw new BgEventKindError(
      'Verification failed: the result is not the kind that was asked for.'
    )
  }

  return {
    changeSet,
    fromLabel: from?.label ?? `Kind ${event.kind}`,
    toLabel: target.label,
    payloadCleared: crossesFamily,
    discarded
  }
}
