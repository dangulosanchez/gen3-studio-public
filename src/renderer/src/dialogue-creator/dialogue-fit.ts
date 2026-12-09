import {
  formatPoryText,
  layoutPoryText,
  poryFontMetrics,
  type PoryFontConfig,
  type PoryLineLayout,
  type PoryScreenLayout
} from '@gen3/rom-text'

/**
 * What the build will make of a project dialogue, laid out — shared by the
 * editor and by anything that has to decide whether to save it.
 */

export type DialogueForm = 'plain' | 'format' | 'auto'

export interface DialogueFormatArguments {
  readonly fontId: string | null
  readonly maxLineLength: number | null
  readonly numLines: number | null
  readonly cursorOverlapWidth: number | null
}

/** How the text will show: the screens, and the first thing wrong with them. */
export interface DialogueFit {
  readonly screens: readonly PoryScreenLayout[]
  /** Every laid-out line, in order — one per display line for plain text. */
  readonly lines: readonly PoryLineLayout[]
  readonly boxes: number
  /** The box each of `lines` is in, from 1. */
  readonly boxOfLine: readonly number[]
  readonly problem: string | null
}

/** What the build will make of this text, laid out. */
export function measureDialogue(
  config: PoryFontConfig,
  text: string,
  form: DialogueForm = 'plain',
  format: DialogueFormatArguments | null = null
): DialogueFit {
  const fontId = format?.fontId ?? null
  const shown =
    form === 'format'
      ? formatPoryText(config, text, {
          fontId,
          maxLineLength: format?.maxLineLength ?? undefined,
          numLines: format?.numLines ?? undefined,
          cursorOverlapWidth: format?.cursorOverlapWidth ?? undefined
        }).replace(/\n/gu, '')
      : text
  const screens = layoutPoryText(config, shown, fontId)
  const lines = screens.flatMap((screen) => screen.lines)
  const numLines = poryFontMetrics(config, fontId).numLines
  const wide = lines.filter((line) => line.overflows)
  const below = lines.filter((line) => line.row >= numLines)
  const problems: string[] = []
  if (wide.length > 0) {
    problems.push(
      wide.length === 1
        ? `a line runs ${wide[0].pixelWidth - wide[0].limit}px past the box`
        : `${wide.length} lines run past the box`
    )
  }
  if (below.length > 0) {
    problems.push(below.length === 1 ? 'a line prints below it' : `${below.length} print below it`)
  }
  const boxOfLine: number[] = []
  let box = 1
  for (const line of lines) {
    boxOfLine.push(box)
    if (line.boundary === 'clear') box += 1
  }
  return {
    screens,
    lines,
    boxes: box,
    boxOfLine,
    problem: problems.length === 0 ? null : `${capitalise(problems.join('; '))}.`
  }
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * The status line: what is wrong, or how many boxes and presses of A it takes.
 * A box that scrolls is one box but more than one screen, and "fits in one
 * box" for three presses of A is not what anybody means.
 */
export function describeFit(fit: DialogueFit): string {
  if (fit.problem !== null) return fit.problem
  const screens = fit.screens.length
  if (screens === 1) return 'Fits in one box.'
  // One box read over several presses is a box that scrolls; saying "one
  // box, 2 presses" alone reads as a contradiction.
  if (fit.boxes === 1) return `Fits in one box that scrolls: ${screens} presses of A.`
  return `Fits: ${fit.boxes} boxes, ${screens} presses of A.`
}
