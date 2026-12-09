import { encodeGen3Text, layoutGen3Text, MESSAGE_BOX_LINE_COUNT } from '@gen3/rom-text'

/**
 * Picks a control code for the Enter key from the row the caret is on: above
 * the bottom row → a free line break; on the bottom row → wait-then-clear,
 * the safer default over wait-then-scroll (a person who specifically wants a
 * scroll still has the toolbar button for it).
 *
 * The row, not the number of lines since the last wait: after a scroll the
 * game keeps printing on the bottom row, so one line after `{FA}` already
 * fills the box.
 */
export function decideEnterEscape(textBeforeCaret: string): string {
  try {
    const pages = layoutGen3Text(encodeGen3Text(textBeforeCaret, { terminate: false }))
    const lines = pages[pages.length - 1]?.lines ?? []
    const row = lines[lines.length - 1]?.row ?? 0
    return row < MESSAGE_BOX_LINE_COUNT - 1 ? '{FE}' : '{FB}'
  } catch {
    return '{FE}'
  }
}
