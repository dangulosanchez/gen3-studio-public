import { GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'

/**
 * A ROM image built byte by byte, for tests that need to know exactly what is
 * in it.
 *
 * Zero is the default background rather than a random pattern on purpose: a
 * zero word is not a valid GBA ROM pointer, so a synthetic image starts with no
 * accidental referrers and every match a scan reports is one the test planted.
 */
export class SyntheticRom {
  readonly bytes: Uint8Array

  constructor(size: number, background = 0x00) {
    this.bytes = new Uint8Array(size).fill(background)
  }

  fill(start: RomOffset, length: number, byte: number): this {
    this.bytes.fill(byte, start, start + length)
    return this
  }

  write(start: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, start)
    return this
  }

  /** Stores a little-endian pointer to `target` at `offset`, alignment ignored. */
  pointerTo(offset: RomOffset, target: RomOffset): this {
    const value = (GBA_ROM_BASE + target) >>> 0
    this.bytes[offset] = value & 0xff
    this.bytes[offset + 1] = (value >>> 8) & 0xff
    this.bytes[offset + 2] = (value >>> 16) & 0xff
    this.bytes[offset + 3] = (value >>> 24) & 0xff
    return this
  }

  image(): RomImage {
    return RomImage.from(this.bytes)
  }
}
