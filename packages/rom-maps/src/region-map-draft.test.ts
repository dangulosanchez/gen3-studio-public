import { compressGbaLz77 } from '@gen3/gba-graphics/lz77'
import type { ImportedRegionGraphics } from '@gen3/gba-graphics/region-import'
import { RomImage } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { EMERALD_US_MAP_PROFILE as PROFILE } from './emerald-us'
import {
  blocksRegionWrite,
  diffRegionMapDraft,
  draftFromRegionMap,
  RegionMapDraftError,
  validateRegionMapDraft,
  withDonorGraphics,
  withImportedGraphics,
  shiftTilemap,
  withRegionColor,
  withShiftedTilemap,
  withTilemapCell
} from './region-map-draft'
import { readRegionMap, type RegionMapGraphics } from './region-map-graphics'
import { buildSyntheticEmeraldRom, syntheticRegionColor } from './synthetic-rom.fixture'

function load(bytes?: Uint8Array): {
  rom: RomImage
  bytes: Uint8Array
  graphics: NonNullable<ReturnType<typeof readRegionMap>['graphics']>
} {
  const built = buildSyntheticEmeraldRom()
  const image = bytes ? RomImage.from(bytes) : built.rom
  const graphics = readRegionMap(image, PROFILE).graphics
  if (!graphics) throw new Error('the fixture should always read')
  return { rom: image, bytes: bytes ?? built.bytes, graphics }
}

/** An import result standing in for the pipeline's output. */
function imported(overrides: Partial<ImportedRegionGraphics> = {}): ImportedRegionGraphics {
  const tiles = new Uint8Array(2 * 64)
  tiles.fill(1, 0, 64)
  tiles.fill(2, 64, 128)

  return {
    tiles,
    tileCount: 2,
    palette: Uint16Array.of(0, 0x1f, 0x3e0),
    tilemap: Uint8Array.of(0, 1, 1, 0),
    tilemapWidth: 2,
    tilemapHeight: 2,
    merges: [],
    problems: [],
    report: {
      quantize: { colorsBefore: 3, colorsAfter: 3, worstShift: 0, transparentPixels: 0 },
      slice: { tilesWide: 2, tilesTall: 2, tiles: 4 },
      palette: { used: 3, capacity: 32, merged: 0, pixelsShifted: 0 },
      dedup: { unique: 2, ratio: 0.5 }
    },
    ...overrides
  }
}

/**
 * An all-literal LZ77 stream: valid, and deliberately inefficient.
 *
 * The synthetic fixture encodes its streams as tightly as this project's own
 * compressor does, which leaves a span with *zero* headroom — realistic for a
 * worst case, useless for testing the path where an edit fits. Vanilla Emerald
 * has real slack (its tilemap re-encodes 76 bytes under its span), so a test
 * that wants the fitting path has to arrange for some.
 */
function literalLz77(data: Uint8Array): Uint8Array {
  const out: number[] = [
    0x10,
    data.length & 0xff,
    (data.length >> 8) & 0xff,
    (data.length >> 16) & 0xff
  ]
  for (let index = 0; index < data.length; index += 8) {
    out.push(0x00) // Eight flags, all "literal".
    for (let byte = 0; byte < 8 && index + byte < data.length; byte += 1) {
      out.push(data[index + byte])
    }
  }
  return Uint8Array.from(out)
}

/** A fixture ROM whose tilemap stream has room to grow. */
function withRoomyTilemap(): Uint8Array {
  const built = buildSyntheticEmeraldRom()
  const graphics = readRegionMap(built.rom, PROFILE).graphics
  if (!graphics) throw new Error('the fixture should always read')

  const offset = built.space.toOffset(PROFILE.roots.regionMapTilemap.baselineAddress)
  built.bytes.set(literalLz77(graphics.tilemap), offset)
  return built.bytes
}

/** Applies a diff's writes to a copy of the ROM. */
function applied(
  bytes: Uint8Array,
  writes: readonly { offset: number; bytes: Uint8Array }[]
): RomImage {
  const copy = bytes.slice()
  for (const write of writes) copy.set(write.bytes, write.offset)
  return RomImage.from(copy)
}

