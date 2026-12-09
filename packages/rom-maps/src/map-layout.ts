import {
  BinaryReader,
  BinaryWriter,
  GbaAddressSpace,
  type GbaPointer,
  type RomImage,
  type RomOffset
} from '@gen3/rom-core'
import type { MapHeader } from './map-header'
import { locateRoot, type MapIndexIssue } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import type { PreparedWrite } from './record-write'
import { measureLayoutTableExtent } from './table-extents'

export const MAP_LAYOUT_SIZE = 0x18

/**
 * Emerald's layout header.
 *
 * FireRed adds explicit border width and height fields, which is why border
 * dimensions belong to the profile rather than being assumed 2x2 everywhere.
 */
export interface MapLayout {
  /** Signed in the ROM, so a corrupt layout can present a negative size. */
  readonly width: number
  readonly height: number
  readonly border: GbaPointer
  readonly map: GbaPointer
  readonly primaryTileset: GbaPointer
  readonly secondaryTileset: GbaPointer
  readonly raw: Uint8Array
}

export function decodeMapLayout(rom: RomImage, offset: RomOffset): MapLayout {
  const raw = rom.readBytes(offset, MAP_LAYOUT_SIZE)
  const reader = new BinaryReader(rom, offset)

  return {
    width: reader.s32(),
    height: reader.s32(),
    border: reader.pointer(),
    map: reader.pointer(),
    primaryTileset: reader.pointer(),
    secondaryTileset: reader.pointer(),
    raw
  }
}

export function encodeMapLayout(layout: MapLayout): Uint8Array {
  return new BinaryWriter(MAP_LAYOUT_SIZE)
    .s32(layout.width)
    .s32(layout.height)
    .pointer(layout.border)
    .pointer(layout.map)
    .pointer(layout.primaryTileset)
    .pointer(layout.secondaryTileset)
    .toBytes()
}

/** Number of 16-bit cells the grid holds. */
export function mapCellCount(layout: MapLayout): number {
  return layout.width * layout.height
}

/** Byte length of the grid payload, which is what a resize has to reallocate. */
export function mapGridByteLength(layout: MapLayout): number {
  return mapCellCount(layout) * 2
}

export interface MapLayoutTable {
  /** Indexed from zero. Use `layoutForMap` rather than indexing by layoutId. */
  readonly layouts: readonly (MapLayout | null)[]
  readonly issues: readonly MapIndexIssue[]
}

export function readMapLayoutTable(rom: RomImage, profile: MapProfileDefinition): MapLayoutTable {
  const issues: MapIndexIssue[] = []
  const space = new GbaAddressSpace(rom.size)
  const root = profile.roots.mapLayouts
  const stride = root.entryStride ?? 4
  const layouts: (MapLayout | null)[] = []

  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return { layouts, issues }
  const tableOffset = located.offset

  // How many entries there are is measured from the ROM, not taken from the
  // profile. The profile's count is what the *reference build* had; a hack that
  // grew the table to make room for a new layout would otherwise have its last
  // entries read as absent, and `layoutForMap` resolves by id, so the map that
  // claims a new slot would come back with no layout at all.
  const extent = measureLayoutTableExtent(rom, profile)
  issues.push(...extent.issues)
  const count = extent.entries

  for (let index = 0; index < count; index += 1) {
    const entryOffset = tableOffset + index * stride
    if (entryOffset + 4 > rom.size) {
      issues.push({ root: root.symbol, detail: `Entry ${index} runs past the end of the ROM` })
      layouts.push(null)
      continue
    }

    const layoutOffset = space.tryToOffset(rom.readU32LE(entryOffset))
    if (layoutOffset === null || layoutOffset + MAP_LAYOUT_SIZE > rom.size) {
      // Not necessarily corruption: some table entries are referenced by no map
      // header at all, so a null slot is recorded rather than treated as fatal.
      layouts.push(null)
      continue
    }

    layouts.push(decodeMapLayout(rom, layoutOffset))
  }

  return { layouts, issues }
}

