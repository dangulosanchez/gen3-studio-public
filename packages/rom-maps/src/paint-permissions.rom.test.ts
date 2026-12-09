import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { decodeMapCell, encodeMapCell, readMapGrid } from './map-grid'
import { readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import { metatileBehaviorName } from './metatile-behavior'
import { planPaintPermissions, type PaintedPermissions } from './paint-permissions'
import { learnTileSense, tilesetFingerprint, type SenseTile } from './tile-sense'
import { readMetatile } from './tileset'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('painting sets permissions, on retail Emerald', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
  const profile = EMERALD_US_MAP_PROFILE
  const layouts = readMapLayoutTable(rom, profile).layouts.filter((l) => l !== null)
  const outdoor = layouts.find(
    (l) => (readTilesetPair(rom, l, profile).primary?.metatileCount ?? 0) >= 256
  )!
  const primary = readTilesetPair(rom, outdoor, profile).primary!
  const bytes = (at: number, n: number): Uint8Array => rom.readBytes(at - 0x08000000, n)
  const grids = layouts
    .filter((l) => l.primaryTileset === outdoor.primaryTileset)
    .map((l) => readMapGrid(rom, l).grid)
    .filter((g) => g !== null)
    .map((g) => ({ width: g.width, height: g.height, cells: g.cells }))
  // The same reading the editor gets from `readMapTileSense`, real behaviours
  // included: water is told apart by them.
  const sense = learnTileSense({
    grids,
    first: 0,
    count: 512,
    fingerprint: tilesetFingerprint(
      bytes(primary.tileset.metatiles, 512 * 16),
      bytes(primary.tileset.metatileAttributes, 512 * 2)
    ),
    behaviorName: (id) => {
      const m = id < primary.metatileCount ? readMetatile(rom, primary, id) : null
      return m ? metatileBehaviorName(m.attributes.behavior) : ''
    }
  })
  const byId = new Map(sense.tiles.map((t) => [t.id, t]))
  const evidenceOf = (id: number): SenseTile | undefined => byId.get(id)

  const GRASS = 0x001
  const OCEAN = 0x170
  // The commonest tree trunk: blocked in nearly every placement.
  const TREE = [...sense.tiles]
    .filter((t) => t.tree !== '' && t.walk <= 0.05)
    .sort((a, b) => b.uses - a.uses)[0].id

  const W = 6
  const H = 5
  const field = (elevation = 3): Uint16Array =>
    new Uint16Array(W * H).fill(encodeMapCell({ metatileId: GRASS, collision: 0, elevation }))
  const paint = (cells: Uint16Array, indices: number[], metatileId: number): PaintedPermissions[] =>
    planPaintPermissions({
      width: W,
      height: H,
      cells,
      painted: indices.map((index) => ({ index, metatileId })),
      evidenceOf
    })

  it('a tree blocks, water is surfed at level 1, grass beside grass keeps its level', () => {
    expect(byId.get(TREE)!.walk).toBeLessThanOrEqual(0.05)
    expect(paint(field(), [7], TREE)).toEqual([{ index: 7, collision: 1, elevation: 3 }])
    expect(paint(field(), [7, 8], OCEAN)).toEqual([
      { index: 7, collision: 0, elevation: 1 },
      { index: 8, collision: 0, elevation: 1 }
    ])
    expect(paint(field(), [7], GRASS)).toEqual([{ index: 7, collision: 0, elevation: 3 }])
  })

  it('ground painted over water or a wall takes the level of the ground beside it', () => {
    // A plateau at level 4 with a 2×2 pond in it: filled with grass, the pond
    // is level 4 from its shore inwards, not the default 3.
    const cells = field(4)
    const pond = [7, 8, 13, 14]
    for (const i of pond)
      cells[i] = encodeMapCell({ metatileId: OCEAN, collision: 0, elevation: 1 })
    expect(paint(cells, pond, GRASS).map((p) => p.elevation)).toEqual([4, 4, 4, 4])
    expect(paint(cells, pond, GRASS).map((p) => p.collision)).toEqual([0, 0, 0, 0])

    // Trees cut down to grass: the wall's 0 is not a level, the neighbours' 4 is.
    const wood = field(4)
    wood[7] = encodeMapCell({ metatileId: TREE, collision: 1, elevation: 0 })
    expect(paint(wood, [7], GRASS)).toEqual([{ index: 7, collision: 0, elevation: 4 }])
  })

  it('a block with no evidence leaves the cell exactly as it was', () => {
    const cells = field()
    cells[7] = encodeMapCell({ metatileId: GRASS, collision: 1, elevation: 6 })
    // 0x3ff is never painted in retail.
    expect(byId.get(0x3ff)).toBeUndefined()
    expect(paint(cells, [7], 0x3ff)).toEqual([{ index: 7, collision: 1, elevation: 6 }])
  })

  /**
   * The rule against the game's own answers: every placement the evidence
   * decides, repainted as if it had been a wall (so its level must be found),
   * compared with what retail actually stores.
   */
  it('matches retail on the cells it decides', () => {
    let water = 0
    let waterRight = 0
    let ground = 0
    let groundRight = 0
    for (const grid of grids) {
      const { width, height, cells } = grid
      for (let index = 0; index < cells.length; index += 1) {
        const cell = decodeMapCell(cells[index])
        const tile = byId.get(cell.metatileId)
        if (!tile || cell.metatileId >= 512) continue
        // Decided blocks only; the rest keep the cell's collision by design.
        if (!(tile.walk >= 0.95 && cell.collision === 0)) continue
        const before = cells.slice()
        before[index] = encodeMapCell({ metatileId: cell.metatileId, collision: 1, elevation: 0 })
        const [got] = planPaintPermissions({
          width,
          height,
          cells: before,
          painted: [{ index, metatileId: cell.metatileId }],
          evidenceOf
        })
        const right = got.collision === cell.collision && got.elevation === cell.elevation
        if (tile.surf) {
          water += 1
          if (right) waterRight += 1
        } else {
          ground += 1
          if (right) groundRight += 1
        }
      }
    }
    console.log(
      `water ${waterRight}/${water} = ${((100 * waterRight) / water).toFixed(1)}%,`,
      `ground ${groundRight}/${ground} = ${((100 * groundRight) / ground).toFixed(1)}%`
    )
    // Measured 2026-10-17: water 42,308/43,146 = 98.1%, ground 29,860/31,434 = 95.0%.
    expect(waterRight / water).toBeGreaterThan(0.975)
    expect(groundRight / ground).toBeGreaterThan(0.945)
  })
})
