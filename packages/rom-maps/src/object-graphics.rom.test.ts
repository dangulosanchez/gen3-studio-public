import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { readMapEvents } from './events'
import {
  isRuntimeGraphicsId,
  readObjectGraphicsInventory,
  readObjectEventSprite,
  RUNTIME_GRAPHICS_ID_BASE,
  SPRITE_PALETTE_BYTES
} from './object-graphics'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Reading an overworld sprite.
 *
 * Two things here work unlike anything else in the map format, and both are the
 * reason this needs a ROM to test: the palette is found by *tag* rather than by
 * index, so the table has to be searched; and graphics ids at or above 240 are
 * placeholders the game resolves at runtime, so no static reader can draw them.
 */
describe.skipIf(!romPath)('reading overworld sprites', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads a sprite whose dimensions are whole tiles', () => {
    const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, 1)!

    expect(sprite).not.toBeNull()
    expect(sprite.width % 8).toBe(0)
    expect(sprite.height % 8).toBe(0)
  })

  it('reads a frame of exactly width x height / 2 bytes, as 4bpp requires', () => {
    const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, 1)!

    expect(sprite.tiles.length).toBe((sprite.width * sprite.height) / 2)
  })

  it('reads a full sixteen-colour palette', () => {
    const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, 1)!

    expect(sprite.palette.length).toBe(SPRITE_PALETTE_BYTES)
  })

  it('finds palettes by tag, which is not the graphics id', () => {
    // If tags were indices this search would be a lookup — and several sprites
    // share one palette, which an index could not express.
    const tags = new Map<number, number[]>()
    for (let graphicsId = 0; graphicsId < 40; graphicsId += 1) {
      const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId)
      if (!sprite) continue
      const list = tags.get(sprite.paletteTag) ?? []
      list.push(graphicsId)
      tags.set(sprite.paletteTag, list)
    }

    expect(tags.size).toBeGreaterThan(1)
    expect([...tags.values()].some((ids) => ids.length > 1)).toBe(true)
    expect([...tags.keys()].some((tag) => tag > 40)).toBe(true)
  })

  it('recognises runtime placeholders rather than drawing something wrong', () => {
    expect(isRuntimeGraphicsId(RUNTIME_GRAPHICS_ID_BASE)).toBe(true)
    expect(isRuntimeGraphicsId(RUNTIME_GRAPHICS_ID_BASE + 5)).toBe(true)
    expect(isRuntimeGraphicsId(RUNTIME_GRAPHICS_ID_BASE - 1)).toBe(false)
  })

  it('inventories the complete safely decodable vanilla atlas', () => {
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)

    // BerryTreeLateStages (62) deliberately shares 16x16 frame records while
    // declaring a 16x32 canvas. It is the one descriptor whose frame geometry
    // cannot be rendered as declared without inventing missing pixels.
    expect(inventory.entries).toHaveLength(238)
    expect(inventory.entries.some((entry) => entry.graphicsId === 62)).toBe(false)
    expect(inventory.palettes).toHaveLength(35)
    expect(new Set(inventory.palettes.flatMap((palette) => palette.graphicsIds)).size).toBe(239)
    expect(inventory.standardHumanAnimationTablePointer).not.toBeNull()

    const standard = inventory.entries.filter((entry) => entry.rig === 'standard-human-16x32')
    expect(standard).toHaveLength(102)
    expect(standard.every((entry) => entry.frames.length === 9)).toBe(true)
    expect(
      standard.every((entry) => entry.frames.every((frame) => frame.size === entry.frameSize))
    ).toBe(true)
  })

  it('answers null for a graphics id past the table', () => {
    // A property of the data, not a failure to read it.
    expect(readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, 9999)).toBeNull()
  })

  it('draws every non-placeholder sprite the real maps ask for', () => {
    // The check that matters: whatever the game's own object events reference,
    // this can decode — or the map canvas shows a gap.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const wanted = new Set<number>()

    for (const descriptor of index.maps) {
      for (const object of readMapEvents(rom, descriptor.header).objects) {
        if (!isRuntimeGraphicsId(object.graphicsId)) wanted.add(object.graphicsId)
      }
    }

    const missing = [...wanted].filter(
      (graphicsId) => readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId) === null
    )

    expect(wanted.size).toBeGreaterThan(50)
    expect(missing).toEqual([])
  })

  it('never mutates the ROM it reads from', () => {
    const before = rom.readBytes(0, 64)
    readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, 1)

    expect([...rom.readBytes(0, 64)]).toEqual([...before])
  })
})
