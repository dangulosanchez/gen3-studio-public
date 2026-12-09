import type { RomImage, RomOffset } from '@gen3/rom-core'
import { RomPointerScan, type ScanOptions, type ScanStats } from './pointer-scan'
import {
  intersectSpans,
  mergeSpans,
  spanEnd,
  spansIntersect,
  totalSpanBytes,
  type ClaimedSpan,
  type Span
} from './span'

/** Why a stretch of fill bytes is not on offer. */
export type RejectionReason =
  /** Intersects a span the caller declared as owned. */
  | 'claimed'
  /** A 32-bit word somewhere in the ROM addresses it. */
  | 'referenced'
  /** Survived every signal but is smaller than the caller asked to hear about. */
  | 'too-short'

export interface RejectedSpan {
  readonly span: Span
  readonly reason: RejectionReason
  readonly detail: string
}

export interface FreeSpaceOptions {
  /**
   * The byte a run has to be made of.
   *
   * Supplied, never inferred (Q1). Inferring the pad byte from the image is how
   * a survey hands out live data that happens to be repetitive.
   */
  readonly fillByte: number

  /**
   * Everything already owned.
   *
   * This package does not go looking. Its correctness is exactly as good as
   * this list, which is why the list is a parameter and not a lookup.
   */
  readonly claims?: readonly ClaimedSpan[]

  /**
   * Spans an editor abandoned, offered back on the caller's word.
   *
   * The three signals this survey uses all ask *is this byte unused?*, and an
   * abandoned structure answers no — it still holds the data it held before it
   * was relocated. Only the editor that moved it knows it is dead, which is why
   * this is a parameter rather than something the survey could discover.
   *
   * Each is still cut against the claims and clipped to the ROM, so a caller
   * that releases a span something else has since claimed does not get it back.
   * Verifying that nothing *points* into it is the caller's job, because only
   * the caller has the pointer scan.
   */
  readonly released?: readonly Span[]

  /**
   * Fill bytes left untouched at each end of a run, and around anything
   * excluded inside it.
   *
   * A structure that ends in its own `0xFF` — a terminator, a padded string —
   * puts the boundary between "data" and "padding" in a place no signal here
   * can see. The margin buys distance from that boundary rather than pretending
   * to know where it is.
   */
  readonly margin?: number

  /**
   * Shortest run of fill the survey will even consider.
   *
   * Not a convenience threshold — it is what makes signal 1 safe. `0xFF` is a
   * legal pixel value, so a solid block of palette index 15 inside an
   * uncompressed 4bpp tile is indistinguishable from padding by fill pattern
   * alone. A clean Emerald has thirty such runs of 32 bytes or more sitting
   * inside real graphics; the longest is 83 bytes, and above that the image has
   * exactly one run of `0xFF` — the tail. See `DEFAULT_MINIMUM_RUN`.
   */
  readonly minimumRun?: number

  /**
   * Shortest span worth reporting, once a run has qualified.
   *
   * A separate number from `minimumRun` and much smaller, because the two guard
   * different things. The run floor decides whether a stretch of `0xFF` is
   * padding at all; this one only decides whether a surviving fragment of
   * already-trusted padding is big enough to bother a caller with. Setting them
   * equal costs a clean Emerald about 240 KB of real free space, since the tail
   * comes back cut into a few thousand pieces (§4.3, signal 3).
   */
  readonly minimumSpan?: number

  /** Offered spans start on a multiple of this (Q2). */
  readonly alignment?: number

  readonly scan?: ScanOptions

  /** An existing scan, so a session pays for one read of the image. */
  readonly pointerScan?: RomPointerScan
}

export interface FreeSpaceReport {
  /** Of `offeredBytes`, how many came from spans an editor released. */
  readonly releasedBytes: number
  readonly fillByte: number

  /**
   * Maximal runs of the fill byte, before any other signal.
   *
   * Signal 1 on its own. Kept in the report because the difference between this
   * and `offered` is the whole value of the other two signals, and a caller
   * that cannot see the difference cannot judge the survey.
   */
  readonly fillRuns: readonly Span[]
  readonly fillBytes: number

  /** Spans that passed all three signals of §4.3, longest first. */
  readonly offered: readonly Span[]
  readonly offeredBytes: number
  readonly largestOffered: number

