import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { growGrid } from '@gen3/rom-maps'
import type { LayoutGrid, LayoutRecord } from './layouts'

/**
 * Painting a project's map, which means rewriting its block data.
 *
 * `map.bin` is not JSON and has no formatting to preserve — it is one u16 per
 * metatile, exactly the encoding a ROM holds minus the compression. So this is
 * the simplest kind of Tier 1 write: read, change cells, write back.
 *
 * What it shares with the JSON path is the shape, deliberately: plan, then
 * apply, with the plan carrying the bytes it replaces. That is what makes undo
 * exact without depending on git, and it is why the same preview-and-confirm
 * flow in the UI can serve both.
 *
 * **A layout is shared.** Several maps can name the same one, and painting it
 * reaches every one of them — the same warning the binary backend gives, and
 * arguably more important here, because a project makes layout sharing easy to
 * create by hand.
 */

export interface CellEdit {
  readonly x: number
  readonly y: number
  /** Absent fields keep what the cell had. */
  readonly metatileId?: number
  readonly collision?: number
  readonly elevation?: number
}

export interface LayoutWritePlan {
  readonly path: string
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
  /**
   * Cells whose value actually changed; painting over the same value is none.
   *
   * Informational. Nothing decides whether to write from it — a resize reports
   * the cells it *dropped*, which is zero when a map only grows.
   */
  readonly changedCells: number
}

export class LayoutWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LayoutWriteError'
  }
}

/** Low 10 bits are the metatile, then two bits of collision, four of elevation. */
const METATILE_MASK = 0x03ff
const COLLISION_SHIFT = 10
const ELEVATION_SHIFT = 12

export function planLayoutPaint(
  rootPath: string,
  layout: LayoutRecord,
  grid: LayoutGrid,
  edits: readonly CellEdit[]
): LayoutWritePlan {
  const path = join(rootPath, layout.blockdataPath)

  let before: Uint8Array
  try {
    before = new Uint8Array(readFileSync(path))
  } catch {
    throw new LayoutWriteError(`Could not read ${layout.blockdataPath}`)
  }

  if (before.length !== grid.width * grid.height * 2) {
    throw new LayoutWriteError(
      `${layout.blockdataPath} is ${before.length} bytes, but ${layout.id} is ` +
        `${grid.width}x${grid.height}; refusing to paint a file that disagrees with its layout`
    )
  }

  const after = Uint8Array.from(before)
  let changedCells = 0

  for (const edit of edits) {
    if (edit.x < 0 || edit.y < 0 || edit.x >= grid.width || edit.y >= grid.height) {
      throw new LayoutWriteError(
        `(${edit.x}, ${edit.y}) is outside ${layout.id}, which is ${grid.width}x${grid.height}`
      )
    }

    const offset = (edit.y * grid.width + edit.x) * 2
    const current = after[offset] | (after[offset + 1] << 8)

    let next = current
    if (edit.metatileId !== undefined) {
      if (edit.metatileId > METATILE_MASK) {
        throw new LayoutWriteError(
          `Metatile ${edit.metatileId} does not fit the ten bits a cell has for it`
        )
      }
      next = (next & ~METATILE_MASK) | edit.metatileId
    }
    if (edit.collision !== undefined) {
      next = (next & ~(0x3 << COLLISION_SHIFT)) | ((edit.collision & 0x3) << COLLISION_SHIFT)
    }
    if (edit.elevation !== undefined) {
      next = (next & ~(0xf << ELEVATION_SHIFT)) | ((edit.elevation & 0xf) << ELEVATION_SHIFT)
    }

    if (next === current) continue
    after[offset] = next & 0xff
    after[offset + 1] = (next >> 8) & 0xff
    changedCells += 1
  }

  return {
    path,
    before,
    after,
    reason: changedCells === 1 ? 'Paint 1 tile' : `Paint ${changedCells} tiles`,
    changedCells
  }
}

