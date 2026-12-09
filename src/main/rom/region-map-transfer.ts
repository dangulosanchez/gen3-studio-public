import { createHash } from 'node:crypto'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import { composeTilemap8bppRgba, decodeBgr555 } from '@gen3/gba-graphics/tiles'
import { RomImage } from '@gen3/rom-core'
import { inspectGbaHeader, matchRomProfile } from '@gen3/rom-profiles'
import {
  MAP_PROFILE_REGISTRY,
  readRegionMap,
  readRegionMapSections,
  type MapProfileDefinition,
  type RegionMapGraphics
} from '@gen3/rom-maps'
import { createStoredZip, utf8, type ZipEntry } from './overworld-decomp-export'

/**
 * Carrying a region map background between two ROMs.
 *
 * The donor half: another .gba is read through the same profile matching and
 * anchored readers as the open ROM, so a donor that relocated its streams
 * still resolves, and a file that is not a known Gen III shape is refused with
 * a reason rather than mis-read. What comes back is `RegionMapGraphics` —
 * bytes exactly as the donor stores them — which `withDonorGraphics` turns
 * into a draft for the ordinary staged write path. Nothing here writes.
 *
 * The bundle half: the open ROM's background as a portable zip. Two audiences
 * at once — the composed PNG and tile sheet are for people, and the raw
 * tilemap plus the lossless manifest are for tools, including this one: the
 * sheet + raw pair re-imports through the existing "Sheet + tilemap" path.
 */
export class RegionMapDonorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapDonorError'
  }
}

export interface RegionMapDonorRead {
  readonly graphics: RegionMapGraphics
  /**
   * How the donor's *semantic* half compares to the open ROM's.
   *
   * The transfer deliberately moves artwork only — redrawing Hoenn does not
   * move where the cursor thinks Rustboro is — but the user deciding that
   * deserves to know whether the donor's MAPSEC grid agrees, so the notes say
   * so instead of leaving it to be discovered in play.
   */
  readonly notes: readonly string[]
}

/** Reads a donor ROM's region map background, for import into `target`. */
export function readRegionMapDonor(
  donorBytes: Uint8Array,
  target: { readonly image: RomImage; readonly profile: MapProfileDefinition }
): RegionMapDonorRead {
  let donorImage: RomImage
  try {
    donorImage = RomImage.from(donorBytes)
  } catch (cause) {
    throw new RegionMapDonorError(
      cause instanceof Error ? cause.message : 'That file could not be read as a ROM'
    )
  }

  const donorMatch = matchRomProfile(inspectGbaHeader(donorImage))
  const donorProfile = donorMatch.id ? MAP_PROFILE_REGISTRY.get(donorMatch.id) : undefined
  if (!donorProfile) {
    throw new RegionMapDonorError(
      donorMatch.reasons[0] ?? 'That file is not a ROM this tool has a region map profile for'
    )
  }

  const donor = readRegionMap(donorImage, donorProfile)
  if (!donor.graphics) {
    throw new RegionMapDonorError(
      donor.issues[0]?.detail ?? 'The donor ROM has no readable region map background'
    )
  }

  return { graphics: donor.graphics, notes: semanticNotes(donorImage, donorProfile, target) }
}

function semanticNotes(
  donorImage: RomImage,
  donorProfile: MapProfileDefinition,
  target: { readonly image: RomImage; readonly profile: MapProfileDefinition }
): string[] {
  const notes: string[] = []

  const donorLayout = readRegionMap(donorImage, donorProfile).layout
  const targetLayout = readRegionMap(target.image, target.profile).layout

  if (donorLayout && targetLayout && donorLayout.grid.length === targetLayout.grid.length) {
    let differing = 0
    for (let cell = 0; cell < donorLayout.grid.length; cell += 1) {
      if (donorLayout.grid[cell] !== targetLayout.grid[cell]) differing += 1
    }
    notes.push(
      differing === 0
        ? 'The donor’s MAPSEC grid matches this ROM’s cell for cell.'
        : `The donor’s MAPSEC grid differs in ${differing} of ${targetLayout.grid.length} cells. ` +
            'Only artwork is transferred; this ROM’s grid stays as it is and is editable in the Sections panel.'
    )
  }

  const donorSections = readRegionMapSections(donorImage, donorProfile).sections
  const targetSections = readRegionMapSections(target.image, target.profile).sections
  const compared = Math.min(donorSections.length, targetSections.length)
  let renamed = 0
  for (let id = 0; id < compared; id += 1) {
    const a = donorSections[id]
    const b = targetSections[id]
    if (!a || !b) continue
    if (a.name !== b.name) renamed += 1
  }
  if (renamed > 0) {
    notes.push(
      `${renamed} section name${renamed === 1 ? '' : 's'} differ between the two ROMs and ` +
        'are not transferred.'
    )
  }

  return notes
}

const SHEET_COLUMNS = 16

export interface RegionMapBundle {
  readonly zip: Uint8Array
  readonly entryNames: readonly string[]
}