describe('draftFromRegionMap', () => {
  it('unpacks the palette into colours while keeping pixels as stored', () => {
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)

    expect(draft.palette).toHaveLength(32)
    expect(draft.palette[3]).toBe(syntheticRegionColor(3))
    expect(draft.paletteBaseIndex).toBe(112)
    expect(draft.tiles).toEqual(graphics.tiles)
    expect(draft.tilemapWidth).toBe(64)
  })
})

describe('withImportedGraphics', () => {
  it('rebases imported pixels onto the absolute palette window', () => {
    // The one translation this format needs: an 8bpp pixel is an absolute BG
    // palette index, so a pipeline's local index 1 is stored as 113.
    const { graphics } = load()
    const draft = withImportedGraphics(draftFromRegionMap(graphics), imported(), {
      originX: 0,
      originY: 0
    })

    expect(draft.tiles[0]).toBe(112 + 1)
    expect(draft.tiles[64]).toBe(112 + 2)
    expect(draft.palette[1]).toBe(0x1f)
  })

  it('places the block at its origin and fills the rest of the screen', () => {
    const { graphics } = load()
    const draft = withImportedGraphics(draftFromRegionMap(graphics), imported(), {
      originX: 1,
      originY: 2,
      fillTileId: 7
    })

    expect(draft.tilemap[2 * 64 + 1]).toBe(0)
    expect(draft.tilemap[2 * 64 + 2]).toBe(1)
    expect(draft.tilemap[3 * 64 + 1]).toBe(1)
    expect(draft.tilemap[0]).toBe(7)
    expect(draft.tilemap[draft.tilemap.length - 1]).toBe(7)
  })

  it('keeps the tile blob at its original decoded length', () => {
    // LZ77UnCompVram writes exactly the size its header declares, so shrinking
    // the blob would shorten what reaches VRAM.
    const { graphics } = load()
    const draft = withImportedGraphics(draftFromRegionMap(graphics), imported(), {
      originX: 0,
      originY: 0
    })

    expect(draft.tiles).toHaveLength(graphics.tiles.length)
    // Past the two tiles the import supplied, the blob is zero-padded rather
    // than truncated.
    expect(draft.tiles[200 * 64]).toBe(0)
  })

  it('refuses a block that runs off the screen', () => {
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)

    expect(() => withImportedGraphics(draft, imported(), { originX: 63, originY: 0 })).toThrow(
      RegionMapDraftError
    )
  })
})

describe('shiftTilemap', () => {
  /** A 4x3 map whose cells are numbered 1..12, so a move is readable. */
  function numbered(): Uint8Array {
    return Uint8Array.from({ length: 12 }, (_, index) => index + 1)
  }

  const rows = (map: Uint8Array, width = 4): number[][] => {
    const out: number[][] = []
    for (let y = 0; y * width < map.length; y += 1)
      out.push([...map.slice(y * width, y * width + width)])
    return out
  }

  it('moves the artwork up and fills what it left behind', () => {
    // The gesture this exists for: "shift the map up two, make the bottom
    // water" — one action rather than sixty clicks.
    expect(rows(shiftTilemap(numbered(), 4, 3, 0, -2, { fillTileId: 9 }))).toEqual([
      [9, 10, 11, 12],
      [9, 9, 9, 9],
      [9, 9, 9, 9]
    ])
  })

  it('moves right and down for positive values', () => {
    expect(rows(shiftTilemap(numbered(), 4, 3, 1, 1, { fillTileId: 0 }))).toEqual([
      [0, 0, 0, 0],
      [0, 1, 2, 3],
      [0, 5, 6, 7]
    ])
  })

  it('carries cells around when asked to wrap', () => {
    expect(rows(shiftTilemap(numbered(), 4, 3, 0, -1, { wrap: true }))).toEqual([
      [5, 6, 7, 8],
      [9, 10, 11, 12],
      [1, 2, 3, 4]
    ])
  })

  it('wraps correctly in the negative direction', () => {
    // A bare `%` goes negative and indexes outside the map.
    expect(rows(shiftTilemap(numbered(), 4, 3, -1, 0, { wrap: true }))).toEqual([
      [2, 3, 4, 1],
      [6, 7, 8, 5],
      [10, 11, 12, 9]
    ])
  })

  it('leaves the map alone when nothing moves', () => {
    expect([...shiftTilemap(numbered(), 4, 3, 0, 0)]).toEqual([...numbered()])
  })

  it('empties the map when shifted clear off the edge', () => {
    expect([...shiftTilemap(numbered(), 4, 3, 0, -3, { fillTileId: 7 })]).toEqual(
      Array.from({ length: 12 }, () => 7)
    )
  })

  it('refuses a tilemap whose length disagrees with its dimensions', () => {
    expect(() => shiftTilemap(numbered(), 5, 3, 0, 1)).toThrow(RegionMapDraftError)
  })

  it('shifts a real draft and still round-trips through the write path', () => {
    const { rom, bytes, graphics } = load(withRoomyTilemap())
    const draft = withShiftedTilemap(draftFromRegionMap(graphics), 0, -2, { fillTileId: 0 })
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(diff.writable).toBe(true)

    const reread = readRegionMap(applied(bytes, diff.writes), PROFILE).graphics
    expect(reread?.tilemap).toEqual(draft.tilemap)
    // Row 0 now holds what row 2 held.
    expect(reread?.tilemap[0]).toBe(graphics.tilemap[2 * 64])
  })
})

