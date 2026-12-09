import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapGrid } from './map-grid'
import { readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import { metatileBehaviorName } from './metatile-behavior'
import { readMetatile } from './tileset'
import { colourHistogram, learnTileSense, tilesetFingerprint } from './tile-sense'
import { composeMetatileRgba } from './metatile-image'
import { EMERALD_GENERAL_FINGERPRINT, EMERALD_GENERAL_TILES } from './tile-sense-emerald'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('tile sense on a clean Emerald', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
  const profile = EMERALD_US_MAP_PROFILE
  const layouts = readMapLayoutTable(rom, profile).layouts.filter((l) => l !== null)
  const outdoor = layouts.find(
    (l) => (readTilesetPair(rom, l, profile).primary?.metatileCount ?? 0) >= 256
  )!
  const primary = readTilesetPair(rom, outdoor, profile).primary!
  const grids = layouts
    .filter((l) => l.primaryTileset === outdoor.primaryTileset)
    .map((l) => readMapGrid(rom, l).grid)
    .filter((g) => g !== null)
    .map((g) => ({ width: g.width, height: g.height, cells: g.cells }))
  const behaviorName = (id: number): string => {
    const m = id < primary.metatileCount ? readMetatile(rom, primary, id) : null
    return m ? metatileBehaviorName(m.attributes.behavior) : ''
  }
  const bytes = (pointer: number, length: number): Uint8Array =>
    rom.readBytes(pointer - 0x08000000, length)

  it('recognises the retail outdoor tileset by its bytes', () => {
    const fp = tilesetFingerprint(
      bytes(primary.tileset.metatiles, primary.metatileCount * 16),
      bytes(primary.tileset.metatileAttributes, primary.metatileCount * 2)
    )
    expect(fp).toBe(EMERALD_GENERAL_FINGERPRINT)
  })

  it('learns roles that agree with the verified table on 95% of placements, unaided', () => {
    // A regression guard on the measured number: 95.1% at the defaults, with colours.
    const pair = readTilesetPair(rom, outdoor, profile)
    const colours = (id: number): Map<number, number> | null => {
      const m = readMetatile(rom, primary, id)
      return m ? colourHistogram(composeMetatileRgba(m, pair, profile.tileset)) : null
    }
    const sense = learnTileSense({
      grids,
      first: 0,
      count: 512,
      fingerprint: 0,
      behaviorName,
      colours
    })
    const truth = new Map(EMERALD_GENERAL_TILES.map((r) => [r[0], r[2]]))
    let agree = 0
    let total = 0
    for (const t of sense.tiles) {
      if (!truth.has(t.id)) continue
      total += t.uses
      if (truth.get(t.id) === t.role) agree += t.uses
    }
    expect(agree / total).toBeGreaterThanOrEqual(0.95)
    // The sand path's corners, which placement alone files inside out.
    const role = (id: number): string => sense.tiles.find((t) => t.id === id)!.role
    expect([role(280), role(296)]).toEqual(['corner-tl', 'corner-bl'])
  })
})
