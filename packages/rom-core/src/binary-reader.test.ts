import { describe, expect, it } from 'vitest'
import { BinaryReader } from './binary-reader'
import { GbaAddressSpace } from './address-space'
import { RomBoundsError, RomImage } from './rom-image'

describe('BinaryReader', () => {
  it('reads fields in declaration order and advances by each field width', () => {
    const rom = RomImage.from(Uint8Array.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]))
    const reader = new BinaryReader(rom)

    expect(reader.u8()).toBe(0x01)
    expect(reader.u16()).toBe(0x0302)
    expect(reader.u32()).toBe(0x07060504)
    expect(reader.offset).toBe(7)
    expect(reader.remaining).toBe(0)
  })

  it('reads an unaligned pointer, as a map script entry stores one after its type byte', () => {
    // map_script emits `.byte type` then `.4byte script`, so the pointer sits at
    // an odd offset. A reader that assumed 4-byte alignment would read garbage.
    const rom = RomImage.from(Uint8Array.from([0x02, 0x34, 0x12, 0x00, 0x08, 0x00]))
    const reader = new BinaryReader(rom)

    expect(reader.u8()).toBe(0x02)
    expect(reader.pointer()).toBe(0x08001234)
    expect(reader.offset).toBe(5)
  })

  it('resolves a pointer through the address space without disturbing the cursor', () => {
    const bytes = new Uint8Array(0x40)
    bytes.set([0x20, 0x00, 0x00, 0x08], 0x00)
    bytes.set([0xaa, 0xbb], 0x20)

    const rom = RomImage.from(bytes)
    const space = new GbaAddressSpace(rom.size)
    const reader = new BinaryReader(rom)

    const target = space.toOffset(reader.pointer())

    expect(reader.at(target).u16()).toBe(0xbbaa)
    expect(reader.offset).toBe(4)
  })

  it('reads signed fields', () => {
    const rom = RomImage.from(Uint8Array.from([0xf0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))
    const reader = new BinaryReader(rom)

    expect(reader.s8()).toBe(-16)
    expect(reader.s16()).toBe(-1)
    expect(reader.s32()).toBe(-1)
  })

  it('leaves the cursor in place when a read runs past the end of the ROM', () => {
    const reader = new BinaryReader(RomImage.from(new Uint8Array(4)), 2)

    expect(() => reader.u32()).toThrow(RomBoundsError)
    expect(reader.offset).toBe(2)
  })

  it('rejects seeking outside the ROM but allows seeking to its end', () => {
    const reader = new BinaryReader(RomImage.from(new Uint8Array(4)))

    expect(reader.seek(4).remaining).toBe(0)
    expect(() => reader.seek(5)).toThrow(RomBoundsError)
    expect(() => reader.seek(-1)).toThrow(RomBoundsError)
  })

  it('skips backward to re-read a field but will not skip past the start', () => {
    const reader = new BinaryReader(RomImage.from(Uint8Array.from([0x11, 0x22, 0x33, 0x44])), 2)

    expect(reader.skip(-2).u8()).toBe(0x11)
    expect(() => reader.skip(-2)).toThrow(RomBoundsError)
  })
})
