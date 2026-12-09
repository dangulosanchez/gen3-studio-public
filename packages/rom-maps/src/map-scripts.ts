import { GbaAddressSpace, type GbaPointer, type RomImage } from '@gen3/rom-core'
import type { MapHeader } from './map-header'
import type { MapIndexIssue } from './map-index'

/**
 * A map script entry is a type byte followed by a 32-bit pointer.
 *
 * Five bytes, so the pointer sits at an **unaligned** offset. A reader that
 * assumed 4-byte alignment would read garbage on every second entry.
 */
export const MAP_SCRIPT_ENTRY_SIZE = 5

/** Conditional entries are var, comparison value, then a pointer. */
export const MAP_SCRIPT_CONDITION_SIZE = 8

const MAX_ENTRIES = 32
const MAX_CONDITIONS = 64

export enum MapScriptType {
  OnLoad = 1,
  OnFrameTable = 2,
  OnTransition = 3,
  OnWarpIntoMapTable = 4,
  OnResume = 5,
  OnDiveWarp = 6,
  OnReturnToField = 7
}

const TYPE_LABELS: Readonly<Record<number, string>> = {
  [MapScriptType.OnLoad]: 'On load',
  [MapScriptType.OnFrameTable]: 'On frame',
  [MapScriptType.OnTransition]: 'On transition',
  [MapScriptType.OnWarpIntoMapTable]: 'On warp into map',
  [MapScriptType.OnResume]: 'On resume',
  [MapScriptType.OnDiveWarp]: 'On dive warp',
  [MapScriptType.OnReturnToField]: 'On return to field'
}

export function mapScriptTypeLabel(type: number): string {
  return TYPE_LABELS[type] ?? `Type ${type}`
}

export function isKnownMapScriptType(type: number): type is MapScriptType {
  return type >= MapScriptType.OnLoad && type <= MapScriptType.OnReturnToField
}

/**
 * Types whose pointer leads to a table of conditions rather than to a script.
 *
 * Everything else runs its script unconditionally at the moment its type names.
 */
export function isConditionalScriptType(type: number): boolean {
  return type === MapScriptType.OnFrameTable || type === MapScriptType.OnWarpIntoMapTable
}

export interface MapScriptCondition {
  readonly variable: number
  readonly value: number
  readonly script: GbaPointer
}

export interface MapScriptEntry {
  readonly type: number
  readonly typeLabel: string
  /** Set for unconditional entries. */
  readonly script: GbaPointer | null
  /** Populated for the two table types; empty otherwise. */
  readonly conditions: readonly MapScriptCondition[]
}

export interface MapScriptTable {
  readonly entries: readonly MapScriptEntry[]
  readonly issues: readonly MapIndexIssue[]
}

function readConditions(
  rom: RomImage,
  space: GbaAddressSpace,
  pointer: GbaPointer,
  issues: MapIndexIssue[]
): MapScriptCondition[] {
  const start = space.tryToOffset(pointer)
  if (start === null) {
    issues.push({ root: 'mapScripts', detail: 'A condition table does not address this ROM' })
    return []
  }

  const conditions: MapScriptCondition[] = []
  for (let index = 0; index < MAX_CONDITIONS; index += 1) {
    const entry = start + index * MAP_SCRIPT_CONDITION_SIZE
    if (entry + MAP_SCRIPT_CONDITION_SIZE > rom.size) break

    // A zero variable terminates the table.
    const variable = rom.readU16LE(entry)
    if (variable === 0) return conditions

    const script = rom.readU32LE(entry + 4)
    if (space.tryToOffset(script) === null) {
      issues.push({
        root: 'mapScripts',
        detail: `Condition ${index + 1} script pointer does not address this ROM`
      })
      return []
    }

    conditions.push({
      variable,
      value: rom.readU16LE(entry + 2),
      script
    })
  }

  issues.push({ root: 'mapScripts', detail: 'A condition table did not terminate' })
  return []
}

/**
 * Reads a map's script table.
 *
 * The list ends at a zero type byte. Entries are not aligned, and neither are
 * the condition tables the two table types point at.
 */
export function readMapScripts(rom: RomImage, header: MapHeader): MapScriptTable {
  const issues: MapIndexIssue[] = []
  const space = new GbaAddressSpace(rom.size)
  const start = space.tryToOffset(header.scripts)
  if (start === null) {
    if (header.scripts !== 0) {
      issues.push({ root: 'mapScripts', detail: 'Level-script table does not address this ROM' })
    }
    return { entries: [], issues }
  }

  const entries: MapScriptEntry[] = []

  for (let index = 0; index < MAX_ENTRIES; index += 1) {
    const entry = start + index * MAP_SCRIPT_ENTRY_SIZE
    if (entry + MAP_SCRIPT_ENTRY_SIZE > rom.size) {
      issues.push({ root: 'mapScripts', detail: 'The script table runs past the end of the ROM' })
      return { entries, issues }
    }

    const type = rom.readU8(entry)
    if (type === 0) return { entries, issues }
    if (!isKnownMapScriptType(type)) {
      issues.push({
        root: 'mapScripts',
        detail: `Map-script entry ${index + 1} has unsupported entry type ${type}; decoding stopped`
      })
      return { entries, issues }
    }

    const pointer = rom.readU32LE(entry + 1)
    const conditional = isConditionalScriptType(type)

    entries.push({
      type,
      typeLabel: mapScriptTypeLabel(type),
      script: conditional ? null : pointer,
      conditions: conditional ? readConditions(rom, space, pointer, issues) : []
    })
  }

  issues.push({ root: 'mapScripts', detail: 'The script table did not terminate' })
  return { entries, issues }
}
