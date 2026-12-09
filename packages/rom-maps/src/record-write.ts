import type { RomImage, RomOffset } from '@gen3/rom-core'
import { MapWriteError } from './map-write'

/**
 * How a field sits inside its record.
 *
 * `bit` addresses one flag inside a shared byte, and the nibble encodings one
 * half of one; both read the byte they share so a neighbouring field survives.
 */
export type FieldEncoding =
  'u8' | 's16' | 'u16' | 's32' | 'u32' | 'nibbleLow' | 'nibbleHigh' | 'bit'

export interface FieldDefinition {
  readonly key: string
  readonly label: string
  /** Byte offset within the record. */
  readonly offset: number
  readonly encoding: FieldEncoding
  readonly minimum: number
  readonly maximum: number
  /** Which bit, for the `bit` encoding. */
  readonly bit?: number
  readonly note?: string
  /**
   * How the number is best shown, when the range alone does not say.
   *
   * `flag` is a byte the game reads as a yes or no even though it can hold
   * 0–255. The control is a switch, and a value the switch cannot represent is
   * shown as itself rather than rounded into one — see `cave` in
   * `map-fields.ts`, where 1 and 2 mean different things to two different
   * pieces of the engine.
   */
  readonly presentation?: 'flag'
}

export interface FieldChange {
  readonly field: FieldDefinition
  readonly value: number
}

export interface PreparedWrite {
  readonly offset: RomOffset
  readonly bytes: Uint8Array
  readonly reason: string
}

/**
 * Encodes a set of field changes as non-overlapping byte writes.
 *
 * Shared by every fixed-width record the editor writes: events, map headers,
 * connections, encounter slots. None of them can grow, so none of them needs an
 * allocator; they differ only in which fields they declare.
 *
 * Changes are applied against a working copy rather than one at a time, because
 * several fields can share a byte. Prepared separately, the second would read
 * the original and discard the first, and a ChangeSet rejects overlapping
 * patches outright.
 */
/**
 * Lays one field's value into bytes, wherever those bytes live.
 *
 * Split out so a record built from nothing encodes by exactly the same rules as
 * one edited in place. Two encoders for one format is how a nibble ends up in
 * the wrong half of a byte in only one of the two paths, and only on the record
 * nobody tested.
 *
 * `byteAt` and `put` take absolute offsets, so the caller decides whether that
 * means "into the ROM" or "into a buffer I am assembling".
 */
export function encodeField(
  { field, value }: FieldChange,
  baseOffset: number,
  byteAt: (offset: number) => number,
  put: (offset: number, value: number) => void
): void {
  if (!Number.isInteger(value)) {
    throw new MapWriteError(`${field.label} must be a whole number`)
  }
  if (value < field.minimum || value > field.maximum) {
    throw new MapWriteError(`${field.label} must be between ${field.minimum} and ${field.maximum}`)
  }

  const offset = baseOffset + field.offset

  switch (field.encoding) {
    case 'u8':
      put(offset, value)
      break
    case 's16':
    case 'u16':
      put(offset, value)
      put(offset + 1, value >> 8)
      break
    // Same four bytes either way — two's complement is the encoding, so the
    // signedness is a fact about how the value is *read back*, not written.
    case 's32':
    case 'u32':
      put(offset, value)
      put(offset + 1, value >> 8)
      put(offset + 2, value >> 16)
      put(offset + 3, value >>> 24)
      break
    case 'nibbleLow':
      put(offset, (byteAt(offset) & 0xf0) | (value & 0x0f))
      break
    case 'nibbleHigh':
      put(offset, (byteAt(offset) & 0x0f) | ((value & 0x0f) << 4))
      break
    case 'bit': {
      const mask = 1 << (field.bit ?? 0)
      const current = byteAt(offset)
      put(offset, value ? current | mask : current & ~mask)
      break
    }
  }
}

export function prepareRecordWrites(
  rom: RomImage,
  recordOffset: RomOffset,
  changes: readonly FieldChange[]
): PreparedWrite[] {
  const bytes = new Map<number, number>()
  const reasons = new Map<number, string[]>()

  const byteAt = (offset: number): number => bytes.get(offset) ?? rom.readU8(offset)
  const put = (offset: number, value: number, reason: string): void => {
    bytes.set(offset, value & 0xff)
    reasons.set(offset, [...(reasons.get(offset) ?? []), reason])
  }

  for (const change of changes) {
    encodeField(change, recordOffset, byteAt, (offset, value) =>
      put(offset, value, `Set ${change.field.label} to ${change.value}`)
    )
  }

  // Group written bytes into contiguous runs, so a field reads as one patch
  // rather than as a scatter of bytes that happened to differ. A run whose
  // every byte already holds its value is dropped: that field did not change.
  const written = [...bytes.entries()].sort(([left], [right]) => left - right)
  const writes: PreparedWrite[] = []

  for (const [offset, value] of written) {
    const previous = writes[writes.length - 1]
    if (previous && previous.offset + previous.bytes.byteLength === offset) {
      const joined = new Uint8Array(previous.bytes.byteLength + 1)
      joined.set(previous.bytes)
      joined[previous.bytes.byteLength] = value
      writes[writes.length - 1] = {
        offset: previous.offset,
        bytes: joined,
        reason: [...new Set([previous.reason, ...(reasons.get(offset) ?? [])])].join('; ')
      }
      continue
    }
    writes.push({
      offset,
      bytes: Uint8Array.of(value),
      reason: [...new Set(reasons.get(offset) ?? [])].join('; ')
    })
  }

  return writes.filter((write) =>
    [...write.bytes].some((value, index) => rom.readU8(write.offset + index) !== value)
  )
}