describe('diffRegionMapDraft', () => {
  it('writes nothing when the draft matches the ROM', () => {
    const { rom, graphics } = load()
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draftFromRegionMap(graphics))

    expect(diff.writes).toEqual([])
    expect(diff.changedColors).toBe(0)
    expect(diff.tiles.changed).toBe(false)
    expect(diff.writable).toBe(true)
  })

  it('patches one colour in place without touching the streams', () => {
    const { rom, graphics } = load()
    const draft = withRegionColor(draftFromRegionMap(graphics), 4, 0x7fff)
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(diff.changedColors).toBe(1)
    expect(diff.writes).toHaveLength(1)
    expect(diff.writes[0].bytes).toEqual(Uint8Array.of(0xff, 0x7f))
    expect(diff.tilemap.changed).toBe(false)
  })

  it('re-encodes a changed tilemap and reads back exactly what the draft said', () => {
    // The round-trip proof: the encoder is not trusted, its output is decoded
    // again through the ordinary reader and compared.
    const { rom, bytes, graphics } = load(withRoomyTilemap())
    const draft = withTilemapCell(draftFromRegionMap(graphics), 5, 6, 200)
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(diff.writable).toBe(true)
    expect(diff.tilemap.changed).toBe(true)
    expect(diff.tilemap.shortfall).toBe(0)

    const reread = readRegionMap(applied(bytes, diff.writes), PROFILE).graphics
    expect(reread?.tilemap).toEqual(draft.tilemap)
    expect(reread?.tilemap[6 * 64 + 5]).toBe(200)
  })

  it('carries a whole imported background through the round trip', () => {
    const { rom, bytes, graphics } = load()
    const draft = withImportedGraphics(draftFromRegionMap(graphics), imported(), {
      originX: 1,
      originY: 2
    })
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(diff.writable).toBe(true)

    const reread = readRegionMap(applied(bytes, diff.writes), PROFILE).graphics
    expect(reread).not.toBeNull()
    expect(reread?.tiles).toEqual(draft.tiles)
    expect(reread?.tilemap).toEqual(draft.tilemap)
    // The palette survives as little-endian BGR555 pairs, so colour 1 is the
    // second pair rather than the second byte.
    const palette = reread!.palette
    expect(palette[2] | (palette[3] << 8)).toBe(0x1f)
  })

  it('pads a shrunken stream back to its span so the room stays available', () => {
    const { rom, graphics } = load(withRoomyTilemap())
    const draft = withTilemapCell(draftFromRegionMap(graphics), 0, 0, 3)
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)
    const write = diff.writes.find((one) => one.reason.includes('tilemap'))

    expect(write).toBeDefined()
    expect(write?.bytes.length).toBe(diff.tilemap.span)
    expect(diff.tilemap.encoded).toBeLessThanOrEqual(diff.tilemap.span as number)
  })

  it('does not ratchet the budget down across repeated edits', () => {
    // The bug this guards: `measureGbaLz77` returns the bytes a stream
    // *consumes*, and a stream padded out to a larger span consumes only the
    // part that decodes. Measuring alone would therefore report the padded
    // stream as smaller than the span it was written into, shrinking the
    // budget on every save until edits are refused for no visible reason.
    // The symbol reserves this much, so no edit may ever see less.
    const reserved = PROFILE.roots.regionMapTilemap.byteLength
    let bytes = withRoomyTilemap()

    for (let round = 0; round < 5; round += 1) {
      const { rom, graphics } = load(bytes)
      const draft = withTilemapCell(draftFromRegionMap(graphics), round, 0, 100 + round)
      const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

      // Measuring alone, round 1 would already be down to ~620 bytes and every
      // later round smaller still, until one is refused.
      expect(diff.writable, `round ${round} should still fit`).toBe(true)
      expect(diff.tilemap.span ?? 0, `round ${round} span`).toBeGreaterThanOrEqual(reserved)

      const next = bytes.slice()
      for (const write of diff.writes) next.set(write.bytes, write.offset)
      bytes = next
    }

    // And every edit actually landed, rather than the last one winning.
    const { graphics } = load(bytes)
    for (let round = 0; round < 5; round += 1) {
      expect(graphics.tilemap[round]).toBe(100 + round)
    }
  })

  it('refuses a stream that outgrew its span and states the shortfall', () => {
    // Shrink the original tilemap stream so its span is genuinely tight, then
    // ask for an incompressible one. A busier map really can do this, and the
    // honest answer is a refusal naming the bytes rather than a write that
    // runs into whatever follows.
    const built = buildSyntheticEmeraldRom()
    const offset = built.space.toOffset(PROFILE.roots.regionMapTilemap.baselineAddress)
    built.bytes.set(compressGbaLz77(new Uint8Array(64 * 64)), offset)

    const { rom, graphics } = load(built.bytes)
    let seed = 1
    const noisy = draftFromRegionMap(graphics).tilemap.slice()
    for (let index = 0; index < noisy.length; index += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      noisy[index] = (seed >>> 16) & 0xff
    }

    const diff = diffRegionMapDraft(rom, PROFILE, graphics, {
      ...draftFromRegionMap(graphics),
      tilemap: noisy
    })

    expect(diff.writable).toBe(false)
    expect(diff.tilemap.shortfall).toBeGreaterThan(0)
    expect(diff.writes.some((one) => one.reason.includes('tilemap'))).toBe(false)
  })
})

