import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  learnCoast,
  planTidy,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable
} from '@gen3/rom-maps'
import { roughMarks } from './map-rough-joins'
import { readMapTileSense } from './map-tile-sense'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Rough marks stay put under a commit to the same map. A Tidy commit on
 * retail Route 104 used to fix 31,76 and mark 14,49, a square it never
 * touched: 0x88 over a secondary block, a join the tile sense only tallies
 * by material, cut to its eight commonest, so the map's own share of it
 * could not be taken back out exactly. The commit is made in memory, on a
 * copy of the ROM's bytes; nothing is written.
 */
describe.skipIf(!romPath)('rough marks on retail Route 104', () => {
  it('a Tidy commit marks nothing new outside its scrub', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const profile = EMERALD_US_MAP_PROFILE
    const descriptor = readMapIndex(rom, profile).get({ group: 0, number: 19 })!
    const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)!
    const grid = readMapGrid(rom, layout).grid!
    const W = grid.width
    const H = grid.height
    const sense = readMapTileSense(rom, profile, 0, 19)
    const marks = roughMarks(sense, grid)
    // The capture-map-tidy scrub: round the first mark and the marks within six.
    const first = marks[0]
    const scrub = new Set<number>()
    for (const p of marks.filter(
      (i) =>
        Math.abs((i % W) - (first % W)) <= 6 &&
        Math.abs(Math.floor(i / W) - Math.floor(first / W)) <= 6
    ))
      for (let dy = -1; dy <= 1; dy += 1)
        for (let dx = -1; dx <= 1; dx += 1) {
          const x = (p % W) + dx
          const y = Math.floor(p / W) + dy
          if (x >= 0 && y >= 0 && x < W && y < H) scrub.add(y * W + x)
        }
    const coast = learnCoast([sense.primary, sense.secondary], grid)
    const plan = planTidy({ width: W, height: H, cells: grid.cells, scrub, coast })
    const bytes = rom.exportBytes()
    const base = layout.map - 0x08000000
    const after = grid.cells.slice()
    for (const e of plan.edits) {
      const c = e.metatileId | (e.collision << 10) | (e.elevation << 12)
      after[e.index] = c
      bytes[base + e.index * 2] = c & 0xff
      bytes[base + e.index * 2 + 1] = c >> 8
    }
    const committed = RomImage.from(bytes)
    const now = roughMarks(readMapTileSense(committed, profile, 0, 19), {
      width: W,
      height: H,
      cells: after
    })
    const at = (i: number): string => `${i % W},${Math.floor(i / W)}`
    const fresh = now.filter((i) => !marks.includes(i))
    console.log(
      `Route 104 Tidy: ${plan.edits.length} squares re-picked (${plan.edits.map((e) => at(e.index)).join(' ')}); ` +
        `marks ${marks.map(at).join(' ')} -> ${now.map(at).join(' ')}`
    )
    // Measured 2026-10-20: marks 31,76 27,79 -> 27,79; before, 14,49 appeared.
    expect(plan.edits.length).toBeGreaterThan(0)
    expect(now.length).toBeLessThan(marks.length)
    expect(fresh.filter((i) => !scrub.has(i))).toEqual([])
  })
})
