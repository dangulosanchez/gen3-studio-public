import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, invertChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import {
  EMERALD_US_MAP_PROFILE as profile,
  layoutForMap,
  makeAutotiler,
  planBuildingPlacement,
  readMapEvents,
  readMapGrid,
  readMapIndex,
  readMapLayoutTable,
  type BuildingTemplate,
  type MapGrid
} from '@gen3/rom-maps'
import type { MapTileSense } from '@gen3/contracts'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import type { RomDocumentSession } from './document-sessions'
import { previewRomBuildingPlace, readRomBuildingCatalogue, romBuildings } from './map-buildings'
import { readMapTileSense } from './map-tile-sense'
import type { TextEditContext } from './read-script'
import { collectScriptOperandOffsets } from './script-operands'

const romPath = process.env['GEN3_EMERALD_ROM']

/** Route 104, whose north half is forest. */
const ROUTE_104 = { group: 0, number: 19 }

function contextFor(image: RomImage): TextEditContext {
  const claimed = collectClaimedSpans(image, {
    mapProfile: profile,
    tableProfile: EMERALD_US_TABLE_PROFILE
  }).claims
  const pointerScan = RomPointerScan.of(image)
  return {
    claimed,
    scriptOperandOffsets: collectScriptOperandOffsets(image, { mapProfile: profile }).offsets,
    pointerScan,
    survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
  }
}

/** The spot whose footprint and margin hold the most trees, and no event. */
function forestSpot(
  grid: MapGrid,
  sense: MapTileSense,
  template: BuildingTemplate,
  taken: ReadonlySet<string>
): { x: number; y: number } {
  const tree = new Set(sense.primary!.tiles.filter((t) => t.tree).map((t) => t.id))
  let best = { x: 0, y: 0, n: -1 }
  for (let y = 1; y + template.height + 1 < grid.height; y += 1)
    for (let x = 1; x + template.width + 1 < grid.width; x += 1) {
      let n = 0
      let blocked = false
      for (let dy = -1; dy <= template.height; dy += 1)
        for (let dx = -1; dx <= template.width; dx += 1) {
          if (taken.has(`${x + dx},${y + dy}`)) blocked = true
          if (tree.has(grid.get(x + dx, y + dy)!.metatileId)) n += 1
        }
      if (!blocked && n > best.n) best = { x, y, n }
    }
  return best
}

