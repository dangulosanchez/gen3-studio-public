import { GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import { decodeGen3Text, decodeGen3TextForDisplay, GEN3_TEXT_TERMINATOR } from '@gen3/rom-text'
import type { MapHeader } from './map-header'
import { locateRoot, type MapIndexIssue } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import type { PreparedWrite } from './record-write'

export const REGION_MAP_SECTION_SIZE = 8

/** Longest name the reader will follow before deciding a pointer is wrong. */
const MAX_NAME_BYTES = 64

/**
 * One region map section.
 *
 * This is where the name the player sees actually lives. A map header only
 * carries an index into this table, and many maps share a section, so a section
 * name identifies a region rather than a map.
 */
export interface RegionMapSection {
  readonly id: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly nameAddress: GbaPointer
  /** Rendered for display. Not reversible; see `nameSource` to edit. */
  readonly name: string
  /** Lossless form, with `{XX}` escapes, safe to re-encode. */
  readonly nameSource: string
  /** Stored length including the terminator, which a rename must fit or relocate. */
  readonly nameByteLength: number
}

export interface RegionMapSectionTable {
  readonly sections: readonly (RegionMapSection | null)[]
  readonly issues: readonly MapIndexIssue[]
}

export function readRegionMapSections(
  rom: RomImage,
  profile: MapProfileDefinition
): RegionMapSectionTable {
  const issues: MapIndexIssue[] = []
  const space = new GbaAddressSpace(rom.size)
  const root = profile.roots.regionMapEntries
  const stride = root.entryStride ?? REGION_MAP_SECTION_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const sections: (RegionMapSection | null)[] = []

  const located = locateRoot(rom, root)
  issues.push(...located.issues, ...located.warnings)
  if (located.offset === null) return { sections, issues }
  const tableOffset = located.offset

  for (let id = 0; id < count; id += 1) {
    const entryOffset = tableOffset + id * stride
    if (entryOffset + stride > rom.size) {
      issues.push({ root: root.symbol, detail: `Section ${id} runs past the end of the ROM` })
      sections.push(null)
      continue
    }

    const nameAddress = rom.readU32LE(entryOffset + 4)
    const nameOffset = space.tryToOffset(nameAddress)
    if (nameOffset === null) {
      issues.push({ root: root.symbol, detail: `Section ${id} has no resolvable name pointer` })
      sections.push(null)
      continue
    }

    const available = Math.min(MAX_NAME_BYTES, rom.size - nameOffset)
    const bytes = rom.readBytes(nameOffset, available)
    const terminator = bytes.indexOf(GEN3_TEXT_TERMINATOR)

    if (terminator === -1) {
      issues.push({ root: root.symbol, detail: `Section ${id} name is not terminated` })
      sections.push(null)
      continue
    }

    sections.push({
      id,
      x: rom.readU8(entryOffset),
      y: rom.readU8(entryOffset + 1),
      width: rom.readU8(entryOffset + 2),
      height: rom.readU8(entryOffset + 3),
      nameAddress,
      name: decodeGen3TextForDisplay(bytes),
      nameSource: decodeGen3Text(bytes),
      nameByteLength: terminator + 1
    })
  }

  return { sections, issues }
}

/**
 * The name a map displays, or null when its section cannot be resolved.
 *
 * An empty string is a real answer: some sections have a blank name and those
 * maps show no name popup at all.
 */
export function sectionNameForMap(table: RegionMapSectionTable, header: MapHeader): string | null {
  return table.sections[header.regionMapSectionId]?.name ?? null
}

/** Offsets inside an 8-byte region map section entry. */
const SECTION_X = 0
const SECTION_Y = 1
const SECTION_WIDTH = 2
const SECTION_HEIGHT = 3

/**
 * Changes a section's declared rectangle.
 *
 * The rectangle is the section table's claim about where a location is; the
 * section grid is the cursor's. They can disagree — vanilla has four cells
 * where they do — and only the grid decides what the cursor reports. Editing
 * this therefore changes what the *table* says, which is what the map-list
 * bounds and any tool reading the table will believe.
 *
 * Four bytes, fixed width, in place.
 */
export function prepareRegionSectionWrites(
  rom: RomImage,
  profile: MapProfileDefinition,
  sectionId: number,
  bounds: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
): PreparedWrite[] {
  const root = profile.roots.regionMapEntries
  const stride = root.entryStride ?? REGION_MAP_SECTION_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)

  if (sectionId < 0 || sectionId >= count) {
    throw new RegionSectionWriteError(`Section ${sectionId} is not in this ROM's section table`)
  }
  for (const [name, value] of Object.entries(bounds)) {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new RegionSectionWriteError(`Section ${name} ${value} does not fit in one byte`)
    }
  }

  const located = locateRoot(rom, root)
  if (located.offset === null) {
    throw new RegionSectionWriteError('The region map section table does not address this ROM')
  }

  const entryOffset = located.offset + sectionId * stride
  if (entryOffset + stride > rom.size) {
    throw new RegionSectionWriteError(`Section ${sectionId} runs past the end of the ROM`)
  }

  const writes: PreparedWrite[] = []
  const field = (offset: number, value: number, label: string): void => {
    if (rom.readU8(entryOffset + offset) === value) return
    writes.push({
      offset: entryOffset + offset,
      bytes: Uint8Array.of(value),
      reason: `Section ${sectionId} ${label} ${value}`
    })
  }

  field(SECTION_X, bounds.x, 'x')
  field(SECTION_Y, bounds.y, 'y')
  field(SECTION_WIDTH, bounds.width, 'width')
  field(SECTION_HEIGHT, bounds.height, 'height')

  return writes
}

export class RegionSectionWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RegionSectionWriteError'
  }
}
