import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findDeclarationBody, splitTopLevel, type SourceSpan } from './c-reader'
import {
  HOENN_REGION_MAP,
  readRegionMapSectionIndex,
  readRegionMapShape,
  REGION_MAP_VARIANTS,
  type RegionMapSectionIndex,
  type RegionMapSectionRecord,
  type RegionMapShape,
  type RegionMapVariant
} from './region-map'

/**
 * Painting MAPSEC ids onto a region map's section grid.
 *
 * `region_map.c` resolves the region map cursor through this grid and nothing
 * else: `GetMapSecIdAt` subtracts the cursor origin and indexes
 * `sRegionMap_MapSectionLayout[y][x]` (or one of the four FRLG grids), and the
 * name the player reads comes from that id via `GetMapName`. A section that has
 * a rectangle in `region_map_sections.json` but no cell in the grid can never
 * be under the cursor, so it can never be selected, whatever else is set.
 * Writing that grid is the whole of this module.
 *
 * **The rectangle in the JSON is a different fact, and both are needed.**
 * `region_map_sections.json` drives `gRegionMapEntries`, which
 * `GetMapSecDimensions` hands to `CreateFlyDestIcons` to place the fly icon and
 * which `RegionMap_InitializeStateBasedOnPlayerLocation` uses to open the map
 * with the cursor already on the player's town. The grid decides what the
 * cursor *finds*. If they disagree the icon is drawn in one place and the
 * selectable cells are somewhere else, which is why `describeLayoutCoverage`
 * compares them rather than reporting the grid alone. A section that declares
 * no rectangle gets the Inja template's 0,0 1x1 default, so its icon lands in
 * the map's top-left corner.
 *
 * **Nothing here re-emits a row.** These five headers are hand-maintained: one
 * long line per grid row, `MAPSEC_` names separated by `, `, and the FRLG four
 * carry alignment the Hoenn one does not. A paint replaces the source span of
 * each cell it changes and moves no other byte, so painting one cell produces a
 * one-cell diff — the same discipline `data-table-write.ts` and
 * `fly-destinations.ts` hold for their files.
 *
 * **The cell type is read, not assumed.** Hoenn's grid declares
 * `mapsec_u8_t`, which `include/gametypes.h` typedefs to `u8`; the four FRLG
 * grids declare bare `u8`. Either way one cell is one byte, so a MAPSEC id
 * above 255 cannot be painted — and the ceiling reported in a refusal is the
 * width this project actually gives that typedef, looked up rather than
 * hard-coded, because `gametypes.h` documents widening it as a supported
 * change.
 */

/** Where the five grids live, beside the JSON that numbers their sections. */
export const REGION_MAP_LAYOUT_DIRECTORY = 'src/data/region_map'

/** Where the cell type is resolved to a width. */
const GAME_TYPES_PATH = 'include/gametypes.h'

/**
 * Widths for the integer spellings a grid declaration can use directly.
 *
 * A declaration that names a typedef is resolved through `gametypes.h` into one
 * of these; a declaration that names `u8` outright — which the FRLG four do —
 * is already here.
 */
const INTEGER_WIDTHS: Readonly<Record<string, number>> = {
  u8: 8,
  s8: 8,
  u16: 16,
  s16: 16,
  u32: 32,
  s32: 32
}

/** What the file writes for a cell that belongs to no section. */
export const MAPSEC_NONE = 'MAPSEC_NONE'

export class RegionMapLayoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionMapLayoutError'
  }
}

/* -------------------------------------------------------------------------- */
/* Reading the grid as text                                                   */
/* -------------------------------------------------------------------------- */

export interface LayoutCellSpan {
  readonly x: number
  readonly y: number
  /** The MAPSEC name exactly as the file writes it. */
  readonly mapSec: string
  /** Offset of the name in the file. */
  readonly start: number
  readonly end: number
  /** One-based line of the cell in the file. */
  readonly line: number
}

export interface LayoutRow {
  readonly y: number
  /** Offset of the row's `{`. */
  readonly start: number
  /** One past the row's `}`. */
  readonly end: number
  readonly line: number
  readonly cells: readonly LayoutCellSpan[]
}

