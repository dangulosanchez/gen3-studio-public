import { GEN3_TEXT_LINE, GEN3_TEXT_PARAGRAPH, GEN3_TEXT_TERMINATOR } from './gen3-text'

/**
 * The control byte a string ends on, and why replacing one can break pacing.
 *
 * A Gen III string can end two ways, and they behave differently:
 *
 * - `… text {FF}` — the printer finishes and returns immediately. Whatever
 *   called it carries straight on.
 * - `… text {FB} {FF}` — the printer waits for a button, clears the box, *then*
 *   returns.
 *
 * That trailing byte is the only thing making a caller pause between two
 * messages, and it is invisible: it renders as nothing, sits after the final
 * full stop, and reads like trailing whitespace in any editor that shows text
 * rather than bytes.
 *
 * Rewriting the opening speech is how this was found. Emerald's
 * `gText_Birch_Welcome`, `gText_Birch_MainSpeech`, `gText_Birch_YourePlayer`
 * and `gText_Birch_AreYouReady` all end `{FB}{FF}`; the four that lead into a
 * prompt or a menu end bare, because the game does its own waiting there.
 * Replacements written without the trailing `{FB}` printed two messages into
 * one uncleared box with no input between them, and every check in place at the
 * time passed — encoding was valid, width was fine, and re-reading returned
 * exactly what had been written. What none of them did was compare the new
 * string's *shape* against the old one's.
 *
 * So this is the check to run whenever a string is **replaced** rather than
 * created. It is deliberately a report and not a refusal: dropping or adding a
 * trailing wait is sometimes exactly the intent, and only the author knows.
 */

export type TrailingControl = 'wait-and-clear' | 'wait-and-scroll' | 'none'

/** What an encoded string ends on, ignoring the terminator itself. */
export function trailingControl(encoded: Uint8Array): TrailingControl {
  let end = encoded.length
  if (end > 0 && encoded[end - 1] === GEN3_TEXT_TERMINATOR) end -= 1
  if (end === 0) return 'none'
  const last = encoded[end - 1]
  if (last === GEN3_TEXT_PARAGRAPH) return 'wait-and-clear'
  if (last === GEN3_TEXT_LINE) return 'wait-and-scroll'
  return 'none'
}

const DESCRIPTIONS: Readonly<Record<TrailingControl, string>> = {
  'wait-and-clear': 'waits for a button and clears the box ({FB})',
  'wait-and-scroll': 'waits for a button and scrolls ({FA})',
  none: 'ends without waiting'
}

export interface PacingChange {
  readonly before: TrailingControl
  readonly after: TrailingControl
  /** One sentence naming what will differ on screen. */
  readonly detail: string
}

/**
 * Whether a replacement changes how the message hands over, or null if not.
 *
 * `before` is the string being replaced, `after` the replacement — both
 * encoded, because the trailing byte is a property of the bytes and a caller
 * holding source text has not necessarily produced the same ones.
 */
export function describePacingChange(
  before: Uint8Array,
  after: Uint8Array
): PacingChange | null {
  const from = trailingControl(before)
  const to = trailingControl(after)
  if (from === to) return null

  const consequence =
    to === 'none'
      ? 'the next message will print without waiting for input, into a box that was never cleared'
      : from === 'none'
        ? 'this now stops for a button press where it previously ran straight on'
        : 'the box will behave differently between this message and the next'

  return {
    before: from,
    after: to,
    detail: `The original ${DESCRIPTIONS[from]}; the replacement ${DESCRIPTIONS[to]}. If that is not intended, ${consequence}.`
  }
}
