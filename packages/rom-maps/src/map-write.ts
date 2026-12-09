import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { decodeMapCell, encodeMapCell, METATILE_ID_MASK, type MapCell } from './map-grid'
import type { MapLayout } from './map-layout'

/**
 * A grid of 16-bit cells somewhere in the ROM.
 *
 * A map's own grid and its border block are the same structure at different
 * pointers and sizes, so both are written by the same code rather than by two
 * copies that could drift.
 */
export interface CellGridTarget {
  readonly pointer: GbaPointer
  readonly width: number
  readonly height: number
}

/**
 * A change to one grid cell.
 *
 * Each field is optional and absent means "leave it alone". A cell is one u16
 * holding all three, so painting art and painting permissions are the same
 * write with different fields supplied — and a metatile edit that omits
 * collision genuinely preserves it rather than re-asserting a stale value.
 */
export interface MapCellEdit {
  readonly x: number
  readonly y: number
  readonly metatileId?: number
  readonly collision?: number
  readonly elevation?: number
}

export const MAX_COLLISION = 3
export const MAX_ELEVATION = 15

export interface PreparedCellWrite {
  readonly offset: RomOffset
  readonly before: number
  readonly after: number
  readonly reason: string
}

export class MapWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MapWriteError'
  }
}

/**
 * Turns cell edits into byte writes over the map grid.
 *
 * An edit only touches the fields it names. Painting art supplies a metatile id
 * and leaves collision and elevation exactly as they were, so repainting a tile
 * never silently alters where the player can walk; painting permissions does the
 * reverse. Both are the same two-byte write.
 *
 * Every edit is in place: a grid cell is two bytes whatever it contains, so this
 * needs no allocation and cannot move anything.
 */
export function prepareMapCellWrites(
  rom: RomImage,
  layout: MapLayout,
  edits: readonly MapCellEdit[],
  metatileCount: number
): PreparedCellWrite[] {
  return prepareCellWrites(
    rom,
    { pointer: layout.map, width: layout.width, height: layout.height },
    edits,
    metatileCount
  )
}

/** The same write, against any grid of cells — a map's own, or its border. */
export function prepareCellWrites(
  rom: RomImage,
  target: CellGridTarget,
  edits: readonly MapCellEdit[],
  metatileCount: number
): PreparedCellWrite[] {
  const layout = { width: target.width, height: target.height }
  const space = new GbaAddressSpace(rom.size)
  const gridOffset = space.tryToOffset(target.pointer)

  if (gridOffset === null) {
    throw new MapWriteError('This grid does not address the open ROM')
  }
  if (layout.width < 1 || layout.height < 1) {
    throw new MapWriteError('This grid has no usable dimensions')
  }
  if (gridOffset + layout.width * layout.height * 2 > rom.size) {
    throw new MapWriteError('This grid runs past the end of the ROM')
  }

  // One write per cell. A later edit to the same cell replaces the earlier one,
  // so a drag that crosses itself still produces non-overlapping patches.
  const byCell = new Map<number, PreparedCellWrite>()

  for (const edit of edits) {
    if (!Number.isInteger(edit.x) || !Number.isInteger(edit.y)) {
      throw new MapWriteError('Cell coordinates must be whole numbers')
    }
    if (edit.x < 0 || edit.y < 0 || edit.x >= layout.width || edit.y >= layout.height) {
      throw new MapWriteError(`Cell ${edit.x}, ${edit.y} is outside this grid`)
    }
    if (
      edit.metatileId === undefined &&
      edit.collision === undefined &&
      edit.elevation === undefined
    ) {
      throw new MapWriteError(`Cell ${edit.x}, ${edit.y} was given nothing to change`)
    }
    if (edit.metatileId !== undefined) {
      if (!Number.isInteger(edit.metatileId) || edit.metatileId < 0) {
        throw new MapWriteError('A metatile id must be a non-negative whole number')
      }
      if (edit.metatileId > METATILE_ID_MASK) {
        throw new MapWriteError(`Metatile ${edit.metatileId} does not fit in ten bits`)
      }
      if (edit.metatileId >= metatileCount) {
        throw new MapWriteError(
          `Metatile ${edit.metatileId} is not supplied by this map's tilesets`
        )
      }
    }
    if (edit.collision !== undefined) {
      if (
        !Number.isInteger(edit.collision) ||
        edit.collision < 0 ||
        edit.collision > MAX_COLLISION
      ) {
        throw new MapWriteError(`Collision ${edit.collision} does not fit in two bits`)
      }
    }
    if (edit.elevation !== undefined) {
      if (
        !Number.isInteger(edit.elevation) ||
        edit.elevation < 0 ||
        edit.elevation > MAX_ELEVATION
      ) {
        throw new MapWriteError(`Elevation ${edit.elevation} does not fit in four bits`)
      }
    }

    const index = edit.y * layout.width + edit.x
    const offset = gridOffset + index * 2
    const before = rom.readU16LE(offset)
    const cell = decodeMapCell(before)
    const after = encodeMapCell({
      metatileId: edit.metatileId ?? cell.metatileId,
      collision: edit.collision ?? cell.collision,
      elevation: edit.elevation ?? cell.elevation
    })

    if (after === before) continue

    byCell.set(index, { offset, before, after, reason: describe(edit, cell) })
  }

  return [...byCell.values()].sort((left, right) => left.offset - right.offset)
}

/**
 * What a cell write did, in the terms the user acted in.
 *
 * Names the fields left alone as well as the ones changed, because "kept
 * collision 1" is the reassurance a mapper wants when repainting art.
 */
function describe(edit: MapCellEdit, before: MapCell): string {
  const changed: string[] = []
  const kept: string[] = []

  if (edit.metatileId === undefined) kept.push(`metatile 0x${hex(before.metatileId)}`)
  else changed.push(`metatile 0x${hex(edit.metatileId)}`)

  if (edit.collision === undefined) kept.push(`collision ${before.collision}`)
  else changed.push(`collision ${edit.collision}`)

  if (edit.elevation === undefined) kept.push(`elevation ${before.elevation}`)
  else changed.push(`elevation ${edit.elevation}`)

  const tail = kept.length > 0 ? `, keeping ${kept.join(' and ')}` : ''
  return `Set ${changed.join(' and ')} at ${edit.x}, ${edit.y}${tail}`
}

function hex(value: number): string {
  return value.toString(16).toUpperCase()
}

/** Little-endian bytes for a prepared cell write. */
export function cellWriteBytes(write: PreparedCellWrite): Uint8Array {
  return Uint8Array.of(write.after & 0xff, (write.after >> 8) & 0xff)
}
