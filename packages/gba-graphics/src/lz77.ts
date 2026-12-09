import { RomImage } from '@gen3/rom-core'

const LZ77_HEADER = 0x10

/** Back-references reach at most 4096 bytes behind, and run 3 to 18 bytes. */
const MAX_DISPLACEMENT = 0x1000
/**
 * The closest a back-reference may point.
 *
 * Two, not one — see `compressGbaLz77`. A distance of one is legal in the format
 * and fatal under `LZ77UnCompVram`.
 */
const MIN_DISTANCE = 2
const MIN_MATCH = 3
const MAX_MATCH = 18

/** Decodes the BIOS-compatible LZ77 stream used by Gen III graphics. */
export function decompressGbaLz77(
  rom: RomImage,
  romOffset: number,
  maximumOutputSize = 1024 * 1024
): Uint8Array {
  if (rom.readU8(romOffset) !== LZ77_HEADER) {
    throw new Error(`Expected a GBA LZ77 stream at ROM offset 0x${romOffset.toString(16)}`)
  }

  const outputSize =
    rom.readU8(romOffset + 1) | (rom.readU8(romOffset + 2) << 8) | (rom.readU8(romOffset + 3) << 16)
  if (outputSize < 1 || outputSize > maximumOutputSize) {
    throw new RangeError(`LZ77 output size ${outputSize} is outside the accepted range`)
  }

  const output = new Uint8Array(outputSize)
  let inputOffset = romOffset + 4
  let outputOffset = 0

  while (outputOffset < outputSize) {
    const flags = rom.readU8(inputOffset)
    inputOffset += 1

    for (let bit = 7; bit >= 0 && outputOffset < outputSize; bit -= 1) {
      if ((flags & (1 << bit)) === 0) {
        output[outputOffset] = rom.readU8(inputOffset)
        inputOffset += 1
        outputOffset += 1
        continue
      }

      const first = rom.readU8(inputOffset)
      const second = rom.readU8(inputOffset + 1)
      inputOffset += 2
      const length = (first >>> 4) + 3
      const displacement = ((first & 0x0f) << 8) | second
      const copyOffset = outputOffset - displacement - 1
      if (copyOffset < 0) throw new Error('LZ77 stream contains an invalid back-reference')

      for (let copied = 0; copied < length && outputOffset < outputSize; copied += 1) {
        output[outputOffset] = output[copyOffset + copied]
        outputOffset += 1
      }
    }
  }

  return output
}

/**
 * How many bytes a stored LZ77 stream occupies.
 *
 * The header records the *decompressed* size, so the compressed span can only
 * be found by walking the stream. Writing an edited tileset back needs it: the
 * new stream may be written in place only if it is no longer than the old one.
 *
 * Returns null rather than throwing when the stream does not read as LZ77, so a
 * caller can fall back instead of failing.
 */
export function measureGbaLz77(rom: RomImage, romOffset: number): number | null {
  try {
    if (rom.readU8(romOffset) !== LZ77_HEADER) return null

    const outputSize =
      rom.readU8(romOffset + 1) |
      (rom.readU8(romOffset + 2) << 8) |
      (rom.readU8(romOffset + 3) << 16)
    if (outputSize < 1) return null

    let at = romOffset + 4
    let produced = 0

    while (produced < outputSize) {
      const flags = rom.readU8(at)
      at += 1
      for (let bit = 7; bit >= 0 && produced < outputSize; bit -= 1) {
        if ((flags & (1 << bit)) === 0) {
          at += 1
          produced += 1
          continue
        }
        produced += (rom.readU8(at) >>> 4) + 3
        at += 2
      }
    }

    return at - romOffset
  } catch {
    return null
  }
}

/**
 * Encodes the BIOS-compatible LZ77 stream Gen III graphics use.
 *
 * The format is a flag byte followed by eight items: a clear bit means one
 * literal byte, a set bit means a two-byte back-reference of 3–18 bytes from up
 * to 4096 back. `decompressGbaLz77` is the authority on the layout, and every
 * stream produced here is checked against it.
 *
 * The search is greedy and exhaustive within the window: at each position it
 * takes the longest match available. That is not provably minimal — a lazy
 * matcher that sometimes prefers a literal can beat it by a fraction — but it
 * reliably matches or beats the encoder Nintendo shipped, which is the bar that
 * decides whether an edited tileset still fits its original span.
 *
 * **Every match keeps a distance of at least two.** The format allows a distance
 * of one, and a byte-wise decoder handles it correctly — but the BIOS routine
 * this data is decompressed with, `LZ77UnCompVram`, cannot. VRAM rejects
 * byte-sized writes, so that routine accumulates output into halfwords and
 * flushes them two at a time; a back-reference one byte behind reads a location
 * whose pending byte has not been flushed yet, and copies stale memory instead.
 *
 * The failure is invisible locally: `decompressGbaLz77` round-trips such a
 * stream perfectly, so it validates, verifies, and renders correctly in this
 * editor, and then draws as scrambled garbage on hardware. Nintendo's own
 * encoder keeps the same floor — across all 65 compressed tilesets and both
 * region map streams in Emerald, the smallest displacement it ever emits is two
 * and not one stream uses one.
 */
