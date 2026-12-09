import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  describeLayoutCoverage,
  emitJson,
  planRegionLayoutRectangle,
  readLayoutGridCells,
  requireRegionMapVariant,
  type LayoutGridCells,
  type RegionLayoutWritePlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectPlaceOnRegionMapRequest,
  ProjectRegionLayoutView
} from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * Putting a place on the region map, which takes two files and needs both.
 *
 * `src/data/region_map/region_map_layout.h` is a grid of MAPSEC ids, 28 by 15,
 * and `GetMapSecIdAt` resolves the cursor's position through it. A section not
 * painted there is what the cursor finds nowhere: it moves freely across the
 * whole map, finds `MAPSEC_NONE`, and shows an empty name window.
 *
 * `region_map_sections.json` holds the rectangle, and it does **not** drive the
 * name — that comes from the id the grid gave. What it drives is where the fly
 * icon is drawn and where the map opens when the player is standing in that
 * town. An undeclared rectangle takes the template's 0,0 1×1 default, which
 * puts the icon in the map's top-left corner regardless of where the cells are.
 *
 * So the two are written together. Painting cells without the rectangle draws
 * the icon in the wrong place; setting the rectangle without painting gives an
 * icon over cells that select nothing.
 */
export const REGION_LAYOUT_UNAVAILABLE: ProjectRegionLayoutView = {
  status: 'unavailable',
  reason: "The region map grid is a project's C header; this session is a ROM",
  sourcePath: '',
  variant: '',
  width: 0,
  height: 0,
  cells: [],
  coverage: [],
  remainingSectionIds: 0
}

export function readRegionLayoutForProject(
  session: ExpansionDocumentSession,
  variant?: string
): ProjectRegionLayoutView {
  let grid: LayoutGridCells
  try {
    grid = readLayoutGridCells(
      session.rootPath,
      variant === undefined ? {} : { variant: requireRegionMapVariant(variant) }
    )
  } catch (cause) {
    return {
      ...REGION_LAYOUT_UNAVAILABLE,
      reason: cause instanceof Error ? cause.message : 'The region map grid could not be read'
    }
  }

  const report = describeLayoutCoverage(grid, session.regionMapSections)
  return {
    status: 'ready',
    reason: '',
    sourcePath: grid.sourcePath,
    variant: grid.variant.key,
    width: grid.width,
    height: grid.height,
    // Row-major names, which is what a painting surface wants: the renderer
    // draws a cell per entry and never has to know the file's own row spans.
    cells: grid.rows.flatMap((row) => row.cells.map((cell) => cell.mapSec)),
    coverage: report.sections.map((section) => ({
      mapSec: section.mapSec,
      cells: section.cellCount,
      boundsX: section.bounds?.x ?? null,
      boundsY: section.bounds?.y ?? null,
      boundsWidth: section.bounds?.width ?? null,
      boundsHeight: section.bounds?.height ?? null,
      fillsBounds: section.fillsBounds,
      // The rectangle the JSON declares — null when it declares none, which is
      // not the same as 0,0 1×1. The template supplies that default, and a
      // panel showing it as a real position would be showing a fiction.
      rectangleX: section.declaresRectangle ? (section.declared?.x ?? null) : null,
      rectangleY: section.declaresRectangle ? (section.declared?.y ?? null) : null,
      rectangleWidth: section.declaresRectangle ? (section.declared?.width ?? null) : null,
      rectangleHeight: section.declaresRectangle ? (section.declared?.height ?? null) : null,
      disagreement: section.disagreement
    })),
    remainingSectionIds: report.remainingSectionIds
  }
}

export function previewPlaceOnRegionMap(
  session: ExpansionDocumentSession,
  request: ProjectPlaceOnRegionMapRequest
): ChangeSetPreview {
  const sections = session.regionMapSections
  const record = sections.bySymbol.get(request.mapSec)
  if (!record) throw new Error(`${request.mapSec} is not a section this project declares`)

  const paint: RegionLayoutWritePlan = planRegionLayoutRectangle(
    session.rootPath,
    request.mapSec,
    { x: request.x, y: request.y, width: request.width, height: request.height },
    {
      sections,
      ...(request.variant === undefined
        ? {}
        : { variant: requireRegionMapVariant(request.variant) })
    }
  )

  const rectangle = planSectionRectangle(session, record.symbol, request)

  const id = randomUUID()
  session.stage(
    id,
    batchPlan(`Put ${record.name || record.symbol} on the region map`, [paint, rectangle])
  )

  return {
    id,
    title: `Put ${record.name || record.symbol} on the region map`,
    changedByteCount:
      Math.abs(paint.after.length - paint.before.length) +
      Math.abs(rectangle.after.length - rectangle.before.length),
    canApply: !paint.unchanged || !rectangle.unchanged,
    blockedReason: paint.unchanged && rectangle.unchanged ? 'That section is already there' : null,
    patches: [],
    files: [
      {
        path: relativeTo(session.rootPath, paint.path),
        // The notes name what was painted over, which is the mistake this
        // feature will actually make: a rectangle dropped on a neighbour takes
        // its cells silently, and the neighbour stops being selectable.
        summary:
          paint.notes.length > 0
            ? `${paint.changes.length} cells — ${paint.notes.join('; ')}`
            : `${paint.changes.length} cells`,
        byteDelta: paint.after.length - paint.before.length
      },
      {
        path: relativeTo(session.rootPath, rectangle.path),
        summary: `${record.symbol} → ${request.x},${request.y} ${request.width}×${request.height}`,
        byteDelta: rectangle.after.length - rectangle.before.length
      }
    ]
  }
}

/**
 * The rectangle in `region_map_sections.json`.
 *
 * `wasCanonical` is false when the file was not already in the emitter's shape,
 * which matters here: this project's copy carries three names written with a
 * `\u00e9` escape, so an edit re-emits them as the literal character and the
 * diff carries three lines nobody asked for. Harmless — JSON decodes both the
 * same and `mapjson` produces identical output — but worth the flag rather than
 * a surprise in `git diff`.
 */
function planSectionRectangle(
  session: ExpansionDocumentSession,
  symbol: string,
  request: ProjectPlaceOnRegionMapRequest
): {
  path: string
  before: string
  after: string
  reason: string
  unchanged: boolean
  wasCanonical: boolean
} {
  const relative = 'src/data/region_map/region_map_sections.json'
  const path = join(session.rootPath, relative)
  const before = readFileSync(path, 'utf8')
  const document = JSON.parse(before) as { map_sections?: Record<string, unknown>[] }

  const entry = (document.map_sections ?? []).find((candidate) => candidate.id === symbol)
  if (!entry) throw new Error(`region_map_sections.json has no entry for ${symbol}`)

  entry.x = request.x
  entry.y = request.y
  entry.width = request.width
  entry.height = request.height

  // The package's own emitter, not a second copy of the same two lines: the
  // section-rectangle writer in `expansion-edits.ts` already uses it, and two
  // writers disagreeing about this file's formatting would make every edit by
  // one of them a reformat of the other's work.
  const after = emitJson(document)
  return {
    path,
    before,
    after,
    reason: `Place ${symbol} at ${request.x},${request.y}`,
    unchanged: after === before,
    wasCanonical: emitJson(JSON.parse(before)) === before
  }
}

function relativeTo(rootPath: string, path: string): string {
  return path.startsWith(rootPath) ? path.slice(rootPath.length + 1) : path
}
