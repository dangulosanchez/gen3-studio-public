import type { RomOffset } from '@gen3/rom-core'
import type { PointerMatch } from './pointer-scan'
import { spanEnd, type Span } from './span'

/**
 * Deciding which undeclared referrers actually matter.
 *
 * §4.2 blocks a move when the scan finds a word nobody declared. Measured
 * against clean Emerald that rule refuses 13 of 507 maps before anyone has
 * edited anything — and every one of those refusals turned out to be noise
 * (spec §2.5). A rule that fires only on false positives is a rule that gets
 * switched off, so the scan needs a discriminator rather than a lower standard.
 *
 * One property does the work: **the ARM core cannot load a pointer from an
 * unaligned address.** A word at an offset that is not a multiple of 4 is not
 * something the game dereferences, so it cannot be a referrer — with exactly
 * one exception, and it is the reason the scan is unaligned in the first place.
 * Script operands are byte-packed, and the interpreter reads them itself rather
 * than through a word load, so a pointer stored inside a decoded script command
 * is real at any alignment.
 *
 * That gives three outcomes and only one of them is a dismissal.
 */
export type UndeclaredVerdict =
  /**
   * A decoded script stores a pointer at this exact offset.
   *
   * Real, and needs rewriting. That it arrived here undeclared means the
   * caller's declared set is missing its script references — a bug in the
   * caller, reported loudly rather than quietly dismissed.
   */
  | 'script-operand'
  /**
   * Unaligned, and no script stores a pointer here. The core could not load it
   * as a word, so it is a byte pattern that happens to look like an address.
   */
  | 'unaligned-non-operand'
  /**
   * Aligned and unexplained. Could be a referrer nobody models. Blocks.
   */
  | 'unexplained'

export interface ClassifiedReference {
  readonly match: PointerMatch
  readonly verdict: UndeclaredVerdict
  /**
   * Byte offset into the target span the pointer addresses.
   *
   * Diagnostic only. A pointer landing mid-structure looks like noise, but if
   * it *is* real it still has to be rewritten when the structure moves, so this
   * never dismisses on its own.
   */
  readonly intoSpan: number
}

export interface ClassificationOptions {
  /**
   * Every ROM offset at which a decoded script stores a pointer operand.
   *
   * Supplied by the caller, the same way claimed spans are: this package has no
   * business knowing what a script is, and its answers are exactly as good as
   * the set it is handed.
   */
  readonly scriptOperandOffsets?: ReadonlySet<RomOffset>
}

export interface UndeclaredClassification {
  readonly all: readonly ClassifiedReference[]
  /** Real references the caller failed to declare. */
  readonly scriptOperands: readonly ClassifiedReference[]
  /** Dismissed: unaligned and not stored by any script. */
  readonly dismissed: readonly ClassifiedReference[]
  /** Aligned and unexplained. */
  readonly unexplained: readonly ClassifiedReference[]
  /**
   * Whether a move may proceed.
   *
   * False when anything is unexplained, and false when a script operand turned
   * up undeclared — the second is a stronger signal than the first, because it
   * means a reference source the caller believed complete is not.
   */
  readonly clear: boolean
}

export function classifyUndeclared(
  span: Span,
  undeclared: readonly PointerMatch[],
  options: ClassificationOptions = {}
): UndeclaredClassification {
  const operands = options.scriptOperandOffsets
  const all: ClassifiedReference[] = []

  for (const match of undeclared) {
    const isOperand = operands?.has(match.offset) ?? false
    const verdict: UndeclaredVerdict = isOperand
      ? 'script-operand'
      : match.aligned
        ? 'unexplained'
        : 'unaligned-non-operand'

    all.push({ match, verdict, intoSpan: match.targetOffset - span.start })
  }

  const scriptOperands = all.filter((entry) => entry.verdict === 'script-operand')
  const dismissed = all.filter((entry) => entry.verdict === 'unaligned-non-operand')
  const unexplained = all.filter((entry) => entry.verdict === 'unexplained')

  return {
    all,
    scriptOperands,
    dismissed,
    unexplained,
    clear: scriptOperands.length === 0 && unexplained.length === 0
  }
}

/** One line per referrer, for a refusal message or a survey report. */
export function formatClassification(span: Span, classification: UndeclaredClassification): string {
  const lines = [
    `span 0x${span.start.toString(16)}..0x${spanEnd(span).toString(16)}` +
      ` — ${classification.clear ? 'clear' : 'BLOCKED'}`,
    `  script operands undeclared ${classification.scriptOperands.length}`,
    `  aligned unexplained        ${classification.unexplained.length}`,
    `  dismissed as unaligned     ${classification.dismissed.length}`
  ]

  for (const entry of [...classification.scriptOperands, ...classification.unexplained]) {
    lines.push(`  0x${entry.match.offset.toString(16)} -> +${entry.intoSpan}  ${entry.verdict}`)
  }

  return lines.join('\n')
}