  readonly rejected: readonly RejectedSpan[]
  /** Fill bytes held back as margin, which no rejection records. */
  readonly marginBytes: number
  /** Distinct offsets inside fill runs that some word in the ROM addresses. */
  readonly referencedOffsetsInFill: number

  readonly scan: ScanStats
}

const DEFAULT_MARGIN = 16

/**
 * Measured, not chosen for roundness.
 *
 * The longest run of `0xFF` in a clean Emerald that is not the trailing pad is
 * 83 bytes, inside 4bpp tile graphics where it means a solid block of palette
 * index 15. At 84 bytes and above the image has one run and it is the tail, so
 * 256 clears every observed false positive threefold while still admitting
 * every real allocation §2.2 measures. Lowering it hands out pixels.
 */
const DEFAULT_MINIMUM_RUN = 256
/** One aligned word: the smallest fragment a caller could put anything in. */
const DEFAULT_MINIMUM_SPAN = 4
const DEFAULT_ALIGNMENT = 4

/**
 * Where a mover could put bytes, by the three independent signals of §4.3.
 *
 * Read-only in the strongest sense: it takes a `RomImage`, which cannot be
 * written through, and returns spans. Nothing here builds a `ChangeSet`.
 *
 * On signal 3, one measured caveat the spec's phrasing does not carry. "No word
 * in the ROM points into it" reads like a rare event; on a real image it is a
 * noise floor. A clean Emerald holds 196,394 words that resolve to a ROM
 * address, of which 4,364 land inside the 1.76 MB trailing run that provably
 * nothing uses — roughly one coincidence per 423 bytes of free space. Vetoing a
 * whole run on any hit would therefore surrender the entire tail. Instead each
 * addressed offset excludes only its own margin-wide neighbourhood, which keeps
 * 94% of the tail on offer while still refusing the exact bytes something
 * appears to name. See Q8.
 */
export function surveyFreeSpace(rom: RomImage, options: FreeSpaceOptions): FreeSpaceReport {
  const fillByte = options.fillByte
  if (!Number.isInteger(fillByte) || fillByte < 0 || fillByte > 0xff) {
    throw new RangeError(`A fill byte must be one byte, received ${fillByte}`)
  }

  const margin = options.margin ?? DEFAULT_MARGIN
  const minimumRun = options.minimumRun ?? DEFAULT_MINIMUM_RUN
  const minimumSpan = options.minimumSpan ?? DEFAULT_MINIMUM_SPAN
  const alignment = options.alignment ?? DEFAULT_ALIGNMENT
  if (alignment < 1) throw new RangeError(`Alignment must be positive, received ${alignment}`)

  const scan = options.pointerScan ?? RomPointerScan.of(rom)
  const targets = scan.targets(options.scan)

  const fillRuns = findFillRuns(rom, fillByte, minimumRun)
  const claims = [...(options.claims ?? [])].sort(
    (left, right) => left.span.start - right.span.start
  )

  const offered: Span[] = []
  const rejected: RejectedSpan[] = []
  let marginBytes = 0
  let referencedOffsetsInFill = 0

  for (const run of fillRuns) {
    // The image's last byte has nothing after it, so the end margin only
    // protects against data that exists. Trimming it anyway would drop the one
    // span vanilla actually has.
    const endsAtRomEnd = spanEnd(run) === rom.size
    const windowStart = run.start + margin
    const windowEnd = spanEnd(run) - (endsAtRomEnd ? 0 : margin)
    marginBytes += Math.min(run.length, margin + (endsAtRomEnd ? 0 : margin))
    if (windowEnd <= windowStart) continue

    const window: Span = { start: windowStart, length: windowEnd - windowStart }
    const exclusions: Span[] = []

    for (const claim of claims) {
      const overlap = intersectSpans(window, claim.span)
      if (!overlap) continue
      rejected.push({
        span: overlap,
        reason: 'claimed',
        detail: `${claim.owner} owns these bytes`
      })
      exclusions.push(inflate(overlap, margin))
    }

    const addressed: RomOffset[] = []
    for (let offset = window.start; offset < spanEnd(window); offset += 1) {
      if (targets.has(offset)) addressed.push(offset)
    }
    referencedOffsetsInFill += addressed.length

    // Addressed offsets arrive in order, so neighbourhoods that overlap are
    // adjacent and can be closed out in one walk.
    let group: RomOffset[] = []
    const closeGroup = (): void => {
      if (group.length === 0) return
      const excluded = intersectSpans(
        window,
        inflate({ start: group[0]!, length: group[group.length - 1]! - group[0]! + 1 }, margin)
      )
      if (excluded) {
        exclusions.push(excluded)
        rejected.push({
          span: excluded,
          reason: 'referenced',
          detail:
            group.length === 1
              ? `a 32-bit word in the ROM addresses 0x${group[0]!.toString(16)}`
              : `${group.length} offsets from 0x${group[0]!.toString(16)} are addressed by 32-bit words in the ROM`
        })
      }
      group = []
    }
    for (const offset of addressed) {
      const previous = group[group.length - 1]
      if (previous !== undefined && offset - previous > margin * 2) closeGroup()
      group.push(offset)
    }
    closeGroup()

    for (const fragment of subtract(window, mergeSpans(exclusions))) {
      const aligned = alignUp(fragment, alignment)
      if (!aligned || aligned.length < minimumSpan) {
        if (fragment.length > 0) {
          rejected.push({
            span: fragment,
            reason: 'too-short',
            detail: `${fragment.length} B after alignment and margins, below the ${minimumSpan} B floor`
          })
        }
        continue
      }
      offered.push(aligned)
    }
  }

  // Spans an editor abandoned. They hold live-looking bytes, so no signal here
  // could ever have found them — only the editor that moved the structure knows
  // it is dead. They are still cut against the claims and clipped to the ROM,
  // so releasing something another reader has since claimed gives nothing back.
  let releasedBytes = 0
  for (const span of options.released ?? []) {
    const clipped = intersectSpans(span, { start: 0, length: rom.size })
    if (!clipped) continue
    const holes = claims
      .map((claim) => intersectSpans(clipped, claim.span))
      .filter((overlap): overlap is Span => overlap !== null)
      .sort((left, right) => left.start - right.start)

    for (const fragment of subtract(clipped, holes)) {
      const aligned = alignUp(fragment, alignment)
      if (!aligned || aligned.length < minimumSpan) continue
      offered.push(aligned)
      releasedBytes += aligned.length
    }
  }

  offered.sort((left, right) => right.length - left.length || left.start - right.start)

  return {
    releasedBytes,
    fillByte,
    fillRuns,
    fillBytes: totalSpanBytes(fillRuns),
    offered,
    offeredBytes: totalSpanBytes(offered),
    largestOffered: offered[0]?.length ?? 0,
    rejected,
    marginBytes,
    referencedOffsetsInFill,
    scan: targets.stats
  }
}

