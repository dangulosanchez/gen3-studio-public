import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  encodeGen3Text,
  layoutGen3Text,
  MESSAGE_BOX_LINE_COUNT,
  MESSAGE_BOX_WIDTH_PX,
  type PageLayout
} from '@gen3/rom-text'
import { decideEnterEscape } from './decide-line-break'
import {
  LINE_BREAK_TOKENS,
  PLACEHOLDER_TOKENS,
  PUNCTUATION_TOKENS,
  type DialogueToken
} from './dialogue-tokens'

/**
 * Dialogue text, with the three things a bare `<textarea>` can't offer:
 * toolbar buttons for the line-break and placeholder tokens (nobody has to
 * memorize a hex escape to use them), a smart Enter key that picks a
 * sensible line-break code from how many lines the current page already
 * has, and a live preview showing each line's real pixel width against the
 * game's own message-box budget.
 *
 * The textarea's value stays exactly the `{XX}`-escape textual format
 * `encodeGen3Text` already accepts — no new data model, and a person who
 * already knows the escape syntax can still type it directly.
 */
export function DialogueTextEditor({
  value,
  onChange,
  busy
}: {
  readonly value: string
  readonly onChange: (text: string) => void
  readonly busy: boolean
}): React.JSX.Element {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)

  const pages = useMemo<readonly PageLayout[] | null>(() => {
    try {
      return layoutGen3Text(encodeGen3Text(value, { terminate: true }))
    } catch {
      // Mid-type — an unclosed `{` or similar. No preview rather than an error.
      return null
    }
  }, [value])

  useLayoutEffect(() => {
    if (pendingCaretRef.current === null || textareaRef.current === null) return
    const position = pendingCaretRef.current
    textareaRef.current.focus()
    textareaRef.current.setSelectionRange(position, position)
    pendingCaretRef.current = null
    setCaret(position)
  }, [value])

  const readCaret = (target: HTMLTextAreaElement): void => {
    setCaret(target.selectionStart ?? target.value.length)
  }

  const insertAtCaret = (text: string): void => {
    const nextValue = value.slice(0, caret) + text + value.slice(caret)
    pendingCaretRef.current = caret + text.length
    onChange(nextValue)
  }

  return (
    <div className="dialogue-text-editor">
      <div className="dialogue-toolbar">
        <div className="dialogue-toolbar__group">
          <span className="dialogue-toolbar__group-label">Line breaks</span>
          {LINE_BREAK_TOKENS.map((token) => (
            <ToolbarButton busy={busy} key={token.id} onInsert={insertAtCaret} token={token} />
          ))}
        </div>
        <div className="dialogue-toolbar__group">
          <span className="dialogue-toolbar__group-label">Insert</span>
          {PLACEHOLDER_TOKENS.map((token) => (
            <ToolbarButton busy={busy} key={token.id} onInsert={insertAtCaret} token={token} />
          ))}
        </div>
        <div className="dialogue-toolbar__group">
          <span className="dialogue-toolbar__group-label">Punctuation</span>
          {PUNCTUATION_TOKENS.map((token) => (
            <ToolbarButton busy={busy} key={token.id} onInsert={insertAtCaret} token={token} />
          ))}
        </div>
      </div>
      <textarea
        className="script-text-input"
        disabled={busy}
        onChange={(event) => {
          onChange(event.target.value)
          readCaret(event.target)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          insertAtCaret(decideEnterEscape(value.slice(0, caret)))
        }}
        onSelect={(event) => readCaret(event.currentTarget)}
        ref={textareaRef}
        rows={6}
        spellCheck={false}
        value={value}
      />
      {pages !== null ? <DialoguePreview pages={pages} /> : null}
    </div>
  )
}

function ToolbarButton({
  token,
  busy,
  onInsert
}: {
  readonly token: DialogueToken
  readonly busy: boolean
  readonly onInsert: (text: string) => void
}): React.JSX.Element {
  return (
    <button
      className="dialogue-toolbar__button"
      disabled={busy}
      onClick={() => onInsert(token.escape)}
      title={token.description}
      type="button"
    >
      {token.label}
    </button>
  )
}

/** Also used by `DialogueCreator.tsx`'s success screen, so a written
 *  message keeps the same per-line width and break-type breakdown it had
 *  while being authored. */
export function DialoguePreview({
  pages
}: {
  readonly pages: readonly PageLayout[]
}): React.JSX.Element {
  return (
    <div className="dialogue-preview">
      {pages.map((page, pageIndex) => (
        <div
          className={
            page.tooManyLines ? 'dialogue-preview__page is-toolong' : 'dialogue-preview__page'
          }
          key={pageIndex}
        >
          {/* A scroll keeps the previous bottom line on screen, at the top;
              shown dimmed so a screen reads as what the player sees. */}
          {page.carried !== null ? (
            <div className="dialogue-preview__line is-carried">
              <span className="dialogue-preview__line-text">
                {page.carried.text.length > 0 ? page.carried.text : ' '}
              </span>
            </div>
          ) : null}
          {page.lines.map((line, lineIndex) => (
            <div
              className={
                line.overflowsBox ? 'dialogue-preview__line is-overflow' : 'dialogue-preview__line'
              }
              key={lineIndex}
            >
              <span className="dialogue-preview__line-text">
                {line.text.length > 0 ? line.text : ' '}
              </span>
              <span className="dialogue-preview__line-width">
                {line.pixelWidth} / {MESSAGE_BOX_WIDTH_PX}px
              </span>
            </div>
          ))}
          {page.tooManyLines ? (
            <p className="dialogue-preview__warning">
              A line here prints below the box — it only shows {MESSAGE_BOX_LINE_COUNT} rows, and
              after a scroll only the bottom one is free. Start a new box or scroll instead.
            </p>
          ) : null}
        </div>
      ))}
    </div>
  )
}
