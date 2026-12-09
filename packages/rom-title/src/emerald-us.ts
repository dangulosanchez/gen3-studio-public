import { EMERALD_US_IDENTITY } from '@gen3/rom-profiles'
import type {
  TitleScreenAssetDefinition,
  TitleScreenPaletteDefinition,
  TitleScreenProfileDefinition,
  TitleScreenRoot,
  TitleScreenTilemapDefinition
} from './profile'

const lzRoot = (
  symbol: string,
  offset: number,
  referenceSites: readonly number[],
  stored: number,
  decoded: number,
  description: string,
  knownNonReferenceSites: readonly number[] = []
): TitleScreenRoot => ({
  symbol,
  baselineAddress: (0x0800_0000 + offset) >>> 0,
  referenceSites,
  compression: 'lz77',
  baselineStoredLength: stored,
  decodedLength: decoded,
  description,
  knownNonReferenceSites
})

const rawRoot = (
  symbol: string,
  offset: number,
  referenceSites: readonly number[],
  length: number,
  description: string,
  knownNonReferenceSites: readonly number[] = []
): TitleScreenRoot => ({
  symbol,
  baselineAddress: (0x0800_0000 + offset) >>> 0,
  referenceSites,
  compression: 'raw',
  baselineStoredLength: length,
  decodedLength: length,
  description,
  knownNonReferenceSites
})

const assets: Record<TitleScreenAssetDefinition['id'], TitleScreenAssetDefinition> = {
  pokemonLogo: {
    id: 'pokemonLogo',
    label: 'Pokémon logo',
    root: lzRoot(
      'gTitleScreenPokemonLogoGfx',
      0x00dd_e690,
      [0x000a_a94c],
      5889,
      0x4000,
      '256 8bpp tiles used by the affine BG2 Pokémon logo.',
      [0x0049_77dc, 0x0049_ac20]
    ),
    bpp: 8,
    width: 256,
    height: 64,
    tileCapacity: 256,
    role: 'affine-bg',
    storageLayout: 'row-major'
  },
  rayquaza: {
    id: 'rayquaza',
    label: 'Rayquaza silhouette',
    root: {
      ...lzRoot(
        'sTitleScreenRayquazaGfx',
        0x0053_f058,
        [0x000a_a95c],
        2018,
        0x2000,
        'Retail uses 256 4bpp tiles; BG0 character memory safely permits the audited 512-tile expansion.'
      ),
      allowedDecodedLengths: [0x2000, 0x4000]
    },
    bpp: 4,
    width: 128,
    height: 128,
    tileCapacity: 512,
    role: 'text-bg',
    storageLayout: 'row-major'
  },
  clouds: {
    id: 'clouds',
    label: 'Clouds',
    root: {
      ...lzRoot(
        'sTitleScreenCloudsGfx',
        0x0053_fc8c,
        [0x000a_a96c],
        739,
        0x0e00,
        'Retail uses 112 4bpp tiles; BG1 character memory safely permits the audited 128-tile expansion.'
      ),
      allowedDecodedLengths: [0x0e00, 0x1000]
    },
    bpp: 4,
    width: 128,
    height: 56,
    tileCapacity: 128,
    role: 'text-bg',
    storageLayout: 'row-major'
  },
  emeraldVersion: {
    id: 'emeraldVersion',
    label: 'Emerald Version banner',
    root: lzRoot(
      'gTitleScreenEmeraldVersionGfx',
      0x00dd_fd94,
      [0x0054_0048],
      1587,
      0x1000,
      '64 8bpp tiles ordered as the left and right 64x32 OBJ sprites.',
      [0x005b_3f0c]
    ),
    bpp: 8,
    width: 128,
    height: 32,
    tileCapacity: 64,
    role: 'sprite',
    storageLayout: 'two-64x32-sprites'
  },
  pressStartCopyright: {
    id: 'pressStartCopyright',
    label: 'Press Start and copyright',
    root: lzRoot(
      'gTitleScreenPressStartGfx',
      0x00de_03e8,
      [0x0054_00f0],
      601,
      0x0600,
      '48 4bpp tiles; ten 32x8 OBJ frames begin at tile offsets 1, 5, …, 37.'
    ),
    bpp: 4,
    width: 160,
    height: 24,
    tileCapacity: 48,
    role: 'sprite',
    storageLayout: 'ten-32x8-sprites'
  },
  shine: {
    id: 'shine',
    label: 'Logo shine mask',
    root: lzRoot(
      'sTitleScreenLogoShineGfx',
      0x0053_fb3c,
      [0x0054_013c],
      335,
      0x0800,
      '64 4bpp tiles used as a 64x64 OBJ-window mask over the Pokémon logo.'
    ),
    bpp: 4,
    width: 64,
    height: 64,
    tileCapacity: 64,
    role: 'obj-window',
    storageLayout: 'row-major'
  }
}

