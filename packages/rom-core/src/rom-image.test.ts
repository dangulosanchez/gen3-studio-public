import { describe, expect, it } from 'vitest'
import { RomBoundsError, RomImage } from './rom-image'

describe('RomImage', () => {
  it('reads little-endian values without exposing mutable storage', () => {
    const source = Uint8Array.from([0x11, 0x22, 0x33, 0x44])
    const rom = RomImage.from(source)

    source[0] = 0xff

    expect(rom.readU8(0)).toBe(0x11)
    expect(rom.readU16LE(0)).toBe(0x2211)
    expect(rom.readU32LE(0)).toBe(0x44332211)
  })

  it('copies Node Buffers whose slice method would otherwise share storage', () => {
    const source = Buffer.from([0x11, 0x22, 0x33])
    const rom = RomImage.from(source)
    const exported = rom.exportBytes()
    const read = rom.readBytes(0, 2)

    source[0] = 0xaa
    exported[1] = 0xbb
    read[0] = 0xcc

    expect([...rom.exportBytes()]).toEqual([0x11, 0x22, 0x33])
  })

  it('reads signed values, as map dimensions and connection offsets require', () => {
    const rom = RomImage.from(Uint8Array.from([0xff, 0xff, 0xff, 0xff]))

    expect(rom.readS8(0)).toBe(-1)
    expect(rom.readS16LE(0)).toBe(-1)
    expect(rom.readS32LE(0)).toBe(-1)
    expect(rom.readU32LE(0)).toBe(0xffffffff)
  })

  it('rejects reads beyond the image boundary', () => {
    const rom = RomImage.from(new Uint8Array(4))

    expect(() => rom.readU32LE(1)).toThrow(RomBoundsError)
    expect(() => rom.readBytes(-1, 1)).toThrow(RomBoundsError)
  })
})
