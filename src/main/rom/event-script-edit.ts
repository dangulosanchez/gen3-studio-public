import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  readMapEvents,
  readMapIndex,
  type BgEvent,
  type CoordEvent,
  type MapEvents,
  type MapKey,
  type MapProfileDefinition,
  type ObjectEventTemplate
} from '@gen3/rom-maps'
import { decodeCommand } from '@gen3/rom-scripts'

/**
 * Pointing an event at a script.
 *
 * Adding a person is worth nothing on its own: it stands in the world and does
 * nothing, forever, because what it *does* lives behind a pointer in its record.
 * `event-write.ts` excludes pointers from ordinary field editing, and rightly —
 * a field editor accepts any number in range, and almost every number is a
 * pointer at nothing.
 *
 * So this is a separate operation with the one thing that makes writing a
 * pointer safe: **the address is decoded before it is written**. If the bytes
 * there are not a script, the edit is refused and says so, rather than producing
 * a person who crashes the game when spoken to.
 *
 * The write itself is four bytes into a record that already exists — no
 * allocation, no relocation, nothing moves. Only the validation is interesting.
 */

/** Where the script pointer sits in each kind of event record. */
const SCRIPT_OFFSETS: Readonly<Record<string, number | undefined>> = {
  object: 16,
  coord: 12,
  background: 8,
  // A warp is a destination, not a behaviour. It has no script.
  warp: undefined
}

export type EventScriptKind = 'object' | 'coord' | 'background'

export interface EventScriptEditRequest {
  readonly key: MapKey
  readonly kind: EventScriptKind
  readonly index: number
  /** The script to point at. Zero means "no script", which is a real value. */
  readonly script: number
}

export class EventScriptEditError extends Error {}

/** How far a validity check will walk before giving up on a terminator. */
const MAX_VALIDATION_COMMANDS = 64

/**
 * Whether an address plausibly holds a script.
 *
 * **A weak signal, and the measurements say so.** Swept across a real Emerald:
 *
 * | | accepted |
 * |---|---|
 * | The 2,983 scripts events actually point at | **99.5%** |
 * | Arbitrary aligned addresses across the ROM | **26.6%** |
 *
 * So it is a good filter for "did the user paste something absurd" and a poor
 * one for "is this really a script". A quarter of random addresses decode into a
 * coherent-looking run that ends deliberately, because the opcode space is dense
 * and most bytes mean something.
 *
 * That asymmetry is the whole reason the picker's primary path is **choosing a
 * script the ROM already points at** — a set that is correct by construction —
 * and typing an address is the escape hatch this guards rather than the normal
 * way in.
 *
 * Two earlier rules, both measured and both rejected:
 *
 * - *Decode one command.* Accepted `0x08000004`, four bytes into the ROM header.
 *   Almost every byte decodes as something.
 * - *Require a `terminator`.* Rejected one real script in six, because ending a
 *   straight line with `goto` is entirely ordinary.
 *
 * Straight-line only: it follows the fall-through and does not chase branches. A
 * branch target is a separate address, and validating it here would reject
 * scripts whose branches reach code this tool cannot yet read.
 */
export function decodesAsScript(rom: RomImage, pointer: number): boolean {
  const space = new GbaAddressSpace(rom.size)
  let offset = space.tryToOffset(pointer)
  if (offset === null || offset >= rom.size) return false

  try {
    for (let step = 0; step < MAX_VALIDATION_COMMANDS; step += 1) {
      const decoded = decodeCommand(rom, offset)
      if (!decoded.ok) return false
      // Any command that does not continue ends the straight line, and reaching
      // one deliberately is the signal: the bytes decoded coherently all the way
      // there. Requiring specifically a `terminator` rejected one real script in
      // six — measured — because ending a straight line with `goto` is ordinary.
      if (!decoded.command.controlFlow.continues) return true
      offset += decoded.command.length
      if (offset >= rom.size) return false
    }
  } catch {
    return false
  }

  // Ran the whole budget without ending. A script this long exists, but so does
  // a stretch of data that happens to decode, and refusing is the safer answer
  // for a pointer nobody has to write.
  return false
}

function selectRecord(
  events: MapEvents,
  kind: EventScriptKind,
  index: number
): ObjectEventTemplate | CoordEvent | BgEvent | undefined {
  if (kind === 'object') return events.objects[index]
  if (kind === 'coord') return events.coordEvents[index]
  return events.bgEvents[index]
}

/** The script an event currently points at, or null when it has none. */
function scriptOf(record: ObjectEventTemplate | CoordEvent | BgEvent): number | null {
  if ('script' in record) return record.script
  return null
}

export interface PlannedEventScriptEdit {
  readonly changeSet: ChangeSet
  /** What the pointer was, so a preview can say what is being replaced. */
  readonly previous: number
}

export function planEventScriptEdit(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: EventScriptEditRequest
): PlannedEventScriptEdit {
  const fieldOffset = SCRIPT_OFFSETS[request.kind]
  if (fieldOffset === undefined) {
    throw new EventScriptEditError(`A ${request.kind} event has no script to point anywhere.`)
  }

  const descriptor = readMapIndex(rom, profile).get(request.key)
  if (!descriptor) {
    throw new EventScriptEditError(
      `Map ${request.key.group}.${request.key.number} is not in this ROM.`
    )
  }

  const events = readMapEvents(rom, descriptor.header)
  const record = selectRecord(events, request.kind, request.index)
  if (!record) {
    throw new EventScriptEditError(`This map has no ${request.kind} event ${request.index}.`)
  }

  const previous = scriptOf(record)
  if (previous === null) {
    throw new EventScriptEditError(
      'This event holds an item or a secret base rather than a script, so there is no script ' +
        'pointer to set. Change what kind of background event it is first.'
    )
  }

  // Zero is a real, meaningful value — an event the game walks past — so it is
  // never validated, only anything else.
  if (request.script !== 0 && !decodesAsScript(rom, request.script)) {
    throw new EventScriptEditError(
      `0x${request.script.toString(16).toUpperCase()} does not decode as a script. Pointing an ` +
        'event at it would crash the game when the player interacted with it.'
    )
  }

  if (request.script === previous) {
    throw new EventScriptEditError('That is already the script this event points at.')
  }

  const at: RomOffset = record.recordOffset + fieldOffset
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, request.script >>> 0, true)

  const builder = new ChangeSetBuilder(
    rom,
    `Point ${request.kind} event ${request.index} on map ` +
      `${request.key.group}.${request.key.number} at ${
        request.script === 0 ? 'no script' : `0x${request.script.toString(16).toUpperCase()}`
      }`
  )
  builder.patch(
    at,
    bytes,
    request.script === 0
      ? 'Clear the script pointer'
      : `Set the script pointer to 0x${request.script.toString(16).toUpperCase()}`
  )
  const changeSet = builder.build()

  // Read it back through the ordinary decoder, which is the only thing that can
  // say the event now points where it was asked to.
  const verified = selectRecord(
    readMapEvents(applyChangeSet(rom, changeSet), descriptor.header),
    request.kind,
    request.index
  )
  if (!verified || scriptOf(verified) !== request.script) {
    throw new EventScriptEditError(
      'The event did not read back pointing at the requested script; nothing was staged.'
    )
  }

  return { changeSet, previous }
}
