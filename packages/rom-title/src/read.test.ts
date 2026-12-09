import { compressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { RomImage } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { EMERALD_US_TITLE_SCREEN_PROFILE } from './emerald-us'
import { TITLE_SCREEN_PROFILE_REGISTRY } from './profiles'
import { readTitleScreen } from './read'
import { makeSyntheticTitleRom, writeU32 } from './test-fixtures'

describe('the Emerald title-screen profile', () => {
  it('registers the verified Emerald US 1.0 roots', () => {
    expect(TITLE_SCREEN_PROFILE_REGISTRY.get('emerald-us-1.0')).toBe(
      EMERALD_US_TITLE_SCREEN_PROFILE
    )
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.assets.pokemonLogo.root).toMatchObject({
      baselineAddress: 0x08dd_e690,
      referenceSites: [0x000a_a94c],
      baselineStoredLength: 5889,
      decodedLength: 0x4000,
      knownNonReferenceSites: [0x0049_77dc, 0x0049_ac20]
    })
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza).toMatchObject({
      tileCapacity: 512,
      root: {
        decodedLength: 0x2000,
        allowedDecodedLengths: [0x2000, 0x4000]
      }
    })
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.assets.clouds).toMatchObject({
      tileCapacity: 128,
      root: {
        decodedLength: 0x0e00,
        allowedDecodedLengths: [0x0e00, 0x1000]
      }
    })
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.tilemaps.rayquaza.allowedPaletteBanks).toEqual([5, 14])
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.tilemaps.clouds.allowedPaletteBanks).toEqual([5, 14])
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.palettes.combined.root).toMatchObject({
      referenceSites: [0x000a_a958],
      knownNonReferenceSites: [0x0057_c558, 0x0057_c560, 0x0057_c568]
    })
    expect(EMERALD_US_TITLE_SCREEN_PROFILE.tilemaps.clouds.root).toMatchObject({
      baselineAddress: 0x08dd_e458,
      referenceSites: [0x000a_a974],
      knownNonReferenceSites: [0x0070_2320]
    })
  })
})

