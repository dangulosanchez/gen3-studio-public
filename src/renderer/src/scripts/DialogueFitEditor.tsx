import React from 'react'
import { encodeGen3Text, fitGen3TextToBox, layoutGen3Text, type PageLayout } from '@gen3/rom-text'
import { DialoguePreview } from '../dialogue-creator/DialogueTextEditor'
import { PLACEHOLDER_TOKENS, PUNCTUATION_TOKENS } from '../dialogue-creator/dialogue-tokens'

/**
 * The dialogue editor a long message deserves — a multi-line surface over
 * one quoted operand, instead of hand-placing `{FA}`/`{FB}` inside a
 * single endless line. Press Enter for a line break, leave a blank line
 * for a new box; **Fit text** re-flows the whole thing against the game's
 * own glyph widths (`fitGen3TextToBox`) so nothing can overflow — XSE's
 * Text Adjuster, but pixel-exact. The live preview underneath is the same
 * page-by-page meter the toolbar popup shows.
 *
 * Display mapping, chosen so the textarea reads as the boxes will: a blank
 * line is `{FB}`, a new box; any other newline is a line break, spelled the
 * way vanilla and Fit spell it — `{FE}` after a box's first line, `{FA}`
 * (wait, then scroll) after every later one. A box that runs past two lines
 * therefore rolls up rather than printing below the frame.
 */

function sourceToDisplay(text: string): string {
  return text.replace(/\{FB\}/giu, '\n\n').replace(/\{F[AE]\}/giu, '\n')
}

function displayToSource(text: string): string {
  return text
    .split(/[ \t]*\n[ \t]*\n[ \t\n]*/u)
    .map((box) =>
      box
        .split(/[ \t]*\n[ \t]*/u)
        .map((line, index) => (index === 0 ? line : `${index === 1 ? '{FE}' : '{FA}'}${line}`))
        .join('')
    )
    .join('{FB}')
}

export function DialogueFitEditor({
  initialText,
  onAccept,
  onCancel
}: {
  /** The operand's text in source form — escapes intact, quotes unescaped. */
  readonly initialText: string
  readonly onAccept: (text: string) => void
  readonly onCancel: () => void
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(() => sourceToDisplay(initialText))
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)

  React.useEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [onCancel])

  const source = displayToSource(draft)
  const pages: readonly PageLayout[] | null = (() => {
    try {
      return layoutGen3Text(encodeGen3Text(source, { terminate: true }))
    } catch {
      return null
    }
  })()
  const overflowing =
    pages !== null &&
    pages.some((page) => page.tooManyLines || page.lines.some((line) => line.overflowsBox))

  const insertAtCaret = (token: string): void => {
    const textarea = textareaRef.current
    const caret = textarea?.selectionStart ?? draft.length
    const next = draft.slice(0, caret) + token + draft.slice(textarea?.selectionEnd ?? caret)
    setDraft(next)
    requestAnimationFrame(() => {
      textarea?.focus()
      textarea?.setSelectionRange(caret + token.length, caret + token.length)
    })
  }

  return (
    <div
      className="script-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
      role="presentation"
    >
      <div className="script-viewer script-viewer--full dialogue-fit-editor">
        <div className="script-viewer-head">
          <strong className="script-viewer-title">Dialogue</strong>
          <span className="script-viewer-actions">
            <span className="overview-datum">Esc</span>
            <button
              className="script-viewer-button"
              onClick={() => setDraft(sourceToDisplay(fitGen3TextToBox(source)))}
              title="Re-flow the prose against the game's own glyph widths so every line fits the box — your {FB}/{FE} page boundaries stay where you put them"
              type="button"
            >
              Fit text
            </button>
            <button className="script-viewer-button" onClick={onCancel} type="button">
              Cancel
            </button>
            <button
              className="script-viewer-button script-viewer-button--go"
              disabled={pages === null}
              onClick={() => onAccept(source)}
              type="button"
            >
              Use this dialogue
            </button>
          </span>
        </div>
        <div className="dialogue-fit-editor__body">
          <textarea
            autoFocus
            className="script-text-input dialogue-fit-editor__textarea"
            onChange={(event) => setDraft(event.target.value)}
            placeholder={'Type dialogue…\nEnter = line break · blank line = new box'}
            ref={textareaRef}
            rows={8}
            spellCheck={false}
            value={draft}
          />
          <div className="dialogue-toolbar">
            <div className="dialogue-toolbar__group">
              <span className="dialogue-toolbar__group-label">Insert</span>
              {PLACEHOLDER_TOKENS.map((token) => (
                <button
                  className="dialogue-toolbar__button"
                  key={token.id}
                  onClick={() => insertAtCaret(token.escape)}
                  title={token.description}
                  type="button"
                >
                  {token.label}
                </button>
              ))}
              {PUNCTUATION_TOKENS.map((token) => (
                <button
                  className="dialogue-toolbar__button"
                  key={token.id}
                  onClick={() => insertAtCaret(token.escape)}
                  title={token.description}
                  type="button"
                >
                  {token.label}
                </button>
              ))}
              <button
                className="dialogue-toolbar__button"
                onClick={() => insertAtCaret('{FE}')}
                title="Scroll to the next box instead of clearing it — stays as its escape in the text"
                type="button"
              >
                Scroll break
              </button>
            </div>
          </div>
          {pages === null ? (
            <p className="crud-command-note script-text-error">
              Something here can’t be encoded yet — usually a half-typed {'{'}XX{'}'} escape.
            </p>
          ) : (
            <>
              {overflowing ? (
                <p className="crud-command-note script-text-error">
                  A line runs past the box — press Fit text to re-flow it.
                </p>
              ) : null}
              <DialoguePreview pages={pages} />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
