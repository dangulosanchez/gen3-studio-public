export class RomBoundsError extends RangeError {
  constructor(offset: number, length: number, romSize: number) {
    super(
      `ROM range 0x${offset.toString(16)}..0x${(offset + length).toString(16)} exceeds ${romSize} bytes`
    )
    this.name = 'RomBoundsError'
  }
}

/**
 * Immutable view of one ROM image.
 *
 * Construction and export both copy their data so an editor cannot mutate ROM
 * bytes without first producing an operation and ChangeSet.
 */
export class RomImage {
  readonly #bytes: Uint8Array
  readonly #view: DataView

  private constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    // `from` copies, so this instance exclusively owns the buffer and the view
    // can be built once. Structure decoding reads hundreds of thousands of
    // values per tileset, so allocating a DataView per read is not viable.
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  static from(bytes: Uint8Array): RomImage {
    // Buffer subclasses Uint8Array but overrides `slice` to return a shared
    // view. `Uint8Array.from` always copies, preserving this class's immutable
    // ownership guarantee for bytes read through Node's filesystem APIs.
    return new RomImage(Uint8Array.from(bytes))
  }

  get size(): number {
    return this.#bytes.byteLength
  }

  readU8(offset: number): number {
    this.assertRange(offset, 1)
    return this.#view.getUint8(offset)
  }

  readS8(offset: number): number {
    this.assertRange(offset, 1)
    return this.#view.getInt8(offset)
  }

  readU16LE(offset: number): number {
    this.assertRange(offset, 2)
    return this.#view.getUint16(offset, true)
  }

  readS16LE(offset: number): number {
    this.assertRange(offset, 2)
    return this.#view.getInt16(offset, true)
  }

  readU32LE(offset: number): number {
    this.assertRange(offset, 4)
    return this.#view.getUint32(offset, true)
  }

  readS32LE(offset: number): number {
    this.assertRange(offset, 4)
    return this.#view.getInt32(offset, true)
  }

  readBytes(offset: number, length: number): Uint8Array {
    this.assertRange(offset, length)
    return Uint8Array.from(this.#bytes.subarray(offset, offset + length))
  }

  exportBytes(): Uint8Array {
    return Uint8Array.from(this.#bytes)
  }

  private assertRange(offset: number, length: number): void {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0
    ) {
      throw new RomBoundsError(offset, length, this.size)
    }

    if (offset + length > this.size) {
      throw new RomBoundsError(offset, length, this.size)
    }
  }
}
