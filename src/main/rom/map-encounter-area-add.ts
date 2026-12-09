import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  encountersForMap,
  locateRoot,
  readWildEncounters,
  WILD_HEADER_SENTINEL,
  WILD_HEADER_SIZE,
  WILD_POKEMON_SIZE,
  type EncounterAreaKind,
  type MapKey,
  type MapProfileDefinition,
  type WildEncounterSet
} from '@gen3/rom-maps'
import { AllocationSession, isRefusal, surveyFreeSpace } from '@gen3/rom-alloc'
import type { OwnedPayloadOptions } from './owned-payload'

/**
 * Giving a map an encounter area it does not have.
 *
 * Measured against a real Emerald: of the 124 maps with a wild-encounter entry,
 * **122 are missing at least one area** — 118 have no Rock Smash, 71 no fishing,
 * 69 no water. So "this route has grass but I want fishing in it" is very nearly
 * the normal state of affairs rather than an edge case.
 *
 * The shape is the one connection creation established. An area is two nested
 * structures:
 *
 * ```
 * WildPokemonInfo   u8 rate, three bytes of padding, → the slots
 * WildPokemon[n]    u8 min, u8 max, u16 species, per slot
 * ```
 *
 * They are allocated together so the info's pointer names the slots that follow
 * it, and the one existing field that changes is the map's header entry — the
 * pointer that currently holds null.
 *
 * **This does not grow the encounter table.** A map with no entry at all — 394
 * of 518 — needs `gWildMonHeaders` itself to be longer, which relocates 2,500
 * bytes and rewrites thirteen literal-pool references. That is a separate and
 * much larger operation.
 */

/** `u8 rate` plus padding, then the slot pointer. */
const INFO_SIZE = 8

/** Where each area's pointer sits in a 20-byte header entry. */
export const AREA_POINTER_OFFSETS: Readonly<Record<EncounterAreaKind, number>> = {
  land: 4,
  water: 8,
  rockSmash: 12,
  fishing: 16
}

export interface EncounterAreaAddRequest {
  readonly key: MapKey
  readonly kind: EncounterAreaKind
  /** How often a step triggers anything at all, 0–255. */
  readonly encounterRate: number
  /** Every slot, or none to fill them with a placeholder species and level. */
  readonly slots?: readonly {
    readonly minLevel: number
    readonly maxLevel: number
    readonly species: number
  }[]
}

export class EncounterAreaAddError extends Error {}

export interface PlannedEncounterArea {
  readonly changeSet: ChangeSet
  readonly kind: EncounterAreaKind
  /** How many slots the area was given, which the format fixes per kind. */
  readonly slotCount: number
}

/** Where a map's 20-byte entry sits in the encounter table, or null. */
export function entryOffsetFor(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey
): RomOffset | null {
  const located = locateRoot(rom, profile.roots.wildEncounters)
  if (located.offset === null) return null

  // Walked to the sentinel, not to the profile's count. The count is what the
  // *reference build* had — 125 — and this tool's own "give a map its first
  // encounters" appends a row, so a map added that way sits at index 125 and
  // was invisible here. The symptom was giving 27.0 a row successfully and then
  // being told its "encounter entry could not be located" one click later.
  //
  // Bounded by the room actually available so a corrupt table cannot spin.
  const limit = Math.max(
    profile.roots.wildEncounters.entryCount ?? 0,
    Math.floor((rom.size - located.offset) / WILD_HEADER_SIZE)
  )
  for (let index = 0; index < limit; index += 1) {
    const entry = located.offset + index * WILD_HEADER_SIZE
    if (entry + WILD_HEADER_SIZE > rom.size) return null
    const group = rom.readU8(entry)
    if (group === WILD_HEADER_SENTINEL) return null
    if (group === key.group && rom.readU8(entry + 1) === key.number) return entry
  }
  return null
}

/** Whether a set already has the area, so nothing is silently overwritten. */
function has(set: WildEncounterSet, kind: EncounterAreaKind): boolean {
  return set[kind] !== null
}

