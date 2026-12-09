import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'

/** Size used by the synthetic fixtures. Large enough for realistic pointers. */
export const FIXTURE_ROM_SIZE = 0x2000

/**
 * Writes script bytes into a blank ROM at a chosen offset.
 *
 * Fixtures are synthetic. No ROM enters this repository, so every structural
 * assertion here is built from bytes the test itself lays down.
 */
export class ScriptRomBuilder {
  readonly #bytes: Uint8Array

  constructor(size: number = FIXTURE_ROM_SIZE) {
    this.#bytes = new Uint8Array(size).fill(0xff)
  }

  write(offset: number, bytes: readonly number[]): this {
    this.#bytes.set(Uint8Array.from(bytes), offset)
    return this
  }

  build(): RomImage {
    return RomImage.from(this.#bytes)
  }
}

/** Little-endian helpers so tests read as the byte layout they assert. */
export function u16le(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

export function u32le(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

/** A GBA pointer to a ROM offset, as stored in script bytes. */
export function pointerTo(offset: number): readonly number[] {
  return u32le((GBA_ROM_BASE + offset) >>> 0)
}
