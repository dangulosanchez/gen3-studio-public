import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import {
  diffDraft,
  draftFromGraphics,
  tilePixels,
  TILE_PIXEL_COUNT,
  withAttributes,
  withColor,
  withEntry,
  withTilePixels
} from './tileset-draft'
import { validateTilesetDraft, blocks } from './tileset-validate'
import type { TilesetGraphics } from './tileset'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Editing a real tileset, end to end.
 *
 * The draft layer's whole claim is that what it writes is what it read. These
 * apply the change to a candidate image and read it back through the ordinary
 * decode path, which is the only thing that proves the encoder and the decoder
 * agree.
 */
describe.skipIf(!romPath)('editing a real tileset', () => {
  let rom: RomImage
  let graphics: TilesetGraphics

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    // Littleroot Town's primary tileset — the one the whole overworld uses.
    const littleroot = index.get({ group: 0, number: 9 })!
    const layout = layoutForMap(layouts, littleroot.header)!
    graphics = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE).primary!
  })

  /**
   * Applies a draft and re-reads the tileset out of the *result*.
   *
   * The re-read has to go through the applied image, not the source: reading
   * the new tileset header against the old bytes would return the original
   * data and quietly pass every assertion.
   */
  function roundTrip(
    draft: ReturnType<typeof draftFromGraphics>
  ): ReturnType<typeof draftFromGraphics> {
    const diff = diffDraft(rom, graphics, draft)
    expect(diff.writes.length).toBeGreaterThan(0)

    const builder = new ChangeSetBuilder(rom, 'Tileset edit test')
    for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
    const applied = applyChangeSet(rom, builder.build())

    const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
    const littleroot = index.get({ group: 0, number: 9 })!
    const layout = layoutForMap(layouts, littleroot.header)!
    const written = readTilesetPair(applied, layout, EMERALD_US_MAP_PROFILE).primary!
    return draftFromGraphics(applied, written)
  }

  it('changes one tile reference and leaves the other seven alone', () => {
    const before = draftFromGraphics(rom, graphics)
    const original = before.metatiles[5]

    const draft = withEntry(before, 5, 2, {
      tileId: 0x111,
      palette: 3,
      flipHorizontal: true,
      flipVertical: false,
      raw: 0
    })
    const after = roundTrip(draft)

    expect(after.metatiles[5][2]).toMatchObject({
      tileId: 0x111,
      palette: 3,
      flipHorizontal: true,
      flipVertical: false
    })
    for (const slot of [0, 1, 3, 4, 5, 6, 7]) {
      expect(after.metatiles[5][slot].raw, `slot ${slot}`).toBe(original[slot].raw)
    }
  })

  it('writes exactly two bytes for one entry', () => {
    const draft = withEntry(draftFromGraphics(rom, graphics), 5, 0, {
      tileId: 0x0aa,
      palette: 1,
      flipHorizontal: false,
      flipVertical: false,
      raw: 0
    })

    const diff = diffDraft(rom, graphics, draft)

    expect(diff.writes).toHaveLength(1)
    expect(diff.writes[0].bytes).toHaveLength(2)
  })

  it('changes a behavior without disturbing the layer type', () => {
    const before = draftFromGraphics(rom, graphics)
    const original = before.attributes[7]

    const draft = withAttributes(before, 7, { ...original, behavior: 0x02 })
    const after = roundTrip(draft)

    expect(after.attributes[7].behavior).toBe(0x02)
    expect(after.attributes[7].layerType).toBe(original.layerType)
  })

  it('changes a layer type without disturbing the behavior', () => {
    const before = draftFromGraphics(rom, graphics)
    const original = before.attributes[7]

    const draft = withAttributes(before, 7, { ...original, layerType: 1 })
    const after = roundTrip(draft)

    expect(after.attributes[7].layerType).toBe(1)
    expect(after.attributes[7].behavior).toBe(original.behavior)
  })

  it('changes one palette colour and no other', () => {
    const before = draftFromGraphics(rom, graphics)
    const draft = withColor(before, 2, 5, 0x7c00)
    const after = roundTrip(draft)

    expect(after.palettes[2 * 16 + 5]).toBe(0x7c00)
    for (let index = 0; index < before.palettes.length; index += 1) {
      if (index === 2 * 16 + 5) continue
      expect(after.palettes[index], `colour ${index}`).toBe(before.palettes[index])
    }
  })

  it('never mutates the ROM it was given', () => {
    // Hashed rather than compared element by element: a 16 MB image spread into
    // two JS arrays is slow enough to look like a hang.
    const digest = (): string => createHash('sha1').update(rom.exportBytes()).digest('hex')
    const before = digest()

    roundTrip(withColor(draftFromGraphics(rom, graphics), 1, 1, 0x1234))

    expect(digest()).toBe(before)
  })

  it('refuses a draft the hardware cannot represent', () => {
    // A tile id past ten bits cannot be encoded, so the validator must block it
    // rather than let the encoder silently truncate. Emerald's 1024 tiles fill
    // the ten-bit space exactly, so this is the rule that fires here; the
    // beyond-the-tileset rule only reaches a game with fewer tiles than ids.
    const draft = withEntry(draftFromGraphics(rom, graphics), 5, 0, {
      tileId: 0x7ff,
      palette: 0,
      flipHorizontal: false,
      flipVertical: false,
      raw: 0
    })

    const diagnostics = validateTilesetDraft(draft, EMERALD_US_MAP_PROFILE, {
      pairedTileCount: EMERALD_US_MAP_PROFILE.tileset.tilesTotal,
      sharedByMapCount: 1,
      animationCallback: 0
    })

    expect(diagnostics.some((d) => d.code === 'tile-id-out-of-range')).toBe(true)
    expect(blocks(diagnostics)).toBe(true)
  })

  it('warns rather than blocks when a primary block borrows a secondary tile', () => {
    // Legal — it just means the block draws differently on every map that loads
    // this primary with a different secondary.
    const draft = withEntry(draftFromGraphics(rom, graphics), 5, 0, {
      tileId: EMERALD_US_MAP_PROFILE.tileset.tilesInPrimary + 1,
      palette: 0,
      flipHorizontal: false,
      flipVertical: false,
      raw: 0
    })

    const diagnostics = validateTilesetDraft(draft, EMERALD_US_MAP_PROFILE, {
      pairedTileCount: EMERALD_US_MAP_PROFILE.tileset.tilesTotal,
      sharedByMapCount: 1,
      animationCallback: 0
    })

    expect(blocks(diagnostics)).toBe(false)
    expect(diagnostics.some((d) => d.code === 'cross-tileset-tile')).toBe(true)
  })
})

