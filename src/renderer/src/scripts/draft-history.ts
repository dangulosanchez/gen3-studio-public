/**
 * A draft's undo history, as plain data.
 *
 * The Scripts workspace edits one text through many hands — the textarea,
 * the Outline's forms, the movement pad, Add step, Revert — and most of them
 * set the text from code, which the browser's own undo does not survive. So
 * the history is kept here, over the draft itself: every change is an entry,
 * and undo is the draft as it was, whichever hand changed it.
 *
 * Typing would make an entry per keystroke, so small edits close together in
 * time are folded into one: undo takes back the word, not the letter. A
 * large change — a step added or removed, a Fit, a Revert — is always its own
 * entry, and so is the first small edit after a pause.
 */

export interface DraftHistory {
  readonly past: readonly string[]
  readonly present: string
  readonly future: readonly string[]
  /** When the present was last changed, and whether that change may be extended. */
  readonly lastAt: number
  readonly extendable: boolean
}

/** How long a run of small edits keeps folding into one entry. */
export const FOLD_MS = 800
/** A change this small in length, or smaller, is typing. */
const SMALL = 3
/** Enough to undo an afternoon; old entries are dropped past it. */
const LIMIT = 200

export function startHistory(text: string): DraftHistory {
  return { past: [], present: text, future: [], lastAt: 0, extendable: false }
}

function isSmall(before: string, after: string): boolean {
  return Math.abs(after.length - before.length) <= SMALL
}

/**
 * The history with `next` as the present. `fold: false` forces an entry of
 * its own, for an action a person would expect to undo on its own.
 */
export function record(
  history: DraftHistory,
  next: string,
  now: number,
  options: { readonly fold?: boolean } = {}
): DraftHistory {
  if (next === history.present) return history
  const small = options.fold !== false && isSmall(history.present, next)
  if (small && history.extendable && now - history.lastAt <= FOLD_MS) {
    return { ...history, present: next, future: [], lastAt: now }
  }
  const past = [...history.past, history.present]
  return {
    past: past.length > LIMIT ? past.slice(past.length - LIMIT) : past,
    present: next,
    future: [],
    lastAt: now,
    extendable: small
  }
}

export function undo(history: DraftHistory): DraftHistory {
  if (history.past.length === 0) return history
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
    lastAt: 0,
    extendable: false
  }
}

export function redo(history: DraftHistory): DraftHistory {
  if (history.future.length === 0) return history
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
    lastAt: 0,
    extendable: false
  }
}
