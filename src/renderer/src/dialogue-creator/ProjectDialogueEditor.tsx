import {
  applyPoryTextReplacements,
  decidePoryBreak,
  fitPoryText,
  formatPoryText,
  poryFontMetrics,
  type PoryLineLayout,
  type PoryScreenLayout
} from '@gen3/rom-text'
import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  describeFit,
  measureDialogue,
  type DialogueForm,
  type DialogueFormatArguments
} from './dialogue-fit'
import { displayOffset, sourceOffset, toDisplay, toSource } from './dialogue-lines'
import { GameScreen } from './GameScreen'
import { useCharmapProblem } from './use-charmap-problem'
import { useProjectFont } from './use-project-font'
import type { ProjectTextMetrics } from './use-project-text-metrics'

/**
 * Where a project's dialogue is written: every box that takes the words a
 * person says, on a map, in a script, in Project Text.
 *
 * The question it exists to answer is *where does this cut*, and it answers
 * it in the text itself rather than in a report underneath. Each line of the
 * box is one line here; beside it, which box it is in and which row it prints
 * on, and its width against the width it has, measured with the project's own
 * `font_config.json` — the numbers its build wraps with. The part of a line
 * that runs past the box is marked where you typed it.
 *
 * Writing, not placing escapes:
 *
 * - **Enter** types the break the game needs there: a new line while the box
 *   has a row free, a new box once you are on the bottom row. **Shift+Enter**
 *   scrolls instead (the box waits and rolls up a line). Inside `format()`,
 *   where the build places the line breaks, Enter starts a new box and
 *   Shift+Enter marks a break for `format()` to spell (`\N`).
 * - **Fit** re-flows the words the way `format()` would, so the breaks are
 *   exactly the build's — and running it again changes nothing. `\p` is yours
 *   and stays.
 * - Underneath, the screens as the player sees them, one per press of A — a
 *   scroll keeps the previous line on screen, dimmed.
 *
 * The source is the value, always: this component owns only how it is laid
 * out, so a parent saves, compares and undoes plain text.
 */

const TOKENS: readonly {
  readonly label: string
  readonly insert: string
  readonly title: string
}[] = [
  { label: 'PLAYER', insert: '{PLAYER}', title: "{PLAYER}: the player's name" },
  { label: 'RIVAL', insert: '{RIVAL}', title: "{RIVAL}: the rival's name" },
  {
    label: 'STR_VAR_1',
    insert: '{STR_VAR_1}',
    title: '{STR_VAR_1}: whatever the script buffered into it'
  }
]