/** The open ROM's region map background as a portable zip. */
export function buildRegionMapBundle(
  image: RomImage,
  profile: MapProfileDefinition,
  romFileName: string
): RegionMapBundle {
  const result = readRegionMap(image, profile)
  const graphics = result.graphics
  if (!graphics) {
    throw new RegionMapDonorError(
      result.issues[0]?.detail ?? 'This ROM has no readable region map background'
    )
  }

  const composed = composeTilemap8bppRgba(
    graphics.tiles,
    graphics.tilemap,
    graphics.tilemapWidth,
    graphics.tilemapHeight,
    graphics.palette,
    graphics.paletteBaseIndex
  )
  const composedPng = pngBytes(
    encodeRgbaPngDataUrl(graphics.tilemapWidth * 8, graphics.tilemapHeight * 8, composed)
  )

  // The sheet is the same compositor over an identity tilemap, so the sheet
  // and the composed map cannot disagree about what a tile looks like.
  const sheetRows = Math.ceil(graphics.tileCount / SHEET_COLUMNS)
  const identity = new Uint8Array(SHEET_COLUMNS * sheetRows)
  for (let tile = 0; tile < graphics.tileCount; tile += 1) identity[tile] = tile
  const sheetPng = pngBytes(
    encodeRgbaPngDataUrl(
      SHEET_COLUMNS * 8,
      sheetRows * 8,
      composeTilemap8bppRgba(
        graphics.tiles,
        identity,
        SHEET_COLUMNS,
        sheetRows,
        graphics.palette,
        graphics.paletteBaseIndex
      )
    )
  )

  const colors: number[] = []
  for (let index = 0; index * 2 + 1 < graphics.palette.length; index += 1) {
    colors.push(graphics.palette[index * 2] | (graphics.palette[index * 2 + 1] << 8))
  }

  const manifest = {
    format: 'gen3-region-map',
    version: 1,
    tileCount: graphics.tileCount,
    tilemapWidth: graphics.tilemapWidth,
    tilemapHeight: graphics.tilemapHeight,
    paletteBaseIndex: graphics.paletteBaseIndex,
    /** 8bpp pixels exactly as the ROM stores them: absolute BG palette indices. */
    tilesBase64: Buffer.from(graphics.tiles).toString('base64'),
    /** One byte per cell, row-major, `tilemapWidth` cells per row. */
    tilemapBase64: Buffer.from(graphics.tilemap).toString('base64'),
    /** Raw little-endian BGR555 pairs. */
    paletteBase64: Buffer.from(graphics.palette).toString('base64'),
    rom: {
      fileName: romFileName,
      sha256: createHash('sha256').update(image.exportBytes()).digest('hex')
    }
  }

  const entries: ZipEntry[] = [
    { path: 'README.md', data: utf8(bundleReadme(graphics)) },
    { path: 'manifest.json', data: utf8(`${JSON.stringify(manifest, null, 2)}\n`) },
    { path: 'region-map.png', data: composedPng },
    { path: 'tiles.png', data: sheetPng },
    { path: 'tilemap.raw', data: graphics.tilemap.slice() },
    { path: 'palette.pal', data: utf8(jascPalette(colors)) }
  ]

  if (result.layout) {
    // Informational: the semantic half travels for reference, and nothing
    // imports it — the grid is this tool's to edit, never a transfer's to guess.
    entries.push({ path: 'mapsec-grid.raw', data: result.layout.grid.slice() })
  }

  return { zip: createStoredZip(entries), entryNames: entries.map((entry) => entry.path) }
}

function pngBytes(dataUrl: string): Uint8Array {
  return Uint8Array.from(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
}

/** JASC-PAL text for however many colours the region palette holds. */
function jascPalette(colors: readonly number[]): string {
  const lines = colors.map((color) => {
    const { r, g, b } = decodeBgr555(color)
    return `${r} ${g} ${b}`
  })
  return `JASC-PAL\n0100\n${colors.length}\n${lines.join('\n')}\n`
}

function bundleReadme(graphics: RegionMapGraphics): string {
  return `# Region map background

Exported by Gen III Studio from a Game Boy Advance ROM.

- \`region-map.png\` — the composed ${graphics.tilemapWidth * 8}×${graphics.tilemapHeight * 8} background, as the game draws it.
- \`tiles.png\` — the ${graphics.tileCount} 8bpp tiles as a ${SHEET_COLUMNS}-wide sheet.
- \`tilemap.raw\` — one byte per cell, row-major, ${graphics.tilemapWidth} cells per row, naming a tile in the sheet.
- \`palette.pal\` — the background palette as JASC-PAL. In the ROM it loads at BG palette index ${graphics.paletteBaseIndex}.
- \`mapsec-grid.raw\` — the 28×15 MAPSEC id grid the in-game cursor reads, for reference. It is separate data the artwork transfer never touches.
- \`manifest.json\` — the same background losslessly: the stored 8bpp pixel, tilemap, and palette bytes as base64, plus which ROM it came from.

## Bringing it back into a ROM

In Gen III Studio, open the target ROM, then World / Region Map → Artwork →
Replace the whole background:

- **From a ROM** reads another .gba directly — no files from this bundle needed.
- **Sheet + tilemap** takes \`tiles.png\` and \`tilemap.raw\` (${graphics.tilemapWidth} cells per row).

Both stage a reviewable change; nothing is written until it is applied.
`
}
