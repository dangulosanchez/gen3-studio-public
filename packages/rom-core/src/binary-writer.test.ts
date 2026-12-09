import { describe, expect, it } from 'vitest'
import { BinaryRangeError, BinaryWriter } from './binary-writer'
import { BinaryReader } from './binary-reader'
import { RomImage } from './rom-image'

describe('BinaryWriter', () => {
  it('round-trips an encoded structure through BinaryReader', () => {
    const encoded = new BinaryWriter()
      .u8(0x02)
      .pointer(0x08001234)
      .s32(-40)
      .u16(0xbeef)
      .bytes(Uint8Array.of(0xde, 0xad))
      .toBytes()

    const reader = new BinaryReader(RomImage.from(encoded))

    expect(encoded.byteLength).toBe(13)
    expect(reader.u8()).toBe(0x02)
    expect(reader.pointer()).toBe(0x08001234)
    expect(reader.s32()).toBe(-40)
    expect(reader.u16()).toBe(0xbeef)
    expect([...reader.bytes(2)]).toEqual([0xde, 0xad])
  })

  it('throws instead of truncating an out-of-range field', () => {
    expect(() => new BinaryWriter().u8(500)).toThrow(BinaryRangeError)
    expect(() => new BinaryWriter().u16(0x10000)).toThrow(BinaryRangeError)
    expect(() => new BinaryWriter().s8(-129)).toThrow(BinaryRangeError)
    expect(() => new BinaryWriter().u8(1.5)).toThrow(BinaryRangeError)
    expect(() => new BinaryWriter().u8(-1)).toThrow(BinaryRangeError)
  })

  it('grows past its initial capacity without corrupting written bytes', () => {
    const writer = new BinaryWriter(2)
    for (let value = 0; value < 300; value += 1) writer.u16(value)

    const reader = new BinaryReader(RomImage.from(writer.toBytes()))

    expect(writer.length).toBe(600)
    expect(reader.u16()).toBe(0)
    expect(reader.seek(598).u16()).toBe(299)
  })
})