export function ProjectDialogueEditor({
  value,
  onChange,
  metrics,
  form = 'plain',
  format = null,
  disabled = false,
  label = 'Dialogue',
  minRows = 2,
  actions = null,
  sessionId = null
}: {
  readonly value: string
  readonly onChange: (next: string) => void
  readonly metrics: ProjectTextMetrics | null
  readonly form?: DialogueForm
  readonly format?: DialogueFormatArguments | null
  readonly disabled?: boolean
  readonly label?: string
  readonly minRows?: number
  /** Buttons that belong on the toolbar's right — Save, Cancel. */
  readonly actions?: React.ReactNode
  /** The project, whose `charmap.txt` is asked whether it can spell every character. */
  readonly sessionId?: string | null
}): React.JSX.Element {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  /** A source caret to restore once the next value has rendered. */
  const pendingCaret = useRef<number | null>(null)

  const formatted = form === 'format'
  const options = useMemo(() => ({ format: formatted }), [formatted])
  // A newline typed or pasted where no break was asked for: in prose that the
  // build will wrap, a space; anywhere else, what Enter means on the top row.
  const bare = formatted ? ' ' : '\\n'
  const display = useMemo(() => toDisplay(value, options), [value, options])
  const displayLines = useMemo(() => display.split('\n'), [display])
  const config = metrics?.config ?? null
  const fit = useMemo(
    () => (config === null ? null : measureDialogue(config, value, form, format)),
    [config, value, form, format]
  )
  // Beside each display line: its layout line. For plain text they are one to
  // one; `format()` text is laid out by the build, so its lines are only
  // shown in the screens underneath.
  const laidOut =
    !formatted && fit !== null && fit.lines.length === displayLines.length ? fit.lines : null
  const fontId = format?.fontId ?? null
  // What the build hands the assembler: shorthands replaced, `format()` text
  // wrapped. That, not the source, is what the charmap has to spell.
  const built = useMemo(() => {
    if (config === null) return value
    if (!formatted) return applyPoryTextReplacements(config, value)
    return formatPoryText(config, value, {
      fontId,
      maxLineLength: format?.maxLineLength ?? undefined,
      numLines: format?.numLines ?? undefined,
      cursorOverlapWidth: format?.cursorOverlapWidth ?? undefined
    }).replace(/\n/gu, '')
  }, [config, format, fontId, formatted, value])
  const unspellable = useCharmapProblem(sessionId, built)
  const prepareText = useCallback(
    (text: string): string => (config === null ? text : applyPoryTextReplacements(config, text)),
    [config]
  )
  const numLines = config === null ? 2 : poryFontMetrics(config, fontId).numLines

  useLayoutEffect(() => {
    const input = textareaRef.current
    const caret = pendingCaret.current
    if (input === null || caret === null) return
    pendingCaret.current = null
    const at = displayOffset(value, caret, options)
    input.setSelectionRange(at, at)
  }, [value, options])

  /** Replaces the selection with source text, and puts the caret after it. */
  const insert = useCallback(
    (text: string): void => {
      const input = textareaRef.current
      const from =
        input === null ? value.length : sourceOffset(display, input.selectionStart, bare, options)
      const to =
        input === null ? value.length : sourceOffset(display, input.selectionEnd, bare, options)
      pendingCaret.current = from + text.length
      onChange(value.slice(0, from) + text + value.slice(to))
      input?.focus()
    },
    [bare, display, onChange, options, value]
  )

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    if (formatted) {
      insert(event.shiftKey ? '\\N' : '\\p')
      return
    }
    if (event.shiftKey) {
      insert('\\l')
      return
    }
    const caret = sourceOffset(display, event.currentTarget.selectionStart, bare, options)
    insert(config === null ? '\\n' : decidePoryBreak(config, value.slice(0, caret), fontId))
  }

  const fitText = (): void => {
    if (config === null) return
    pendingCaret.current = null
    onChange(fitPoryText(config, value, { fontId }))
  }

  /** One row per line of the box: where it prints, the words, its width. */
  const rows = displayLines.map((text, index) => {
    const line = laidOut === null ? null : laidOut[index]
    const previous = index > 0 ? laidOut?.[index - 1] : undefined
    const box = fit?.boxOfLine[index] ?? 1
    const opensBox = previous === undefined || previous.boundary === 'clear'
    const afterScroll = previous?.boundary === 'scroll'
    const below = line !== null && line.row >= numLines
    const where =
      line === null
        ? undefined
        : below
          ? 'Prints below the box — nobody will see it'
          : `${line.row === 0 ? 'Top' : 'Bottom'} row of box ${box}${afterScroll ? ', after a scroll' : ''}`
    const cut = line?.cutAt ?? null
    const words = line === null ? text : text.slice(0, line.text.length)
    const escape = line === null ? '' : text.slice(line.text.length)
    return (
      <div className="dialogue-editor__line" key={index}>
        <span
          className={
            line === null
              ? 'dialogue-editor__where'
              : `dialogue-editor__where is-row-${below ? 'below' : line.row === 0 ? 'top' : 'bottom'}`
          }
          title={where}
        >
          {line === null ? '' : opensBox ? box : afterScroll ? '↑' : ''}
        </span>
        <span className="dialogue-editor__words">
          {cut === null ? (
            words
          ) : (
            <>
              {words.slice(0, cut)}
              <mark className="dialogue-editor__over">{words.slice(cut)}</mark>
            </>
          )}
          {escape.length > 0 ? <span className="dialogue-editor__break">{escape}</span> : null}
          {/* A zero-width space keeps an empty line one line tall, as the
              textarea's own empty line is. */}
          {text.length === 0 ? '\u200b' : null}
        </span>
        <span
          className={line?.overflows ? 'dialogue-editor__width is-over' : 'dialogue-editor__width'}
          title={line === null ? undefined : `${line.pixelWidth} of ${line.limit}px`}
        >
          {line === null ? '' : line.pixelWidth}
        </span>
      </div>
    )
  })

  return (
    <div className={disabled ? 'dialogue-editor is-disabled' : 'dialogue-editor'}>
      <div className="dialogue-editor__toolbar">
        <span className="dialogue-editor__toolbar-label">Insert</span>
        {TOKENS.map((token) => (
          <button
            className="dialogue-editor__token"
            disabled={disabled}
            key={token.label}
            onClick={() => insert(token.insert)}
            title={token.title}
            type="button"
          >
            {token.label}
          </button>
        ))}
        {!formatted ? (
          <button
            className="dialogue-editor__fit"
            disabled={disabled || config === null}
            onClick={fitText}
            title="Re-flow the words to fit the box, breaking them exactly where format() would. Your new boxes (\p) stay."
            type="button"
          >
            Fit to box
          </button>
        ) : null}
      </div>
      {/* The rows lay the lines out, wrapping as they must in a narrow
          inspector; the textarea sits over the words column with the same font,
          width and wrapping, so a gutter and a width stay beside the line they
          describe however it wraps. The frame grows with the text: there is
          nothing to scroll, so nothing to keep in step. */}
      <div
        className="dialogue-editor__frame"
        style={{ minHeight: `calc(${minRows} * var(--dialogue-line) + 10px)` }}
      >
        <div aria-hidden className="dialogue-editor__lines">
          {rows}
        </div>
        <textarea
          aria-label={label}
          className="dialogue-editor__input"
          disabled={disabled}
          onChange={(event) => {
            const next = toSource(event.target.value, bare, options)
            pendingCaret.current = sourceOffset(
              event.target.value,
              event.target.selectionStart,
              bare,
              options
            )
            onChange(next)
          }}
          onKeyDown={onKeyDown}
          ref={textareaRef}
          spellCheck
          value={display}
        />
      </div>
      <div className="dialogue-editor__footer">
        <p className="dialogue-editor__status">
          {fit === null ? (
            'Measuring…'
          ) : (
            <span className={fit.problem === null ? 'is-ok' : 'is-problem'}>
              {describeFit(fit)}
            </span>
          )}
          {unspellable !== null ? (
            <span className="is-problem dialogue-editor__charmap"> {unspellable}</span>
          ) : null}
        </p>
        {actions !== null ? <span className="dialogue-editor__actions">{actions}</span> : null}
      </div>
      {/* Shown while typing, where it is needed, rather than always. */}
      <p className="dialogue-editor__hint">
        {formatted ? (
          <>
            <kbd>↵</kbd> new box · <kbd>⇧↵</kbd> break here · format() places the line breaks when
            the project builds
          </>
        ) : (
          <>
            <kbd>↵</kbd> next line, or a new box on the bottom row · <kbd>⇧↵</kbd> scroll
          </>
        )}
      </p>
      {metrics?.source === 'vanilla' || metrics?.problem ? (
        <p className="dialogue-editor__note">
          {metrics.source === 'vanilla'
            ? 'Measured with the vanilla font: this project has no tools/poryscript/font_config.json. '
            : ''}
          {metrics.problem ?? ''}
        </p>
      ) : null}
      {fit !== null ? (
        <DialogueScreens
          numLines={numLines}
          prepare={prepareText}
          screens={fit.screens}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  )
}

/** The screens the player sees, one per press of A. */
export function DialogueScreens({
  screens,
  numLines,
  sessionId = null,
  prepare = (text: string) => text
}: {
  readonly screens: readonly PoryScreenLayout[]
  readonly numLines: number
  /** With a project, each screen is drawn in its own font; without, as text. */
  readonly sessionId?: string | null
  readonly prepare?: (text: string) => string
}): React.JSX.Element {
  const font = useProjectFont(sessionId)
  return (
    <ol className="dialogue-screens" aria-label="As the game shows it">
      {screens.map((screen, index) => {
        const last = screen.lines[screen.lines.length - 1]
        return (
          <li
            className={screen.tooManyLines ? 'dialogue-screen is-toolong' : 'dialogue-screen'}
            data-carried={screen.carried !== null}
            key={index}
          >
            {font !== null && sessionId !== null ? (
              <GameScreen
                font={font}
                numLines={numLines}
                prepare={prepare}
                screen={screen}
                sessionId={sessionId}
              />
            ) : (
              <>
                {screen.carried !== null ? (
                  <ScreenLine carried line={screen.carried} numLines={numLines} />
                ) : null}
                {screen.lines.map((line, lineIndex) => (
                  <ScreenLine key={lineIndex} line={line} numLines={numLines} />
                ))}
              </>
            )}
            {last?.boundary === 'scroll' ? (
              <span className="dialogue-screen__wait" title="Waits for A, then scrolls up a line">
                ▼ scroll
              </span>
            ) : last?.boundary === 'clear' ? (
              <span className="dialogue-screen__wait" title="Waits for A, then a new box">
                ▼ new box
              </span>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

function ScreenLine({
  line,
  numLines,
  carried = false
}: {
  readonly line: PoryLineLayout
  readonly numLines: number
  readonly carried?: boolean
}): React.JSX.Element {
  const below = !carried && line.row >= numLines
  const className = [
    'dialogue-screen__line',
    carried ? 'is-carried' : '',
    below ? 'is-below' : '',
    line.overflows && !carried ? 'is-over' : ''
  ]
    .filter(Boolean)
    .join(' ')
  const cut = carried ? null : line.cutAt
  return (
    <div className={className}>
      <span className="dialogue-screen__text">
        {line.text.length === 0 ? (
          ' '
        ) : cut === null ? (
          line.text
        ) : (
          <>
            {line.text.slice(0, cut)}
            <mark className="dialogue-editor__over">{line.text.slice(cut)}</mark>
          </>
        )}
      </span>
      {carried ? null : (
        <span className="dialogue-screen__width">
          {below ? 'below the box' : `${line.pixelWidth}/${line.limit}`}
        </span>
      )}
    </div>
  )
}
