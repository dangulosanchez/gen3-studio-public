import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { measureGroupExtents } from './group-extents'
import { readMapIndex } from './map-index'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Measuring how long each map group is, from a real ROM.
 *
 * This is the measurement that makes adding a map possible, so it is pinned
 * against the thing it claims: the profile's own counts, which were read out of
 * the reference build. If adjacency ever stops reproducing them, the rule has
 * stopped being true and nothing downstream should be trusted.
 */
describe.skipIf(!romPath)('measuring map group lengths', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

  it('reproduces every count the profile declares', () => {
    const measured = measureGroupExtents(rom, EMERALD_US_MAP_PROFILE)

    expect(measured.packedBlock).not.toBeNull()
    expect(measured.groups).toHaveLength(EMERALD_US_MAP_PROFILE.mapGroups.length)
    for (const group of measured.groups) {
      expect(group.count, `group ${group.index}`).toBe(group.declared)
    }
    // Nothing to report when the ROM and the profile agree.
    expect(measured.issues).toEqual([])
  })

  it('finds the arrays packed, which is what makes the rule work', () => {
    const measured = measureGroupExtents(rom, EMERALD_US_MAP_PROFILE)
    const block = measured.packedBlock!

    // 518 pointers plus a 34-entry table, contiguous, with the table last.
    const pointers = measured.groups.reduce((sum, group) => sum + group.count, 0)
    expect(pointers).toBe(518)
    expect(measured.tableWithinBlock).toBe(pointers * 4)
    expect(block.length).toBe(pointers * 4 + EMERALD_US_MAP_PROFILE.mapGroups.length * 4)
  })

  it('places every group inside the block it reports', () => {
    const measured = measureGroupExtents(rom, EMERALD_US_MAP_PROFILE)
    const block = measured.packedBlock!

    for (const group of measured.groups) {
      expect(group.offset).toBeGreaterThanOrEqual(block.start)
      expect(group.offset + group.count * 4).toBeLessThanOrEqual(block.start + block.length)
    }
  })

  it('reads the same 518 maps the profile counts would have', () => {
    // The point of measuring is to be right about a ROM the profile does not
    // describe. On a ROM it does describe, measuring must change nothing.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    expect(index.maps).toHaveLength(518)
    expect(index.groupsResolved).toBe(34)
  })

  it('refuses to believe a measurement that is nowhere near the profile', () => {
    // A ROM laid out differently must fall back rather than invent a number.
    // Bending one group pointer far from its neighbours is the cheapest way to
    // produce that shape without a second ROM.
    const bytes = rom.readBytes(0, rom.size)
    const measured = measureGroupExtents(rom, EMERALD_US_MAP_PROFILE)
    const block = measured.packedBlock!
    const tableAt = block.start + measured.tableWithinBlock!

    // Point group 1 somewhere valid but far outside the packed block.
    new DataView(bytes.buffer).setUint32(tableAt + 4, (0x0800_0000 + 0x100000) >>> 0, true)
    const bent = measureGroupExtents(RomImage.from(bytes), EMERALD_US_MAP_PROFILE)

    expect(bent.packedBlock).toBeNull()
    expect(bent.issues.length).toBeGreaterThan(0)
    // And it still answers with the profile's counts rather than nothing.
    for (const group of bent.groups) expect(group.count).toBe(group.declared)
  })
})
