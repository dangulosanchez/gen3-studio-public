import type { NewGameTextSummary } from '@gen3/contracts'
import {
  encodeGen3Text,
  layoutGen3Text,
  MESSAGE_BOX_LINE_COUNT,
  MESSAGE_BOX_WIDTH_PX,
  type PageLayout
} from '@gen3/rom-text'
import React, { useMemo, useState } from 'react'
import { DialogueTextEditor } from '../dialogue-creator/DialogueTextEditor'

/**
 * Birch's speech, as a speech.
 *
 * Eight lines each got their own always-open editor, which made the panel five
 * thousand pixels tall and the speech itself unreadable: the text is stored as
 * one run with `{FB}` and `{FE}` escapes inline, so the shape of what the
 * player actually sees — where a page ends, where the box scrolls, which line
 * runs past the edge — was something you had to decode in your head.
 *
 * Two changes fix that. The eight beats become a list you pick from, so one
 * editor is open at a time. And the escapes become **a picture of the message
 * box**: each page drawn at the game's own 216-pixel width, two lines to a box,
 * with the boundary that ended it. `layoutGen3Text` already knew all of this —
 * it measures every line, flags the ones that overflow, and splits pages on the
 * blocking controls. Nothing here computes anything the text engine did not
 * already say; it just draws it.
 */

export function SpeechEditor({
  lines,
  drafts,
  onChange,
  onPrepare,
  busy
}: {
  readonly lines: readonly NewGameTextSummary[]
  readonly drafts: Record<number, string>
  readonly onChange: (offset: number, value: string) => void
  readonly onPrepare: (line: NewGameTextSummary, value: string) => void
  readonly busy: boolean
}): React.JSX.Element {
  const [selected, setSelected] = useState<string | null>(lines[0]?.symbol ?? null)
  const line = lines.find((entry) => entry.symbol === selected) ?? lines[0] ?? null

  if (line === null) return <p className="crud-command-note">This ROM has no speech to edit.</p>

  const value = drafts[line.offset] ?? line.source

  return (
    <div className="speech">
      <ol className="speech__beats">
        {lines.map((entry) => {
          const draft = drafts[entry.offset] ?? entry.source
          return (
            <li key={entry.symbol}>
              <button
                className={
                  entry.symbol === line.symbol
                    ? 'speech__beat speech__beat--active'
                    : 'speech__beat'
                }
                onClick={() => setSelected(entry.symbol)}
                type="button"
              >
                <span className="speech__when">{entry.when}</span>
                <span className="speech__excerpt">{excerpt(draft)}</span>
                {draft !== entry.source && <span className="speech__edited">edited</span>}
                {problemsIn(draft) > 0 && (
                  <span className="speech__warn" title="A line runs past the message box">
                    !
                  </span>
                )}
              </button>
            </li>
          )
        })}
      </ol>

      <section className="speech__detail">
        <header className="card-heading-row">
          <h2>{line.when}</h2>
          <code>{line.symbol}</code>
        </header>

        <MessageBoxPreview source={value} />

        <DialogueTextEditor
          busy={busy}
          onChange={(text) => onChange(line.offset, text)}
          value={value}
        />

        <button
          disabled={busy || value === line.source}
          onClick={() => onPrepare(line, value)}
          type="button"
        >
          Prepare change
        </button>
      </section>
    </div>
  )
}

/** What the player sees, one box per page. */
function MessageBoxPreview({ source }: { readonly source: string }): React.JSX.Element {
  const pages = useMemo<readonly PageLayout[] | null>(() => {
    try {
      return layoutGen3Text(encodeGen3Text(source, { terminate: true }))
    } catch {
      // Mid-type: an unclosed `{`, or a character the set has no code for.
      // No preview beats a wrong one.
      return null
    }
  }, [source])

  // A speech that ends on a paragraph break lays out one empty page after it.
  // True, and noise: the player never sees a blank box.
  const shown = pages?.filter(
    (page, index) =>
      index < pages.length - 1 || page.lines.some((row) => row.text.trim().length > 0)
  )

  if (pages === null || shown === undefined) {
    return (
      <p className="speech__preview-note">
        No preview while the text will not encode — an unfinished <code>{'{'}</code> escape, or a
        character the Gen III set has no code for.
      </p>
    )
  }

  return (
    <div className="speech__preview">
      {shown.map((page, index) => (
        <figure className="msgbox" key={index}>
          <div className="msgbox__frame">
            {page.lines.map((row, rowIndex) => (
              <div
                className={row.overflowsBox ? 'msgbox__line msgbox__line--over' : 'msgbox__line'}
                key={rowIndex}
                title={`${row.pixelWidth}px of ${MESSAGE_BOX_WIDTH_PX}`}
              >
                {readable(row.text)}
              </div>
            ))}
            {/* The arrow the game draws when it is waiting for a button. */}
            {index < shown.length - 1 && <span className="msgbox__more">▼</span>}
          </div>
          <figcaption>
            {index + 1} of {shown.length}
            {page.tooManyLines && (
              <strong className="msgbox__problem">
                {' '}
                · {page.lines.length} lines in a {MESSAGE_BOX_LINE_COUNT}-line box
              </strong>
            )}
            {page.lines.some((row) => row.overflowsBox) && (
              <strong className="msgbox__problem"> · runs past {MESSAGE_BOX_WIDTH_PX}px</strong>
            )}
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

/**
 * Placeholders as the player will see them.
 *
 * `{FD}{01}` is the player's name at run time, and printing the escape in a
 * picture of the message box defeats the picture. Rendered as a stand-in of
 * roughly the right shape instead — the width shown beside the line is still
 * the engine's own measurement of the escape, which is what will actually be
 * substituted.
 */
const PLACEHOLDERS: ReadonlyMap<string, string> = new Map([
  ['{FD}{01}', '«PLAYER»'],
  ['{FD}{02}', '«VAR1»'],
  ['{FD}{03}', '«VAR2»'],
  ['{FD}{04}', '«VAR3»'],
  ['{FD}{06}', '«RIVAL»']
])

function readable(text: string): string {
  let out = text
  for (const [escape, shown] of PLACEHOLDERS) out = out.split(escape).join(shown)
  return out.length === 0 ? ' ' : out
}

/** The first words, for a list that has to read at a glance. */
function excerpt(source: string): string {
  const plain = readable(source)
    .replace(/\{F[ABE]\}/gu, ' ')
    .replace(/\{[0-9A-Fa-f]{2}\}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return plain.length > 52 ? `${plain.slice(0, 52)}…` : plain
}

/** How many things the text engine would complain about, for the list marker. */
function problemsIn(source: string): number {
  try {
    const pages = layoutGen3Text(encodeGen3Text(source, { terminate: true }))
    return pages.filter((page) => page.tooManyLines || page.lines.some((row) => row.overflowsBox))
      .length
  } catch {
    return 0
  }
}