describe('readTitleScreen', () => {
  it('decodes all named assets, maps, and palettes through their owners', () => {
    const { rom } = makeSyntheticTitleRom()
    const result = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)

    expect(result.issues).toEqual([])
    expect(result.model).not.toBeNull()
    const model = result.model!
    expect(Object.keys(model.assets)).toEqual([
      'pokemonLogo',
      'rayquaza',
      'clouds',
      'emeraldVersion',
      'pressStartCopyright',
      'shine'
    ])
    expect(model.assets.pokemonLogo.tiles).toHaveLength(0x4000)
    expect(model.assets.rayquaza).toMatchObject({ tileCount: 256, tileCapacity: 512 })
    expect(model.assets.clouds).toMatchObject({ tileCount: 112, tileCapacity: 128 })
    const liveLogoLength = measureGbaLz77(rom, 0x00dd_e690)
    expect(liveLogoLength).not.toBeNull()
    expect(liveLogoLength).toBeLessThan(
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.pokemonLogo.root.baselineStoredLength
    )
    expect(model.assets.pokemonLogo.source).toMatchObject({
      resolvedOffset: 0x00dd_e690,
      storedLength: liveLogoLength,
      pointerOwnerSites: [0x000a_a94c],
      knownNonReferenceSites: [0x0049_77dc, 0x0049_ac20]
    })
    expect(model.tilemaps.rayquaza.bytes).toHaveLength(0x800)
    expect(model.tilemaps.pokemonLogo.kind).toBe('affine8')
    expect(model.palettes.combined.colors).toHaveLength(240)
    expect(model.palettes.version.colors).toHaveLength(16)
  })

  it('follows a relocated descriptor pointer and trusts its measured span', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const definition = EMERALD_US_TITLE_SCREEN_PROFILE.assets.shine
    const relocatedOffset = 0x00f0_0000
    const encoded = compressGbaLz77(new Uint8Array(definition.root.decodedLength))
    bytes.set(encoded, relocatedOffset)
    writeU32(bytes, definition.root.referenceSites[0], 0x0800_0000 + relocatedOffset)

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE)
    expect(result.model?.assets.shine.source).toMatchObject({
      resolvedOffset: relocatedOffset,
      relocated: true,
      storedLength: encoded.length
    })
  })

  it('reopens the exact expanded Rayquaza and cloud stream shapes', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const rayquaza = Uint8Array.from({ length: 0x4000 }, (_, index) => index & 0xff)
    const clouds = Uint8Array.from({ length: 0x1000 }, (_, index) => (index * 3) & 0xff)
    const rayquazaOffset = 0x00f0_0000
    const cloudsOffset = 0x00f1_0000
    bytes.set(compressGbaLz77(rayquaza), rayquazaOffset)
    bytes.set(compressGbaLz77(clouds), cloudsOffset)
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.referenceSites[0],
      0x0800_0000 + rayquazaOffset
    )
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.clouds.root.referenceSites[0],
      0x0800_0000 + cloudsOffset
    )

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE)
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(result.model?.assets.rayquaza).toMatchObject({
      tileCount: 512,
      tileCapacity: 512,
      source: { resolvedOffset: rayquazaOffset, decodedLength: 0x4000, relocated: true }
    })
    expect(result.model?.assets.clouds).toMatchObject({
      tileCount: 128,
      tileCapacity: 128,
      source: { resolvedOffset: cloudsOffset, decodedLength: 0x1000, relocated: true }
    })
    expect(result.model?.assets.rayquaza.tiles).toEqual(rayquaza)
    expect(result.model?.assets.clouds.tiles).toEqual(clouds)
  })

  it('rejects a partially expanded title background stream', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const offset = 0x00f0_0000
    bytes.set(compressGbaLz77(new Uint8Array(0x3000)), offset)
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.referenceSites[0],
      0x0800_0000 + offset
    )

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE)
    expect(result.model).toBeNull()
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        symbol: 'sTitleScreenRayquazaGfx',
        detail: expect.stringContaining('8192 or 16384')
      })
    )
  })

  it('tolerantly reads an unaudited but whole tile count when asked, as a warning', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const offset = 0x00f0_0000
    // 109 tiles: neither retail's 256 nor the audited 512-tile expansion, but
    // still a whole, in-capacity tile count — exactly what an old hack that
    // redrew Rayquaza with fewer unique tiles would produce.
    bytes.set(compressGbaLz77(new Uint8Array(109 * 32)), offset)
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.referenceSites[0],
      0x0800_0000 + offset
    )

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE, {
      tolerantAssetSizes: true
    })
    expect(result.model).not.toBeNull()
    expect(result.model?.assets.rayquaza).toMatchObject({ tileCount: 109, tileCapacity: 512 })
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        severity: 'warning',
        symbol: 'sTitleScreenRayquazaGfx',
        detail: expect.stringContaining('109 tiles')
      })
    )
  })

  it('still rejects a tile-misaligned stream even when tolerant', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const offset = 0x00f0_0000
    bytes.set(compressGbaLz77(new Uint8Array(109 * 32 + 1)), offset)
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.referenceSites[0],
      0x0800_0000 + offset
    )

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE, {
      tolerantAssetSizes: true
    })
    expect(result.model).toBeNull()
    expect(result.issues).toContainEqual(
      expect.objectContaining({ severity: 'error', symbol: 'sTitleScreenRayquazaGfx' })
    )
  })

  it('still rejects a tile count beyond hardware capacity even when tolerant', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    const offset = 0x00f0_0000
    bytes.set(compressGbaLz77(new Uint8Array(513 * 32)), offset)
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.referenceSites[0],
      0x0800_0000 + offset
    )

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE, {
      tolerantAssetSizes: true
    })
    expect(result.model).toBeNull()
    expect(result.issues).toContainEqual(
      expect.objectContaining({ severity: 'error', symbol: 'sTitleScreenRayquazaGfx' })
    )
  })

  it('returns accumulated issues instead of throwing for malformed roots', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    writeU32(
      bytes,
      EMERALD_US_TITLE_SCREEN_PROFILE.assets.pokemonLogo.root.referenceSites[0],
      0x0700_0000
    )
    bytes[EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root.baselineAddress - 0x0800_0000] = 0

    const result = readTitleScreen(RomImage.from(bytes), EMERALD_US_TITLE_SCREEN_PROFILE)
    expect(result.model).toBeNull()
    expect(
      result.issues.filter((issue) => issue.severity === 'error').length
    ).toBeGreaterThanOrEqual(2)
    expect(result.issues.some((issue) => issue.symbol === 'gTitleScreenPokemonLogoGfx')).toBe(true)
    expect(result.issues.some((issue) => issue.symbol === 'sTitleScreenRayquazaGfx')).toBe(true)
  })

  it('reports an unsupported profile without touching the ROM', () => {
    const result = readTitleScreen(RomImage.from(new Uint8Array(1)), undefined)
    expect(result.model).toBeNull()
    expect(result.issues).toEqual([expect.objectContaining({ severity: 'error', part: 'profile' })])
  })
})