/** Does any offered span intersect a claim? Should always be false. */
export function offeredIntersectingClaims(
  report: FreeSpaceReport,
  claims: readonly ClaimedSpan[]
): { span: Span; claim: ClaimedSpan }[] {
  const found: { span: Span; claim: ClaimedSpan }[] = []
  for (const span of report.offered) {
    for (const claim of claims) {
      if (spansIntersect(span, claim.span)) found.push({ span, claim })
    }
  }
  return found
}

function findFillRuns(rom: RomImage, fillByte: number, minimum: number): Span[] {
  const bytes = rom.readBytes(0, rom.size)
  const runs: Span[] = []
  let start = -1

  for (let offset = 0; offset <= bytes.length; offset += 1) {
    const isFill = offset < bytes.length && bytes[offset] === fillByte
    if (isFill && start < 0) start = offset
    if (!isFill && start >= 0) {
      if (offset - start >= minimum) runs.push({ start, length: offset - start })
      start = -1
    }
  }

  return runs
}

function inflate(span: Span, margin: number): Span {
  const start = Math.max(0, span.start - margin)
  return { start, length: spanEnd(span) + margin - start }
}

/** `window` with every span in `holes` (sorted, merged) removed. */
function subtract(window: Span, holes: readonly Span[]): Span[] {
  const pieces: Span[] = []
  let cursor = window.start

  for (const hole of holes) {
    if (spanEnd(hole) <= cursor) continue
    if (hole.start >= spanEnd(window)) break
    if (hole.start > cursor) pieces.push({ start: cursor, length: hole.start - cursor })
    cursor = Math.max(cursor, spanEnd(hole))
  }

  if (cursor < spanEnd(window)) pieces.push({ start: cursor, length: spanEnd(window) - cursor })
  return pieces
}

function alignUp(span: Span, alignment: number): Span | null {
  const start = Math.ceil(span.start / alignment) * alignment
  const length = spanEnd(span) - start
  return length > 0 ? { start, length } : null
}