export interface LayoutGridCells {
  readonly variant: RegionMapVariant
  /** Relative to the project root, as a message would name it. */
  readonly sourcePath: string
  /** Absolute, as a plan will open it. */
  readonly path: string
  /** The file as read, so a plan's `before` is what was on disk. */
  readonly source: string
  /** `MAP_WIDTH`, from `region_map.c`. */
  readonly width: number
  /** `MAP_HEIGHT`. */
  readonly height: number
  /** `height` rows of `width` MAPSEC names, row-major. */
  readonly cells: readonly (readonly string[])[]
  readonly rows: readonly LayoutRow[]
  /**
   * How the file writes the type of one cell — `mapsec_u8_t`, or `u8`.
   *
   * Kept as written rather than reduced to `cellBits`, because a refusal that
   * says "the array's element type is `mapsec_u8_t`" points at the line the
   * reader would have to change, and "8 bits" does not.
   */
  readonly cellType: string
  readonly cellBits: number
  /** The largest MAPSEC id one cell can hold. */
  readonly maxMapSecId: number
}

export interface LayoutReadOptions {
  readonly variant?: RegionMapVariant
  readonly shape?: RegionMapShape
  /**
   * The header's text, instead of reading it from disk.
   *
   * So a caller can chain paints — plan against the previous plan's `after`
   * rather than against a file neither plan has written yet.
   */
  readonly source?: string
}

/** The variant with this key, refusing rather than silently painting Hoenn. */
export function requireRegionMapVariant(key: string): RegionMapVariant {
  const variant = REGION_MAP_VARIANTS.find((candidate) => candidate.key === key)
  if (!variant) {
    throw new RegionMapLayoutError(
      `There is no region map named ${key}; this project's grids are ` +
        `${REGION_MAP_VARIANTS.map((candidate) => candidate.key).join(', ')}`
    )
  }
  return variant
}

/**
 * One grid's cells, with the source span of every one of them.
 *
 * `readRegionMapLayoutGrid` in `region-map.ts` parses the same array and is
 * what the viewer draws from, but it resolves each cell to a number and keeps
 * no offsets — correct for drawing and useless for writing, since a writer
 * needs to know which bytes to replace. This reads the same declaration through
 * the same `c-reader` primitives and keeps the text.
 */
export function readLayoutGridCells(
  rootPath: string,
  options: LayoutReadOptions = {}
): LayoutGridCells {
  const variant = options.variant ?? HOENN_REGION_MAP
  const shape = options.shape ?? readRegionMapShape(rootPath)

  const sourcePath = `${REGION_MAP_LAYOUT_DIRECTORY}/${variant.layoutFile}`
  const path = join(rootPath, REGION_MAP_LAYOUT_DIRECTORY, variant.layoutFile)

  let source = options.source
  if (source === undefined) {
    try {
      source = readFileSync(path, 'utf8')
    } catch (cause) {
      throw new RegionMapLayoutError(`Could not read ${sourcePath}: ${(cause as Error).message}`)
    }
  }

  const body = findDeclarationBody(source, variant.layoutSymbol)
  if (!body) {
    throw new RegionMapLayoutError(`${sourcePath} does not declare ${variant.layoutSymbol}`)
  }

  const rowSpans = splitTopLevel(body.text)
  if (rowSpans.length !== shape.layoutHeight) {
    throw new RegionMapLayoutError(
      `${variant.layoutSymbol} has ${rowSpans.length} rows where region_map.c defines ` +
        `MAP_HEIGHT as ${shape.layoutHeight}`
    )
  }

  const rows: LayoutRow[] = []
  const cells: string[][] = []

  rowSpans.forEach((rowSpan, y) => {
    const start = body.start + rowSpan.start
    const end = body.start + rowSpan.end

    const braced = /^\{([\s\S]*)\}$/.exec(rowSpan.text)
    if (!braced) {
      throw new RegionMapLayoutError(
        `${variant.layoutSymbol} row ${y} is not a braced row; it reads ${collapse(rowSpan.text)}`
      )
    }

    // `rowSpan.text` is trimmed, so the `{` is at `start` and the inner text
    // begins one byte later; every cell offset below is derived from that.
    const innerStart = start + 1
    const cellSpans = splitTopLevel(braced[1])
    if (cellSpans.length !== shape.layoutWidth) {
      throw new RegionMapLayoutError(
        `${variant.layoutSymbol} row ${y} has ${cellSpans.length} cells where region_map.c ` +
          `defines MAP_WIDTH as ${shape.layoutWidth}`
      )
    }

    const rowCells = cellSpans.map((cellSpan, x) => locateCell(source, innerStart, cellSpan, x, y))
    rows.push({ y, start, end, line: lineOf(source, start), cells: rowCells })
    cells.push(rowCells.map((cell) => cell.mapSec))
  })

  const cellType = readCellType(source, variant, sourcePath)
  const cellBits = resolveIntegerWidth(rootPath, cellType, sourcePath)

  return {
    variant,
    sourcePath,
    path,
    source,
    width: shape.layoutWidth,
    height: shape.layoutHeight,
    cells,
    rows,
    cellType,
    cellBits,
    maxMapSecId: 2 ** cellBits - 1
  }
}

