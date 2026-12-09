import { GBA_ROM_BASE, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { RomPointerScan, type PointerMatch, type ScanOptions, type ScanStats } from './pointer-scan'
import { spanEnd, type Span } from './span'

/**
 * A reference the caller already knows about.
 *
 * `offset` is where the pointer is stored, which is the only field a mover can
 * act on. The description travels with it so a report can name the structure a
 * human would recognise rather than an offset they would have to look up.
 */
export interface DeclaredReference {
  readonly offset: RomOffset
  /** What holds it: "map 3.1 header +0x04", "layout 214 +0x0C". */
  readonly describedBy: string
}

/** A declared reference confirmed by reading the ROM at its offset. */
export interface ConfirmedReference extends DeclaredReference {
  readonly pointer: GbaPointer
  readonly targetOffset: RomOffset
  readonly aligned: boolean
}

/**
 * A declared reference that does not hold what the declaration says it holds.
 *
 * §4.2's second failure mode: fewer found than declared means a profile is
 * lying, and that is worth reporting as loudly as an unexplained referrer.
 */
export interface MismatchedReference extends DeclaredReference {
  /** The word actually stored there, or null if the offset is out of bounds. */
  readonly pointer: GbaPointer | null
  readonly detail: string
}

export interface ReferenceReport {
  readonly span: Span
  /** Declared references whose stored word really does address the span. */
  readonly declared: readonly ConfirmedReference[]
  /** Declared, but the ROM says otherwise. */
  readonly mismatched: readonly MismatchedReference[]
  /**
   * Found by scanning, declared by nobody.
   *
   * The reason this package exists. Each one is either a referrer the profiles
   * do not model or a coincidence, and nothing in the ROM distinguishes the
   * two — which is why §4.2 blocks the move rather than guessing.
   */
  readonly undeclared: readonly PointerMatch[]
  readonly scan: ScanStats
  /** True when nothing unexplained points into the span. */
  readonly explained: boolean
}

export interface ReferenceOptions {
  readonly scan?: ScanOptions
  /** An existing scan, so a session pays for one read of the image. */
  readonly pointerScan?: RomPointerScan
}

/**
 * Every 32-bit word in the ROM that lands inside `span`, split into what the
 * caller declared and what it did not.
 *
 * The split is the point. A count of referrers is not actionable; "these three
 * are the map headers you expected and this fourth one at 0x8A31C7 is not"
 * decides whether a move can proceed.
 *
 * The scan steps one byte at a time. §2.4 measures 74.4% of script-held
 * pointers at a storage offset that is not a multiple of four, so an aligned
 * scan would call three quarters of the ROM's pointers non-existent — which is
 * the one failure this report must not have.
 */
export function referencesTo(
  rom: RomImage,
  span: Span,
  declared: readonly DeclaredReference[],
  options: ReferenceOptions = {}
): ReferenceReport {
  const [report] = referencesToEach(rom, [{ span, declared }], options)
  return report!
}

/** One structure to report on. */
export interface ReferenceRequest {
  readonly span: Span
  readonly declared: readonly DeclaredReference[]
}

/**
 * The same report for many structures, from one read of the image.
 *
 * A mover asks about one span. Anything that wants to characterise a whole ROM
 * — "how noisy is this scan across every event array in the game" — asks about
 * hundreds, and paying for a full pass per question turns a measurement into an
 * afternoon.
 */
export function referencesToEach(
  rom: RomImage,
  requests: readonly ReferenceRequest[],
  options: ReferenceOptions = {}
): ReferenceReport[] {
  for (const request of requests) {
    if (request.span.length <= 0) throw new RangeError('A reference report needs a non-empty span')
  }

  const scan = options.pointerScan ?? RomPointerScan.of(rom)
  const { perSpan, stats } = scan.referrersIntoEach(
    requests.map((request) => request.span),
    options.scan
  )

  return requests.map((request, index) =>
    buildReport(rom, request.span, request.declared, perSpan[index]!, stats)
  )
}

function buildReport(
  rom: RomImage,
  span: Span,
  declared: readonly DeclaredReference[],
  matches: readonly PointerMatch[],
  stats: ScanStats
): ReferenceReport {
  const byOffset = new Map(matches.map((match) => [match.offset, match]))

  const confirmed: ConfirmedReference[] = []
  const mismatched: MismatchedReference[] = []
  const claimedOffsets = new Set<RomOffset>()

  for (const reference of declared) {
    claimedOffsets.add(reference.offset)
    const match = byOffset.get(reference.offset)
    if (match) {
      confirmed.push({
        ...reference,
        pointer: match.pointer,
        targetOffset: match.targetOffset,
        aligned: match.aligned
      })
      continue
    }

    // Reading the word rather than reporting a bare absence: "declared here,
    // actually holds 0x0824B1C0" is diagnosable, "not found" is not.
    const stored = reference.offset + 4 <= rom.size ? rom.readU32LE(reference.offset) : null
    mismatched.push({
      ...reference,
      pointer: stored,
      detail:
        stored === null
          ? `0x${reference.offset.toString(16)} is outside a ${rom.size}-byte ROM`
          : `holds 0x${stored.toString(16).padStart(8, '0')}, which is not inside 0x${(
              GBA_ROM_BASE + span.start
            ).toString(16)}..0x${(GBA_ROM_BASE + spanEnd(span)).toString(16)}`
    })
  }

  const undeclared = [...matches].filter((match) => !claimedOffsets.has(match.offset))

  return {
    span,
    declared: confirmed,
    mismatched,
    undeclared,
    scan: stats,
    explained: undeclared.length === 0 && mismatched.length === 0
  }
}

export function formatReferenceReport(report: ReferenceReport): string {
  const lines = [
    `References into 0x${report.span.start.toString(16)}..0x${spanEnd(report.span).toString(16)} (${report.span.length} B)`,
    `  declared and confirmed: ${report.declared.length}`,
    `  declared but not stored there: ${report.mismatched.length}`,
    `  found by scan, undeclared: ${report.undeclared.length}`
  ]

  for (const mismatch of report.mismatched) {
    lines.push(
      `  ! ${mismatch.describedBy} at 0x${mismatch.offset.toString(16)}: ${mismatch.detail}`
    )
  }
  for (const match of report.undeclared) {
    lines.push(
      `  ? 0x${match.offset.toString(16)}${match.aligned ? '' : ' (unaligned)'} holds 0x${match.pointer
        .toString(16)
        .padStart(8, '0')}`
    )
  }

  return lines.join('\n')
}
