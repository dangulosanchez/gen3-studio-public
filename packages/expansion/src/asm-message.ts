/**
 * The words one assembly script shows: which text labels its commands name.
 *
 * The counterpart of `pory-message.ts` for a map still written in assembly —
 * which is most of a project, since upstream expansion ships only
 * `scripts.inc`. In assembly a message is never inline: `msgbox` names a label,
 * and the words are `.string` lines under that label, usually at the bottom of
 * the same file and sometimes in `data/text/`. So this only reports *which
 * labels*, in the order the script shows them; reading and writing the words
 * themselves is `project-text.ts`'s job, which already rewrites `.string` runs
 * surgically — one directive per line of the box, untouched lines kept — and
 * refuses a file that changed since it was read.
 *
 * Only the entry block — from the label to the next label — like
 * `findMessages`: a message reached through a `goto` belongs to the script it
 * is written in, and is edited there.
 */

export interface AsmMessageReference {
  /** `msgbox`, `message`, `trainerbattle_single`… */
  readonly command: string
  /** The label the words are under. */
  readonly textLabel: string
}

const LABEL_LINE = /^([A-Za-z_]\w*):{1,2}\s*(?:@.*)?$/u
/** Commands whose label operands are words rather than scripts. */
const SHOWS_TEXT = /^\s*(msgbox|message|messageautoscroll|pokenavcall|trainerbattle\w*)\b(.*)$/u

/** Everything after `@` or `//` is a comment in these files. */
const withoutComment = (line: string): string => line.replace(/\s*(?:@|\/\/).*$/u, '')

export function findAsmMessages(fileText: string, label: string): AsmMessageReference[] {
  const lines = fileText.split(/\r?\n/u)
  const start = lines.findIndex((line) => LABEL_LINE.exec(line.trim())?.[1] === label)
  if (start === -1) return []
  const references: AsmMessageReference[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = withoutComment(lines[index])
    if (LABEL_LINE.test(line.trim())) break
    const call = SHOWS_TEXT.exec(line)
    if (call === null) continue
    for (const operand of call[2].split(',').map((part) => part.trim())) {
      // Text labels are identifiers; trainer ids, MSGBOX_ kinds and numbers are
      // constants, told apart by being upper case or starting with a digit.
      if (!/^[A-Za-z_]\w*$/u.test(operand) || /^[A-Z0-9_]+$/u.test(operand)) continue
      references.push({ command: call[1], textLabel: operand })
    }
  }
  return references
}