/**
 * Resolves the layout a map header points at, by index.
 *
 * `mapLayoutId` is one-based, verified across all 518 vanilla Emerald headers.
 * The conversion lives here alone so the off-by-one cannot be reintroduced at a
 * call site, where it would silently load a neighbouring map's layout.
 */
export function layoutForMap(table: MapLayoutTable, header: MapHeader): MapLayout | null {
  if (header.layoutId < 1) return null
  return table.layouts[header.layoutId - 1] ?? null
}

/** Offsets of the two header fields that name a map's layout. */
const HEADER_LAYOUT_POINTER = 0x00
const HEADER_LAYOUT_ID = 0x12

/**
 * The address stored in `gMapLayouts` for a one-based layout id.
 *
 * The table holds pointers, and `MapLayout` is what one of them points at, so
 * assigning a layout to a map needs this rather than the decoded structure.
 */
export function layoutPointerAt(
  rom: RomImage,
  profile: MapProfileDefinition,
  layoutId: number
): GbaPointer | null {
  const root = profile.roots.mapLayouts
  const stride = root.entryStride ?? 4
  // Measured, for the same reason `readMapLayoutTable` measures: the profile's
  // count is what the *reference build* had, and creating a map appends to this
  // table. Bounding by the declared 441 meant a map on a newly created layout
  // drew perfectly — the table reader measures — while every operation that
  // went through here refused it as having "no resolvable layout". A hack with
  // two new layouts had two maps that could be painted but never resized,
  // retilesetted, or detached.
  const count = measureLayoutTableExtent(rom, profile).entries
  if (layoutId < 1 || layoutId > count) return null

  const located = locateRoot(rom, root)
  if (located.offset === null) return null

  const entryOffset = located.offset + (layoutId - 1) * stride
  if (entryOffset + 4 > rom.size) return null
  return rom.readU32LE(entryOffset)
}

/**
 * Points a map at a different layout.
 *
 * The header stores the layout *twice*: a one-based index into `gMapLayouts`
 * and the resolved pointer the engine actually loads. They must agree, so this
 * is one operation rather than two editable fields — writing either alone
 * leaves a header that contradicts itself, and the engine would follow the
 * pointer while every tool read the index.
 *
 * Both are fixed-width and in place; nothing moves.
 */
export function prepareLayoutAssignment(
  rom: RomImage,
  profile: MapProfileDefinition,
  headerOffset: RomOffset,
  layoutId: number
): { readonly writes: readonly PreparedWrite[]; readonly pointer: GbaPointer } {
  const pointer = layoutPointerAt(rom, profile, layoutId)
  if (pointer === null) {
    throw new MapLayoutError(`Layout ${layoutId} is not in this ROM's layout table`)
  }
  if (new GbaAddressSpace(rom.size).tryToOffset(pointer) === null) {
    throw new MapLayoutError(`Layout ${layoutId} holds an address outside this ROM`)
  }

  const writes: PreparedWrite[] = []

  const currentPointer = rom.readU32LE(headerOffset + HEADER_LAYOUT_POINTER)
  if (currentPointer !== pointer) {
    writes.push({
      offset: headerOffset + HEADER_LAYOUT_POINTER,
      bytes: Uint8Array.of(
        pointer & 0xff,
        (pointer >>> 8) & 0xff,
        (pointer >>> 16) & 0xff,
        (pointer >>> 24) & 0xff
      ),
      reason: `Layout pointer 0x${pointer.toString(16).toUpperCase()}`
    })
  }

  const currentId = rom.readU16LE(headerOffset + HEADER_LAYOUT_ID)
  if (currentId !== layoutId) {
    writes.push({
      offset: headerOffset + HEADER_LAYOUT_ID,
      bytes: Uint8Array.of(layoutId & 0xff, (layoutId >>> 8) & 0xff),
      reason: `Layout id ${layoutId}`
    })
  }

  return { writes, pointer }
}

export class MapLayoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MapLayoutError'
  }
}
