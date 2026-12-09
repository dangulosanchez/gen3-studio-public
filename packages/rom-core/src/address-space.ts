/** A byte index into the ROM image as loaded from disk. */
export type RomOffset = number

/** A 32-bit address as stored inside the ROM, in the GBA CPU address space. */
export type GbaPointer = number

/**
 * Game Pak ROM is mapped at 0x08000000 (wait state 0). The cartridge is also
 * mirrored at 0x0A000000 and 0x0C000000, but Gen III data uses the wait state 0
 * region exclusively.
 *
 * Only the canonical base is accepted. Treating a mirror as valid would let a
 * misparsed field such as 0x0C123456 resolve to a plausible-looking offset and
 * hide the parse error instead of surfacing it.
 */
export const GBA_ROM_BASE = 0x08000000

export const GBA_ROM_MIRROR_BASES = [0x0a000000, 0x0c000000] as const

/** Gen III stores absent references as an all-zero pointer. */
export const GBA_NULL_POINTER = 0x00000000

export class GbaPointerError extends RangeError {
  constructor(pointer: number, romSize: number) {
    super(
      `0x${(pointer >>> 0).toString(16).padStart(8, '0')} is not a pointer into a ${romSize}-byte ROM`
    )
    this.name = 'GbaPointerError'
  }
}

export class RomOffsetError extends RangeError {
  constructor(offset: number, romSize: number) {
    super(`ROM offset 0x${offset.toString(16)} is outside a ${romSize}-byte ROM`)
    this.name = 'RomOffsetError'
  }
}

/**
 * Converts between stored GBA pointers and ROM offsets.
 *
 * All pointer arithmetic belongs here. Feature code that subtracts 0x08000000
 * inline loses the bounds check and cannot be adapted to expanded ROMs.
 */
export class GbaAddressSpace {
  constructor(readonly romSize: number) {
    if (!Number.isSafeInteger(romSize) || romSize <= 0) {
      throw new RangeError(`A ROM address space needs a positive size, received ${romSize}`)
    }
  }

  isNullPointer(pointer: number): boolean {
    return pointer >>> 0 === GBA_NULL_POINTER
  }

  isValidPointer(pointer: number): boolean {
    if (!Number.isSafeInteger(pointer)) return false

    const unsigned = pointer >>> 0
    if (unsigned < GBA_ROM_BASE) return false

    return unsigned - GBA_ROM_BASE < this.romSize
  }

  /** Resolves a pointer, throwing when it does not address this ROM. */
  toOffset(pointer: GbaPointer): RomOffset {
    if (!this.isValidPointer(pointer)) {
      throw new GbaPointerError(pointer, this.romSize)
    }

    return (pointer >>> 0) - GBA_ROM_BASE
  }

  /**
   * Resolves an optional reference.
   *
   * Returns null for the null pointer and for any pointer outside the ROM, so a
   * codec can record a diagnostic for an implausible field instead of aborting
   * the whole structure.
   */
  tryToOffset(pointer: GbaPointer): RomOffset | null {
    if (this.isNullPointer(pointer) || !this.isValidPointer(pointer)) return null
    return (pointer >>> 0) - GBA_ROM_BASE
  }

  toPointer(offset: RomOffset): GbaPointer {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.romSize) {
      throw new RomOffsetError(offset, this.romSize)
    }

    return (GBA_ROM_BASE + offset) >>> 0
  }
}
