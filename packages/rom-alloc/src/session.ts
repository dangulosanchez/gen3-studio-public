import type { RomOffset } from '@gen3/rom-core'
import type { FreeSpaceReport } from './free-space'
import { spanEnd, spansIntersect, type Span } from './span'

export interface Allocation {
  readonly span: Span
  /** Why it was asked for, carried verbatim into any diagnostic. */
  readonly reason: string
  readonly alignment: number
}

export interface ProposalRefusal {
  readonly reason: string
  readonly detail: string
  /** The largest span the survey could have offered, for the message. */
  readonly largestAvailable: number
}

export type Proposal = { readonly allocation: Allocation } | { readonly refusal: ProposalRefusal }

export interface AllocationSessionOptions {
  /**
   * Offer nothing before this address — XSE's `#dynamic` convention: search
   * forward from a given offset rather than wherever the survey's own
   * (address-order) start happens to be. A span straddling the boundary is
   * clipped, not dropped whole, so the byte at exactly `minOffset` is still
   * offered and nothing the survey proved free is lost, just made
   * unreachable for this session.
   */
  readonly minOffset?: RomOffset
}

export function isRefusal(proposal: Proposal): proposal is { readonly refusal: ProposalRefusal } {
  return 'refusal' in proposal
}

/**
 * Hands out spans from one survey, and never the same byte twice.
 *
 * It writes nothing. A proposal is a claim on a range of a `FreeSpaceReport`,
 * which the caller then turns into a `ChangeSet` through the ordinary path —
 * so preconditions, verification, and undo are inherited rather than
 * reimplemented here.
 *
 * Deliberately not persistent (Q5). Two sessions can propose the same span; the
 * `ChangeSet` precondition on the second one is what catches it, and that check
 * already exists.
 */
export class AllocationSession {
  /** Remaining room, kept sorted by start so proposals stay reproducible. */
  #free: Span[]
  readonly #allocations: Allocation[] = []

  constructor(
    readonly survey: FreeSpaceReport,
    options?: AllocationSessionOptions
  ) {
    const minOffset = options?.minOffset ?? 0
    this.#free = survey.offered
      .map((span): Span | null => {
        if (spanEnd(span) <= minOffset) return null
        const start = Math.max(span.start, minOffset)
        return { start, length: spanEnd(span) - start }
      })
      .filter((span): span is Span => span !== null)
      .sort((left, right) => left.start - right.start)
  }

  get allocations(): readonly Allocation[] {
    return this.#allocations
  }

  /** Bytes still unclaimed in this session. */
  get remaining(): number {
    return this.#free.reduce((sum, span) => sum + span.length, 0)
  }

  /**
   * Reserve `size` bytes, without writing anything.
   *
   * Best fit rather than first fit. The survey's windows are fragmented — a
   * clean Emerald's 1.76 MB tail comes back as a few thousand windows, the
   * largest around 24 KB — so spending a large window on a small request is how
   * a session runs out of room for the one grid that needs 12,800 bytes.
   */
  propose(size: number, alignment: number, reason: string): Proposal {
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new RangeError(`An allocation needs a positive size, received ${size}`)
    }
    if (!Number.isSafeInteger(alignment) || alignment < 1) {
      throw new RangeError(`An allocation needs a positive alignment, received ${alignment}`)
    }

    let best: { index: number; start: number } | null = null
    for (const [index, span] of this.#free.entries()) {
      const start = Math.ceil(span.start / alignment) * alignment
      if (start + size > spanEnd(span)) continue
      if (best === null || span.length < this.#free[best.index]!.length) {
        best = { index, start }
      }
    }

    if (best === null) {
      return {
        refusal: {
          reason,
          detail: `no surveyed span holds ${size} B at ${alignment}-byte alignment`,
          largestAvailable: this.#free.reduce((max, span) => Math.max(max, span.length), 0)
        }
      }
    }

    const source = this.#free[best.index]!
    const allocation: Allocation = { span: { start: best.start, length: size }, reason, alignment }
    this.#allocations.push(allocation)

    // Both sides of the cut stay available. The alignment gap before `start` is
    // real free space; dropping it would quietly lose bytes the survey proved
    // were free.
    const replacement: Span[] = []
    if (best.start > source.start) {
      replacement.push({ start: source.start, length: best.start - source.start })
    }
    const tailStart = best.start + size
    if (tailStart < spanEnd(source)) {
      replacement.push({ start: tailStart, length: spanEnd(source) - tailStart })
    }
    this.#free.splice(best.index, 1, ...replacement)

    return { allocation }
  }

  /** Any pair of allocations that overlap. Should always be empty. */
  overlappingAllocations(): { left: Allocation; right: Allocation }[] {
    const clashes: { left: Allocation; right: Allocation }[] = []
    for (let i = 0; i < this.#allocations.length; i += 1) {
      for (let j = i + 1; j < this.#allocations.length; j += 1) {
        const left = this.#allocations[i]!
        const right = this.#allocations[j]!
        if (spansIntersect(left.span, right.span)) clashes.push({ left, right })
      }
    }
    return clashes
  }
}