describe.skipIf(!romPath)('placing a building on retail Emerald', () => {
  let rom: RomImage
  let all: BuildingTemplate[]

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    all = romBuildings(rom, profile)
  })

  it('finds the buildings from the doors, the commonest first', () => {
    // 195 warps stand on a door block on an outdoor map; 127 of them are a
    // building this can place (not a cave mouth in a cliff, not a door with a
    // second door beside it). Pinned so a change to the rigid-join rule shows.
    expect(all.reduce((n, t) => n + t.instances.length, 0)).toBe(127)
    expect(all.length).toBe(89)
    expect(all.slice(0, 3).map((t) => t.instances.length)).toEqual([9, 7, 5])
    // The Pokémon Center: sixteen blocks of the outdoor primary, so it is
    // offered on every map whatever secondary that map loads.
    const centre = all[1]
    expect(centre.secondary).toBe('*')
    expect([centre.width, centre.height, centre.door.x, centre.door.y]).toEqual([4, 4, 1, 3])
    expect(centre.cells.map((c) => c & 0x3ff).slice(0, 4)).toEqual([0x48, 0x49, 0x4a, 0x4b])

    // Route 104 loads the outdoor primary, so every primary-only building fits.
    const offered = readRomBuildingCatalogue(rom, profile, ROUTE_104.group, ROUTE_104.number)
    expect(offered.documentTotal).toBe(127)
    expect(offered.buildings.some((b) => b.key === centre.key)).toBe(true)
    expect(offered.buildings.every((b) => b.doorAnimates === null)).toBe(true)
  })

  it('clears the forest, stamps the building, wires both warps — and one undo takes it all back', () => {
    const template = all[1]
    const descriptor = readMapIndex(rom, profile).get(ROUTE_104)!
    const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)!
    const grid = readMapGrid(rom, layout).grid!
    const sense = readMapTileSense(rom, profile, ROUTE_104.group, ROUTE_104.number)
    const events = readMapEvents(rom, descriptor.header)
    const taken = new Set(
      [...events.objects, ...events.warps, ...events.coordEvents, ...events.bgEvents].map(
        (e) => `${e.x},${e.y}`
      )
    )
    const spot = forestSpot(grid, sense, template, taken)

    const session = { image: rom } as unknown as RomDocumentSession
    const placed = previewRomBuildingPlace(
      session,
      profile,
      {
        sessionId: '00000000-0000-4000-8000-000000000000',
        ...ROUTE_104,
        building: template.key,
        ...spot,
        makeInterior: true
      },
      contextFor
    )
    const after = applyChangeSet(rom, placed.changeSet)
    const index = readMapIndex(after, profile)

    // The cells: only the footprint, its margin and the path changed.
    const plan = planBuildingPlacement({
      width: grid.width,
      height: grid.height,
      cells: grid.cells,
      template,
      ...spot,
      occupied: [],
      sense
    })
    if ('refusal' in plan) throw new Error(plan.refusal)
    // And the trees the margin's edge cut, mended whole.
    const allowed = new Set([
      ...plan.plan.footprint,
      ...plan.plan.margin,
      ...plan.plan.route,
      ...plan.plan.trees
    ])
    const newGrid = readMapGrid(after, layout).grid!
    const tree = new Set(sense.primary!.tiles.filter((t) => t.tree).map((t) => t.id))
    for (let i = 0; i < grid.cells.length; i += 1) {
      if (newGrid.cells[i] === grid.cells[i]) continue
      // A path kit may widen its stroke and re-edge the path it joins.
      if (plan.plan.joined !== 'path') expect(allowed.has(i)).toBe(true)
    }
    for (const i of plan.plan.margin)
      expect(tree.has(newGrid.cells[i] & 0x3ff) && (newGrid.cells[i] & 0x0c00) !== 0).toBe(false)
    plan.plan.footprint.forEach((i) => {
      const x = (i % grid.width) - spot.x
      const y = Math.floor(i / grid.width) - spot.y
      expect(newGrid.cells[i] & 0x3ff).toBe(template.cells[y * template.width + x] & 0x3ff)
    })
    // The square in front of the door walks. The door itself is the source's
    // cell exactly: retail draws every building door blocked at level 0 and
    // lets the warp, not the step, take the player in.
    const front = newGrid.get(plan.plan.front.x, plan.plan.front.y)!
    expect(front.collision).toBe(0)
    const doorAt = plan.plan.door.y * grid.width + plan.plan.door.x
    expect(newGrid.cells[doorAt]).toBe(
      template.cells[template.door.y * template.width + template.door.x]
    )

    // The warps: the door leads into the new interior, and its way out back.
    const doorWarp = readMapEvents(after, index.get(ROUTE_104)!.header).warps.at(-1)!
    expect([doorWarp.x, doorWarp.y]).toEqual([plan.plan.door.x, plan.plan.door.y])
    expect(placed.preview.interior.created).toBe(true)
    expect(doorWarp.destination).toEqual({
      group: placed.preview.interior.group,
      number: placed.preview.interior.number
    })
    const interior = index.get(placed.preview.interior)!
    expect(interior).toBeTruthy()
    const back = readMapEvents(after, interior.header).warps
    expect(back).toHaveLength(1)
    expect(back[0].destination).toEqual(ROUTE_104)
    expect(back[0].destinationWarpId).toBe(events.warps.length)
    // It reuses the donor's region-map section rather than minting one.
    const donor = index.get(template.interior)!
    expect(interior.header.regionMapSectionId).toBe(donor.header.regionMapSectionId)

    // One undo.
    const undone = applyChangeSet(after, invertChangeSet(placed.changeSet, 'undo'))
    expect(Buffer.compare(undone.readBytes(0, undone.size), rom.readBytes(0, rom.size))).toBe(0)
  })

  /**
   * Route 104's forest at (2, 1): the margin's columns fall between trees, so
   * its edge cuts a tree on each side down five rows. Before, those halves
   * stood beside the cleared margin.
   */
  it('clears a tree the margin cuts whole, and nothing else beyond the margin', () => {
    const template = all[1]
    const descriptor = readMapIndex(rom, profile).get(ROUTE_104)!
    const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)!
    const grid = readMapGrid(rom, layout).grid!
    const sense = readMapTileSense(rom, profile, ROUTE_104.group, ROUTE_104.number)
    const outcome = planBuildingPlacement({
      width: grid.width,
      height: grid.height,
      cells: grid.cells,
      template,
      x: 2,
      y: 1,
      occupied: [],
      sense
    })
    if ('refusal' in outcome) throw new Error(outcome.refusal)
    const { plan } = outcome
    const cells = grid.cells.slice()
    for (const e of plan.edits)
      cells[e.index] = e.metatileId | (e.collision << 10) | (e.elevation << 12)
    const tiler = makeAutotiler(sense.primary!)
    // The mended squares are all squares that held a tree.
    expect(plan.trees.length).toBeGreaterThan(0)
    for (const i of plan.trees)
      expect(tiler.twoWide(tiler.materialOf(grid.cells[i] & 0x3ff))).toBe(true)
    const allowed = new Set([...plan.footprint, ...plan.margin, ...plan.route, ...plan.trees])
    for (const e of plan.edits) expect(allowed.has(e.index), `square ${e.index}`).toBe(true)
    // No half a tree anywhere round it.
    for (let y = 0; y < 12; y += 1)
      for (let x = 0; x < 14; x += 1) {
        const id = cells[y * grid.width + x] & 0x3ff
        const half = tiler.half(id)
        if (half === null) continue
        const other = cells[y * grid.width + (half === 0 ? x + 1 : x - 1)] & 0x3ff
        expect(tiler.half(other), `${id} at ${x}, ${y}`).toBe(1 - half)
      }
  })

  it('joins the door to a sand path with the path kit’s pieces', () => {
    const template = all[1]
    const descriptor = readMapIndex(rom, profile).get(ROUTE_104)!
    const grid = readMapGrid(
      rom,
      layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)!
    ).grid!
    const sense = readMapTileSense(rom, profile, ROUTE_104.group, ROUTE_104.number)
    // Measured: on Route 104 a building at (13, 2) is four squares of forest
    // from the sand path below it.
    const outcome = planBuildingPlacement({
      width: grid.width,
      height: grid.height,
      cells: grid.cells,
      template,
      x: 13,
      y: 2,
      occupied: [],
      sense
    })
    if ('refusal' in outcome) throw new Error(outcome.refusal)
    const { plan } = outcome
    expect(plan.joined).toBe('path')
    expect(plan.route).toHaveLength(4)
    const tiles = new Map(sense.primary!.tiles.map((t) => [t.id, t]))
    const edited = new Map(plan.edits.map((e) => [e.index, e]))
    for (const i of plan.route) {
      const edit = edited.get(i)
      const cell = edit ?? {
        metatileId: grid.cells[i] & 0x3ff,
        collision: (grid.cells[i] >> 10) & 3
      }
      expect(cell.collision).toBe(0)
      expect(tiles.get(cell.metatileId)?.tree).toBe('')
    }
    // Nothing the path laid landed inside the building.
    for (const i of plan.footprint) {
      const x = (i % grid.width) - 13
      const y = Math.floor(i / grid.width) - 2
      const raw = template.cells[y * template.width + x]
      expect(edited.get(i)?.metatileId ?? grid.cells[i] & 0x3ff).toBe(raw & 0x3ff)
    }
  })

  it('without "Make interior", the door leads into the original', () => {
    const template = all[1]
    const session = { image: rom } as unknown as RomDocumentSession
    const placed = previewRomBuildingPlace(
      session,
      profile,
      {
        sessionId: '00000000-0000-4000-8000-000000000000',
        ...ROUTE_104,
        building: template.key,
        x: 2,
        y: 2,
        makeInterior: false
      },
      contextFor
    )
    const after = applyChangeSet(rom, placed.changeSet)
    expect(readMapIndex(after, profile).maps.length).toBe(readMapIndex(rom, profile).maps.length)
    const warp = readMapEvents(after, readMapIndex(after, profile).get(ROUTE_104)!.header).warps.at(
      -1
    )!
    expect(warp.destination).toEqual({
      group: template.interior.group,
      number: template.interior.number
    })
  })

  it('refuses a building off the map, over an event, or drawn with other tilesets', () => {
    const template = all[1]
    const session = { image: rom } as unknown as RomDocumentSession
    const request = {
      sessionId: '00000000-0000-4000-8000-000000000000',
      ...ROUTE_104,
      building: template.key,
      makeInterior: true
    }
    expect(() =>
      previewRomBuildingPlace(session, profile, { ...request, x: -2, y: 3 }, contextFor)
    ).toThrow(/off this/)
    const descriptor = readMapIndex(rom, profile).get(ROUTE_104)!
    const warp = readMapEvents(rom, descriptor.header).warps[0]
    expect(() =>
      previewRomBuildingPlace(
        session,
        profile,
        { ...request, x: warp.x - template.door.x, y: warp.y - template.door.y },
        contextFor
      )
    ).toThrow(/would cover (warp|person)/)
    // A house drawn in another town's secondary is not offered here, and
    // asking for it anyway is refused rather than painted as other pictures.
    const elsewhere = all.find((t) => t.secondary !== '*')!
    expect(() =>
      previewRomBuildingPlace(
        session,
        profile,
        { ...request, building: elsewhere.key, x: 2, y: 2 },
        contextFor
      )
    ).toThrow(/other tilesets/)
  })
})