export function applyLayoutWrite(plan: LayoutWritePlan): void {
  // Whether there is anything to write is decided by the bytes, not by
  // `changedCells`. That count answers "how much did this paint touch", and a
  // resize legitimately reports zero of it while rewriting the whole file —
  // growing a map drops no cells. Keying the write off the count skipped the
  // block data and wrote `layouts.json`, which is the one state this pairing
  // exists to prevent: a map.bin whose size disagrees with its declared one.
  if (sameBytes(plan.before, plan.after)) return

  // The same precondition the JSON path has, and it matters as much: Porymap or
  // an agent could be holding this file too.
  const current = new Uint8Array(readFileSync(plan.path))
  if (!sameBytes(current, plan.before)) {
    throw new LayoutWriteError(
      `${plan.path} changed since this paint was planned; reopen the map and try again`
    )
  }

  writeFileSync(plan.path, plan.after)
}

export function invertLayoutWrite(plan: LayoutWritePlan): LayoutWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    changedCells: plan.changedCells
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * Changing a layout's dimensions, which is two files that must agree.
 *
 * `map.bin` holds one u16 per metatile with no header, so nothing in the file
 * says how wide it is — `layouts.json` does. Write one without the other and
 * every reader, this tool included, sees a map whose bytes and declared size
 * disagree; `planLayoutPaint` already refuses in that state, and the game draws
 * garbage. They go in one batch or neither goes.
 *
 * **Cells are kept by position, not by index.** A row-major buffer resized by
 * truncation would shear the map diagonally — every row after the first
 * shifted by the width difference — which looks like corruption rather than
 * like a resize. So this copies (x, y) to (x, y) and fills what is new.
 */
export interface LayoutResizePlan {
  /** The rewritten block data. */
  readonly blockData: LayoutWritePlan
  /** `layouts.json` with the new dimensions. */
  readonly index: JsonWritePlan
  readonly width: number
  readonly height: number
  /** Cells that fell outside the new bounds and are gone. */
  readonly droppedCells: number
}

/** A JSON file rewritten whole, in the shape the map writer's plans use. */
export interface JsonWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
  readonly wasCanonical: boolean
}

export interface ResizeFill {
  readonly metatileId?: number
  readonly collision?: number
  readonly elevation?: number
}

export function planLayoutResize(
  rootPath: string,
  layout: LayoutRecord,
  width: number,
  height: number,
  fill: ResizeFill = {},
  /** Where the old top-left cell lands; the default keeps it at the origin. */
  shift: { readonly x: number; readonly y: number } = { x: 0, y: 0 }
): LayoutResizePlan {
  if (width < 1 || height < 1) {
    throw new LayoutWriteError(`${width}x${height} is not a size a map can have`)
  }

  const path = join(rootPath, layout.blockdataPath)
  let before: Uint8Array
  try {
    before = new Uint8Array(readFileSync(path))
  } catch {
    throw new LayoutWriteError(`Could not read ${layout.blockdataPath}`)
  }

  if (before.length !== layout.width * layout.height * 2) {
    throw new LayoutWriteError(
      `${layout.blockdataPath} is ${before.length} bytes, but ${layout.id} is ` +
        `${layout.width}x${layout.height}; refusing to resize a file that disagrees with its layout`
    )
  }

  // A named fill paints every new square with it; without one each new square
  // grows from the edge beside it (`growGrid`), as the ROM backend does.
  const named =
    fill.metatileId !== undefined || fill.collision !== undefined || fill.elevation !== undefined
  const filler =
    ((fill.metatileId ?? 0) & METATILE_MASK) |
    (((fill.collision ?? 0) & 0x3) << COLLISION_SHIFT) |
    (((fill.elevation ?? 0) & 0xf) << ELEVATION_SHIFT)
  const grown = named
    ? null
    : growGrid(
        Uint16Array.from(
          { length: layout.width * layout.height },
          (_, i) => before[i * 2] | (before[i * 2 + 1] << 8)
        ),
        layout.width,
        layout.height,
        width,
        height,
        { dx: shift.x, dy: shift.y }
      )

  const after = new Uint8Array(width * height * 2)
  for (let index = 0; index < width * height; index += 1) {
    const cell = grown ? grown[index] : filler
    after[index * 2] = cell & 0xff
    after[index * 2 + 1] = (cell >> 8) & 0xff
  }

  // The kept rectangle, in new coordinates: the old grid moved by `shift` and
  // clipped to the new one. With no shift it is the old top-left-anchored copy.
  const left = Math.max(0, shift.x)
  const top = Math.max(0, shift.y)
  const right = Math.min(width, layout.width + shift.x)
  const bottom = Math.min(height, layout.height + shift.y)
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const from = ((y - shift.y) * layout.width + (x - shift.x)) * 2
      const to = (y * width + x) * 2
      after[to] = before[from]
      after[to + 1] = before[from + 1]
    }
  }

  const droppedCells =
    layout.width * layout.height - Math.max(0, right - left) * Math.max(0, bottom - top)

  return {
    blockData: {
      path,
      before,
      after,
      reason: `Resize ${layout.id} to ${width}x${height}`,
      // Every cell is rewritten; what matters to a reader is how many were lost.
      changedCells: droppedCells
    },
    index: planLayoutIndexResize(rootPath, layout, width, height),
    width,
    height,
    droppedCells
  }
}