describe('validateRegionMapDraft', () => {
  it('passes the background the ROM already holds', () => {
    const { graphics } = load()
    const found = validateRegionMapDraft(draftFromRegionMap(graphics), PROFILE)

    expect(found.filter((one) => one.severity === 'hardware')).toEqual([])
    expect(found.filter((one) => one.severity === 'format')).toEqual([])
    expect(blocksRegionWrite(found)).toBe(false)
  })

  it('blocks a colour that sets the unused bit', () => {
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)
    const palette = draft.palette.slice()
    palette[2] = 0x8000

    const found = validateRegionMapDraft({ ...draft, palette }, PROFILE)
    const one = found.find((each) => each.code === 'colour-not-bgr555')

    expect(one?.severity).toBe('hardware')
    expect(one?.at).toEqual({ kind: 'palette', index: 2 })
    expect(one?.reason).toContain('bit 15')
    expect(blocksRegionWrite(found)).toBe(true)
  })

  it('blocks an entry naming a tile the graphics do not hold', () => {
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)
    const found = validateRegionMapDraft(
      { ...draft, tiles: draft.tiles.slice(0, 64), tileCount: 1 },
      PROFILE
    )

    expect(found.some((one) => one.code === 'tile-id-beyond-graphics')).toBe(true)
    expect(blocksRegionWrite(found)).toBe(true)
  })

  it('warns rather than blocks when a pixel indexes outside the palette window', () => {
    // Legal — the hardware will draw it — but the colour belongs to another
    // element of the screen and changes when that element does.
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)
    const tiles = draft.tiles.slice()
    tiles[0] = 200

    const found = validateRegionMapDraft({ ...draft, tiles }, PROFILE)
    const one = found.find((each) => each.code === 'pixel-outside-palette-window')

    expect(one?.severity).toBe('convention')
    expect(blocksRegionWrite(found)).toBe(false)
  })
})

