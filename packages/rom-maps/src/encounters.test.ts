import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { encountersForMap, readWildEncounters, WILD_HEADER_SENTINEL } from './encounters'
import type { MapProfileDefinition } from './map-profile'

/**
 * Reading the wild encounter table.
 *
 * Encounters are not part of a map header — they live in one global list keyed
 * by map group and number — so the things worth pinning are that the list is
 * walked to its sentinel rather than to a trusted count, that a map with no
 * entry simply has none, and that the slot weights come from the profile rather
 * than from the ROM, because Emerald compiles them into its code.
 */

const ROM_SIZE = 0x2000
const TABLE = 0x400
const HEADER_SIZE = 20
/** The literal-pool word holding the table's address, as a real ROM has. */
const ANCHOR_SITE = 0x20

function pointer(offset: number): number {
  return 0x08000000 + offset
}

interface AreaFixture {
  readonly encounterRate: number
  readonly slots: readonly { min: number; max: number; species: number }[]
}

interface SetFixture {
  readonly group: number
  readonly number: number
  readonly land?: AreaFixture
  readonly water?: AreaFixture
}

/**
 * A ROM holding a wild encounter table.
 *
 * The profile is rewritten to point at the fixture's table, which exercises the
 * real `locateRoot` path rather than a shortcut around it.
 */
function build(sets: readonly SetFixture[]): {
  rom: RomImage
  profile: MapProfileDefinition
} {
  const bytes = new Uint8Array(ROM_SIZE)
  const view = new DataView(bytes.buffer)
  let cursor = 0x800

  const allocate = (size: number): number => {
    const at = cursor
    cursor += size + (size % 4 === 0 ? 0 : 4 - (size % 4))
    return at
  }

  const writeArea = (area: AreaFixture): number => {
    const slotsAt = allocate(area.slots.length * 4)
    area.slots.forEach((slot, index) => {
      bytes[slotsAt + index * 4] = slot.min
      bytes[slotsAt + index * 4 + 1] = slot.max
      view.setUint16(slotsAt + index * 4 + 2, slot.species, true)
    })

    const infoAt = allocate(8)
    bytes[infoAt] = area.encounterRate
    view.setUint32(infoAt + 4, pointer(slotsAt), true)
    return infoAt
  }

  sets.forEach((set, index) => {
    const entry = TABLE + index * HEADER_SIZE
    bytes[entry] = set.group
    bytes[entry + 1] = set.number
    if (set.land) view.setUint32(entry + 4, pointer(writeArea(set.land)), true)
    if (set.water) view.setUint32(entry + 8, pointer(writeArea(set.water)), true)
  })
  bytes[TABLE + sets.length * HEADER_SIZE] = WILD_HEADER_SENTINEL

  // Resolved through the anchor path a real ROM uses, not by pointing the
  // profile straight at an offset: that is how the reader actually finds it.
  view.setUint32(ANCHOR_SITE, pointer(TABLE), true)

  const profile: MapProfileDefinition = {
    ...EMERALD_US_MAP_PROFILE,
    roots: {
      ...EMERALD_US_MAP_PROFILE.roots,
      wildEncounters: {
        ...EMERALD_US_MAP_PROFILE.roots.wildEncounters,
        baselineAddress: pointer(TABLE),
        referenceSites: [ANCHOR_SITE],
        entryCount: sets.length + 1
      }
    }
  }

  return { rom: RomImage.from(bytes), profile }
}

const LAND_SLOTS = Array.from({ length: 12 }, (_, index) => ({
  min: index + 2,
  max: index + 5,
  species: 100 + index
}))

describe('reading the wild encounter table', () => {
  it('keys sets by map group and number', () => {
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } },
      { group: 3, number: 1, land: { encounterRate: 10, slots: LAND_SLOTS } }
    ])

    const table = readWildEncounters(rom, profile)

    expect(table.sets.map((set) => set.map)).toEqual([
      { group: 0, number: 16 },
      { group: 3, number: 1 }
    ])
  })

  it('stops at the sentinel rather than at a recorded count', () => {
    // A hack can lengthen the list, so the terminator is the authority.
    const { rom, profile } = build([
      { group: 0, number: 1, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])

    expect(readWildEncounters(rom, profile).sets).toHaveLength(1)
  })

  it('reads level range and species out of each slot', () => {
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])

    const land = readWildEncounters(rom, profile).sets[0].land!

    expect(land.encounterRate).toBe(20)
    expect(land.slots[0]).toMatchObject({ slot: 0, minLevel: 2, maxLevel: 5, species: 100 })
    expect(land.slots[11]).toMatchObject({ slot: 11, minLevel: 13, maxLevel: 16, species: 111 })
  })

  it('takes slot weights from the profile, not from the ROM', () => {
    // Emerald compiles the distribution into its encounter code; nothing in the
    // ROM states it, so a reader that looked for it would find noise.
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])

    const land = readWildEncounters(rom, profile).sets[0].land!

    expect(land.slots.map((slot) => slot.weight)).toEqual(profile.encounters.land.weights)
    expect(land.slots.reduce((total, slot) => total + slot.weight, 0)).toBe(100)
  })

  it('labels fishing slots with the rod that reaches them', () => {
    // Ten fishing slots span three rods, and the boundaries are not evenly
    // spaced, so the grouping has to come from the profile.
    const groups = EMERALD_US_MAP_PROFILE.encounters.fishing.groups

    expect(groups).toBeDefined()
    expect(groups).toHaveLength(EMERALD_US_MAP_PROFILE.encounters.fishing.weights.length)
    expect(new Set(groups)).toEqual(new Set(['Old Rod', 'Good Rod', 'Super Rod']))
  })

  it('leaves an area null when the map does not have it', () => {
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])

    const set = readWildEncounters(rom, profile).sets[0]

    expect(set.land).not.toBeNull()
    expect(set.water).toBeNull()
    expect(set.rockSmash).toBeNull()
    expect(set.fishing).toBeNull()
  })

  it('records where each slot sits, so it can be written in place', () => {
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])

    const land = readWildEncounters(rom, profile).sets[0].land!

    expect(land.slots[1].recordOffset - land.slots[0].recordOffset).toBe(4)
    expect(land.recordOffset).toBeGreaterThan(0)
  })
})

describe('encountersForMap', () => {
  it('finds the set for a map that has one', () => {
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } },
      { group: 3, number: 1, land: { encounterRate: 10, slots: LAND_SLOTS } }
    ])
    const table = readWildEncounters(rom, profile)

    expect(encountersForMap(table, { group: 3, number: 1 })?.map).toEqual({ group: 3, number: 1 })
  })

  it('answers null for a map with no wild Pokémon at all', () => {
    // Most interiors. Not an error, and not an empty set either.
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])
    const table = readWildEncounters(rom, profile)

    expect(encountersForMap(table, { group: 9, number: 9 })).toBeNull()
  })

  it('does not confuse a group with a map number', () => {
    // 0.16 and 16.0 are different maps; matching on either field alone would
    // return the wrong encounters.
    const { rom, profile } = build([
      { group: 0, number: 16, land: { encounterRate: 20, slots: LAND_SLOTS } }
    ])
    const table = readWildEncounters(rom, profile)

    expect(encountersForMap(table, { group: 16, number: 0 })).toBeNull()
  })
})
