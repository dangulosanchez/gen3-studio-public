import React from 'react'
import { layoutGen3Text, type PageLayout } from '@gen3/rom-text'
import { requireStudioApi } from '@renderer/studio-api'
import { DialoguePreview } from './DialogueTextEditor'

/**
 * The layout names a placeholder by its bytes, `{FD}{01}`; a project writes
 * `{PLAYER}`. Display only — the widths are already measured from the bytes.
 */
const PLACEHOLDERS: Readonly<Record<string, string>> = {
  '1': '{PLAYER}',
  '2': '{STR_VAR_1}',
  '3': '{STR_VAR_2}',
  '4': '{STR_VAR_3}'
}

const spelled = (text: string): string =>
  text.replace(/\{FD\}\{0([1-4])\}/gu, (_, id: string) => PLACEHOLDERS[id] ?? '')

const inProjectSpelling = (pages: readonly PageLayout[]): readonly PageLayout[] =>
  pages.map((page) => ({
    ...page,
    carried: page.carried === null ? null : { ...page.carried, text: spelled(page.carried.text) },
    lines: page.lines.map((line) => ({ ...line, text: spelled(line.text) }))
  }))

/**
 * `DialoguePreview` for a project's source text — `Hi, {PLAYER}!\n…`.
 *
 * The ROM editors measure `{XX}` text with `encodeGen3Text`, which refuses a
 * backslash and a named placeholder, so on a project the preview either
 * vanished or was never offered. Main encodes through the project's own
 * `charmap.txt` and this lays the bytes out with the same glyph widths, so
 * both backends answer "does it fit" with one ruler.
 */
export function ProjectDialoguePreview({
  sessionId,
  source
}: {
  readonly sessionId: string
  readonly source: string
}): React.JSX.Element | null {
  const [answer, setAnswer] = React.useState<{
    readonly source: string
    readonly pages: readonly PageLayout[] | null
    readonly problem: string | null
  } | null>(null)

  React.useEffect(() => {
    let live = true
    requireStudioApi()
      .encodeProjectText({ sessionId, texts: [source] })
      .then(([encoded]) => {
        if (!live || encoded === undefined) return
        setAnswer({
          source,
          pages:
            encoded.problem === null
              ? inProjectSpelling(layoutGen3Text(Uint8Array.from(encoded.bytes)))
              : null,
          problem: encoded.problem
        })
      })
      .catch((cause: unknown) => {
        if (live)
          setAnswer({
            source,
            pages: null,
            problem: cause instanceof Error ? cause.message : String(cause)
          })
      })
    return () => {
      live = false
    }
  }, [sessionId, source])

  // Held while the next answer is on its way, so the preview does not blink
  // on every keystroke; it is only ever one keystroke behind.
  if (answer === null) return null
  return answer.problem !== null ? (
    <p className="dialogue-preview__warning">{answer.problem}</p>
  ) : answer.pages !== null ? (
    <DialoguePreview pages={answer.pages} />
  ) : null
}