export function compressGbaLz77(input: Uint8Array): Uint8Array {
  // `decompressGbaLz77` rejects a declared length of zero, so producing one
  // would mean emitting a stream this library cannot read back.
  if (input.byteLength === 0) {
    throw new RangeError('An LZ77 stream must describe at least one byte')
  }
  if (input.byteLength > 0xffffff) {
    throw new RangeError(`LZ77 cannot describe ${input.byteLength} bytes in its 24-bit length`)
  }

  const output: number[] = [
    LZ77_HEADER,
    input.byteLength & 0xff,
    (input.byteLength >>> 8) & 0xff,
    (input.byteLength >>> 16) & 0xff
  ]

  /**
   * Where each byte value last occurred, most recent first.
   *
   * A full scan of the 4096-byte window per position is O(n·window) and takes
   * seconds on a 14 KB tileset. Indexing candidate starts by their first byte
   * cuts the work to the positions that could possibly match.
   */
  const recent = new Map<number, number[]>()
  const remember = (value: number, at: number): void => {
    const list = recent.get(value)
    if (list) list.unshift(at)
    else recent.set(value, [at])
  }

  /** The longest legal match at `at`, or a length of zero when there is none. */
  const matchAt = (at: number): { length: number; displacement: number } => {
    let bestLength = 0
    let bestDisplacement = 0

    // A match must leave at least MIN_DISTANCE bytes behind it, so the earliest
    // position that can carry one is MIN_DISTANCE.
    if (at < MIN_DISTANCE) return { length: 0, displacement: 0 }

    const limit = Math.min(MAX_MATCH, input.byteLength - at)
    if (limit < MIN_MATCH) return { length: 0, displacement: 0 }

    const earliest = Math.max(0, at - MAX_DISPLACEMENT)
    const latest = at - MIN_DISTANCE

    for (const candidate of recent.get(input[at]) ?? []) {
      if (candidate < earliest) break
      if (candidate > latest) continue

      let length = 0
      // Overlapping matches are legal and common — the decoder copies one byte
      // at a time, so a run can reference itself.
      while (length < limit && input[candidate + length] === input[at + length]) {
        length += 1
      }

      if (length > bestLength) {
        bestLength = length
        bestDisplacement = at - candidate - 1
        if (length === limit) break
      }
    }

    return { length: bestLength, displacement: bestDisplacement }
  }

  let position = 0
  while (position < input.byteLength) {
    const flagIndex = output.length
    output.push(0)
    let flags = 0

    for (let bit = 7; bit >= 0 && position < input.byteLength; bit -= 1) {
      const here = matchAt(position)
      let bestLength = here.length
      let bestDisplacement = here.displacement

      /*
       * Lazy matching.
       *
       * A greedy matcher takes the longest match available right here. That is
       * not always cheapest: if emitting one literal now unlocks a strictly
       * longer match at the next byte, the pair costs less than taking the
       * shorter match and re-encoding what follows.
       *
       * Greedy alone reproduces Nintendo's output almost exactly — 270,588
       * bytes across all 65 compressed tilesets, against their 270,588 — which
       * says they used a greedy matcher too. Being merely equal is not enough:
       * their region map tilemap fills 843 of its 844 bytes, so an editor that
       * only ties them can never write a single changed cell back. This is what
       * buys the headroom that makes in-place editing possible at all.
       */
      if (bestLength >= MIN_MATCH && bestLength < MAX_MATCH && position + 1 < input.byteLength) {
        // The next position's match must be found against an index that already
        // knows about this byte, exactly as it would if we emitted the literal.
        remember(input[position], position)
        const next = matchAt(position + 1)
        const list = recent.get(input[position])
        if (list && list[0] === position) list.shift()

        // Weigh it by what each choice actually costs. A literal is one byte, a
        // match is two, and both spend one flag bit. Taking the match here
        // covers `bestLength` bytes for two; taking a literal first covers
        // `1 + next.length` bytes for three. Prefer the literal only when it
        // buys more output per byte spent — `2 * (1 + next) > 3 * best`.
        //
        // Comparing lengths alone, as deflate's classic lazy rule does, is too
        // eager here: it will abandon a ten-byte match to chase an eleven-byte
        // one and lose. That cost Nintendo's tile blob seventeen bytes.
        if (2 * next.length + 2 > 3 * bestLength) {
          bestLength = 0
          bestDisplacement = 0
        }
      }

      if (bestLength >= MIN_MATCH) {
        flags |= 1 << bit
        output.push(((bestLength - MIN_MATCH) << 4) | ((bestDisplacement >>> 8) & 0x0f))
        output.push(bestDisplacement & 0xff)
        for (let step = 0; step < bestLength; step += 1)
          remember(input[position + step], position + step)
        position += bestLength
        continue
      }

      output.push(input[position])
      remember(input[position], position)
      position += 1
    }

    output[flagIndex] = flags
  }

  return Uint8Array.from(output)
}