function locateCell(
  source: string,
  innerStart: number,
  span: SourceSpan,
  x: number,
  y: number
): LayoutCellSpan {
  if (!/^[A-Za-z_]\w*$/.test(span.text)) {
    throw new RegionMapLayoutError(
      `Cell ${x}, ${y} of the section grid reads ${collapse(span.text)} rather than a MAPSEC name; ` +
        'this writer replaces names and would not know what to put back'
    )
  }

  const start = innerStart + span.start
  return {
    x,
    y,
    mapSec: span.text,
    start,
    end: start + span.text.length,
    line: lineOf(source, start)
  }
}

/**
 * The declaration's element type, from the declaration itself.
 *
 * Hoenn writes `mapsec_u8_t` and the FRLG four write `u8`, so reading one and
 * assuming the other holds would misreport the ceiling for four of five grids.
 */
function readCellType(source: string, variant: RegionMapVariant, sourcePath: string): string {
  const declaration = new RegExp(
    `\\b(?:static\\s+|const\\s+)*([A-Za-z_]\\w*)\\s+${variant.layoutSymbol}\\s*\\[`
  ).exec(source)

  if (!declaration) {
    throw new RegionMapLayoutError(
      `${sourcePath} does not declare ${variant.layoutSymbol} as an array of a named type, so ` +
        'the largest MAPSEC id one cell can hold cannot be read'
    )
  }

  return declaration[1]
}

/**
 * How wide a cell is, following one typedef if the declaration names one.
 *
 * One hop, not a chain: `gametypes.h` states `typedef u8 mapsec_u8_t;` and
 * that is the only indirection any of these five files uses. Chasing further
 * would be the C front end `c-reader.ts` exists to refuse to become, and an
 * unresolvable type is refused rather than assumed to be a byte — assuming
 * would let a widened project's ids through a check that no longer applies.
 */
function resolveIntegerWidth(rootPath: string, cellType: string, sourcePath: string): number {
  const direct = INTEGER_WIDTHS[cellType]
  if (direct !== undefined) return direct

  let types: string
  try {
    types = readFileSync(join(rootPath, GAME_TYPES_PATH), 'utf8')
  } catch {
    throw new RegionMapLayoutError(
      `${sourcePath} declares its cells as ${cellType} and ${GAME_TYPES_PATH} could not be read, ` +
        'so the largest MAPSEC id one cell can hold is unknown'
    )
  }

  const typedef = new RegExp(`\\btypedef\\s+([A-Za-z_]\\w*)\\s+${cellType}\\s*;`).exec(types)
  const width = typedef ? INTEGER_WIDTHS[typedef[1]] : undefined
  if (width === undefined) {
    throw new RegionMapLayoutError(
      `${GAME_TYPES_PATH} does not typedef ${cellType} to an integer this tool knows the width ` +
        'of, so the largest MAPSEC id one cell can hold is unknown'
    )
  }

  return width
}

/* -------------------------------------------------------------------------- */
/* Painting                                                                   */
/* -------------------------------------------------------------------------- */

export interface LayoutCellPaint {
  readonly x: number
  readonly y: number
  /** A declared MAPSEC name, or `MAPSEC_NONE` to erase the cell. */
  readonly mapSec: string
}

