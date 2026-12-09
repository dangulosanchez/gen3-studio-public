import { createHash } from 'node:crypto'
import {
  overworldCharacterRecipeSchema,
  type OverworldCharacterExportRequest,
  type OverworldCharacterRecipe
} from '@gen3/contracts'
import { decodeBgr555, encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import type { RomImage } from '@gen3/rom-core'
import { readObjectGraphicsInventory, type MapProfileDefinition } from '@gen3/rom-maps'
import { emeraldOverworldLabel } from './overworld-labels'

export const OVERWORLD_EXPORT_FRAME_WIDTH = 16
export const OVERWORLD_EXPORT_FRAME_HEIGHT = 32
export const OVERWORLD_EXPORT_FRAME_COUNT = 9
export const OVERWORLD_EXPORT_SHEET_COLUMNS = 3
export const OVERWORLD_EXPORT_SHEET_ROWS = 3
export const MAX_OVERWORLD_RECIPE_BYTES = 2 * 1024 * 1024

export const OVERWORLD_EXPORT_FRAME_ROLES = [
  'face-south',
  'face-north',
  'face-west',
  'walk-south-a',
  'walk-south-b',
  'walk-north-a',
  'walk-north-b',
  'walk-west-a',
  'walk-west-b'
] as const

export class OverworldExportUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OverworldExportUnavailableError'
  }
}

export interface PreparedOverworldCharacterExport {
  readonly baseName: string
  readonly recipe: OverworldCharacterRecipe
  readonly recipeJson: string
  readonly png: Uint8Array
  readonly sheetWidth: number
  readonly sheetHeight: number
}

/**
 * Resolves source provenance and builds both portable character artifacts.
 *
 * The request contains renderer-owned draft values only. Graphic identity,
 * palette-table identity, profile identity, and the ROM digest are all derived
 * here from the immutable main-process image. No operation or ChangeSet is
 * created, so exporting cannot modify document history or ROM bytes.
 */
export function prepareOverworldCharacterExport(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: OverworldCharacterExportRequest
): PreparedOverworldCharacterExport {
  const inventory = readObjectGraphicsInventory(rom, profile)
  const graphic = inventory.entries.find((candidate) => candidate.graphicsId === request.graphicsId)
  if (!graphic) {
    throw new OverworldExportUnavailableError(
      `Overworld graphics ID ${request.graphicsId} is not a decodable static descriptor.`
    )
  }
  if (
    graphic.rig !== 'standard-human-16x32' ||
    graphic.width !== OVERWORLD_EXPORT_FRAME_WIDTH ||
    graphic.height !== OVERWORLD_EXPORT_FRAME_HEIGHT ||
    graphic.frames.length !== OVERWORLD_EXPORT_FRAME_COUNT
  ) {
    throw new OverworldExportUnavailableError(
      `Overworld graphics ID ${request.graphicsId} does not use the proven nine-frame 16x32 rig.`
    )
  }

  // Runtime tag lookup uses the first matching palette-table entry. Preserve
  // that rule in provenance rather than attaching an arbitrary duplicate.
  const palette = inventory.palettes.find((candidate) => candidate.tag === request.paletteTag)
  if (!palette) {
    throw new OverworldExportUnavailableError(
      `Overworld palette tag 0x${request.paletteTag.toString(16).padStart(4, '0')} was not found.`
    )
  }
  if (!palette.paletteSlots.includes(request.paletteSlot)) {
    throw new OverworldExportUnavailableError(
      `Palette tag 0x${request.paletteTag.toString(16).padStart(4, '0')} is not paired with OBJ slot ${request.paletteSlot} in this ROM.`
    )
  }

  const graphicLabel = emeraldOverworldLabel(request.graphicsId)
  const recipe = createOverworldCharacterRecipe(request, {
    profileId: profile.identity.id,
    graphicLabel,
    romSha256: createHash('sha256').update(rom.exportBytes()).digest('hex'),
    paletteTableIndex: palette.tableIndex
  })
  const png = renderOverworldCharacterSheet(request)

  return {
    baseName: safeBaseName(request.graphicsId, graphicLabel),
    recipe,
    recipeJson: `${JSON.stringify(recipe, null, 2)}\n`,
    png,
    sheetWidth: OVERWORLD_EXPORT_FRAME_WIDTH * OVERWORLD_EXPORT_SHEET_COLUMNS,
    sheetHeight: OVERWORLD_EXPORT_FRAME_HEIGHT * OVERWORLD_EXPORT_SHEET_ROWS
  }
}

interface OverworldExportProvenance {
  readonly profileId: string
  readonly graphicLabel: string
  readonly romSha256: string
  readonly paletteTableIndex: number
}

