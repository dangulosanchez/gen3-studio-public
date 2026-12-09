import { compressGbaLz77 } from '@gen3/gba-graphics/lz77'
import { RomImage } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import {
  applyTitleScreenEdits,
  blocksTitleScreenWrite,
  decodeTextTilemapEntry,
  diffTitleScreenDraft,
  draftFromTitleScreen,
  encodeTextTilemapEntry,
  firstTitleScreenDifference,
  titleTilePixels,
  validateTitleScreenDraft,
  withTitleAssetReplacement,
  type TitleScreenDraft
} from './draft'
import { EMERALD_US_TITLE_SCREEN_PROFILE } from './emerald-us'
import type { TitleScreen } from './model'
import { readTitleScreen } from './read'
import { makeSyntheticTitleRom } from './test-fixtures'

function setup(): ReturnType<typeof makeSyntheticTitleRom> & {
  readonly model: TitleScreen
  readonly draft: TitleScreenDraft
} {
  const synthetic = makeSyntheticTitleRom()
  const result = readTitleScreen(synthetic.rom, EMERALD_US_TITLE_SCREEN_PROFILE)
  if (!result.model) throw new Error(result.issues.map((issue) => issue.detail).join('\n'))
  return { ...synthetic, model: result.model, draft: draftFromTitleScreen(result.model) }
}

describe('title screen edit primitives', () => {
  it('edits 4bpp and 8bpp tile pixels without mutating its input', () => {
    const { draft } = setup()
    const edited = applyTitleScreenEdits(draft, [
      { kind: 'tile-pixel', assetId: 'rayquaza', tile: 2, x: 0, y: 0, paletteIndex: 13 },
      { kind: 'tile-pixel', assetId: 'rayquaza', tile: 2, x: 1, y: 0, paletteIndex: 5 },
      { kind: 'tile-pixel', assetId: 'pokemonLogo', tile: 3, x: 7, y: 7, paletteIndex: 200 }
    ])

    expect(titleTilePixels(draft, 'rayquaza', 2)[0]).toBe(0)
    expect([...titleTilePixels(edited, 'rayquaza', 2).subarray(0, 2)]).toEqual([13, 5])
    expect(edited.assets.rayquaza[2 * 32]).toBe(0x5d)
    expect(titleTilePixels(edited, 'pokemonLogo', 3)[63]).toBe(200)
  })

  it('round-trips text entries and applies both tilemap formats', () => {
    const { draft } = setup()
    const raw = encodeTextTilemapEntry({
      tileId: 87,
      paletteBank: 14,
      flipHorizontal: true,
      flipVertical: false
    })
    expect(decodeTextTilemapEntry(raw)).toMatchObject({
      tileId: 87,
      paletteBank: 14,
      flipHorizontal: true,
      flipVertical: false
    })

    const edited = applyTitleScreenEdits(draft, [
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'clouds',
        x: 4,
        y: 5,
        entry: {
          tileId: 87,
          paletteBank: 14,
          flipHorizontal: true,
          flipVertical: false
        }
      },
      { kind: 'affine-tilemap-entry', tilemapId: 'pokemonLogo', x: 3, y: 2, tileId: 99 },
      { kind: 'palette-color', paletteId: 'prompt', index: 4, color: 0x3def }
    ])
    const cell = (5 * 32 + 4) * 2
    expect(edited.tilemaps.clouds[cell] | (edited.tilemaps.clouds[cell + 1] << 8)).toBe(raw)
    expect(edited.tilemaps.pokemonLogo[2 * 32 + 3]).toBe(99)
    expect(edited.palettes.prompt[4]).toBe(0x3def)
  })

  it('copies whole replacements so caller buffers cannot mutate the draft', () => {
    const { draft } = setup()
    const replacement = new Uint8Array(draft.assets.shine.length).fill(0x33)
    const edited = applyTitleScreenEdits(draft, [
      { kind: 'replace-asset', assetId: 'shine', tiles: replacement }
    ])
    replacement[0] = 0
    expect(edited.assets.shine[0]).toBe(0x33)
    expect(draft.assets.shine[0]).toBe(0)
  })
})

