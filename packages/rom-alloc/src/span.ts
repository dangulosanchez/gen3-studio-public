import type { RomOffset } from '@gen3/rom-core'

/** A half-open byte range in the ROM image: `[start, start + length)`. */
export interface Span {
  readonly start: RomOffset
  readonly length: number
}

/**
 * A span something already owns.
 *
 * The allocator never discovers these. They are supplied by whoever assembled
 * the claim list, which is the only honest arrangement: this package cannot
 * know about a structure nobody has told it about, and pretending otherwise
 * would make an incomplete claim list look like a complete one.
 */
export interface ClaimedSpan {
  readonly span: Span
  /** What owns it, verbatim in any rejection this claim causes. */
  readonly owner: string
}

export function spanEnd(span: Span): number {
  return span.start + span.length
}

export function spansIntersect(left: Span, right: Span): boolean {
  return left.start < spanEnd(right) && right.start < spanEnd(left)
}

export function spanContains(span: Span, offset: RomOffset): boolean {
  return offset >= span.start && offset < spanEnd(span)
}

export function intersectSpans(left: Span, right: Span): Span | null {
  const start = Math.max(left.start, right.start)
  const end = Math.min(spanEnd(left), spanEnd(right))
  return end > start ? { start, length: end - start } : null
}

/** Sorted by start, with touching and overlapping spans coalesced. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const ordered = [...spans]
    .filter((span) => span.length > 0)
    .sort((left, right) => left.start - right.start)

  const merged: Span[] = []
  for (const span of ordered) {
    const last = merged[merged.length - 1]
    if (last && span.start <= spanEnd(last)) {
      const end = Math.max(spanEnd(last), spanEnd(span))
      merged[merged.length - 1] = { start: last.start, length: end - last.start }
      continue
    }
    merged.push(span)
  }

  return merged
}

export function totalSpanBytes(spans: readonly Span[]): number {
  return spans.reduce((sum, span) => sum + span.length, 0)
}

export function formatSpan(span: Span): string {
  return `0x${span.start.toString(16)}..0x${spanEnd(span).toString(16)} (${span.length} B)`
}
