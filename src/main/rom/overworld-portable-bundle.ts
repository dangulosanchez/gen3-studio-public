import type { OverworldCharacterExportRequest } from '@gen3/contracts'
import { encodeIndexed4bppPngDataUrl } from '@gen3/gba-graphics'
import type { RomImage } from '@gen3/rom-core'
import type { MapProfileDefinition } from '@gen3/rom-maps'
import {
  OVERWORLD_EXPORT_FRAME_COUNT,
  OVERWORLD_EXPORT_FRAME_HEIGHT,
  OVERWORLD_EXPORT_FRAME_ROLES,
  OVERWORLD_EXPORT_FRAME_WIDTH,
  prepareOverworldCharacterExport,
  type PreparedOverworldCharacterExport
} from './overworld-export'
import {
  createStoredZip,
  renderJascPalette,
  renderPokeemeraldHorizontalSheet,
  utf8,
  type ZipEntry
} from './overworld-decomp-export'

const SHEET_PATH = 'sheet.png'
const PALETTE_PATH = 'palette.pal'
const RECIPE_PATH = 'character.overworld.json'
const README_PATH = 'README.md'
const MANIFEST_PATH = 'manifest.json'

export interface OverworldPortableBundleManifest {
  readonly schema: 'gen3-studio.overworld-character-bundle'
  readonly version: 1
  readonly character: {
    readonly graphicsId: number
    readonly label: string
    readonly romSha256: string
  }
  readonly frame: {
    readonly width: number
    readonly height: number
    readonly count: number
    readonly bitDepth: 4
    readonly colorType: 'indexed'
    readonly transparentPaletteIndex: 0
    readonly eastFacing: 'mirror-of-west-at-runtime'
  }
  readonly palette: {
    readonly tag: number
    readonly slot: number
    readonly encoding: 'bgr555'
    readonly colors: readonly number[]
    readonly file: typeof PALETTE_PATH
    readonly fileFormat: 'JASC-PAL'
  }
  readonly files: {
    readonly sheet: typeof SHEET_PATH
    readonly frames: readonly string[]
    readonly palette: typeof PALETTE_PATH
    readonly recipe: typeof RECIPE_PATH
    readonly readme: typeof README_PATH
  }
}

export interface PreparedOverworldPortableBundle {
  readonly baseName: string
  readonly zip: Uint8Array
  readonly manifest: OverworldPortableBundleManifest
  readonly framePaths: readonly string[]
}

/**
 * Builds the engine-agnostic per-character archive: every frame as its own
 * indexed PNG, the full sheet, the palette as a JASC .pal file, and the
 * studio's own lossless recipe so another Emerald hack opened in this app can
 * import the character with "Open recipe" and apply it directly.
 */
export function prepareOverworldPortableBundle(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: OverworldCharacterExportRequest
): PreparedOverworldPortableBundle {
  const artifact = prepareOverworldCharacterExport(rom, profile, request)
  return buildOverworldPortableBundle(artifact, request)
}

/** Pure archive builder used by focused tests after provenance is resolved. */
export function buildOverworldPortableBundle(
  artifact: PreparedOverworldCharacterExport,
  request: OverworldCharacterExportRequest
): PreparedOverworldPortableBundle {
  const framePaths = OVERWORLD_EXPORT_FRAME_ROLES.map(
    (role, index) => `frames/${String(index).padStart(2, '0')}-${role}.png`
  )
  const manifest: OverworldPortableBundleManifest = {
    schema: 'gen3-studio.overworld-character-bundle',
    version: 1,
    character: {
      graphicsId: artifact.recipe.source.graphicsId,
      label: artifact.recipe.source.graphicLabel,
      romSha256: artifact.recipe.source.digest.value
    },
    frame: {
      width: OVERWORLD_EXPORT_FRAME_WIDTH,
      height: OVERWORLD_EXPORT_FRAME_HEIGHT,
      count: OVERWORLD_EXPORT_FRAME_COUNT,
      bitDepth: 4,
      colorType: 'indexed',
      transparentPaletteIndex: 0,
      eastFacing: 'mirror-of-west-at-runtime'
    },
    palette: {
      tag: request.paletteTag,
      slot: request.paletteSlot,
      encoding: 'bgr555',
      colors: [...request.paletteColors],
      file: PALETTE_PATH,
      fileFormat: 'JASC-PAL'
    },
    files: {
      sheet: SHEET_PATH,
      frames: framePaths,
      palette: PALETTE_PATH,
      recipe: RECIPE_PATH,
      readme: README_PATH
    }
  }

  const zipEntries: ZipEntry[] = [
    { path: README_PATH, data: utf8(renderReadme(manifest)) },
    { path: MANIFEST_PATH, data: utf8(`${JSON.stringify(manifest, null, 2)}\n`) },
    { path: SHEET_PATH, data: renderPokeemeraldHorizontalSheet(request) },
    ...framePaths.map((path, index) => ({
      path,
      data: renderIndexedFramePng(request, index)
    })),
    { path: PALETTE_PATH, data: utf8(renderJascPalette(request.paletteColors)) },
    { path: RECIPE_PATH, data: utf8(artifact.recipeJson) }
  ]

  return {
    baseName: `${artifact.baseName}-bundle`,
    zip: createStoredZip(zipEntries),
    manifest,
    framePaths
  }
}

/** One 16x32 frame as an indexed 4bpp PNG so palette-slot choices survive. */
export function renderIndexedFramePng(
  request: OverworldCharacterExportRequest,
  frameIndex: number
): Uint8Array {
  const frame = request.frames[frameIndex]
  if (!frame) throw new RangeError(`Frame ${frameIndex} is out of range`)
  const dataUrl = encodeIndexed4bppPngDataUrl(
    OVERWORLD_EXPORT_FRAME_WIDTH,
    OVERWORLD_EXPORT_FRAME_HEIGHT,
    [...frame],
    request.paletteColors,
    0
  )
  return Uint8Array.from(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
}

function renderReadme(manifest: OverworldPortableBundleManifest): string {
  const frameList = manifest.files.frames.map((path) => `- \`${path}\``).join('\n')
  return `# ${manifest.character.label} — overworld character bundle

Exported from graphics ID ${manifest.character.graphicsId} by Gen III Studio.

## To put this character in another Emerald hack

Open the target ROM in Gen III Studio, open the Overworld editor, pick any
standard nine-frame human, and use **Open recipe** with
\`${manifest.files.recipe}\`. The recipe carries the exact indexed pixels and
palette colors; Preview/Apply writes them into the target ROM.

## Contents

- \`${manifest.files.sheet}\` — all ${manifest.frame.count} frames left to right
  (indexed 4bpp, palette index 0 transparent), the pokeemerald sheet layout
- per-frame PNGs, indexed 4bpp, ${manifest.frame.width}x${manifest.frame.height}:
${frameList}
- \`${manifest.files.palette}\` — the 16-color palette in JASC-PAL format
  (palette tag 0x${manifest.palette.tag.toString(16).toUpperCase()}, OBJ slot ${manifest.palette.slot})
- \`${manifest.files.recipe}\` — the lossless Gen III Studio recipe
- \`manifest.json\` — everything above as machine-readable data

East-facing frames are not files: the game mirrors the west frames at runtime.
`
}