describe('withDonorGraphics', () => {
  /** A donor background in ROM form, defaulting to shapes that match the fixture. */
  function donor(overrides: Partial<RegionMapGraphics> = {}): RegionMapGraphics {
    const tiles = new Uint8Array(3 * 64)
    tiles.fill(112, 0, 64)
    tiles.fill(120, 64, 128)
    tiles.fill(140, 128, 192)

    const palette = new Uint8Array(64)
    palette[2] = 0x1f // colour 1 = pure red

    const tilemap = new Uint8Array(64 * 64)
    tilemap.fill(1)
    tilemap[0] = 2

    return {
      tiles,
      tileCount: 3,
      tilemap,
      tilemapWidth: 64,
      tilemapHeight: 64,
      palette,
      paletteBaseIndex: 112,
      ...overrides
    }
  }

  it('copies a same-window donor byte for byte, padded to this blob length', () => {
    const { graphics } = load()
    const draft = withDonorGraphics(draftFromRegionMap(graphics), donor())

    expect(draft.tiles.length).toBe(graphics.tiles.length)
    expect(draft.tiles[0]).toBe(112)
    expect(draft.tiles[64]).toBe(120)
    // Beyond the donor's blob is zero padding, not stale target pixels.
    expect(draft.tiles[3 * 64]).toBe(0)
    expect(draft.tileCount).toBe(3)
    expect(draft.tilemap[0]).toBe(2)
    expect(draft.palette[1]).toBe(0x1f)
  })

  it('rebases in-window pixels across palette windows, leaving 0 and strays alone', () => {
    const { graphics } = load()
    const tiles = new Uint8Array(64)
    tiles[0] = 0 // backdrop stays backdrop
    tiles[1] = 96 // donor window colour 0
    tiles[2] = 97 // donor window colour 1
    tiles[3] = 50 // outside the donor window: carried unchanged, validation reports it

    const draft = withDonorGraphics(
      draftFromRegionMap(graphics),
      donor({ tiles, tileCount: 1, paletteBaseIndex: 96 })
    )

    expect(draft.tiles[0]).toBe(0)
    expect(draft.tiles[1]).toBe(graphics.paletteBaseIndex)
    expect(draft.tiles[2]).toBe(graphics.paletteBaseIndex + 1)
    expect(draft.tiles[3]).toBe(50)
  })

  it('refuses a donor blob longer than the stream this ROM reserves', () => {
    const { graphics } = load()
    const oversized = new Uint8Array(graphics.tiles.length + 64)

    expect(() =>
      withDonorGraphics(draftFromRegionMap(graphics), donor({ tiles: oversized }))
    ).toThrow(RegionMapDraftError)
  })

  it('refuses mismatched screen dimensions and an over-capacity palette', () => {
    const { graphics } = load()
    const draft = draftFromRegionMap(graphics)

    expect(() =>
      withDonorGraphics(draft, donor({ tilemapWidth: 32, tilemap: new Uint8Array(32 * 64) }))
    ).toThrow(/32x64/u)
    expect(() =>
      withDonorGraphics(draft, donor({ palette: new Uint8Array((draft.palette.length + 1) * 2) }))
    ).toThrow(/colours/u)
  })

  it('produces a draft the ordinary diff can write in place', () => {
    // The full route a ROM-to-ROM transfer takes: donor bytes into a draft,
    // draft through the same diff as every other region map write.
    const { rom, graphics } = load()
    const draft = withDonorGraphics(draftFromRegionMap(graphics), donor())
    const diff = diffRegionMapDraft(rom, PROFILE, graphics, draft)

    expect(validateRegionMapDraft(draft, PROFILE).some((one) => one.severity === 'format')).toBe(
      false
    )
    expect(diff.writable).toBe(true)
    expect(diff.tiles.changed).toBe(true)
    expect(diff.tilemap.changed).toBe(true)
  })
})