export interface LayoutRectangle {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface LayoutPaintOptions extends LayoutReadOptions {
  readonly sections?: RegionMapSectionIndex
  /** Overrides the sentence the plan reports as its reason. */
  readonly reason?: string
}

export interface LayoutCellChange {
  readonly x: number
  readonly y: number
  readonly before: string
  readonly after: string
  /** One-based line of the cell in the file. */
  readonly line: number
}

export interface LayoutWritePlan {
  /** Absolute, as `applyLayoutWrite` will open it. */
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  /** True when the paint made no difference, so nothing needs writing. */
  readonly unchanged: boolean
  readonly changes: readonly LayoutCellChange[]
  /** Observations that do not stop the write — what was painted over, above all. */
  readonly notes: readonly string[]
}

/**
 * Paints one or more cells, without performing the write.
 *
 * Every replacement is planned against the same original text and spliced back
 * to front, so no cell's offsets are shifted by another cell's edit and "one
 * cell painted is one cell changed" is true rather than nearly true.
 */
export function planLayoutPaint(
  rootPath: string,
  cells: LayoutCellPaint | readonly LayoutCellPaint[],
  options: LayoutPaintOptions = {}
): LayoutWritePlan {
  const paints = Array.isArray(cells)
    ? (cells as readonly LayoutCellPaint[])
    : [cells as LayoutCellPaint]
  if (paints.length === 0) {
    throw new RegionMapLayoutError('A section grid paint needs at least one cell')
  }

  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  // Resolved once and threaded through: the shape comes from region_map.c, and
  // the verification pass below re-reads the grid a second time.
  const read: LayoutReadOptions = {
    ...options,
    shape: options.shape ?? readRegionMapShape(rootPath)
  }
  const grid = readLayoutGridCells(rootPath, read)

  const seen = new Map<string, LayoutCellPaint>()
  const replacements: (LayoutCellChange & { start: number; end: number })[] = []

  for (const paint of paints) {
    requireMapSec(paint.mapSec, sections, grid)
    requireInsideGrid(paint.x, paint.y, grid)

    const key = `${paint.x},${paint.y}`
    const earlier = seen.get(key)
    if (earlier && earlier.mapSec !== paint.mapSec) {
      throw new RegionMapLayoutError(
        `Cell ${paint.x}, ${paint.y} is painted twice in one edit, as ${earlier.mapSec} and as ` +
          `${paint.mapSec}; a plan that wrote both would silently keep one`
      )
    }
    if (earlier) continue
    seen.set(key, paint)

    const cell = grid.rows[paint.y].cells[paint.x]
    if (cell.mapSec === paint.mapSec) continue

    replacements.push({
      x: paint.x,
      y: paint.y,
      before: cell.mapSec,
      after: paint.mapSec,
      line: cell.line,
      start: cell.start,
      end: cell.end
    })
  }

  const after = splice(grid.source, replacements)
  verifyOnlyTheseCellsMoved(rootPath, grid, after, replacements, read)

  return {
    path: grid.path,
    before: grid.source,
    after,
    reason: options.reason ?? paintReason(replacements, grid),
    unchanged: after === grid.source,
    changes: replacements.map(({ x, y, before, after: now, line }) => ({
      x,
      y,
      before,
      after: now,
      line
    })),
    notes: displacementNotes(grid, replacements)
  }
}

/**
 * Paints a filled rectangle, which is how a town occupies the map.
 *
 * The notes say which sections lost cells and how many, because there is no
 * other signal: the grid is one number per cell and painting a town over the
 * corner of the route beside it looks exactly like painting it over open sea.
 */
export function planLayoutRectangle(
  rootPath: string,
  mapSec: string,
  rectangle: LayoutRectangle,
  options: LayoutPaintOptions = {}
): LayoutWritePlan {
  if (
    !Number.isInteger(rectangle.width) ||
    !Number.isInteger(rectangle.height) ||
    rectangle.width < 1 ||
    rectangle.height < 1
  ) {
    throw new RegionMapLayoutError(
      `A rectangle for ${mapSec} has to be at least one cell; this one is ` +
        `${rectangle.width}x${rectangle.height}`
    )
  }

  const cells: LayoutCellPaint[] = []
  for (let row = 0; row < rectangle.height; row += 1) {
    for (let column = 0; column < rectangle.width; column += 1) {
      cells.push({ x: rectangle.x + column, y: rectangle.y + row, mapSec })
    }
  }

  const sections = options.sections ?? readRegionMapSectionIndex(rootPath)
  const plan = planLayoutPaint(rootPath, cells, { ...options, sections })

  const notes = [...plan.notes]
  const declared = sections.bySymbol.get(mapSec)
  if (declared && mapSec !== MAPSEC_NONE) {
    const disagreement = rectangleDisagreement(declared, rectangle)
    if (disagreement) notes.push(disagreement)
  }

  return {
    ...plan,
    reason:
      options.reason ??
      `Paint ${mapSec} over ${rectangle.width}x${rectangle.height} cells at ` +
        `${rectangle.x}, ${rectangle.y} of the ${variantLabel(options)} section grid`,
    notes
  }
}

/** The variant a rectangle plan names, for its reason sentence. */
function variantLabel(options: LayoutPaintOptions): string {
  return (options.variant ?? HOENN_REGION_MAP).label
}

/**
 * What the JSON says about this section against what is being painted.
 *
 * `region_map_sections.json` places the fly icon and opens the map with the
 * cursor on the player's town; the grid decides what the cursor finds. When
 * they disagree the icon sits away from the cells that select it, which is
 * invisible until somebody opens the map in game.
 */
function rectangleDisagreement(
  declared: RegionMapSectionRecord,
  painted: LayoutRectangle
): string | null {
  if (!declared.declaresRectangle) {
    return (
      `${declared.symbol} declares no rectangle in region_map_sections.json, so gRegionMapEntries ` +
      `gives it the template's 0,0 1x1 default and its fly icon will be drawn in the map's ` +
      `top-left corner rather than at ${painted.x}, ${painted.y}`
    )
  }

  if (
    declared.x === painted.x &&
    declared.y === painted.y &&
    declared.width === painted.width &&
    declared.height === painted.height
  ) {
    return null
  }

  return (
    `${declared.symbol} declares ${declared.width}x${declared.height} at ${declared.x}, ` +
    `${declared.y} in region_map_sections.json but is being painted ${painted.width}x` +
    `${painted.height} at ${painted.x}, ${painted.y}; the rectangle places the fly icon and the ` +
    'grid decides which cells select it, so the two have to agree'
  )
}

/** Which sections lost cells to this paint, and how much of each was lost. */
function displacementNotes(
  grid: LayoutGridCells,
  replacements: readonly LayoutCellChange[]
): string[] {
  const held = new Map<string, number>()
  for (const row of grid.cells) {
    for (const mapSec of row) held.set(mapSec, (held.get(mapSec) ?? 0) + 1)
  }

  const lost = new Map<string, number>()
  for (const change of replacements) {
    if (change.before === MAPSEC_NONE) continue
    lost.set(change.before, (lost.get(change.before) ?? 0) + 1)
  }

  return [...lost.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([mapSec, count]) => {
      const before = held.get(mapSec) ?? count
      return count === before
        ? `${mapSec} lost all ${count} of its cells and is no longer anywhere on this grid`
        : `${mapSec} lost ${count} of its ${before} cells`
    })
}

function paintReason(replacements: readonly LayoutCellChange[], grid: LayoutGridCells): string {
  if (replacements.length === 0) {
    return `The ${grid.variant.label} section grid already reads that way`
  }
  if (replacements.length === 1) {
    const only = replacements[0]
    return (
      `Paint ${only.after} over ${only.before} at ${only.x}, ${only.y} of the ` +
      `${grid.variant.label} section grid`
    )
  }

  const names = [...new Set(replacements.map((change) => change.after))]
  return (
    `Paint ${names.join(' and ')} over ${replacements.length} cells of the ` +
    `${grid.variant.label} section grid`
  )
}

function requireMapSec(
  mapSec: string,
  sections: RegionMapSectionIndex,
  grid: LayoutGridCells
): void {
  // Erasing is a real edit: open sea is MAPSEC_NONE and shrinking a town means
  // writing it back. The name is never in the JSON — the template appends it to
  // the generated enum — so it has to be allowed before the lookup, not after.
  const id = mapSec === MAPSEC_NONE ? sections.noneId : sections.bySymbol.get(mapSec)?.id

  if (id === undefined) {
    throw new RegionMapLayoutError(
      `This project declares no ${mapSec}; region_map_sections.json is the only place MAPSEC ` +
        `names come from, and it lists ${sections.sections.length} of them`
    )
  }

  if (id > grid.maxMapSecId) {
    throw new RegionMapLayoutError(
      `${mapSec} is MAPSEC id ${id}, which will not fit a cell of ${grid.variant.layoutSymbol}: ` +
        `the array's element type is ${grid.cellType}, ${grid.cellBits} bits wide, so the ` +
        `largest id it can hold is ${grid.maxMapSecId}`
    )
  }
}

function requireInsideGrid(x: number, y: number, grid: LayoutGridCells): void {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= grid.width ||
    y >= grid.height
  ) {
    throw new RegionMapLayoutError(
      `Cell ${x}, ${y} is outside ${grid.variant.layoutSymbol}, which region_map.c declares as ` +
        `MAP_WIDTH ${grid.width} by MAP_HEIGHT ${grid.height} — so 0, 0 to ${grid.width - 1}, ` +
        `${grid.height - 1}`
    )
  }
}

