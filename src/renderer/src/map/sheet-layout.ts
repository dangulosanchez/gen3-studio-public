/**
 * Where each block sits in a metatile sheet, and which block is at a cell.
 *
 * Gen III tilesets are drawn eight blocks wide: a house is a picture whose rows
 * are eight ids apart. Laying the ids left to right across however many
 * columns fit reads them back at the wrong stride — at twelve columns a Poké
 * Center's rows land beside the next ones and the drawing is scrambled. So a
 * sheet wider than eight is cut into side-by-side **strips** eight wide, each
 * holding a contiguous run of the tileset's rows, and read top to bottom then
 * left to right like columns of a newspaper. Inside a strip every drawing is
 * exactly what it is at eight columns.
 *
 * The two tilesets are separate **bands**: the primary's strips on top, the
 * secondary's below them, so the rule between them stays one straight line
 * across the sheet and a mapper still finds "the town's blocks" underneath.
 *
 * Narrower than eight there is nothing whole to keep, and the sheet is the plain
 * left-to-right layout it always was.
 *
 * Everything that turns an id into a position or back — drawing, hit-testing,
 * outlines, scrolling, the rectangle a drag selects — goes through this, so
 * they cannot disagree.
 */

/** How wide the tilesets are drawn, and so how wide a strip is. */
export const STRIP_COLUMNS = 8

interface Band {
  /** First id in the band, and one past its last. */
  readonly start: number
  readonly end: number
  /** The sheet row the band begins on, and how many rows each strip of it takes. */
  readonly top: number
  readonly rows: number
}

export interface SheetLayout {
  readonly columns: number
  readonly rows: number
  /** How wide a strip is: eight, or the whole sheet when it is narrower. */
  readonly stripColumns: number
  /** The sheet row the secondary tileset begins on, for the rule between them. */
  readonly boundaryRow: number
  readonly total: number
  readonly bands: readonly Band[]
}

/**
 * The layout for a sheet `columns` wide over `total` blocks, the first
 * `primary` of which belong to the primary tileset.
 *
 * `columns` is used as given; a caller that wants whole strips asks for a
 * multiple of eight (see `paletteColumns`).
 */
export function sheetLayout(columns: number, primary: number, total: number): SheetLayout {
  const width = Math.max(1, Math.floor(columns))
  const stripped = width >= STRIP_COLUMNS && width % STRIP_COLUMNS === 0

  if (!stripped) {
    const rows = Math.ceil(total / width)
    return {
      columns: width,
      rows,
      stripColumns: width,
      boundaryRow: Math.floor(primary / width),
      total,
      bands: [{ start: 0, end: total, top: 0, rows }]
    }
  }

  const strips = width / STRIP_COLUMNS
  const bands: Band[] = []
  let top = 0
  for (const [start, end] of [
    [0, Math.min(primary, total)],
    [Math.min(primary, total), total]
  ]) {
    if (end <= start) continue
    const rows = Math.ceil(Math.ceil((end - start) / STRIP_COLUMNS) / strips)
    bands.push({ start, end, top, rows })
    top += rows
  }
  return {
    columns: width,
    rows: top,
    stripColumns: STRIP_COLUMNS,
    boundaryRow: bands[0]?.rows ?? 0,
    total,
    bands
  }
}

/** The widest whole-strip sheet that fits `fits` columns, capped at `max`. */
export function paletteColumns(fits: number, max: number): number {
  const capped = Math.min(Math.floor(fits), max)
  return capped >= STRIP_COLUMNS ? capped - (capped % STRIP_COLUMNS) : capped
}

export interface SheetCell {
  readonly column: number
  readonly row: number
}

/** Where a block is drawn, or null for an id outside the sheet. */
export function cellOfId(layout: SheetLayout, id: number): SheetCell | null {
  const band = layout.bands.find((candidate) => id >= candidate.start && id < candidate.end)
  if (!band) return null
  const local = id - band.start
  const line = Math.floor(local / layout.stripColumns)
  const strip = Math.floor(line / band.rows)
  return {
    column: strip * layout.stripColumns + (local % layout.stripColumns),
    row: band.top + (line % band.rows)
  }
}

/** The block drawn at a cell, or null where the sheet has none. */
export function idAtCell(layout: SheetLayout, column: number, row: number): number | null {
  if (column < 0 || column >= layout.columns || row < 0) return null
  const band = layout.bands.find(
    (candidate) => row >= candidate.top && row < candidate.top + candidate.rows
  )
  if (!band) return null
  const strip = Math.floor(column / layout.stripColumns)
  const line = strip * band.rows + (row - band.top)
  const id = band.start + line * layout.stripColumns + (column % layout.stripColumns)
  return id < band.end ? id : null
}

/** Which strip a column belongs to. */
export function stripOf(layout: SheetLayout, column: number): number {
  return Math.floor(column / layout.stripColumns)
}
