import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type MapKey } from './map-index'
import type { MapProfileDefinition } from './map-profile'

export const WILD_HEADER_SIZE = 20
export const WILD_POKEMON_SIZE = 4

/** The header list ends with an entry whose map group is 0xFF. */
export const WILD_HEADER_SENTINEL = 0xff

export type EncounterAreaKind = 'land' | 'water' | 'rockSmash' | 'fishing'

export interface WildPokemon {
  /** Where this slot starts in the ROM, so it can be written in place. */
  readonly recordOffset: RomOffset
  readonly slot: number
  readonly minLevel: number
  readonly maxLevel: number
  readonly species: number
  /**
   * Chance of this slot being chosen, as a percentage.
   *
   * Supplied by the profile, not read from the ROM: Emerald compiles these
   * thresholds into its encounter code rather than storing a table, so a hack
   * that patched that code would make these wrong.
   */
  readonly weight: number
  /** Rod for fishing slots, which are grouped rather than uniform. */
  readonly group: string | null
}

export interface WildEncounterArea {
  /** The info record, which holds the encounter rate. */
  readonly recordOffset: RomOffset
  readonly kind: EncounterAreaKind
  /** How often a step triggers an encounter at all, separate from the slots. */
  readonly encounterRate: number
  readonly slots: readonly WildPokemon[]
}

export interface WildEncounterSet {
  readonly map: MapKey
  readonly land: WildEncounterArea | null
  readonly water: WildEncounterArea | null
  readonly rockSmash: WildEncounterArea | null
  readonly fishing: WildEncounterArea | null
}

export interface WildEncounterTable {
  readonly sets: readonly WildEncounterSet[]
  readonly issues: readonly MapIndexIssue[]
}

const AREA_ORDER: readonly EncounterAreaKind[] = ['land', 'water', 'rockSmash', 'fishing']

function weightsFor(
  profile: MapProfileDefinition,
  kind: EncounterAreaKind
): { readonly weights: readonly number[]; readonly groups: readonly (string | null)[] } {
  const area = profile.encounters[kind]
  return { weights: area.weights, groups: area.groups ?? area.weights.map(() => null) }
}

function readArea(
  rom: RomImage,
  profile: MapProfileDefinition,
  pointer: GbaPointer,
  kind: EncounterAreaKind,
  issues: MapIndexIssue[]
): WildEncounterArea | null {
  const space = new GbaAddressSpace(rom.size)
  const infoOffset = space.tryToOffset(pointer)
  if (infoOffset === null) return null

  if (infoOffset + 8 > rom.size) {
    issues.push({ root: 'encounters', detail: `${kind} info runs past the end of the ROM` })
    return null
  }

  const encounterRate = rom.readU8(infoOffset)
  const slotsOffset = space.tryToOffset(rom.readU32LE(infoOffset + 4))
  const { weights, groups } = weightsFor(profile, kind)

  if (slotsOffset === null || slotsOffset + weights.length * WILD_POKEMON_SIZE > rom.size) {
    issues.push({ root: 'encounters', detail: `${kind} slot array does not address this ROM` })
    return null
  }

  const slots = weights.map((weight, slot): WildPokemon => {
    const entry = slotsOffset + slot * WILD_POKEMON_SIZE
    return {
      recordOffset: entry,
      slot,
      minLevel: rom.readU8(entry),
      maxLevel: rom.readU8(entry + 1),
      species: rom.readU16LE(entry + 2),
      weight,
      group: groups[slot] ?? null
    }
  })

  return { recordOffset: infoOffset, kind, encounterRate, slots }
}

/**
 * Reads the wild encounter table.
 *
 * Encounters are not part of a map header: they live in one global list keyed
 * by map group and number, so a map without an entry simply has no wild
 * Pokemon. The list is walked to its 0xFF sentinel rather than trusting a
 * recorded count, since a hack can lengthen it.
 */
export function readWildEncounters(
  rom: RomImage,
  profile: MapProfileDefinition
): WildEncounterTable {
  const issues: MapIndexIssue[] = []
  const located = locateRoot(rom, profile.roots.wildEncounters)
  issues.push(...located.issues)

  if (located.offset === null) return { sets: [], issues }

  const sets: WildEncounterSet[] = []
  const limit = Math.max(
    profile.roots.wildEncounters.entryCount ?? 0,
    Math.floor((rom.size - located.offset) / WILD_HEADER_SIZE)
  )

  for (let index = 0; index < limit; index += 1) {
    const entry = located.offset + index * WILD_HEADER_SIZE
    if (entry + WILD_HEADER_SIZE > rom.size) break

    const group = rom.readU8(entry)
    const number = rom.readU8(entry + 1)
    if (group === WILD_HEADER_SENTINEL) break

    const areas = AREA_ORDER.map((kind, position) =>
      readArea(rom, profile, rom.readU32LE(entry + 4 + position * 4), kind, issues)
    )

    sets.push({
      map: { group, number },
      land: areas[0],
      water: areas[1],
      rockSmash: areas[2],
      fishing: areas[3]
    })
  }

  return { sets, issues }
}

/** Finds one map's encounters, or null when it has none. */
export function encountersForMap(table: WildEncounterTable, key: MapKey): WildEncounterSet | null {
  return (
    table.sets.find((set) => set.map.group === key.group && set.map.number === key.number) ?? null
  )
}