export function planEncounterAreaAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: EncounterAreaAddRequest,
  options: OwnedPayloadOptions
): PlannedEncounterArea {
  const slotCount = profile.encounters[request.kind].weights.length
  if (slotCount === 0) {
    throw new EncounterAreaAddError(`This profile defines no ${request.kind} slots.`)
  }
  if (request.encounterRate < 0 || request.encounterRate > 0xff) {
    throw new EncounterAreaAddError('An encounter rate is a single byte, 0 to 255.')
  }

  const table = readWildEncounters(rom, profile)
  const set = encountersForMap(table, request.key)
  if (!set) {
    throw new EncounterAreaAddError(
      `Map ${request.key.group}.${request.key.number} has no wild-encounter entry at all, so ` +
        'there is no field to point at a new area. Giving a map its first encounters means ' +
        'lengthening the encounter table itself, which is a separate operation.'
    )
  }
  if (has(set, request.kind)) {
    throw new EncounterAreaAddError(
      `This map already has ${request.kind} encounters. Edit its slots rather than replacing it.`
    )
  }

  const entryOffset = entryOffsetFor(rom, profile, request.key)
  if (entryOffset === null) {
    throw new EncounterAreaAddError('That map’s encounter entry could not be located.')
  }

  const slots =
    request.slots ??
    // A placeholder that is obviously unfinished rather than plausibly wrong:
    // level 1 of species 1, which a person will notice and change.
    Array.from({ length: slotCount }, () => ({ minLevel: 1, maxLevel: 1, species: 1 }))
  if (slots.length !== slotCount) {
    throw new EncounterAreaAddError(
      `${request.kind} takes exactly ${slotCount} slots; ${slots.length} were given.`
    )
  }

  // Info and slots in one allocation, so the info's pointer names the bytes
  // that follow it and nothing can drift apart later.
  const payload = new Uint8Array(INFO_SIZE + slotCount * WILD_POKEMON_SIZE)
  payload[0] = request.encounterRate
  slots.forEach((slot, at) => {
    const base = INFO_SIZE + at * WILD_POKEMON_SIZE
    payload[base] = slot.minLevel & 0xff
    payload[base + 1] = slot.maxLevel & 0xff
    payload[base + 2] = slot.species & 0xff
    payload[base + 3] = (slot.species >> 8) & 0xff
  })

  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })
  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    payload.length,
    4,
    `New ${request.kind} encounters`
  )
  if (isRefusal(proposal)) {
    throw new EncounterAreaAddError(
      `No room for ${request.kind} encounters: ${proposal.refusal.detail}.`
    )
  }

  const space = new GbaAddressSpace(rom.size)
  const at = proposal.allocation.span.start
  payload.set(new BinaryWriter(4).u32(space.toPointer(at + INFO_SIZE)).toBytes(), 4)

  const builder = new ChangeSetBuilder(rom, `Add ${request.kind} encounters`)
  builder.patch(at, payload, `${request.kind} rate and ${slotCount} slots`)
  builder.patch(
    entryOffset + AREA_POINTER_OFFSETS[request.kind],
    new BinaryWriter(4).u32(space.toPointer(at)).toBytes(),
    `Point the map's encounter entry at them`
  )

  const changeSet = builder.build()

  // Read back through the ordinary reader, which is the only thing that can say
  // the area is now there and the rest of the map's encounters are not disturbed.
  const observed = encountersForMap(
    readWildEncounters(applyChangeSet(rom, changeSet), profile),
    request.key
  )
  if (!observed || !has(observed, request.kind)) {
    throw new EncounterAreaAddError('The new area did not read back; nothing was staged.')
  }
  const added = observed[request.kind]
  if (!added || added.encounterRate !== request.encounterRate || added.slots.length !== slotCount) {
    throw new EncounterAreaAddError('The new area read back with the wrong shape.')
  }
  for (const kind of ['land', 'water', 'rockSmash', 'fishing'] as const) {
    if (kind === request.kind) continue
    if ((observed[kind] === null) !== (set[kind] === null)) {
      throw new EncounterAreaAddError(`Adding ${request.kind} disturbed the map's ${kind}.`)
    }
  }

  return { changeSet, kind: request.kind, slotCount }
}
