import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapGrid } from './map-grid'
import { readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import { fixShape, type PairCounts } from './reshape'
import { learnTileSense, roleFromShares, tilesetFingerprint } from './tile-sense'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Fix shape on retail Emerald', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
  const profile = EMERALD_US_MAP_PROFILE
  const layouts = readMapLayoutTable(rom, profile).layouts.filter((l) => l !== null)
  const outdoor = layouts.find(
    (l) => (readTilesetPair(rom, l, profile).primary?.metatileCount ?? 0) >= 256
  )!
  const primary = readTilesetPair(rom, outdoor, profile).primary!
  const bytes = (at: number, n: number): Uint8Array => rom.readBytes(at - 0x08000000, n)
  const sense = learnTileSense({
    grids: layouts
      .filter((l) => l.primaryTileset === outdoor.primaryTileset)
      .map((l) => readMapGrid(rom, l).grid)
      .filter((g) => g !== null)
      .map((g) => ({ width: g.width, height: g.height, cells: g.cells })),
    first: 0,
    count: 512,
    fingerprint: tilesetFingerprint(
      bytes(primary.tileset.metatiles, 512 * 16),
      bytes(primary.tileset.metatileAttributes, 512 * 2)
    ),
    behaviorName: () => ''
  })
  const byId = new Map(sense.tiles.map((t) => [t.id, t]))
  const pairs: PairCounts = { right: new Map(), down: new Map() }
  for (const key of ['right', 'down'] as const)
    for (const [a, b, c] of sense.pairs[key]) {
      const into = pairs[key] as Map<number, Map<number, number>>
      into.set(a, (into.get(a) ?? new Map<number, number>()).set(b, c))
    }

  it('turns a cliff drawn with one "mountain bottom" block into the grass cliff set', () => {
    // A 16×12 grass field; a hill outlined with block 0x79 only: a bottom run,
    // a wall up each side, a top run — what a person draws with one block.
    const W = 16
    const H = 12
    const blocks = new Array<number>(W * H).fill(1)
    const targets: number[] = []
    const draw = (x: number, y: number): void => {
      blocks[y * W + x] = 0x79
      targets.push(y * W + x)
    }
    for (let x = 3; x <= 12; x += 1) draw(x, 8)
    for (let x = 3; x <= 12; x += 1) draw(x, 3)
    for (let y = 4; y <= 7; y += 1) draw(3, y)
    for (let y = 4; y <= 7; y += 1) draw(12, y)
    const fixed = fixShape({
      width: W,
      height: H,
      blocks,
      targets,
      knowledge: {
        pairs,
        roleOf: (b) => byId.get(b)?.role ?? '',
        materialOf: (b) => byId.get(b)?.material ?? -1,
        neighboursOf: (b) => byId.get(b)?.neighbours ?? null,
        roleFromShares
      }
    })!
    expect(fixed.set).toMatchObject({
      bottom: 0x79,
      'corner-bl': 0x78,
      'corner-br': 0x7a,
      left: 0x70,
      right: 0x72,
      'corner-tl': 0x68,
      'corner-tr': 0x6a,
      top: 0x69
    })
    const at = (x: number, y: number): number => fixed.blocks.get(y * W + x) ?? blocks[y * W + x]
    expect([at(3, 3), at(7, 3), at(12, 3)]).toEqual([0x68, 0x69, 0x6a])
    expect([at(3, 5), at(12, 5)]).toEqual([0x70, 0x72])
    expect([at(3, 8), at(7, 8), at(12, 8)]).toEqual([0x78, 0x79, 0x7a])
  })
})