/** Builds the lossless representation separately so its schema is unit-testable. */
export function createOverworldCharacterRecipe(
  request: OverworldCharacterExportRequest,
  provenance: OverworldExportProvenance
): OverworldCharacterRecipe {
  return overworldCharacterRecipeSchema.parse({
    schema: 'gen3-studio.overworld-character',
    version: 1,
    source: {
      profileId: provenance.profileId,
      graphicsId: request.graphicsId,
      graphicLabel: provenance.graphicLabel,
      digest: {
        algorithm: 'sha256',
        scope: 'rom-image',
        value: provenance.romSha256
      }
    },
    rig: 'standard-human-16x32',
    dimensions: {
      width: OVERWORLD_EXPORT_FRAME_WIDTH,
      height: OVERWORLD_EXPORT_FRAME_HEIGHT
    },
    palette: {
      tag: request.paletteTag,
      slot: request.paletteSlot,
      sourceTableIndex: provenance.paletteTableIndex,
      encoding: 'bgr555',
      colors: [...request.paletteColors]
    },
    frames: request.frames.map((pixels, index) => ({
      index,
      role: OVERWORLD_EXPORT_FRAME_ROLES[index],
      encoding: 'row-major-4bpp-indices',
      pixels: [...pixels]
    })),
    ...(request.residualFrames
      ? { residualFrames: request.residualFrames.map((pixels) => [...pixels]) }
      : {}),
    ...(request.components
      ? {
          components: request.components.map((component) => ({
            ...component,
            ...(component.provenance ? { provenance: { ...component.provenance } } : {}),
            ...(component.palette
              ? {
                  palette: {
                    ...component.palette,
                    paletteRoles: [...component.palette.paletteRoles],
                    sourcePaletteColors: component.palette.sourcePaletteColors
                      ? [...component.palette.sourcePaletteColors]
                      : null
                  }
                }
              : {}),
            ...(component.layers
              ? {
                  layers: component.layers.map((layer) => ({
                    frameIndex: layer.frameIndex,
                    pixels: [...layer.pixels]
                  }))
                }
              : {})
          }))
        }
      : {})
  })
}

/** Strictly parses a bounded v1 recipe selected by the main process. */
export function parseOverworldCharacterRecipeText(text: string): OverworldCharacterRecipe {
  if (Buffer.byteLength(text, 'utf8') > MAX_OVERWORLD_RECIPE_BYTES) {
    throw new OverworldExportUnavailableError(
      `Character recipes may not exceed ${MAX_OVERWORLD_RECIPE_BYTES} bytes.`
    )
  }

  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new OverworldExportUnavailableError('The selected file is not valid JSON.')
  }

  const parsed = overworldCharacterRecipeSchema.safeParse(value)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'recipe'}: ${issue.message}`)
      .join('; ')
    throw new OverworldExportUnavailableError(
      `The selected file is not a valid v1 recipe. ${detail}`
    )
  }
  return parsed.data
}

/** Renders nine draft frames row-major into an unscaled 48x96 RGBA PNG. */
export function renderOverworldCharacterSheet(
  request: OverworldCharacterExportRequest
): Uint8Array {
  const sheetWidth = OVERWORLD_EXPORT_FRAME_WIDTH * OVERWORLD_EXPORT_SHEET_COLUMNS
  const sheetHeight = OVERWORLD_EXPORT_FRAME_HEIGHT * OVERWORLD_EXPORT_SHEET_ROWS
  const rgba = new Uint8Array(sheetWidth * sheetHeight * 4)

  for (let frameIndex = 0; frameIndex < OVERWORLD_EXPORT_FRAME_COUNT; frameIndex += 1) {
    const frame = request.frames[frameIndex]
    const originX = (frameIndex % OVERWORLD_EXPORT_SHEET_COLUMNS) * OVERWORLD_EXPORT_FRAME_WIDTH
    const originY =
      Math.floor(frameIndex / OVERWORLD_EXPORT_SHEET_COLUMNS) * OVERWORLD_EXPORT_FRAME_HEIGHT

    for (let y = 0; y < OVERWORLD_EXPORT_FRAME_HEIGHT; y += 1) {
      for (let x = 0; x < OVERWORLD_EXPORT_FRAME_WIDTH; x += 1) {
        const paletteIndex = frame[y * OVERWORLD_EXPORT_FRAME_WIDTH + x]
        const destination = ((originY + y) * sheetWidth + originX + x) * 4
        if (paletteIndex === 0) continue

        const { r, g, b } = decodeBgr555(request.paletteColors[paletteIndex])
        rgba[destination] = r
        rgba[destination + 1] = g
        rgba[destination + 2] = b
        rgba[destination + 3] = 0xff
      }
    }
  }

  const dataUrl = encodeRgbaPngDataUrl(sheetWidth, sheetHeight, rgba)
  return Uint8Array.from(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
}

function safeBaseName(graphicsId: number, label: string): string {
  const slug = label
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .toLocaleLowerCase()
  return `overworld-${graphicsId}-${slug || 'character'}`
}
