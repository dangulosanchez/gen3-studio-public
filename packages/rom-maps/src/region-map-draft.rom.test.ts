import { compressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { RomImage } from '@gen3/rom-core'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { EMERALD_US_MAP_PROFILE as PROFILE } from './emerald-us'
import { locateRoot } from './map-index'
import {
  blocksRegionWrite,
  diffRegionMapDraft,
  draftFromRegionMap,
  validateRegionMapDraft,
  withTilemapCell
} from './region-map-draft'
import { readRegionMap } from './region-map-graphics'

/**
 * The region map draft against a real cartridge image, opt-in via
 * GEN3_EMERALD_ROM like the rest of the ROM suite.
 *
 * The calibration test is the important one and works the same way the tileset
 * validator's does: if this flags shipped Nintendo data, the validator is
 * wrong, not the ROM.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Emerald US region map draft against a local ROM', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('validates the shipped background with nothing blocking', () => {
    const graphics = readRegionMap(rom, PROFILE).graphics
    expect(graphics).not.toBeNull()

    const found = validateRegionMapDraft(draftFromRegionMap(graphics!), PROFILE)
    const blocking = found.filter((one) => one.severity === 'hardware' || one.severity === 'format')

    expect(blocking).toEqual([])
    expect(blocksRegionWrite(found)).toBe(false)

    // Convention findings against vanilla are informative rather than failures,
    // but a rule that fires on shipped data is a wrong rule. Recorded as a
    // documented expectation so a regression is visible.
    const conventions = found.filter((one) => one.severity === 'convention')
    expect(conventions).toEqual([])
  })

  it('reads back byte-identical, so an untouched draft proposes no writes', () => {
    const graphics = readRegionMap(rom, PROFILE).graphics!
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draftFromRegionMap(graphics))

    expect(diff.writes).toEqual([])
    expect(diff.changedColors).toBe(0)
    expect(diff.writable).toBe(true)
  })

  it('re-encodes both shipped streams smaller than Nintendo did', () => {
    // The measurement that decides whether region map editing needs the
    // allocator at all. It does not — but the margin is the interesting number,
    // and the tilemap's is thin enough to be worth watching.
    const graphics = readRegionMap(rom, PROFILE).graphics!

    for (const [label, root, data] of [
      ['tiles', PROFILE.roots.regionMapTiles, graphics.tiles],
      ['tilemap', PROFILE.roots.regionMapTilemap, graphics.tilemap]
    ] as const) {
      const offset = locateRoot(rom, root).offset
      expect(offset).not.toBeNull()

      const span = measureGbaLz77(rom, offset as number)
      const ours = compressGbaLz77(data).byteLength

      expect(span).not.toBeNull()
      expect(ours, `${label} re-encode should fit its span`).toBeLessThanOrEqual(span as number)
    }
  })

  it('carries a real edit through encode, re-read, and compare', () => {
    const graphics = readRegionMap(rom, PROFILE).graphics!
    // Cell (40, 40) is padding outside the visible 30x20 window, so this is an
    // edit no vanilla screen displays — the point is the write path, not the
    // picture.
    const draft = withTilemapCell(draftFromRegionMap(graphics), 40, 40, 7)
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(diff.writable).toBe(true)
    expect(diff.tilemap.shortfall).toBe(0)

    const patched = new Uint8Array(rom.size)
    patched.set(rom.readBytes(0, rom.size))
    for (const write of diff.writes) patched.set(write.bytes, write.offset)

    const reread = readRegionMap(RomImage.from(patched), PROFILE).graphics
    expect(reread?.tilemap).toEqual(draft.tilemap)
    expect(reread?.tiles).toEqual(graphics.tiles)
  })
})
