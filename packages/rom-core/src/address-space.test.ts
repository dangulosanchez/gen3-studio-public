import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, GbaAddressSpace, GbaPointerError, RomOffsetError } from './address-space'

const EMERALD_ROM_SIZE = 0x0100_0000

describe('GbaAddressSpace', () => {
  it('converts between stored pointers and ROM offsets', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(space.toOffset(GBA_ROM_BASE)).toBe(0)
    expect(space.toOffset(0x08123456)).toBe(0x123456)
    expect(space.toPointer(0x123456)).toBe(0x08123456)
  })

  it('rejects a pointer past the end of this ROM', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(space.isValidPointer(0x08ffffff)).toBe(true)
    expect(space.isValidPointer(0x09000000)).toBe(false)
    expect(() => space.toOffset(0x09000000)).toThrow(GbaPointerError)
  })

  it('rejects cartridge mirror addresses so a misparsed field cannot resolve', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(space.isValidPointer(0x0a000000)).toBe(false)
    expect(space.isValidPointer(0x0c123456)).toBe(false)
  })

  it('treats the null pointer as an absent reference rather than an error', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(space.isNullPointer(0)).toBe(true)
    expect(space.tryToOffset(0)).toBeNull()
    expect(() => space.toOffset(0)).toThrow(GbaPointerError)
  })

  it('reports an implausible pointer as absent so a codec can keep parsing', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(space.tryToOffset(0x00003039)).toBeNull()
    expect(space.tryToOffset(0x08000100)).toBe(0x100)
  })

  it('rejects an offset that is not inside the ROM', () => {
    const space = new GbaAddressSpace(EMERALD_ROM_SIZE)

    expect(() => space.toPointer(EMERALD_ROM_SIZE)).toThrow(RomOffsetError)
    expect(() => space.toPointer(-1)).toThrow(RomOffsetError)
  })
})
