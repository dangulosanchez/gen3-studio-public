import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PATHS } from './format-profile'

/**
 * Layouts: the grid a map is drawn on, and which tilesets draw it.
 *
 * The index at `data/layouts/layouts.json` is unusually helpful — it names the
 * files rather than implying them, so a layout that keeps its blockdata
 * somewhere unconventional still resolves. Follow the declared path; never
 * reconstruct it from the layout's name.
 *
 * Block data is the same u16-per-metatile format the ROM stores, minus the
 * compression: low 10 bits are the metatile id, then collision and elevation.
 * That is why `decodeMapCell` from the binary side applies unchanged, and why
 * the map canvas needs no new drawing code to show a source project.
 */

export interface LayoutRecord {
  /** `LAYOUT_LITTLEROOT_TOWN`. */
  readonly id: string
  /** `LittlerootTown_Layout`. */
  readonly name: string
  readonly width: number
  readonly height: number
  readonly primaryTileset: string
  readonly secondaryTileset: string
  readonly borderPath: string
  readonly blockdataPath: string
  /** Declared by expansion; null on a project that does not state them. */
  readonly borderWidth: number | null
  readonly borderHeight: number | null
  /** Expansion's addition; absent on older projects. */
  readonly layoutVersion: number | null
  readonly raw: Record<string, unknown>
}

export interface LayoutIndex {
  readonly tableLabel: string
  readonly layouts: readonly LayoutRecord[]
  readonly byId: ReadonlyMap<string, LayoutRecord>
}

export interface LayoutGrid {
  readonly width: number
  readonly height: number
  /** One u16 per metatile, row-major, exactly as stored. */
  readonly cells: Uint16Array
}

export class LayoutReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LayoutReadError'
  }
}

export function readLayoutIndex(rootPath: string): LayoutIndex {
  const path = join(rootPath, PATHS.layoutIndex)
  let document: Record<string, unknown>
  try {
    document = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch (cause) {
    throw new LayoutReadError(`Could not read ${path}: ${(cause as Error).message}`)
  }

  const entries = document.layouts
  if (!Array.isArray(entries)) throw new LayoutReadError(`${path} has no layouts array`)

  const layouts: LayoutRecord[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue
    const raw = entry as Record<string, unknown>

    // Expansion's layouts.json carries a null-ish placeholder entry in some
    // projects. A layout with no id cannot be referenced by a map, so it is
    // skipped rather than admitted as a nameless record.
    const id = typeof raw.id === 'string' ? raw.id : ''
    if (id === '') continue

    layouts.push({
      id,
      name: typeof raw.name === 'string' ? raw.name : id,
      width: numberOr(raw.width, 0),
      height: numberOr(raw.height, 0),
      primaryTileset: typeof raw.primary_tileset === 'string' ? raw.primary_tileset : '',
      secondaryTileset: typeof raw.secondary_tileset === 'string' ? raw.secondary_tileset : '',
      borderPath: typeof raw.border_filepath === 'string' ? raw.border_filepath : '',
      blockdataPath: typeof raw.blockdata_filepath === 'string' ? raw.blockdata_filepath : '',
      borderWidth: typeof raw.border_width === 'number' ? raw.border_width : null,
      borderHeight: typeof raw.border_height === 'number' ? raw.border_height : null,
      layoutVersion: typeof raw.layout_version === 'number' ? raw.layout_version : null,
      raw
    })
  }

  return {
    tableLabel: typeof document.layouts_table_label === 'string' ? document.layouts_table_label : '',
    layouts,
    byId: new Map(layouts.map((layout) => [layout.id, layout]))
  }
}

export function readLayoutGrid(rootPath: string, layout: LayoutRecord): LayoutGrid {
  const cells = readCells(join(rootPath, layout.blockdataPath), layout.blockdataPath)
  const expected = layout.width * layout.height

  if (cells.length !== expected) {
    throw new LayoutReadError(
      `${layout.blockdataPath} holds ${cells.length} metatiles but ${layout.id} is ` +
        `${layout.width}x${layout.height} = ${expected}`
    )
  }

  return { width: layout.width, height: layout.height, cells }
}

/**
 * The border, at the size the layout declares.
 *
 * Expansion states `border_width` and `border_height`, so a non-square border
 * is representable and inferring the shape from the file length would get it
 * wrong with nothing to complain about. Vanilla's 2x2 is only the default.
 *
 * Falling back to a square is for projects that predate the fields, where the
 * length genuinely is the only evidence — never a first choice.
 */
export function readLayoutBorder(rootPath: string, layout: LayoutRecord): LayoutGrid {
  const cells = readCells(join(rootPath, layout.borderPath), layout.borderPath)

  if (layout.borderWidth !== null && layout.borderHeight !== null) {
    const expected = layout.borderWidth * layout.borderHeight
    if (cells.length !== expected) {
      throw new LayoutReadError(
        `${layout.borderPath} holds ${cells.length} metatiles but ${layout.id} declares a ` +
          `${layout.borderWidth}x${layout.borderHeight} border`
      )
    }
    return { width: layout.borderWidth, height: layout.borderHeight, cells }
  }

  const side = Math.round(Math.sqrt(cells.length))
  if (side * side !== cells.length) {
    throw new LayoutReadError(
      `${layout.borderPath} holds ${cells.length} metatiles, declares no border size, ` +
        `and is not square`
    )
  }
  return { width: side, height: side, cells }
}

function readCells(path: string, label: string): Uint16Array {
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch {
    throw new LayoutReadError(`Could not read ${label}`)
  }

  if (bytes.length % 2 !== 0) {
    throw new LayoutReadError(`${label} has an odd byte count, so it is not u16 block data`)
  }

  const cells = new Uint16Array(bytes.length / 2)
  for (let index = 0; index < cells.length; index += 1) {
    cells[index] = bytes.readUInt16LE(index * 2)
  }
  return cells
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
