import { encodeGen3Text, layoutGen3Text } from '@gen3/rom-text'

/**
 * Why `{XX}` dialogue would not show as written, or null when it fits.
 *
 * `DialogueTextEditor`'s preview already marks the line; this is what a
 * Prepare or a validator refuses on, so text that runs off the box cannot be
 * staged by not scrolling down to look. A raw newline scrolls, as every ROM
 * writer that takes this text treats it.
 */
export function dialogueProblem(text: string): string | null {
  try {
    const pages = layoutGen3Text(
      encodeGen3Text(text.replace(/\r\n|\r|\n/gu, '{FA}'), { terminate: true })
    )
    if (pages.some((page) => page.lines.some((line) => line.overflowsBox)))
      return 'A line is wider than the message box.'
    if (pages.some((page) => page.tooManyLines)) return 'A box has more than two lines.'
    return null
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause)
  }
}