/**
 * Re-reads the written text and checks it is the grid that was intended.
 *
 * A statement about the bytes rather than a judgement about the data: same
 * dimensions, the painted cells reading their new names and every other cell
 * reading exactly what it read before. This is what catches an offset that
 * drifted — the failure mode of every span-splicing writer in this package.
 */
function verifyOnlyTheseCellsMoved(
  rootPath: string,
  grid: LayoutGridCells,
  after: string,
  replacements: readonly LayoutCellChange[],
  options: LayoutReadOptions
): void {
  if (after === grid.source) return

  const rewritten = readLayoutGridCells(rootPath, { ...options, source: after })
  const intended = grid.cells.map((row) => [...row])
  for (const change of replacements) intended[change.y][change.x] = change.after

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      if (rewritten.cells[y][x] === intended[y][x]) continue
      throw new RegionMapLayoutError(
        `Writing this paint would leave cell ${x}, ${y} reading ${rewritten.cells[y][x]} rather ` +
          `than ${intended[y][x]}; ${grid.sourcePath} was not written`
      )
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Apply and invert                                                           */
/* -------------------------------------------------------------------------- */

export function applyLayoutWrite(plan: LayoutWritePlan): void {
  if (plan.unchanged) return

  // Refuse if the file moved under us since planning, rather than clobbering
  // somebody else's edit — the precondition every writer in this package holds.
  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new RegionMapLayoutError(
      `${plan.path} changed since this paint was planned; re-read the section grid and try again`
    )
  }

  writeFileSync(plan.path, plan.after, 'utf8')
}

