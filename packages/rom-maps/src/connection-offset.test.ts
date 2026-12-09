import { describe, expect, it } from 'vitest'
import { MAP_CONNECTION_FIELDS } from './map-fields'
import { encodeField } from './record-write'

/**
 * A connection's offset is signed.
 *
 * It was declared `u32` with a floor of zero while its own note said "signed",
 * the reader decoded it signed, and the writer encoded it with `setInt32`. The
 * result: 18 of vanilla's 148 connections hold a negative offset — one is
 * -100 — and none of them could be edited. Typing a negative was refused by the
 * field's range, and dragging a neighbour the other way failed its own
 * round-trip check, because the verifier read the value back unsigned.
 */
describe('the connection offset field', () => {
  const offset = MAP_CONNECTION_FIELDS.find((field) => field.key === 'offset')

  it('is declared signed, in both directions', () => {
    expect(offset?.encoding).toBe('s32')
    expect(offset?.minimum).toBeLessThan(0)
  })

  it('accepts a negative shift and writes two-s complement', () => {
    const bytes = new Uint8Array(12)
    encodeField(
      { field: offset!, value: -2 },
      0,
      (at) => bytes[at],
      (at, value) => {
        bytes[at] = value & 0xff
      }
    )

    // -2 over four bytes, little-endian.
    expect([...bytes.subarray(4, 8)]).toEqual([0xfe, 0xff, 0xff, 0xff])
  })

  it('still writes a positive shift the same way it always did', () => {
    const bytes = new Uint8Array(12)
    encodeField(
      { field: offset!, value: 6 },
      0,
      (at) => bytes[at],
      (at, value) => {
        bytes[at] = value & 0xff
      }
    )

    expect([...bytes.subarray(4, 8)]).toEqual([6, 0, 0, 0])
  })

  it('reaches the lowest offset vanilla actually uses', () => {
    const bytes = new Uint8Array(12)

    expect(() =>
      encodeField(
        { field: offset!, value: -100 },
        0,
        (at) => bytes[at],
        (at, value) => {
          bytes[at] = value & 0xff
        }
      )
    ).not.toThrow()
  })
})
