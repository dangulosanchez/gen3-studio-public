import type { GbaPointer } from './address-space'
import { RomBoundsError, RomImage } from './rom-image'

/**
 * Sequential cursor over a {@link RomImage}.
 *
 * Structure codecs read fields in declaration order, so they should not repeat
 * offset arithmetic. Bounds checking stays in `RomImage`; this type only tracks
 * position.
 *
 * Signed accessors matter: `MapLayout` dimensions and `MapConnection` offsets
 * are signed 32-bit fields.
 */
export class BinaryReader {
  #offset: number

  constructor(
    readonly rom: RomImage,
    offset: number = 0
  ) {
    this.#offset = 0
    this.seek(offset)
  }

  get offset(): number {
    return this.#offset
  }

  get remaining(): number {
    return this.rom.size - this.#offset
  }

  /** Positions the cursor. The end of the ROM is a legal position to seek to. */
  seek(offset: number): this {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.rom.size) {
      throw new RomBoundsError(offset, 0, this.rom.size)
    }

    this.#offset = offset
    return this
  }

  skip(count: number): this {
    return this.seek(this.#offset + count)
  }

  /** Forks an independent cursor, for following a pointer without losing position. */
  at(offset: number): BinaryReader {
    return new BinaryReader(this.rom, offset)
  }

  u8(): number {
    return this.take(1, this.rom.readU8(this.#offset))
  }

  s8(): number {
    return this.take(1, this.rom.readS8(this.#offset))
  }

  u16(): number {
    return this.take(2, this.rom.readU16LE(this.#offset))
  }

  s16(): number {
    return this.take(2, this.rom.readS16LE(this.#offset))
  }

  u32(): number {
    return this.take(4, this.rom.readU32LE(this.#offset))
  }

  s32(): number {
    return this.take(4, this.rom.readS32LE(this.#offset))
  }

  /**
   * Reads a stored 32-bit address.
   *
   * The value is returned unresolved. Converting it to an offset requires a
   * `GbaAddressSpace`, which is what applies the bounds and null-pointer rules.
   */
  pointer(): GbaPointer {
    return this.u32()
  }

  bytes(length: number): Uint8Array {
    return this.take(length, this.rom.readBytes(this.#offset, length))
  }

  /**
   * Advances only after the read succeeds, so a bounds failure leaves the
   * cursor where a caller can report it.
   */
  private take<T>(width: number, value: T): T {
    this.#offset += width
    return value
  }
}
