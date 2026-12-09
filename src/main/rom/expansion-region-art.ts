import { randomUUID } from 'node:crypto'
import {
  describeRegionMapGraphics,
  planRegionMapPaletteWrite,
  planRegionMapTilemapCells,
  planRegionMapTilesWrite,
  readRegionMapPaletteColors,
  readRegionMapSheetIndices,
  readRegionMapTilemapEntries,
  REGION_MAP_VARIANTS,
  requireRegionMapVariant,
  type RegionMapGraphicsPlan,
  type RegionMapGraphicsTarget
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectRegionArtEditRequest,
  ProjectRegionArtView
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A region map's artwork — the sheet, the tilemap and the palette.
 *
 * Three files, and unlike every other graphics domain in this backend **the
 * palette is safe to write**. Each `.pal` here is named by exactly one
 * declaration in `region_map.c`, so changing Hoenn's recolours Hoenn and
 * nothing else. That is the opposite of an overworld sprite, where 65 of them
 * share one tag and the writer refuses.
 *
 * Two facts the panel has to show rather than quietly honour:
 *
 * **The build ships fewer tiles than the sheet holds.** Hoenn's `map.png` is
 * 240 tiles and its INCGFX line says `-num_tiles 233`, so the last seven are
 * pixels the game never reads. A write that lands art there is not refused —
 * it is reported, because the fix is to change the declaration, not the art.
 *
 * **The Pokédex area screen is a different picture.** It has its own sheet,
 * its own palette and its own `-num_tiles 232`, and replacing the Pokénav map
 * leaves it alone. Somebody who redraws Hoenn and then opens the Pokédex would
 * otherwise think the write half-failed.
 */
export const REGION_ART_UNAVAILABLE: ProjectRegionArtView = {
  status: 'unavailable',
  reason: "A region map's artwork is a project's PNG; this session is a ROM",
  variants: [],
  art: null,
  indicesBase64: '',
  paletteBase64: '',
  tilemapBase64: ''
}

export function readRegionArtForProject(
  session: ExpansionDocumentSession,
  variant?: string
): ProjectRegionArtView {
  let target: RegionMapGraphicsTarget
  try {
    target = describeRegionMapGraphics(
      session.rootPath,
      variant === undefined ? {} : { variant: requireRegionMapVariant(variant) }
    )
  } catch (cause) {
    return {
      ...REGION_ART_UNAVAILABLE,
      reason: cause instanceof Error ? cause.message : "This region map's artwork could not be read"
    }
  }

  return {
    status: 'ready',
    reason: '',
    variants: REGION_MAP_VARIANTS.map(({ key, label }) => ({ key, label })),
    art: {
      variant: target.variant.key,
      tilesPath: target.tiles.sourcePath,
      tilemapPath: target.tilemap.sourcePath,
      palettePath: target.palette.sourcePath,
      sheetWidth: target.sheetWidth,
      sheetHeight: target.sheetHeight,
      sheetTileCount: target.sheetTileCount,
      declaredTileCount: target.declaredTileCount,
      tileCount: target.tileCount,
      unusedTileCount: target.unusedTileCount,
      maxTileId: target.maxTileId,
      tilemapWidth: target.tilemapWidth,
      tilemapHeight: target.tilemapHeight,
      paletteColorCount: target.paletteColorCount,
      paletteBaseIndex: target.paletteBaseIndex,
      bitDepth: target.bitDepth,
      sheetPaletteMirrorsPalette: target.sheetPaletteMirrorsPalette,
      pokedexCounterpart: target.pokedexCounterpart,
      notes: [...target.notes]
    },
    indicesBase64: base64(readRegionMapSheetIndices(target)),
    paletteBase64: base64(readRegionMapPaletteColors(target)),
    tilemapBase64: base64(readRegionMapTilemapEntries(target))
  }
}

export function previewProjectRegionArtEdit(
  session: ExpansionDocumentSession,
  request: ProjectRegionArtEditRequest
): ChangeSetPreview {
  const target = describeRegionMapGraphics(
    session.rootPath,
    request.variant === undefined ? {} : { variant: requireRegionMapVariant(request.variant) }
  )

  const plan = planFor(session, target, request.edit)
  const id = randomUUID()
  if (!plan.unchanged) session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: differingBytes(plan.before, plan.after),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That file already says what you asked for' : null,
    patches: [],
    files: [
      {
        path: plan.sourcePath,
        // The notes carry what a person needs before applying: art landing in
        // tiles the build drops, or a sheet whose own PLTE now disagrees with
        // the palette file.
        summary: plan.notes.length > 0 ? plan.notes.join('; ') : plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function differingBytes(beforeValue: string | Uint8Array, afterValue: string | Uint8Array): number {
  const before = typeof beforeValue === 'string' ? Buffer.from(beforeValue, 'utf8') : beforeValue
  const after = typeof afterValue === 'string' ? Buffer.from(afterValue, 'utf8') : afterValue
  let changed = Math.abs(before.length - after.length)
  for (let at = 0; at < Math.min(before.length, after.length); at += 1) {
    if (before[at] !== after[at]) changed += 1
  }
  return changed
}

function planFor(
  session: ExpansionDocumentSession,
  target: RegionMapGraphicsTarget,
  edit: ProjectRegionArtEditRequest['edit']
): RegionMapGraphicsPlan {
  switch (edit.kind) {
    case 'tiles': {
      const indices = bytes(edit.indicesBase64)
      if (indices.length !== edit.width * edit.height) {
        throw new Error(
          `That image says it is ${edit.width}×${edit.height} but carries ${indices.length} pixels, not ${edit.width * edit.height}`
        )
      }
      return planRegionMapTilesWrite(
        session.rootPath,
        { width: edit.width, height: edit.height, indices },
        { target }
      )
    }

    case 'palette':
      return planRegionMapPaletteWrite(session.rootPath, bytes(edit.colorsBase64), { target })

    case 'tilemap':
      return planRegionMapTilemapCells(session.rootPath, edit.cells, { target })
  }
}

function base64(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
}

function bytes(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, 'base64'))
}