describe('validateTitleScreenDraft', () => {
  it('accepts a structurally valid complete draft', () => {
    const { draft } = setup()
    const diagnostics = validateTitleScreenDraft(draft)
    expect(blocksTitleScreenWrite(diagnostics)).toBe(false)
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining(['runtime-overwrites-marking-color', 'shine-resets-backdrop-color'])
    )
  })

  it('blocks wrong fixed sizes, logo palette spill, and missing version colours', () => {
    const { draft } = setup()
    let edited = withTitleAssetReplacement(draft, 'shine', new Uint8Array(31))
    edited = applyTitleScreenEdits(edited, [
      { kind: 'tile-pixel', assetId: 'pokemonLogo', tile: 0, x: 0, y: 0, paletteIndex: 224 },
      { kind: 'tile-pixel', assetId: 'emeraldVersion', tile: 0, x: 0, y: 0, paletteIndex: 16 }
    ])
    const diagnostics = validateTitleScreenDraft(edited)
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining([
        'asset-size-mismatch',
        'tile-capacity-mismatch',
        'logo-index-enters-bank-14',
        'version-index-outside-loaded-palette'
      ])
    )
    expect(blocksTitleScreenWrite(diagnostics)).toBe(true)
  })

  it('reports a nonblank text tile using a logo palette as a convention', () => {
    const { draft } = setup()
    const edited = applyTitleScreenEdits(draft, [
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'rayquaza',
        x: 0,
        y: 0,
        entry: {
          tileId: 1,
          paletteBank: 3,
          flipHorizontal: false,
          flipVertical: false
        }
      }
    ])
    const diagnostics = validateTitleScreenDraft(edited)
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'background-uses-logo-palette', severity: 'convention' })
    )
    expect(blocksTitleScreenWrite(diagnostics)).toBe(false)
  })

  it('accepts audited scene bank 5 unless the edited logo begins using it', () => {
    const { draft } = setup()
    const scene = applyTitleScreenEdits(draft, [
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'rayquaza',
        x: 0,
        y: 0,
        entry: {
          tileId: 1,
          paletteBank: 5,
          flipHorizontal: false,
          flipVertical: false
        }
      }
    ])
    expect(validateTitleScreenDraft(scene).map((diagnostic) => diagnostic.code)).not.toContain(
      'background-uses-logo-palette'
    )

    const coupled = applyTitleScreenEdits(scene, [
      {
        kind: 'tile-pixel',
        assetId: 'pokemonLogo',
        tile: 0,
        x: 0,
        y: 0,
        paletteIndex: 5 * 16
      }
    ])
    expect(validateTitleScreenDraft(coupled)).toContainEqual(
      expect.objectContaining({
        code: 'background-uses-logo-palette',
        severity: 'convention',
        reason: expect.stringContaining('current Pokémon logo uses palette bank 5')
      })
    )
  })

  it('accepts only the complete audited background expansions', () => {
    const { draft } = setup()
    const expanded = applyTitleScreenEdits(draft, [
      {
        kind: 'replace-asset',
        assetId: 'rayquaza',
        tiles: new Uint8Array(0x4000)
      },
      {
        kind: 'replace-asset',
        assetId: 'clouds',
        tiles: new Uint8Array(0x1000)
      },
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'rayquaza',
        x: 0,
        y: 0,
        entry: {
          tileId: 511,
          paletteBank: 14,
          flipHorizontal: false,
          flipVertical: false
        }
      },
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'clouds',
        x: 0,
        y: 0,
        entry: {
          tileId: 127,
          paletteBank: 14,
          flipHorizontal: false,
          flipVertical: false
        }
      }
    ])
    const expandedDiagnostics = validateTitleScreenDraft(expanded)
    expect(blocksTitleScreenWrite(expandedDiagnostics)).toBe(false)
    expect(expandedDiagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'tile-id-beyond-asset'
    )

    const partial = withTitleAssetReplacement(draft, 'rayquaza', new Uint8Array(0x3000))
    expect(validateTitleScreenDraft(partial).map((diagnostic) => diagnostic.code)).toEqual(
      expect.arrayContaining(['asset-size-mismatch', 'tile-capacity-mismatch'])
    )
    expect(blocksTitleScreenWrite(validateTitleScreenDraft(partial))).toBe(true)
  })

  it('bounds tilemap IDs by the live tile count, not the expansion ceiling', () => {
    const { draft } = setup()
    const edited = applyTitleScreenEdits(draft, [
      {
        kind: 'text-tilemap-entry',
        tilemapId: 'rayquaza',
        x: 0,
        y: 0,
        entry: {
          tileId: 400,
          paletteBank: 14,
          flipHorizontal: false,
          flipVertical: false
        }
      }
    ])
    expect(validateTitleScreenDraft(edited)).toContainEqual(
      expect.objectContaining({ code: 'tile-id-beyond-asset', severity: 'format' })
    )
  })
})

