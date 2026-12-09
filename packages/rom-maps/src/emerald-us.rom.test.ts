import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { inspectGbaHeader, inspectGbaHeaderIntegrity } from '@gen3/rom-profiles'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { encodeMapHeader } from './map-header'
import { mapKeyToString, readMapIndex } from './map-index'
import { ConnectionDirection, readMapConnections } from './connections'
import { encountersForMap, readWildEncounters } from './encounters'
import { isDynamicWarp, readMapEvents } from './events'
import { isConditionalScriptType, MapScriptType, readMapScripts } from './map-scripts'
import { isRuntimeGraphicsId, readObjectEventSprite } from './object-graphics'
import { readMapBorder, readMapGrid } from './map-grid'
import { readTilesetPair, renderMapRgba } from './map-image'
import { layoutForMap, mapGridByteLength, readMapLayoutTable } from './map-layout'
import { totalMapCount } from './map-profile'
import { probeMapRoots } from './map-roots'
import { readRegionMapSections, sectionNameForMap } from './region-map'

/**
 * Verification against a real cartridge image.
 *
 * The ROM is copyrighted and must stay untracked, so this suite is opt-in:
 * point GEN3_EMERALD_ROM at a local clean image to run it. Without the variable
 * the suite skips, and the synthetic tests still cover the traversal logic.
 *
 * This is the fixture that promotes the claims in
 * docs/research/emerald-us-map-roots.md from `corroborated` to `verified`.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const identity = EMERALD_US_MAP_PROFILE.identity

describe.skipIf(!romPath)('Emerald US map profile against a local ROM', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('is the exact image the identity describes', () => {
    const sha1 = createHash('sha1').update(rom.exportBytes()).digest('hex')

    expect(rom.size).toBe(identity.expectedRomSize)
    expect(sha1).toBe(identity.sha1)
  })

  it('carries a sound Emerald US cartridge header', () => {
    const header = inspectGbaHeader(rom)
    const integrity = inspectGbaHeaderIntegrity(rom)

    expect(header.gameCode).toBe(identity.gameCode)
    expect(header.revision).toBe(identity.revision)
    expect(integrity.checksum.valid).toBe(true)
    expect(integrity.fixedValue.valid).toBe(true)
  })

  it('resolves every map group and map header from the recorded root addresses', () => {
    const probe = probeMapRoots(rom, EMERALD_US_MAP_PROFILE)

    expect(probe.issues).toEqual([])
    expect(probe.ok).toBe(true)
    expect(probe.groupsResolved).toBe(EMERALD_US_MAP_PROFILE.mapGroups.length)
    expect(probe.mapHeadersResolved).toBe(totalMapCount(EMERALD_US_MAP_PROFILE))
  })

  it('decodes Littleroot Town at the map key the decomp predicts', () => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })

    expect(descriptor?.headerAddress).toBe(0x084825b4)
    expect(descriptor?.header).toMatchObject({
      layout: 0x083ea284,
      layoutId: 10,
      music: 405,
      regionMapSectionId: 0,
      allowCycling: true,
      allowEscaping: false,
      allowRunning: true,
      showMapName: true
    })
  })

  it('resolves Littleroot to a 20x20 layout through the one-based index', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const descriptor = index.get({ group: 0, number: 9 })
    const layout = layoutForMap(table, descriptor!.header)

    expect(layout).toMatchObject({ width: 20, height: 20 })
    expect(mapGridByteLength(layout!)).toBe(800)
  })

  it('round-trips all 518 real map headers byte for byte', () => {
    // The strongest available check that the codec understands every field,
    // including the filler and unused flag bits it does not interpret.
    for (const descriptor of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
      expect([...encodeMapHeader(descriptor.header)], mapKeyToString(descriptor.key)).toEqual([
        ...descriptor.header.raw
      ])
    }
  })

  it('resolves every map to a layout, with dimensions inside plausible bounds', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)

    for (const descriptor of index.maps) {
      const where = mapKeyToString(descriptor.key)
      const layout = layoutForMap(table, descriptor.header)

      expect(layout, where).not.toBeNull()
      expect(layout!.width, where).toBeGreaterThan(0)
      expect(layout!.height, where).toBeGreaterThan(0)
      expect(layout!.width * layout!.height, where).toBeLessThanOrEqual(0x4000)
    }
  })

  it('reads the names the game actually shows the player', () => {
    const table = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    expect(table.issues).toEqual([])
    expect(table.sections).toHaveLength(213)
    expect(sectionNameForMap(table, index.get({ group: 0, number: 9 })!.header)).toBe(
      'LITTLEROOT TOWN'
    )
    expect(sectionNameForMap(table, index.get({ group: 0, number: 16 })!.header)).toBe('ROUTE 101')
  })

  it('decodes names containing accents and placeholders without corrupting them', () => {
    const { sections } = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)

    expect(sections[135]?.name).toBe('POKéMON MANSION')
    expect(sections[131]?.name).toBe('DIGLETT’S CAVE')
    // A runtime placeholder, which must survive as an escape rather than text.
    expect(sections[66]?.nameSource).toMatch(/^\{FD\}/u)
  })

  it('shares section names across many maps, so a name cannot be map identity', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const used = new Set(index.maps.map((map) => map.header.regionMapSectionId))

    expect(used.size).toBe(99)
    expect(index.maps.filter((map) => map.header.regionMapSectionId === 58)).toHaveLength(47)
  })

  it("reads Littleroot's grid, matching bytes observed in the ROM", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const layout = layoutForMap(table, index.get({ group: 0, number: 9 })!.header)!
    const { grid, issues } = readMapGrid(rom, layout)

    expect(issues).toEqual([])
    expect([grid!.width, grid!.height]).toEqual([20, 20])
    expect(grid!.cellCount).toBe(400)

    // The top row is a repeating two-metatile tree line, impassable.
    expect([...grid!.cells.slice(0, 4)]).toEqual([0x05d4, 0x05d5, 0x05d4, 0x05d5])
    expect(grid!.get(0, 0)).toEqual({ metatileId: 468, collision: 1, elevation: 0 })
    expect(grid!.get(9, 0)).toEqual({ metatileId: 469, collision: 1, elevation: 3 })
  })

  it("reads Littleroot's 2x2 border", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const layout = layoutForMap(table, index.get({ group: 0, number: 9 })!.header)!
    const { grid, issues } = readMapBorder(rom, layout, EMERALD_US_MAP_PROFILE)

    expect(issues).toEqual([])
    expect([grid!.width, grid!.height]).toEqual([2, 2])
    // The border sits immediately before the grid, eight bytes earlier.
    expect(layout.map - layout.border).toBe(8)
  })

  it('reads every distinct layout grid without a single diagnostic', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const seen = new Set<number>()
    let read = 0
    let cells = 0

    for (const descriptor of index.maps) {
      const layout = layoutForMap(table, descriptor.header)!
      if (seen.has(layout.map)) continue
      seen.add(layout.map)

      const { grid, issues } = readMapGrid(rom, layout)
      expect(issues, mapKeyToString(descriptor.key)).toEqual([])
      expect(grid!.cellCount).toBe(layout.width * layout.height)
      read += 1
      cells += grid!.cellCount
    }

    expect(read).toBe(406)
    // Every cell of the vanilla overworld, decoded without one diagnostic.
    expect(cells).toBe(304_282)
  })

  it('round-trips a real grid back to the exact ROM bytes', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const layout = layoutForMap(table, index.get({ group: 0, number: 9 })!.header)!
    const { grid } = readMapGrid(rom, layout)
    const source = rom.readBytes(layout.map - 0x0800_0000, mapGridByteLength(layout))

    expect([...grid!.toBytes()]).toEqual([...source])
  })

  it("renders Littleroot from the ROM's own tilesets", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const layout = layoutForMap(table, index.get({ group: 0, number: 9 })!.header)!
    const grid = readMapGrid(rom, layout).grid!
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)

    expect(pair.primary?.issues).toEqual([])
    expect(pair.secondary?.issues).toEqual([])
    // 512 tiles of 32 bytes: the primary tileset is full.
    expect(pair.primary?.tiles.byteLength).toBe(512 * 32)
    expect(pair.primary?.metatileCount).toBe(512)

    const image = renderMapRgba(rom, grid, pair, EMERALD_US_MAP_PROFILE)

    expect(image.missingMetatiles).toEqual([])
    expect([image.width, image.height]).toEqual([320, 320])

    // A black image passes any "is it opaque" check, so assert real colour.
    const colors = new Set<number>()
    for (let index = 0; index < image.rgba.length; index += 4) {
      expect(image.rgba[index + 3]).toBe(255)
      colors.add((image.rgba[index] << 16) | (image.rgba[index + 1] << 8) | image.rgba[index + 2])
    }
    expect(colors.size).toBeGreaterThan(20)
  })

  it('renders every map without a missing metatile', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const seen = new Set<number>()

    for (const descriptor of index.maps) {
      const layout = layoutForMap(table, descriptor.header)!
      if (seen.has(layout.map)) continue
      seen.add(layout.map)

      const grid = readMapGrid(rom, layout).grid!
      const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
      const where = mapKeyToString(descriptor.key)

      // Every metatile the grid names must exist in one of the two tilesets.
      const split = EMERALD_US_MAP_PROFILE.tileset.metatilesInPrimary
      for (const id of new Set(grid.cells)) {
        const metatileId = id & 0x03ff
        const graphics = metatileId < split ? pair.primary : pair.secondary
        const local = metatileId < split ? metatileId : metatileId - split
        expect(graphics, `${where} metatile ${metatileId}`).not.toBeNull()
        expect(local, `${where} metatile ${metatileId}`).toBeLessThan(graphics!.metatileCount)
      }
    }

    expect(seen.size).toBe(406)
  })

  it('reads connections and their reciprocals', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const littleroot = readMapConnections(rom, index.get({ group: 0, number: 9 })!.header)
    const route101 = readMapConnections(rom, index.get({ group: 0, number: 16 })!.header)

    expect(littleroot.issues).toEqual([])
    expect(littleroot.connections).toEqual([
      expect.objectContaining({
        direction: ConnectionDirection.North,
        offset: 0,
        destination: { group: 0, number: 16 }
      })
    ])

    // Route 101 connects back south to Littleroot, which is what fixes the
    // meaning of the direction constants.
    expect(
      route101.connections.find((entry) => entry.direction === ConnectionDirection.South)
        ?.destination
    ).toEqual({ group: 0, number: 9 })
  })

  it('reads signed connection offsets', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const petalburg = readMapConnections(rom, index.get({ group: 0, number: 0 })!.header)
    const west = petalburg.connections.find((entry) => entry.direction === ConnectionDirection.West)

    expect(west?.offset).toBe(-50)
    expect(west?.destination).toEqual({ group: 0, number: 19 })
  })

  it('reads every map connection in the game without a diagnostic', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let total = 0
    let connected = 0

    for (const descriptor of index.maps) {
      const result = readMapConnections(rom, descriptor.header)
      expect(result.valid, mapKeyToString(descriptor.key)).toBe(true)
      expect(result.issues, mapKeyToString(descriptor.key)).toEqual([])
      if (result.connections.length > 0) connected += 1
      total += result.connections.length

      for (const connection of result.connections) {
        // A connection must name a map that exists.
        expect(index.get(connection.destination), mapKeyToString(descriptor.key)).toBeDefined()
      }
    }

    expect(connected).toBeGreaterThan(60)
    expect(total).toBeGreaterThan(120)
  })

  it("reads Littleroot's events with the counts the ROM declares", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const events = readMapEvents(rom, index.get({ group: 0, number: 9 })!.header)

    expect(events.issues).toEqual([])
    expect(events.objects).toHaveLength(8)
    expect(events.warps).toHaveLength(3)
    expect(events.coordEvents).toHaveLength(9)
    expect(events.bgEvents).toHaveLength(4)

    // Local ids start at 1 and are what scripts address.
    expect(events.objects[0]).toMatchObject({ localId: 1, x: 16, y: 10, elevation: 3 })
    // The first warp leads into a house, which lives in the indoor group.
    expect(events.warps[0]).toMatchObject({
      x: 14,
      y: 8,
      destinationWarpId: 1,
      destination: { group: 1, number: 2 }
    })
  })

  it('reads every event in the game and keeps them inside their maps', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    let objects = 0
    let dynamicWarps = 0
    let placeholderLayouts = 0
    let warps = 0
    let coord = 0
    let background = 0

    for (const descriptor of index.maps) {
      const where = mapKeyToString(descriptor.key)
      const events = readMapEvents(rom, descriptor.header)
      expect(events.issues, where).toEqual([])

      const layout = layoutForMap(table, descriptor.header)!

      // A 1x1 layout is a placeholder for a map whose real layout is
      // substituted at runtime, so its objects are placed for that layout
      // rather than for this one.
      if (layout.width === 1 && layout.height === 1) {
        placeholderLayouts += 1
      } else {
        for (const object of events.objects) {
          expect(object.x, `${where} object ${object.localId}`).toBeGreaterThanOrEqual(0)
          expect(object.x, `${where} object ${object.localId}`).toBeLessThan(layout.width)
          expect(object.y, `${where} object ${object.localId}`).toBeLessThan(layout.height)
        }
      }
      for (const warp of events.warps) {
        if (isDynamicWarp(warp)) {
          dynamicWarps += 1
          continue
        }
        expect(index.get(warp.destination), `${where} warp`).toBeDefined()
      }

      objects += events.objects.length
      warps += events.warps.length
      coord += events.coordEvents.length
      background += events.bgEvents.length
    }

    expect([objects, warps, coord, background]).toEqual([2941, 1313, 375, 720])
    // Escape-rope style warps, resolved at runtime rather than pointing at a map.
    expect(dynamicWarps).toBe(45)
    // The secret base maps, whose layout is chosen at runtime.
    expect(placeholderLayouts).toBe(7)
  })

  it('decodes background events as a discriminated union, not a raw word', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const kinds = new Map<string, number>()

    for (const descriptor of index.maps) {
      for (const event of readMapEvents(rom, descriptor.header).bgEvents) {
        kinds.set(event.type, (kinds.get(event.type) ?? 0) + 1)
      }
    }

    // Surveyed from the ROM: scripts, hidden items, and secret bases, with
    // nothing left uninterpreted.
    expect(kinds.get('script')).toBe(533)
    expect(kinds.get('hidden-item')).toBe(112)
    expect(kinds.get('secret-base')).toBe(75)
    expect(kinds.get('unknown')).toBeUndefined()
  })

  it('resolves an overworld sprite for every graphics id except the runtime ones', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const resolved = new Set<number>()
    const unresolved = new Set<number>()

    for (const descriptor of index.maps) {
      for (const object of readMapEvents(rom, descriptor.header).objects) {
        const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, object.graphicsId)
        if (sprite) resolved.add(object.graphicsId)
        else unresolved.add(object.graphicsId)
      }
    }

    expect(resolved.size).toBe(150)
    // The only ids that do not resolve are the variable-driven placeholders,
    // whose sprite the game chooses from story state.
    expect([...unresolved].every(isRuntimeGraphicsId)).toBe(true)
    expect(unresolved.size).toBe(16)
  })

  it("decodes Littleroot's first NPC sprite at its declared size", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const object = readMapEvents(rom, index.get({ group: 0, number: 9 })!.header).objects[0]
    const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, object.graphicsId)!

    expect([sprite.width, sprite.height]).toEqual([16, 32])
    // Four bits per pixel, so half a byte each.
    expect(sprite.tiles.byteLength).toBe((16 * 32) / 2)
    expect(sprite.palette.byteLength).toBe(32)
    // A real sprite uses more than one colour.
    expect(new Set(sprite.tiles).size).toBeGreaterThan(4)
  })

  it('reads the wild encounter table by walking to its sentinel', () => {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)

    expect(table.issues).toEqual([])
    // 125 entries in the ROM, the last of which is the 0xFF terminator.
    expect(table.sets).toHaveLength(124)
  })

  it("reads Route 101's land encounters, slot for slot", () => {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const route101 = encountersForMap(table, { group: 0, number: 16 })!

    expect(route101.land?.encounterRate).toBe(20)
    expect(route101.land?.slots).toHaveLength(12)
    expect(route101.land?.slots[0]).toMatchObject({ minLevel: 2, maxLevel: 2, weight: 20 })
    // Route 101 has exactly three species across its twelve slots.
    expect(new Set(route101.land?.slots.map((slot) => slot.species)).size).toBe(3)
    // A route with no water has no water area at all, rather than an empty one.
    expect(route101.water).toBeNull()
    expect(route101.fishing).toBeNull()
  })

  it('groups fishing slots by rod and keeps every area summing to 100', () => {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const withFishing = table.sets.find((set) => set.fishing)!

    expect(withFishing.fishing?.slots).toHaveLength(10)
    expect(withFishing.fishing?.slots[0].group).toBe('Old Rod')
    expect(withFishing.fishing?.slots[9].group).toBe('Super Rod')

    for (const area of [withFishing.land, withFishing.water, withFishing.rockSmash]) {
      if (!area) continue
      expect(area.slots.reduce((total, slot) => total + slot.weight, 0)).toBe(100)
    }
  })

  it('reads every area of every set without a diagnostic', () => {
    const table = readWildEncounters(rom, EMERALD_US_MAP_PROFILE)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let areas = 0

    for (const set of table.sets) {
      // Every encounter set names a map that exists.
      expect(index.get(set.map), `${set.map.group}.${set.map.number}`).toBeDefined()
      for (const area of [set.land, set.water, set.rockSmash, set.fishing]) {
        if (!area) continue
        areas += 1
        for (const slot of area.slots) {
          expect(slot.minLevel).toBeGreaterThan(0)
          expect(slot.maxLevel).toBeGreaterThanOrEqual(slot.minLevel)
          expect(slot.species).toBeGreaterThan(0)
        }
      }
    }

    expect(areas).toBeGreaterThan(150)
  })

  it("reads Littleroot's map scripts, including its conditional table", () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const table = readMapScripts(rom, index.get({ group: 0, number: 9 })!.header)

    expect(table.issues).toEqual([])
    expect(table.entries.map((entry) => entry.type)).toEqual([
      MapScriptType.OnTransition,
      MapScriptType.OnFrameTable,
      MapScriptType.OnWarpIntoMapTable
    ])

    // The unconditional entry points straight at a script.
    expect(table.entries[0].script).toBe(0x081e7ddb)
    expect(table.entries[0].conditions).toEqual([])

    // The frame table runs a script when a variable holds a value.
    expect(table.entries[1].script).toBeNull()
    expect(table.entries[1].conditions).toEqual([
      { variable: 0x4092, value: 1, script: 0x081e7edb },
      { variable: 0x4092, value: 2, script: 0x081e7ef9 },
      { variable: 0x40d3, value: 1, script: 0x081e7fb1 }
    ])
  })

  it('reads every map script table in the game without a diagnostic', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const seen = new Map<number, number>()
    let conditions = 0

    for (const descriptor of index.maps) {
      const table = readMapScripts(rom, descriptor.header)
      expect(table.issues, mapKeyToString(descriptor.key)).toEqual([])

      for (const entry of table.entries) {
        seen.set(entry.type, (seen.get(entry.type) ?? 0) + 1)
        conditions += entry.conditions.length

        // A type is either unconditional or a table, never both.
        expect(entry.script === null).toBe(isConditionalScriptType(entry.type))
      }
    }

    // Every map has a script table, and all seven types occur.
    expect([...seen.keys()].sort((left, right) => left - right)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(conditions).toBeGreaterThan(200)
  })

  it('finds far fewer distinct layouts than maps, because layouts are shared', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const distinct = new Set(index.maps.map((descriptor) => descriptor.header.layout))

    // 518 maps, 406 layouts. Editing one layout changes every map using it.
    expect(index.size).toBe(518)
    expect(distinct.size).toBe(406)
  })

  it('shares layouts among far fewer maps than the distinct count suggests', () => {
    // Pinned because this distribution drives roadmap decisions and has already
    // been misread once: "406 layouts" was quoted as "406 maps share a layout",
    // which inverts it. 518 - 406 = 112 looks like a plausible unique count and
    // is not one, which is what made the mistake survive.
    //
    // What is actually true: most maps own their layout outright. Sharing is
    // concentrated in a few dozen repeated interiors.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const perLayout = new Map<number, number>()
    for (const descriptor of index.maps) {
      perLayout.set(descriptor.header.layout, (perLayout.get(descriptor.header.layout) ?? 0) + 1)
    }
    const counts = [...perLayout.values()]

    expect(counts.filter((used) => used === 1).length).toBe(375)
    expect(counts.filter((used) => used > 1).length).toBe(31)
    expect(counts.filter((used) => used > 1).reduce((total, used) => total + used, 0)).toBe(143)
    expect(Math.max(...counts)).toBe(17)
  })
})