/**
 * `layouts.json` with one entry's dimensions changed.
 *
 * Rewritten whole through the project's own serialisation, and the entry is
 * found by id rather than by position: the array's order is upstream's and this
 * has no business depending on it.
 */
function planLayoutIndexResize(
  rootPath: string,
  layout: LayoutRecord,
  width: number,
  height: number
): JsonWritePlan {
  const path = join(rootPath, 'data/layouts/layouts.json')
  const before = readFileSync(path, 'utf8')
  const document = JSON.parse(before) as { layouts?: Record<string, unknown>[] }

  const entry = (document.layouts ?? []).find((candidate) => candidate.id === layout.id)
  if (!entry) throw new LayoutWriteError(`layouts.json has no entry for ${layout.id}`)

  entry.width = width
  entry.height = height

  const after = `${JSON.stringify(document, null, 2)}\n`
  return {
    path,
    before,
    after,
    reason: `${layout.id} is now ${width}x${height}`,
    unchanged: after === before,
    wasCanonical: `${JSON.stringify(JSON.parse(before), null, 2)}\n` === before
  }
}

/**
 * Changing which tilesets a layout draws with.
 *
 * `layouts.json` only, because that is the whole of it — the block data holds
 * metatile ids and those keep their numbers. Whether a given id still means the
 * same picture is a question about the new tileset's content, and the renderer
 * answers it by drawing; nothing here invents a count for it.
 */
export function planLayoutTilesetChange(
  rootPath: string,
  layout: LayoutRecord,
  primary: string,
  secondary: string
): JsonWritePlan {
  const path = join(rootPath, 'data/layouts/layouts.json')
  const before = readFileSync(path, 'utf8')
  const document = JSON.parse(before) as { layouts?: Record<string, unknown>[] }

  const entry = (document.layouts ?? []).find((candidate) => candidate.id === layout.id)
  if (!entry) throw new LayoutWriteError(`layouts.json has no entry for ${layout.id}`)

  entry.primary_tileset = primary
  entry.secondary_tileset = secondary

  const after = `${JSON.stringify(document, null, 2)}\n`
  return {
    path,
    before,
    after,
    reason: `${layout.id} now draws with ${primary} and ${secondary}`,
    unchanged: after === before,
    wasCanonical: `${JSON.stringify(JSON.parse(before), null, 2)}\n` === before
  }
}