describe('diffTitleScreenDraft', () => {
  it('emits no writes for an untouched round trip', () => {
    const { rom, model, draft } = setup()
    const diff = diffTitleScreenDraft(rom, model, draft)
    expect(diff.changed).toBe(false)
    expect(diff.writable).toBe(true)
    expect(diff.writes).toEqual([])
    expect(diff.entries).toHaveLength(12)
    expect(diff.entries.every((entry) => !entry.changed)).toBe(true)
  })

  it('carries decoded intent, compressed bytes, owner metadata, and verifies readback', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const rayRoot = EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root
    const rayOffset = rayRoot.baselineAddress - 0x0800_0000
    const originalRay = new Uint8Array(rayRoot.decodedLength).fill(3)
    const originalEncoded = compressGbaLz77(originalRay)
    bytes.set(originalEncoded, rayOffset)
    const rom = RomImage.from(bytes)
    const read = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!read.model) throw new Error(read.issues.map((issue) => issue.detail).join('\n'))
    const model = read.model
    const draft = draftFromTitleScreen(model)
    const intended = applyTitleScreenEdits(draft, [
      { kind: 'replace-asset', assetId: 'rayquaza', tiles: new Uint8Array(originalRay.length) },
      { kind: 'palette-color', paletteId: 'prompt', index: 2, color: 0x1234 }
    ])
    const diff = diffTitleScreenDraft(rom, model, intended)
    expect(diff.writable).toBe(true)
    expect(diff.writes).toHaveLength(2)
    const rayquaza = diff.entries.find(
      (entry) => entry.assetId === 'rayquaza' && entry.part === 'tiles'
    )!
    expect(rayquaza).toMatchObject({
      compression: 'lz77',
      changed: true,
      writable: true,
      shortfall: 0,
      source: {
        offset: 0x0053_f058,
        length: originalEncoded.length,
        ownerOffsets: [0x000a_a95c]
      }
    })
    expect(rayquaza.encoded[0]).toBe(0x10)
    expect(rayquaza.intendedDecoded).toEqual(intended.assets.rayquaza)

    const candidate = bytes.slice()
    for (const write of diff.writes) candidate.set(write.bytes, write.offset)
    const result = readTitleScreen(RomImage.from(candidate), EMERALD_US_TITLE_SCREEN_PROFILE)
    expect(result.model).not.toBeNull()
    const readBack = draftFromTitleScreen(result.model!)
    expect(firstTitleScreenDifference(readBack, intended)).toBeNull()
  })

  it('reports compressed overflow and never returns a partial write plan', () => {
    const { rom, model, draft } = setup()
    const noisy = new Uint8Array(draft.assets.rayquaza.length)
    let value = 0x1234_5678
    for (let index = 0; index < noisy.length; index += 1) {
      value ^= value << 13
      value ^= value >>> 17
      value ^= value << 5
      noisy[index] = value >>> 24
    }
    const intended = withTitleAssetReplacement(draft, 'rayquaza', noisy)
    const diff = diffTitleScreenDraft(rom, model, intended)
    const rayquaza = diff.entries.find(
      (entry) => entry.assetId === 'rayquaza' && entry.part === 'tiles'
    )!
    expect(rayquaza.shortfall).toBeGreaterThan(0)
    expect(diff.writable).toBe(false)
    expect(diff.writes).toEqual([])
  })

  it('turns an unencodable empty LZ replacement into diagnostics instead of throwing', () => {
    const { rom, model, draft } = setup()
    const intended = withTitleAssetReplacement(draft, 'shine', new Uint8Array())
    const diff = diffTitleScreenDraft(rom, model, intended)
    const shine = diff.entries.find((entry) => entry.assetId === 'shine' && entry.part === 'tiles')!

    expect(diff.writable).toBe(false)
    expect(diff.writes).toEqual([])
    expect(shine.encoded).toHaveLength(0)
    expect(shine.writable).toBe(false)
    expect(diff.issues).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        symbol: 'sTitleScreenLogoShineGfx'
      })
    )
  })

  it('names the first structural mismatch', () => {
    const { draft } = setup()
    const intended = applyTitleScreenEdits(draft, [
      { kind: 'palette-color', paletteId: 'version', index: 3, color: 0x4321 }
    ])
    expect(firstTitleScreenDifference(draft, intended)).toMatchObject({
      part: 'palette',
      paletteId: 'version',
      index: 3,
      expected: 0x4321,
      actual: 3
    })
  })
})