/**
 * Drawing on a tile.
 *
 * Only tilesets that store their graphics raw can be written in place — 8 of
 * the 73 in the game. For the rest `diffDraft` reports them as unwritable
 * rather than producing bytes that would land in the middle of a compressed
 * stream, which is the failure this suite exists to rule out.
 */
describe.skipIf(!romPath)('editing tile pixels', () => {
  let rom: RomImage
  let raw: TilesetGraphics
  let compressed: TilesetGraphics

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)

    for (const descriptor of index.maps) {
      const layout = layoutForMap(layouts, descriptor.header)
      if (!layout) continue
      const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
      for (const graphics of [pair.primary, pair.secondary]) {
        if (!graphics) continue
        if (graphics.tileset.isCompressed) compressed ??= graphics
        else raw ??= graphics
      }
    }
  })

  it('finds both a raw and a compressed tileset to work with', () => {
    expect(raw).toBeDefined()
    expect(compressed).toBeDefined()
    expect(raw.tileset.isCompressed).toBe(false)
    expect(compressed.tileset.isCompressed).toBe(true)
  })

  it('writes a tile into a raw tileset and reads the pixels back', () => {
    const before = draftFromGraphics(rom, raw)
    const pixels = Array.from({ length: TILE_PIXEL_COUNT }, (_, index) => index % 16)

    const draft = withTilePixels(before, 3, pixels)
    const diff = diffDraft(rom, raw, draft)
    expect(diff.unwritableTiles).toBe(0)
    expect(diff.changedTiles).toBe(1)

    const builder = new ChangeSetBuilder(rom, 'Tile pixels test')
    for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
    const applied = applyChangeSet(rom, builder.build())

    // Re-read through the ordinary path rather than trusting the draft.
    const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
    let written: TilesetGraphics | undefined
    for (const descriptor of index.maps) {
      const layout = layoutForMap(layouts, descriptor.header)
      if (!layout) continue
      const pair = readTilesetPair(applied, layout, EMERALD_US_MAP_PROFILE)
      for (const graphics of [pair.primary, pair.secondary]) {
        if (graphics?.tileset.address === raw.tileset.address) written = graphics
      }
    }

    expect(tilePixels(written!.tiles, 3)).toEqual(pixels)
  })

  it('writes exactly the thirty-two bytes of one tile', () => {
    const pixels = new Array<number>(TILE_PIXEL_COUNT).fill(7)
    const diff = diffDraft(rom, raw, withTilePixels(draftFromGraphics(rom, raw), 5, pixels))

    expect(diff.writes).toHaveLength(1)
    expect(diff.writes[0].bytes).toHaveLength(32)
  })

  it('leaves every other tile untouched', () => {
    const before = draftFromGraphics(rom, raw)
    const draft = withTilePixels(before, 9, new Array<number>(TILE_PIXEL_COUNT).fill(1))

    for (let tile = 0; tile * 32 < before.tiles.length; tile += 1) {
      if (tile === 9) continue
      expect(tilePixels(draft.tiles, tile), `tile ${tile}`).toEqual(tilePixels(before.tiles, tile))
    }
  })

  it('packs two pixels per byte, low nibble first', () => {
    // Getting this backwards produces a recognisable but scrambled image, so it
    // is worth pinning against the exact bytes rather than a round trip.
    const pixels = new Array<number>(TILE_PIXEL_COUNT).fill(0)
    pixels[0] = 0x3
    pixels[1] = 0xa

    const draft = withTilePixels(draftFromGraphics(rom, raw), 1, pixels)

    expect(draft.tiles[1 * 32]).toBe(0xa3)
  })

  it('re-encodes the whole stream for a compressed tileset', () => {
    // One tile cannot be replaced inside an LZ77 stream, so the whole blob is
    // re-encoded into a single write — never bytes aimed at the middle of it.
    const draft = withTilePixels(
      draftFromGraphics(rom, compressed),
      0,
      new Array<number>(TILE_PIXEL_COUNT).fill(2)
    )
    const diff = diffDraft(rom, compressed, draft)

    expect(diff.changedTiles).toBe(1)
    expect(diff.unwritableTiles).toBe(0)
    expect(diff.shortfall).toBe(0)
    expect(diff.writes).toHaveLength(1)
    expect(diff.writes[0].bytes.byteLength).toBeGreaterThan(1000)
  })

  it('round-trips a tile through a compressed tileset', () => {
    const pixels = Array.from({ length: TILE_PIXEL_COUNT }, (_, index) => (index * 5) % 16)
    const draft = withTilePixels(draftFromGraphics(rom, compressed), 12, pixels)
    const diff = diffDraft(rom, compressed, draft)

    const builder = new ChangeSetBuilder(rom, 'Compressed tile test')
    for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
    const applied = applyChangeSet(rom, builder.build())

    // Re-read through the ordinary decode path, which decompresses again.
    const index = readMapIndex(applied, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(applied, EMERALD_US_MAP_PROFILE)
    let written: TilesetGraphics | undefined
    for (const descriptor of index.maps) {
      const layout = layoutForMap(layouts, descriptor.header)
      if (!layout) continue
      const pair = readTilesetPair(applied, layout, EMERALD_US_MAP_PROFILE)
      for (const graphics of [pair.primary, pair.secondary]) {
        if (graphics?.tileset.address === compressed.tileset.address) written = graphics
      }
    }

    expect(tilePixels(written!.tiles, 12)).toEqual(pixels)
    // And every other tile survived the re-encode untouched.
    expect([...written!.tiles.subarray(0, 12 * 32)]).toEqual([
      ...compressed.tiles.subarray(0, 12 * 32)
    ])
  })

  it('refuses a pixel array that is not a whole tile', () => {
    expect(() => withTilePixels(draftFromGraphics(rom, raw), 0, [1, 2, 3])).toThrow()
  })

  it('refuses a tile the tileset does not hold', () => {
    const pixels = new Array<number>(TILE_PIXEL_COUNT).fill(0)
    expect(() => withTilePixels(draftFromGraphics(rom, raw), 99_999, pixels)).toThrow()
  })
})