/** Undo, by the same route and with the same precondition check. */
export function invertLayoutWrite(plan: LayoutWritePlan): LayoutWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    changes: plan.changes.map((change) => ({
      x: change.x,
      y: change.y,
      before: change.after,
      after: change.before,
      line: change.line
    })),
    notes: []
  }
}

/* -------------------------------------------------------------------------- */
/* Coverage                                                                   */
/* -------------------------------------------------------------------------- */

export interface SectionCoverage {
  readonly mapSec: string
  /** The MAPSEC number, so a caller can sort the way the enum does. */
  readonly id: number
  /** How many cells of this grid hold this section. Zero is the answer for 47 of them. */
  readonly cellCount: number
  /** The painted cells' bounding box, or null when it holds none. */
  readonly bounds: LayoutRectangle | null
  /** False when the bounding box has holes — a section painted in two clumps. */
  readonly fillsBounds: boolean
  /** What `region_map_sections.json` declares, or null for `MAPSEC_NONE`. */
  readonly declared: LayoutRectangle | null
  /** False when the JSON gave no rectangle and the template's default applies. */
  readonly declaresRectangle: boolean
  /**
   * How the grid and the JSON disagree, or null when they agree.
   *
   * Only compared where the section holds cells: a section with no cells on
   * *this* grid is normally one that belongs to another of the five, and
   * calling every Kanto town a mismatch on the Hoenn grid would bury the real
   * ones.
   */
  readonly disagreement: string | null
}

export interface LayoutCoverageReport {
  readonly variant: RegionMapVariant
  readonly width: number
  readonly height: number
  /** Cells holding something other than `MAPSEC_NONE`. */
  readonly paintedCells: number
  /** Every declared section plus `MAPSEC_NONE`, in MAPSEC order. */
  readonly sections: readonly SectionCoverage[]
  /** Declared sections holding no cell on this grid — the "0 cells" list. */
  readonly unpainted: readonly string[]
  /** Sections whose painted cells and JSON rectangle disagree. */
  readonly mismatched: readonly string[]
  /**
   * MAPSEC ids still available before a cell of this grid overflows.
   *
   * `MAPSEC_NONE` takes the id one past the last section, so it counts against
   * this too: a project at the ceiling has nowhere to put the sentinel.
   */
  readonly remainingSectionIds: number
}

/**
 * What each section holds on this grid, and whether the JSON agrees.
 *
 * Pure — it reads nothing. A panel that already has the grid and the section
 * index can answer "Example Town: 0 cells" without touching the disk, and can
 * re-ask it against a plan's `after` to check a paint landed where the
 * rectangle says it should.
 */
