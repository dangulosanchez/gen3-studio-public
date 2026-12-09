import { GBA_ROM_BASE, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { spanEnd, type Span } from './span'

/** A byte offset whose 32-bit little-endian word addresses this ROM. */
export interface PointerMatch {
  /** Where the word is stored. */
  readonly offset: RomOffset
  readonly pointer: GbaPointer
  /** Where it points. */
  readonly targetOffset: RomOffset
  /** True when `offset` is a multiple of 4. */
  readonly aligned: boolean
}

export interface ScanStats {
  readonly positionsExamined: number
  /** Words that resolve into this ROM. Most are coincidences; see Q8. */
  readonly pointerShapedWords: number
  readonly stride: number
  readonly elapsedMs: number
}

export interface ScanOptions {
  /**
   * Bytes between examined positions. **1 is the only correct value.**
   *
   * §3.5 of the allocator spec measures 74.4% of script-held pointers at a
   * storage offset that is not a multiple of 4, so a stride of 4 cannot see
   * three quarters of the pointers in the ROM. It exists so a test can
   * demonstrate exactly what narrowing the scan would cost, and for nothing
   * else.
   */
  readonly stride?: number
}

/**
 * Offsets that some word in the ROM addresses.
 *
 * A bitset rather than a Set: a 32 MB image marks a few hundred thousand
 * offsets out of thirty-three million, and the survey asks "is anything in
 * this run pointed at" far more often than it asks for the list.
 */
export class PointerTargets {
  readonly #bits: Uint32Array

  constructor(
    readonly romSize: number,
    bits: Uint32Array,
    readonly stats: ScanStats
  ) {
    this.#bits = bits
  }

  has(offset: RomOffset): boolean {
    if (offset < 0 || offset >= this.romSize) return false
    return (this.#bits[offset >>> 5]! & (1 << (offset & 31))) !== 0
  }

  /** The lowest marked offset in `[from, end)`, or -1. */
  firstMarked(from: RomOffset, end: RomOffset): RomOffset {
    for (let offset = Math.max(0, from); offset < Math.min(end, this.romSize); offset += 1) {
      if (this.has(offset)) return offset
    }
    return -1
  }

  countIn(span: Span): number {
    let total = 0
    for (let offset = span.start; offset < spanEnd(span); offset += 1) {
      if (this.has(offset)) total += 1
    }
    return total
  }
}

/**
 * One ROM's bytes, scanned for pointer-shaped words.
 *
 * Holds its own copy so a survey and a dozen reference reports share one read
 * of the image rather than exporting 16 MB apiece. `RomImage.exportBytes`
 * copies, so nothing here can reach the session's bytes.
 */
export class RomPointerScan {
  readonly #bytes: Uint8Array
  readonly romSize: number
  readonly #limit: number

  private constructor(bytes: Uint8Array) {
    this.#bytes = bytes
    this.romSize = bytes.byteLength
    this.#limit = GBA_ROM_BASE + this.romSize
  }

  static of(rom: RomImage): RomPointerScan {
    return new RomPointerScan(rom.exportBytes())
  }

  /**
   * Every offset in the ROM holding this exact pointer value.
   *
   * This is the §4.2 question — "what refers to this structure" — and it is the
   * quiet one. A single 32-bit value has to match all four bytes, so
   * coincidences are rare (Q8 measures how rare on a real image).
   */
  referrersTo(
    pointer: GbaPointer,
    options: ScanOptions = {}
  ): { matches: PointerMatch[]; stats: ScanStats } {
    const target = pointer >>> 0
    return this.#scan(options, (word) => word === target)
  }

  /**
   * Every offset holding a word that lands anywhere inside `span`.
   *
   * The §4.3 signal-3 question, and a very different one from `referrersTo`
   * despite using the same pass: the chance of a coincidence scales with the
   * span's length, so asking it of a megabyte-sized run returns thousands of
   * matches that mean nothing. Q8 has the measurement.
   */
  referrersInto(
    span: Span,
    options: ScanOptions = {}
  ): { matches: PointerMatch[]; stats: ScanStats } {
    const low = (GBA_ROM_BASE + span.start) >>> 0
    const high = (GBA_ROM_BASE + spanEnd(span)) >>> 0
    return this.#scan(options, (word) => word >= low && word < high)
  }

  /**
   * `referrersInto` for many spans at once, in a single pass.
   *
   * A mover asking about one structure can afford a pass per question. A survey
   * checking every map's event array cannot: five hundred passes over 16 MB is
   * forty seconds where one is eighty milliseconds. Results come back positional
   * — `perSpan[i]` answers `spans[i]` — so overlapping and duplicate spans each
   * get their own honest answer rather than being silently coalesced.
   */
  referrersIntoEach(
    spans: readonly Span[],
    options: ScanOptions = {}
  ): { perSpan: PointerMatch[][]; stats: ScanStats } {
    const stride = strideOf(options)
    const started = now()
    const bytes = this.#bytes
    // Hoisted, all of them. `GBA_ROM_BASE` is a cross-module binding and the
    // rest are private fields; read inside a sixteen-million-iteration loop
    // they cost more than the arithmetic they guard.
    const base = GBA_ROM_BASE
    const limit = this.#limit
    const last = this.romSize - 4
    const perSpan: PointerMatch[][] = spans.map(() => [])

    // Sorted by start, with the longest span's length remembered: that bounds
    // how far back a hit has to look for other spans covering it.
    const ordered = spans
      .map((span, index) => ({ span, index }))
      .filter((entry) => entry.span.length > 0)
      .sort((left, right) => left.span.start - right.span.start)
    const longest = ordered.reduce((max, entry) => Math.max(max, entry.span.length), 0)

    // A bitset of every offset any span covers, so the common case — a word
    // that lands nowhere interesting — costs one test.
    const interesting = new Uint32Array(Math.ceil(this.romSize / 32))
    for (const { span } of ordered) {
      for (let offset = span.start; offset < Math.min(spanEnd(span), this.romSize); offset += 1) {
        interesting[offset >>> 5]! |= 1 << (offset & 31)
      }
    }

    let positions = 0
    let found = 0

    for (let offset = 0; offset <= last; offset += stride) {
      positions += 1
      const word =
        (bytes[offset]! |
          (bytes[offset + 1]! << 8) |
          (bytes[offset + 2]! << 16) |
          (bytes[offset + 3]! << 24)) >>>
        0
      if (word < base || word >= limit) continue
      found += 1

      const target = word - base
      if ((interesting[target >>> 5]! & (1 << (target & 31))) === 0) continue

      const match: PointerMatch = {
        offset,
        pointer: word,
        targetOffset: target,
        aligned: offset % 4 === 0
      }
      for (let i = upperBound(ordered, target) - 1; i >= 0; i -= 1) {
        const entry = ordered[i]!
        if (entry.span.start + longest <= target) break
        if (target < spanEnd(entry.span)) perSpan[entry.index]!.push(match)
      }
    }

    return {
      perSpan,
      stats: {
        positionsExamined: positions,
        pointerShapedWords: found,
        stride,
        elapsedMs: now() - started
      }
    }
  }

  /** One pass marking every offset any word addresses. */
  targets(options: ScanOptions = {}): PointerTargets {
    const stride = strideOf(options)
    const started = now()
    const bytes = this.#bytes
    // Hoisted, all of them. `GBA_ROM_BASE` is a cross-module binding and the
    // rest are private fields; read inside a sixteen-million-iteration loop
    // they cost more than the arithmetic they guard.
    const base = GBA_ROM_BASE
    const limit = this.#limit
    const last = this.romSize - 4
    const bits = new Uint32Array(Math.ceil(this.romSize / 32))
    let positions = 0
    let found = 0

    for (let offset = 0; offset <= last; offset += stride) {
      positions += 1
      const word =
        (bytes[offset]! |
          (bytes[offset + 1]! << 8) |
          (bytes[offset + 2]! << 16) |
          (bytes[offset + 3]! << 24)) >>>
        0
      if (word < base || word >= limit) continue
      found += 1
      const target = word - base
      bits[target >>> 5]! |= 1 << (target & 31)
    }

    return new PointerTargets(this.romSize, bits, {
      positionsExamined: positions,
      pointerShapedWords: found,
      stride,
      elapsedMs: now() - started
    })
  }

  #scan(
    options: ScanOptions,
    accept: (word: number) => boolean
  ): { matches: PointerMatch[]; stats: ScanStats } {
    const stride = strideOf(options)
    const started = now()
    const bytes = this.#bytes
    // Hoisted, all of them. `GBA_ROM_BASE` is a cross-module binding and the
    // rest are private fields; read inside a sixteen-million-iteration loop
    // they cost more than the arithmetic they guard.
    const base = GBA_ROM_BASE
    const limit = this.#limit
    const last = this.romSize - 4
    const matches: PointerMatch[] = []
    let positions = 0
    let found = 0

    for (let offset = 0; offset <= last; offset += stride) {
      positions += 1
      const word =
        (bytes[offset]! |
          (bytes[offset + 1]! << 8) |
          (bytes[offset + 2]! << 16) |
          (bytes[offset + 3]! << 24)) >>>
        0
      if (word < base || word >= limit) continue
      found += 1
      if (!accept(word)) continue
      matches.push({
        offset,
        pointer: word,
        targetOffset: word - base,
        aligned: offset % 4 === 0
      })
    }

    return {
      matches,
      stats: {
        positionsExamined: positions,
        pointerShapedWords: found,
        stride,
        elapsedMs: now() - started
      }
    }
  }
}

/** Index of the first entry whose span starts after `offset`. */
function upperBound(ordered: readonly { readonly span: Span }[], offset: RomOffset): number {
  let low = 0
  let high = ordered.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (ordered[mid]!.span.start <= offset) low = mid + 1
    else high = mid
  }
  return low
}

function strideOf(options: ScanOptions): number {
  const stride = options.stride ?? 1
  if (!Number.isSafeInteger(stride) || stride < 1) {
    throw new RangeError(`A scan stride must be a positive integer, received ${stride}`)
  }
  return stride
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}
