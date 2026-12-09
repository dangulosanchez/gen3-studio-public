import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { compressGbaLz77, decompressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { resolveAnchoredOffsets } from '@gen3/rom-tables'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import type { TextEditContext } from './read-script'
import {
  listSpriteAssets,
  planSpriteAssetEdit,
  readSpriteAssetDetail,
  type SpriteStudioTables
} from './sprite-studio'

/**
 * Battle-sprite reading and replacement against a clean Emerald image.
 *
 * The facts these tests pin were measured directly from the ROM before the
 * module was written (2026-08-21):
 *
 * - Species front pics decompress to 4096 B (two animation frames), back pics
 *   to 2048 B, palettes to 32 B — except Castform (385): four frames (8192 B)
 *   and four palette banks (128 B).
 * - Species 252–276, the placeholder slots between Celebi and Treecko, share
 *   one front-pic stream 25 ways. That is the sharing fixture.
 * - `gMonStillFrontPicTable` holds separate copies (zero pointers in common
 *   with the animated table), so editing the animated table strands nothing.
 * - The trainer tables measure 93 portraits with no sharing at all.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('the sprite studio against a clean Emerald', () => {
  let rom: RomImage
  let tables: SpriteStudioTables
  let context: TextEditContext

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const anchors = EMERALD_US_TABLE_PROFILE.anchors
    const resolved = anchors
      ? resolveAnchoredOffsets(rom, EMERALD_US_TABLE_PROFILE, anchors).value
      : EMERALD_US_TABLE_PROFILE
    tables = {
      portraits: resolved.trainerDetails?.portraits ?? null,
      species: resolved.speciesDetails?.sprites ?? null,
      icons: resolved.speciesDetails?.icons ?? null,
      speciesNames: resolved.trainerDetails?.lookups.species ?? null,
      opaqueBlobs: EMERALD_US_TABLE_PROFILE.opaqueBlobs ?? null
    }

    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    context = {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(rom, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  })

  it('lists 93 trainer portraits and 411 named species', () => {
    const portraits = listSpriteAssets(rom, tables, 'trainer-portrait')
    expect(portraits.length).toBe(93)
    expect(portraits.every((asset) => asset.image.startsWith('data:image/png'))).toBe(true)

    const species = listSpriteAssets(rom, tables, 'species')
    expect(species.length).toBe(411)
    expect(species.find((asset) => asset.id === 1)?.label).toContain('BULBASAUR')
  })

  it('reads Bulbasaur with two-frame front art and one palette bank each', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 1)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')
    const back = detail.graphics.find((graphic) => graphic.part === 'back')
    expect(front?.width).toBe(64)
    expect(front?.height).toBe(128)
    expect(back?.height).toBe(64)
    expect(detail.palettes.map((palette) => palette.colors.length)).toEqual([16, 16])
    expect(front?.sharedWithIds).toEqual([1])
  })

  it('measures Castform as four frames and four palette banks', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 385)
    expect(detail.graphics.find((graphic) => graphic.part === 'front')?.height).toBe(256)
    expect(detail.palettes.find((palette) => palette.variant === 'normal')?.colors.length).toBe(64)
  })

  it('sees the 25-way shared placeholder front pic', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 252)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')
    expect(front?.sharedWithIds.length).toBe(25)
  })

  it('plans a one-pixel front edit and reads it back through the table', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 1)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!
    const tiles = Uint8Array.from(front.tiles)
    tiles[0] = (tiles[0] ^ 0x11) & 0xff

    const plan = planSpriteAssetEdit(
      rom,
      tables,
      {
        kind: 'species',
        id: 1,
        graphics: [{ part: 'front', tiles }],
        palettes: [],
        acceptShared: false
      },
      context
    )

    expect(plan.streams.length).toBe(1)
    const after = readSpriteAssetDetail(plan.candidate, tables, 'species', 1)
    const afterFront = after.graphics.find((graphic) => graphic.part === 'front')!
    expect(Array.from(afterFront.tiles)).toEqual(Array.from(tiles))
    // The back sprite and palettes were not part of the edit and must survive.
    expect(after.palettes).toEqual(detail.palettes)

    // A relocation must leave the original stream bytes untouched; an in-place
    // write must stay within the measured span. Either way the slot resolves.
    const stream = plan.streams[0]
    expect(['in-place', 'relocated']).toContain(stream.strategy)
    const slot = tables.species!.frontTableOffset + 1 * tables.species!.tableStride
    const pointer = plan.candidate.readU32LE(slot)
    const offset = new GbaAddressSpace(plan.candidate.size).tryToOffset(pointer)
    expect(offset).toBe(stream.destinationOffset)
    expect(measureGbaLz77(plan.candidate, offset!)).toBe(stream.encoded)
  })

  it('plans a shiny palette recolour without touching the graphics', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 25)
    const shiny = detail.palettes.find((palette) => palette.variant === 'shiny')!
    const colors = [...shiny.colors]
    colors[1] = colors[1] === 0x7fff ? 0x7ffe : 0x7fff

    const plan = planSpriteAssetEdit(
      rom,
      tables,
      {
        kind: 'species',
        id: 25,
        graphics: [],
        palettes: [{ variant: 'shiny', colors }],
        acceptShared: false
      },
      context
    )
    const after = readSpriteAssetDetail(plan.candidate, tables, 'species', 25)
    expect(after.palettes.find((palette) => palette.variant === 'shiny')?.colors).toEqual(colors)
    expect(after.graphics).toEqual(detail.graphics)
  })

  it('refuses a shared edit until the impact is acknowledged, then repoints every slot', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 252)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!
    const tiles = Uint8Array.from(front.tiles)
    tiles[0] = (tiles[0] ^ 0x22) & 0xff
    const request = {
      kind: 'species' as const,
      id: 252,
      graphics: [{ part: 'front' as const, tiles }],
      palettes: [],
      acceptShared: false
    }

    expect(() => planSpriteAssetEdit(rom, tables, request, context)).toThrow(/shares its data/)

    const plan = planSpriteAssetEdit(rom, tables, { ...request, acceptShared: true }, context)
    const space = new GbaAddressSpace(plan.candidate.size)
    const stride = tables.species!.tableStride
    for (const sharedId of front.sharedWithIds) {
      const slot = tables.species!.frontTableOffset + sharedId * stride
      const offset = space.tryToOffset(plan.candidate.readU32LE(slot))
      expect(offset).toBe(plan.streams[0].destinationOffset)
    }
  })

  it('edits a trainer portrait end to end', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'trainer-portrait', 0)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!
    expect(front.height).toBe(64)
    expect(front.sharedWithIds).toEqual([0])

    const tiles = Uint8Array.from(front.tiles)
    tiles[100] = (tiles[100] ^ 0x33) & 0xff
    const plan = planSpriteAssetEdit(
      rom,
      tables,
      {
        kind: 'trainer-portrait',
        id: 0,
        graphics: [{ part: 'front', tiles }],
        palettes: [],
        acceptShared: false
      },
      context
    )
    const after = readSpriteAssetDetail(plan.candidate, tables, 'trainer-portrait', 0)
    expect(Array.from(after.graphics[0]!.tiles)).toEqual(Array.from(tiles))
  })

  it('refuses a sheet of the wrong size and an unchanged draft', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 1)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!

    expect(() =>
      planSpriteAssetEdit(
        rom,
        tables,
        {
          kind: 'species',
          id: 1,
          graphics: [{ part: 'front', tiles: front.tiles.slice(0, 2048) }],
          palettes: [],
          acceptShared: false
        },
        context
      )
    ).toThrow(/must stay as the ROM has them/)

    expect(() =>
      planSpriteAssetEdit(
        rom,
        tables,
        {
          kind: 'species',
          id: 1,
          graphics: [{ part: 'front', tiles: Uint8Array.from(front.tiles) }],
          palettes: [],
          acceptShared: false
        },
        context
      )
    ).toThrow(/unchanged/)
  })

  it('lists 439 party icons with pictures', () => {
    const icons = listSpriteAssets(rom, tables, 'species-icon')
    expect(icons.length).toBe(439)
    expect(icons.every((asset) => asset.image.startsWith('data:image/png'))).toBe(true)
  })

  it('reads an icon as two uncompressed 32×32 frames with shared read-only palettes', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species-icon', 25)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!
    expect(front.width).toBe(32)
    expect(front.height).toBe(64)
    expect(front.tiles.length).toBe(1024)
    expect(detail.paletteEditable).toBe(false)
    expect(detail.iconPaletteCount).toBe(3)
    expect(detail.iconPaletteIndex).toBeGreaterThanOrEqual(0)
    expect(detail.iconPaletteIndex).toBeLessThan(3)
    // All three shared palettes travel as one read-only three-bank entry.
    expect(detail.palettes[0]!.colors.length).toBe(48)
  })

  it('knows Bulbasaur shares its icon with the empty species 0 slot', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species-icon', 1)
    expect(detail.graphics[0]!.sharedWithIds).toEqual([0, 1])
  })

  it('plans an in-place icon pixel edit once sharing is acknowledged', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species-icon', 1)
    const tiles = Uint8Array.from(detail.graphics[0]!.tiles)
    tiles[0] = (tiles[0] ^ 0x11) & 0xff
    const request = {
      kind: 'species-icon' as const,
      id: 1,
      graphics: [{ part: 'front' as const, tiles }],
      palettes: [],
      acceptShared: false
    }

    expect(() => planSpriteAssetEdit(rom, tables, request, context)).toThrow(/shares its data/)

    const plan = planSpriteAssetEdit(rom, tables, { ...request, acceptShared: true }, context)
    expect(plan.streams).toEqual([
      expect.objectContaining({
        part: 'front',
        strategy: 'in-place',
        encoded: 1024,
        originalSpan: 1024
      })
    ])
    const after = readSpriteAssetDetail(plan.candidate, tables, 'species-icon', 1)
    expect(Array.from(after.graphics[0]!.tiles)).toEqual(Array.from(tiles))
  })

  it('reassigns which shared palette an icon uses as a one-byte change', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species-icon', 25)
    const next = (detail.iconPaletteIndex! + 1) % 3
    const plan = planSpriteAssetEdit(
      rom,
      tables,
      {
        kind: 'species-icon',
        id: 25,
        graphics: [],
        palettes: [],
        iconPaletteIndex: next,
        acceptShared: false
      },
      context
    )
    expect(plan.changeSet.changedByteCount).toBe(1)
    expect(readSpriteAssetDetail(plan.candidate, tables, 'species-icon', 25).iconPaletteIndex).toBe(
      next
    )
  })

  it('refuses icon palette colour edits and says what to do instead', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species-icon', 25)
    expect(() =>
      planSpriteAssetEdit(
        rom,
        tables,
        {
          kind: 'species-icon',
          id: 25,
          graphics: [],
          palettes: [{ variant: 'normal', colors: detail.palettes[0]!.colors.slice(0, 16) }],
          acceptShared: true
        },
        context
      )
    ).toThrow(/Reassign which palette/)
  })

  it('round-trips its own compressor through the ROM decoder', () => {
    const detail = readSpriteAssetDetail(rom, tables, 'species', 150)
    const front = detail.graphics.find((graphic) => graphic.part === 'front')!
    const recompressed = compressGbaLz77(Uint8Array.from(front.tiles))
    const scratch = RomImage.from(Uint8Array.from([...recompressed, ...new Uint8Array(4)]))
    expect(Array.from(decompressGbaLz77(scratch, 0))).toEqual(Array.from(front.tiles))
  })
})