const tilemaps: Record<TitleScreenTilemapDefinition['id'], TitleScreenTilemapDefinition> = {
  pokemonLogo: {
    id: 'pokemonLogo',
    label: 'Pokémon logo affine map',
    root: lzRoot(
      'gTitleScreenPokemonLogoTilemap',
      0x00de_0644,
      [0x000a_a950],
      386,
      0x0400,
      '32x32 affine map: one unsigned tile id per cell, without flips or palette bits.'
    ),
    kind: 'affine8',
    width: 32,
    height: 32,
    assetId: 'pokemonLogo'
  },
  rayquaza: {
    id: 'rayquaza',
    label: 'Rayquaza text map',
    root: lzRoot(
      'sTitleScreenRayquazaTilemap',
      0x0053_f83c,
      [0x000a_a964],
      768,
      0x0800,
      '32x32 text BG map with 16-bit tile, flip, and palette entries.'
    ),
    kind: 'text16',
    width: 32,
    height: 32,
    assetId: 'rayquaza',
    // Bank 5 is source-audited unused by the retail logo; bank 14 is the
    // stock shared Rayquaza/cloud bank and keeps its runtime pulse colour.
    allowedPaletteBanks: [5, 14]
  },
  clouds: {
    id: 'clouds',
    label: 'Clouds text map',
    root: lzRoot(
      'gTitleScreenCloudsTilemap',
      0x00dd_e458,
      [0x000a_a974],
      567,
      0x0800,
      '32x32 text BG map with 16-bit tile, flip, and palette entries.',
      [0x0070_2320]
    ),
    kind: 'text16',
    width: 32,
    height: 32,
    assetId: 'clouds',
    allowedPaletteBanks: [5, 14]
  }
}

const palettes: Record<TitleScreenPaletteDefinition['id'], TitleScreenPaletteDefinition> = {
  combined: {
    id: 'combined',
    label: 'Combined BG palette',
    root: rawRoot(
      'gTitleScreenBgPalettes',
      0x00dd_e258,
      [0x000a_a958],
      0x01e0,
      '224-entry logo palette region (retail art leaves bank 5 unused), followed by the 16-colour Rayquaza/cloud bank 14.',
      [0x0057_c558, 0x0057_c560, 0x0057_c568]
    ),
    colorCount: 240,
    baseIndex: 0,
    role: 'backgrounds'
  },
  version: {
    id: 'version',
    label: 'Emerald Version palette',
    root: rawRoot(
      'gTitleScreenEmeraldVersionPal',
      0x00dd_e438,
      [0x000a_a98c],
      0x20,
      'Sixteen OBJ colours loaded at sprite palette index 0.'
    ),
    colorCount: 16,
    baseIndex: 0,
    role: 'version-sprite'
  },
  prompt: {
    id: 'prompt',
    label: 'Prompt and shine palette',
    root: rawRoot(
      'gTitleScreenPressStartPal',
      0x00de_03c8,
      [0x0054_0100],
      0x20,
      'Sixteen OBJ colours shared by Press Start, copyright, and the logo-shine mask.'
    ),
    colorCount: 16,
    baseIndex: 0,
    role: 'prompt-and-shine'
  }
}

export const EMERALD_US_TITLE_SCREEN_PROFILE: TitleScreenProfileDefinition = {
  identity: EMERALD_US_IDENTITY,
  assets,
  tilemaps,
  palettes,
  provenance: {
    source: 'https://github.com/pret/pokeemerald',
    commit: '9a83a2bbe8e097e62c00f1dbd56849766775d7b6',
    retrieved: '2026-08-16'
  }
}
