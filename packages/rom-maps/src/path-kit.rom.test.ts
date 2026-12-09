import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapGrid } from './map-grid'
import { readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import { type PairCounts } from './reshape'
import { findPathKits, planPathPaint, walkable } from './path-kit'
import { encodeMapCell } from './map-grid'
import { learnTileSense, tilesetFingerprint } from './tile-sense'
import { metatileBehaviorName } from './metatile-behavior'
import { readMetatile } from './tileset'
import { makeAutotiler, planMaterialPaint, type MaterialEdit } from './autotile'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Path kits on retail Emerald', () => {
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
    // The real behaviours: water is told apart by them.
    behaviorName: (id) => {
      const m = id < primary.metatileCount ? readMetatile(rom, primary, id) : null
      return m ? metatileBehaviorName(m.attributes.behavior) : ''
    }
  })
  const byId = new Map(sense.tiles.map((t) => [t.id, t]))
  const pairs: PairCounts = { right: new Map(), down: new Map() }
  for (const key of ['right', 'down'] as const)
    for (const [a, b, c] of sense.pairs[key]) {
      const into = pairs[key] as Map<number, Map<number, number>>
      into.set(a, (into.get(a) ?? new Map<number, number>()).set(b, c))
    }

  const kits = findPathKits(sense.tiles, pairs)
  const name = (id: number | undefined): string => (id === undefined ? '-' : `0x${id.toString(16)}`)

  it('finds paths, water and mountains; every piece of a path is walkable', () => {
    for (const kit of kits)
      console.log(
        kit.kind,
        sense.materials[kit.material]?.name,
        Object.entries(kit.pieces)
          .map(([slot, id]) => `${slot}=${name(id)}`)
          .join(' ')
      )
    expect(kits.length).toBeGreaterThan(2)
    // The pond: banks round water, its south shore on the grass below.
    expect(
      kits.find((k) => k.kind === 'water' && k.pieces.interior === 0xa1)?.pieces
    ).toMatchObject({ 'corner-tl': 0xb0, top: 0xb1, 'corner-tr': 0xb2, left: 0xb8, right: 0xba })
    // The grass cliff, as Fix shapes finds it from a drawn 0x79.
    expect(kits.find((k) => k.kind === 'mountain' && k.pieces.top === 0x69)?.pieces).toMatchObject({
      'corner-tl': 0x68,
      'corner-tr': 0x6a,
      left: 0x70,
      right: 0x72,
      'corner-bl': 0x78,
      'corner-br': 0x7a
    })
    // The sand path: its 3×3 sheet, 0x118–0x12a.
    expect(kits.find((k) => k.pieces.interior === 0x121)?.pieces).toMatchObject({
      'corner-tl': 0x118,
      top: 0x119,
      'corner-tr': 0x11a,
      left: 0x120,
      right: 0x122,
      'corner-bl': 0x128,
      bottom: 0x129,
      'corner-br': 0x12a
    })
    for (const kit of kits.filter((k) => k.kind === 'path'))
      for (const id of Object.values(kit.pieces))
        if (id !== undefined) expect(walkable(byId.get(id)!)).toBe(true)
  })

  it('paints a one-square line as a two-wide path, edged, touching nothing else', () => {
    const sand = kits.find((k) => k.pieces.interior === 0x121)!
    const W = 12
    const H = 8
    const cells = new Uint16Array(W * H).fill(
      encodeMapCell({ metatileId: 1, collision: 0, elevation: 3 })
    )
    const line = [2, 3, 4, 5, 6, 7, 8].map((x) => 3 * W + x)
    const edits = planPathPaint({
      width: W,
      height: H,
      cells,
      painted: line,
      kit: sand.pieces,
      blockOf: (id) => byId.get(id)
    })
    const at = new Map(edits.map((e) => [e.index, e.metatileId]))
    // Widened downward: rows 3 and 4, corners at each end.
    expect([at.get(3 * W + 2), at.get(3 * W + 5), at.get(3 * W + 8)]).toEqual([0x118, 0x119, 0x11a])
    expect([at.get(4 * W + 2), at.get(4 * W + 5), at.get(4 * W + 8)]).toEqual([0x128, 0x129, 0x12a])
    expect(edits).toHaveLength(14)
    for (const e of edits) expect(e.collision).toBe(0)
  })

  /**
   * A cliff's rims and corners carry the ground in their bottom layer, under
   * transparent pixels at the rounded edge. Emerald has the set twice, over
   * grass and over the sea; the sea set on grass showed blue at every corner.
   * Every mountain kit and the material brush paint a plateau on grass, and
   * every rim square's bottom layer must be the grass's own.
   */
  it('paints a plateau on grass with rims whose bottom layer is that grass', () => {
    const W = 16
    const H = 12
    const grass = readMetatile(rom, primary, 1)!.entries.slice(0, 4)
    const RIM = new Set([
      'top',
      'left',
      'right',
      'corner-tl',
      'corner-tr',
      'corner-bl',
      'corner-br'
    ])
    const mountain = sense.materials.findIndex((m) => m.name === 'Mountain and cliff')
    const tiler = makeAutotiler(sense)
    const strokes: [string, (cells: Uint16Array, painted: number[]) => MaterialEdit[]][] = [
      ...kits
        .filter((k) => k.kind === 'mountain')
        .map((k): [string, (cells: Uint16Array, painted: number[]) => MaterialEdit[]] => [
          `kit ${name(k.seed)}`,
          (cells, painted) =>
            planPathPaint({
              width: W,
              height: H,
              cells,
              painted,
              kit: k.pieces,
              blockOf: (id) => byId.get(id),
              tiles: sense.tiles
            })
        ]),
      [
        'material brush',
        (cells, painted) =>
          planMaterialPaint({ width: W, height: H, cells, painted, material: mountain, tiler })
      ]
    ]
    expect(strokes.length).toBeGreaterThan(2)
    for (const [label, stroke] of strokes) {
      const cells = new Uint16Array(W * H).fill(
        encodeMapCell({ metatileId: 1, collision: 0, elevation: 3 })
      )
      // Two rectangles meeting in an L: four outer corners, an inside bend.
      for (const [x0, y0, x1, y1] of [
        [3, 1, 6, 6],
        [3, 6, 13, 9]
      ]) {
        const painted: number[] = []
        for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) painted.push(y * W + x)
        for (const e of stroke(cells, painted)) cells[e.index] = e.metatileId
      }
      let rims = 0
      cells.forEach((cell, i) => {
        const id = cell & 0x3ff
        // A rim square with grass beside it (an inside bend has it only
        // diagonally, and its bottom layer is the plateau).
        const x = i % W
        const beside = [i - W, i + W, x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1]
        if (!RIM.has(byId.get(id)?.role ?? '')) return
        if (!beside.some((j) => j >= 0 && j < cells.length && (cells[j] & 0x3ff) === 1)) return
        rims += 1
        expect(
          readMetatile(rom, primary, id)!.entries.slice(0, 4),
          `${label}: ${name(id)}`
        ).toEqual(grass)
      })
      expect(rims, label).toBeGreaterThan(20)
    }
  })
})