export function describeLayoutCoverage(
  grid: LayoutGridCells,
  sections: RegionMapSectionIndex
): LayoutCoverageReport {
  const counts = new Map<string, number>()
  const extents = new Map<string, { minX: number; minY: number; maxX: number; maxY: number }>()

  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; x += 1) {
      const mapSec = grid.cells[y][x]
      counts.set(mapSec, (counts.get(mapSec) ?? 0) + 1)

      const extent = extents.get(mapSec)
      if (!extent) {
        extents.set(mapSec, { minX: x, minY: y, maxX: x, maxY: y })
        continue
      }
      extent.minX = Math.min(extent.minX, x)
      extent.minY = Math.min(extent.minY, y)
      extent.maxX = Math.max(extent.maxX, x)
      extent.maxY = Math.max(extent.maxY, y)
    }
  }

  const coverage: SectionCoverage[] = sections.sections.map((section) =>
    coverageOf(
      section.symbol,
      section.id,
      counts,
      extents,
      {
        x: section.x,
        y: section.y,
        width: section.width,
        height: section.height
      },
      section.declaresRectangle
    )
  )

  coverage.push(coverageOf(MAPSEC_NONE, sections.noneId, counts, extents, null, false))

  return {
    variant: grid.variant,
    width: grid.width,
    height: grid.height,
    paintedCells: grid.width * grid.height - (counts.get(MAPSEC_NONE) ?? 0),
    sections: coverage,
    unpainted: coverage
      .filter((entry) => entry.cellCount === 0 && entry.mapSec !== MAPSEC_NONE)
      .map((entry) => entry.mapSec),
    mismatched: coverage
      .filter((entry) => entry.disagreement !== null)
      .map((entry) => entry.mapSec),
    remainingSectionIds: grid.maxMapSecId - sections.noneId
  }
}

function coverageOf(
  mapSec: string,
  id: number,
  counts: ReadonlyMap<string, number>,
  extents: ReadonlyMap<string, { minX: number; minY: number; maxX: number; maxY: number }>,
  declared: LayoutRectangle | null,
  declaresRectangle: boolean
): SectionCoverage {
  const cellCount = counts.get(mapSec) ?? 0
  const extent = extents.get(mapSec)
  const bounds = extent
    ? {
        x: extent.minX,
        y: extent.minY,
        width: extent.maxX - extent.minX + 1,
        height: extent.maxY - extent.minY + 1
      }
    : null

  const fillsBounds = bounds === null ? false : cellCount === bounds.width * bounds.height

  return {
    mapSec,
    id,
    cellCount,
    bounds,
    fillsBounds,
    declared,
    declaresRectangle,
    disagreement: coverageDisagreement(mapSec, cellCount, bounds, declared, declaresRectangle)
  }
}

function coverageDisagreement(
  mapSec: string,
  cellCount: number,
  bounds: LayoutRectangle | null,
  declared: LayoutRectangle | null,
  declaresRectangle: boolean
): string | null {
  if (bounds === null || declared === null || cellCount === 0) return null

  if (!declaresRectangle) {
    return (
      `${mapSec} holds ${cellCount} cells at ${bounds.x}, ${bounds.y} but declares no rectangle ` +
      "in region_map_sections.json, so gRegionMapEntries places it at the map's top-left corner"
    )
  }

  if (
    declared.x === bounds.x &&
    declared.y === bounds.y &&
    declared.width === bounds.width &&
    declared.height === bounds.height
  ) {
    return null
  }

  return (
    `${mapSec} is painted ${bounds.width}x${bounds.height} at ${bounds.x}, ${bounds.y} but ` +
    `region_map_sections.json declares ${declared.width}x${declared.height} at ${declared.x}, ` +
    `${declared.y}`
  )
}

/* -------------------------------------------------------------------------- */
/* Text mechanics                                                             */
/* -------------------------------------------------------------------------- */

/** Applies span replacements back to front, so earlier offsets stay valid. */
function splice(
  source: string,
  replacements: readonly { start: number; end: number; after: string }[]
): string {
  let out = source
  for (const replacement of [...replacements].sort((left, right) => right.start - left.start)) {
    out = out.slice(0, replacement.start) + replacement.after + out.slice(replacement.end)
  }
  return out
}

function lineOf(source: string, offset: number): number {
  let line = 1
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === '\n') line += 1
  }
  return line
}

function collapse(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 60 ? `${single.slice(0, 57)}...` : single
}
