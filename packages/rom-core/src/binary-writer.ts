import type { GbaPointer } from './address-space'

export class BinaryRangeError extends RangeError {
  constructor(value: number, field: string) {
    super(`${value} does not fit in ${field}`)
    this.name = 'BinaryRangeError'
  }
}

/**
 * Builds an encoded structure payload.
 *
 * A writer never touches ROM bytes. It produces a buffer that an operation
 * hands to `ChangeSetBuilder.patch`, so every write still carries an
 * original-byte precondition.
 *
 * Every accessor range-checks. Silent truncation of an out-of-range field is
 * how a plausible-looking editor corrupts a ROM.
 */
export class BinaryWriter {
  #bytes: Uint8Array
  #length = 0
  #view: DataView

  constructor(initialCapacity = 64) {
    this.#bytes = new Uint8Array(Math.max(1, initialCapacity))
    this.#view = new DataView(this.#bytes.buffer)
  }

  get length(): number {
    return this.#length
  }

  u8(value: number): this {
    this.assertRange(value, 0, 0xff, 'a u8')
    this.reserve(1)
    this.#view.setUint8(this.#length, value)
    this.#length += 1
    return this
  }

  s8(value: number): this {
    this.assertRange(value, -0x80, 0x7f, 'an s8')
    this.reserve(1)
    this.#view.setInt8(this.#length, value)
    this.#length += 1
    return this
  }

  u16(value: number): this {
    this.assertRange(value, 0, 0xffff, 'a u16')
    this.reserve(2)
    this.#view.setUint16(this.#length, value, true)
    this.#length += 2
    return this
  }

  s16(value: number): this {
    this.assertRange(value, -0x8000, 0x7fff, 'an s16')
    this.reserve(2)
    this.#view.setInt16(this.#length, value, true)
    this.#length += 2
    return this
  }

  u32(value: number): this {
    this.assertRange(value, 0, 0xffffffff, 'a u32')
    this.reserve(4)
    this.#view.setUint32(this.#length, value, true)
    this.#length += 4
    return this
  }

  s32(value: number): this {
    this.assertRange(value, -0x80000000, 0x7fffffff, 'an s32')
    this.reserve(4)
    this.#view.setInt32(this.#length, value, true)
    this.#length += 4
    return this
  }

  /**
   * Writes a resolved 32-bit address. The caller is responsible for having
   * produced it through a `GbaAddressSpace`.
   */
  pointer(value: GbaPointer): this {
    return this.u32(value >>> 0)
  }

  bytes(value: Uint8Array): this {
    this.reserve(value.byteLength)
    this.#bytes.set(value, this.#length)
    this.#length += value.byteLength
    return this
  }

  toBytes(): Uint8Array {
    return this.#bytes.slice(0, this.#length)
  }

  private assertRange(value: number, min: number, max: number, field: string): void {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new BinaryRangeError(value, field)
    }
  }

  private reserve(additional: number): void {
    const required = this.#length + additional
    if (required <= this.#bytes.byteLength) return

    let capacity = this.#bytes.byteLength
    while (capacity < required) capacity *= 2

    const grown = new Uint8Array(capacity)
    grown.set(this.#bytes.subarray(0, this.#length))
    this.#bytes = grown
    this.#view = new DataView(grown.buffer)
  }
}
