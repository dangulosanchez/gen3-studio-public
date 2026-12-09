/**
 * Phase 0 of the free-space allocator: it looks, and it never touches.
 *
 * Two questions, both pure analysis. *Where could bytes go* — `surveyFreeSpace`,
 * implementing the three signals of the allocator spec's §4.3. And *what points
 * at this* — `referencesTo`, splitting referrers into the ones the caller
 * declared and the ones only a scan found, which is the split §4.2 turns into a
 * decision.
 *
 * The package depends on `rom-core` alone. Claimed spans arrive as an argument
 * rather than being discovered here, so it cannot pretend to know about a
 * structure nobody described, and its answers are exactly as complete as the
 * claim list a caller assembles from `rom-maps`, `rom-tables`, and
 * `rom-scripts`. That composition belongs to main, next to the script corpus.
 *
 * Nothing in here produces a `ChangeSet`.
 */
export {
  formatSpan,
  intersectSpans,
  mergeSpans,
  spanContains,
  spanEnd,
  spansIntersect,
  totalSpanBytes,
  type ClaimedSpan,
  type Span
} from './span'
export {
  PointerTargets,
  RomPointerScan,
  type PointerMatch,
  type ScanOptions,
  type ScanStats
} from './pointer-scan'
export {
  offeredIntersectingClaims,
  surveyFreeSpace,
  type FreeSpaceOptions,
  type FreeSpaceReport,
  type RejectedSpan,
  type RejectionReason
} from './free-space'
export {
  formatReferenceReport,
  referencesTo,
  referencesToEach,
  type ConfirmedReference,
  type DeclaredReference,
  type MismatchedReference,
  type ReferenceOptions,
  type ReferenceReport,
  type ReferenceRequest
} from './references'
export {
  classifyUndeclared,
  formatClassification,
  type ClassificationOptions,
  type ClassifiedReference,
  type UndeclaredClassification,
  type UndeclaredVerdict
} from './classify'
export {
  AllocationSession,
  isRefusal,
  type Allocation,
  type AllocationSessionOptions,
  type Proposal,
  type ProposalRefusal
} from './session'
