import type { ProjectScriptVocabularyView } from '@gen3/contracts'
import {
  applyPoryTextReplacements,
  asQuotedPieces,
  decidePoryBreak,
  fitPoryText,
  poryFontMetrics,
  toAutoString
} from '@gen3/rom-text'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { describeFit, measureDialogue } from '../dialogue-creator/dialogue-fit'
import { useCharmapProblem } from '../dialogue-creator/use-charmap-problem'
import { DialogueScreens } from '../dialogue-creator/ProjectDialogueEditor'
import { useProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import { getCaretCoordinates } from './caret-position'
import {
  enclosingCall,
  highlightPoryLine,
  isCommandPosition,
  wordBeforeCaret
} from './pory-highlight'
import { fileDeclarations, undeclaredLabels, undeclaredNames } from './pory-names'
import { useProjectScriptLabels } from './use-project-script-labels'
import { dialogueAt } from './pory-strings'

/**
 * A poryscript editor: a textarea over a coloured mirror of its own text.
 *
 * No editor library. The pattern is the one `CommandTextEditor` proved for
 * the ROM's source: the textarea does the editing and the caret, a `<pre>`
 * underneath draws the same text in colour, and the two share font and
 * padding so they line up to the pixel. What this adds on top:
 *
 * - **A gutter with line numbers**, marking the compiler's error line and the
 *   line the workspace was asked to show.
 * - **Indentation that follows the language**: Tab is four spaces, Enter
 *   keeps the indent and adds a level after `{`, and a `}` typed on an
 *   otherwise empty line steps back out.
 * - **The dialogue box, live.** With the caret inside a string, the string —
 *   every quoted piece of it, a multi-line string read as its lexer reads it,
 *   `format()` text wrapped as the build will wrap it — is laid out into the
 *   screens the player sees, measured with the project's own font config.
 * - **Dialogue written, not escaped.** Enter inside a string types the break
 *   the box needs there — a new line while a row is free, a new box on the
 *   bottom row, Shift+Enter a scroll — and continues the string as a new
 *   quoted piece on the next line, lined up under the last, which is how
 *   vanilla and `format()` lay text out. **Fit** re-flows the whole string
 *   to the box with `format()`'s own breaks.
 * - **Completion from the project.** Given the project's vocabulary, the word
 *   under the caret is matched against commands (at the start of a line),
 *   specials (inside `special(`), movement macros (inside `moves(`) and
 *   constants by prefix (everywhere else). Arrow keys move, Enter or Tab
 *   accepts, Escape dismisses. Nothing is inserted unasked.
 * - **Ctrl/Cmd+S runs the check now**, instead of waiting for the panel's
 *   debounce, and a compiler error under the editor is itself a jump target:
 *   clicking it moves the caret to the offending line, the same way opening
 *   an event's script from the map does.
 */

const INDENT = '    '
const MAX_COMPLETIONS = 12

/**
 * Spaces that line a continued piece up under the quote at `quoteAt` — the
 * line's own indentation kept (tabs and all), the rest of the way in spaces.
 */
function quoteIndent(source: string, quoteAt: number): string {
  const lineStart = source.lastIndexOf('\n', quoteAt - 1) + 1
  return source.slice(lineStart, quoteAt).replace(/[^\t]/gu, ' ')
}

/** The character offset a 1-based line starts at, for placing the caret. */
function lineStartOffset(lines: readonly string[], line: number): number {
  let offset = 0
  for (let index = 0; index < line - 1 && index < lines.length; index += 1) {
    offset += lines[index].length + 1
  }
  return offset
}

export function PoryEditor({
  value,
  onChange,
  errorLine = null,
  focusLine = null,
  jumpRequest = null,
  onSave,
  vocabulary = null,
  minRows = 14,
  sessionId = null,
  firstLine = 1,
  context = null
}: {
  readonly value: string
  readonly onChange: (next: string) => void
  /** 1-based line the compiler refused, marked in the gutter and the text. */
  readonly errorLine?: number | null
  /** 1-based line to scroll into view and mark, when the workspace was opened on a label. */
  readonly focusLine?: number | null
  /** A line to jump the caret to on request, distinct from `focusLine` so the
   *  same line clicked twice still moves the caret: the request carries a
   *  sequence number, not just the line. */
  readonly jumpRequest?: { readonly line: number; readonly seq: number } | null
  /** Ctrl/Cmd+S inside the textarea, for an immediate compile check. */
  readonly onSave?: () => void
  readonly vocabulary?: ProjectScriptVocabularyView | null
  readonly minRows?: number
  /** The project, whose charmap the dialogue preview measures through. */
  readonly sessionId?: string | null
  /**
   * The file's line this text starts on, when it is one script cut out of a
   * file: the gutter counts the file's lines, as the compiler does. Every
   * line prop here is still counted from the text's own first line.
   */
  readonly firstLine?: number
  /** The rest of the file, whose labels and constants count as declared. */
  readonly context?: string | null
}): React.JSX.Element {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const mirrorRef = useRef<HTMLPreElement | null>(null)
  const gutterRef = useRef<HTMLDivElement | null>(null)
  const [caret, setCaret] = useState(0)
  const [completion, setCompletion] = useState<{
    readonly items: readonly string[]
    readonly start: number
    readonly active: number
    readonly top: number
    readonly left: number
  } | null>(null)

  const lines = useMemo(() => value.split('\n'), [value])
  const rows = Math.min(48, Math.max(minRows, lines.length + 1))
  /** The textarea's own rendered height, so the gutter is capped to it too. */
  const [editorHeight, setEditorHeight] = useState<number | null>(null)

  // The gutter has no `rows` of its own — it is one `<div>` per line of the
  // file, so its natural height is the *file's* length, not the textarea's.
  // Left alone, that makes it (and, through flex stretch, the whole row) as
  // tall as everything, and the mirror — sized to match — never needs to
  // scroll: it just renders all of it, unclipped, at a fixed position, while
  // the textarea's own internal scroll moves independently underneath. A
  // caret placed by `jumpTo` was correct in the DOM and invisible on screen
  // for exactly this reason. Measuring the textarea's real height and
  // pinning the row to it is what makes "keep the mirror and gutter scrolled
  // with the textarea", below, actually true. Its *outer* height: the client
  // height leaves out a horizontal scrollbar, and a row pinned to that let
  // the textarea hang the scrollbar over whatever came below the editor.
  useEffect(() => {
    const input = textareaRef.current
    if (!input || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setEditorHeight(input.offsetHeight))
    observer.observe(input)
    setEditorHeight(input.offsetHeight)
    return () => observer.disconnect()
  }, [rows])

  // Keep the mirror and gutter scrolled with the textarea.
  const syncScroll = useCallback((): void => {
    const input = textareaRef.current
    if (!input) return
    if (mirrorRef.current) {
      mirrorRef.current.scrollTop = input.scrollTop
      mirrorRef.current.scrollLeft = input.scrollLeft
    }
    if (gutterRef.current) gutterRef.current.scrollTop = input.scrollTop
  }, [])

  // Moves the caret to a line and scrolls it into view, in the textarea and
  // its mirror and gutter alike — the three are set to the same computed
  // value directly, rather than assigning the textarea's `scrollTop` and
  // then reading it back through `syncScroll`, so a jump does not depend on
  // that read happening after the write has taken visual effect.
  const jumpTo = useCallback(
    (line: number): void => {
      const input = textareaRef.current
      if (!input) return
      const offset = lineStartOffset(lines, line)
      input.focus()
      input.setSelectionRange(offset, offset)
      setCaret(offset)
      const lineHeight = parseFloat(window.getComputedStyle(input).lineHeight) || 18
      const top = Math.max(0, (line - 3) * lineHeight)
      input.scrollTop = top
      if (mirrorRef.current) mirrorRef.current.scrollTop = top
      if (gutterRef.current) gutterRef.current.scrollTop = top
    },
    [lines]
  )

  useEffect(() => {
    if (focusLine === null) return
    jumpTo(focusLine)
    // The line count is read at effect time on purpose: the focus line is set
    // once per target, not once per keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLine])

  // A compiler error clicked under the editor: the same jump `focusLine`
  // does, but keyed by a sequence number so clicking the same line twice
  // (fix it, break it the same way again) still moves the caret.
  useEffect(() => {
    if (jumpRequest === null) return
    jumpTo(jumpRequest.line)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpRequest])

  const metrics = useProjectTextMetrics(sessionId)
  const dialogue = useMemo(() => dialogueAt(value, caret), [value, caret])
  const fit = useMemo(
    () =>
      dialogue === null || metrics === null
        ? null
        : measureDialogue(metrics.config, dialogue.text, dialogue.form, dialogue.format),
    [dialogue, metrics]
  )
  // The compile check is poryscript's; a character the charmap has no byte for
  // passes it and stops the assembler later, so the charmap is asked too.
  const unspellable = useCharmapProblem(
    dialogue === null ? null : sessionId,
    fit === null || metrics === null
      ? (dialogue?.text ?? '')
      : applyPoryTextReplacements(metrics.config, fit.lines.map((line) => line.text).join(' '))
  )

  // The text this editor itself last produced, and the text it last showed.
  // A value that arrives from outside — an undo, a Revert, an Outline edit —
  // would otherwise leave the caret at the end of the file; it is put where
  // the text actually changed instead.
  const typedRef = useRef<string | null>(null)
  const shownRef = useRef(value)
  useLayoutEffect(() => {
    const before = shownRef.current
    shownRef.current = value
    if (value === before || value === typedRef.current) return
    const input = textareaRef.current
    if (!input || document.activeElement !== input) return
    let at = 0
    while (at < before.length && at < value.length && before[at] === value[at]) at += 1
    input.setSelectionRange(at, at)
    setCaret(at)
  }, [value])

  const applyEdit = useCallback(
    (next: string, nextCaret: number): void => {
      typedRef.current = next
      onChange(next)
      requestAnimationFrame(() => {
        const input = textareaRef.current
        if (!input) return
        input.setSelectionRange(nextCaret, nextCaret)
        setCaret(nextCaret)
        syncScroll()
      })
    },
    [onChange, syncScroll]
  )

  const refreshCompletion = useCallback(
    (source: string, at: number): void => {
      if (vocabulary === null) {
        setCompletion(null)
        return
      }
      const word = wordBeforeCaret(source, at)
      if (word.text.length < 2) {
        setCompletion(null)
        return
      }
      const call = enclosingCall(source, at)
      let pool: readonly string[]
      if (call === 'special' || call === 'specialvar') pool = vocabulary.specials
      else if (call === 'moves') pool = vocabulary.movementActions
      else if (isCommandPosition(source, word.start)) pool = vocabulary.commands
      else {
        const upper = word.text.toUpperCase()
        const family = vocabulary.constants.find((entry) => upper.startsWith(entry.prefix))
        pool = family
          ? family.names
          : vocabulary.constants
              .filter((entry) => entry.prefix.startsWith(upper))
              .flatMap((entry) => entry.names)
      }
      const needle = word.text.toLowerCase()
      const items = pool
        .filter((name) => name.toLowerCase().startsWith(needle) && name !== word.text)
        .slice(0, MAX_COMPLETIONS)
      if (items.length === 0 || !textareaRef.current) {
        setCompletion(null)
        return
      }
      const position = getCaretCoordinates(textareaRef.current, word.start)
      setCompletion({
        items,
        start: word.start,
        active: 0,
        top: position.top + position.lineHeight - textareaRef.current.scrollTop,
        left: position.left - textareaRef.current.scrollLeft
      })
    },
    [vocabulary]
  )

  const accept = useCallback(
    (name: string): void => {
      if (completion === null) return
      const next = value.slice(0, completion.start) + name + value.slice(caret)
      setCompletion(null)
      applyEdit(next, completion.start + name.length)
    },
    [applyEdit, caret, completion, value]
  )

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    const input = event.currentTarget
    const start = input.selectionStart
    const end = input.selectionEnd

    if ((event.metaKey || event.ctrlKey) && event.key === 's') {
      // The browser's own save dialog is not what anyone here wants.
      event.preventDefault()
      onSave?.()
      return
    }

    if (completion !== null) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setCompletion({
          ...completion,
          active: (completion.active + delta + completion.items.length) % completion.items.length
        })
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        accept(completion.items[completion.active])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setCompletion(null)
        return
      }
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      if (start !== end && value.slice(start, end).includes('\n')) {
        // A selection spanning lines is indented or outdented as a block.
        const lineStart = value.lastIndexOf('\n', start - 1) + 1
        const block = value.slice(lineStart, end)
        const shifted = event.shiftKey
          ? block.replace(/^ {1,4}/gmu, '')
          : block.replace(/^/gmu, INDENT)
        applyEdit(
          value.slice(0, lineStart) + shifted + value.slice(end),
          lineStart + shifted.length
        )
        return
      }
      if (event.shiftKey) {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1
        const removed = /^ {1,4}/u.exec(value.slice(lineStart))?.[0].length ?? 0
        if (removed > 0) {
          applyEdit(
            value.slice(0, lineStart) + value.slice(lineStart + removed),
            Math.max(lineStart, start - removed)
          )
        }
        return
      }
      applyEdit(value.slice(0, start) + INDENT + value.slice(end), start + INDENT.length)
      return
    }

    if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const here = dialogueAt(value, start)
      // In a multi-line string a newline *is* the break, so Enter stays Enter.
      if (here !== null && here.form !== 'auto' && dialogueAt(value, end) !== null) {
        event.preventDefault()
        const escape =
          here.form === 'format'
            ? event.shiftKey
              ? ''
              : '\\p'
            : event.shiftKey
              ? '\\l'
              : metrics === null
                ? '\\n'
                : decidePoryBreak(metrics.config, here.textBeforeCaret, here.format?.fontId)
        const insertion = `${escape}"\n${quoteIndent(value, here.runs[here.runIndex].start - 1)}"`
        applyEdit(value.slice(0, start) + insertion + value.slice(end), start + insertion.length)
        return
      }
      event.preventDefault()
      const lineStart = value.lastIndexOf('\n', start - 1) + 1
      const line = value.slice(lineStart, start)
      const indent = /^\s*/u.exec(line)?.[0] ?? ''
      const opens = /[{[(]\s*$/u.test(line)
      const nextIndent = opens ? indent + INDENT : indent
      // Enter between `{` and `}` puts the closing brace on its own line.
      const closesNext = opens && value.slice(end).trimStart().startsWith('}')
      const insertion = closesNext ? `\n${nextIndent}\n${indent}` : `\n${nextIndent}`
      applyEdit(value.slice(0, start) + insertion + value.slice(end), start + 1 + nextIndent.length)
      return
    }

    if (event.key === '}') {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1
      const line = value.slice(lineStart, start)
      if (/^ {4,}$/u.test(line)) {
        event.preventDefault()
        const outdented = line.slice(0, line.length - INDENT.length)
        applyEdit(
          value.slice(0, lineStart) + outdented + '}' + value.slice(end),
          lineStart + outdented.length + 1
        )
      }
    }
  }

  // Names the project does not declare, found as they are typed rather than
  // by the assembler after poryscript has passed them.
  const projectLabels = useProjectScriptLabels(sessionId)
  const elsewhere = useMemo(
    () => (context === null ? new Set<string>() : fileDeclarations(context)),
    [context]
  )
  const knownLabels = useMemo(
    () =>
      projectLabels === null
        ? null
        : elsewhere.size === 0
          ? projectLabels
          : new Set([...projectLabels, ...elsewhere]),
    [projectLabels, elsewhere]
  )
  const undeclared = useMemo(
    () =>
      [
        ...(vocabulary === null ? [] : undeclaredNames(value, vocabulary.constants, elsewhere)),
        ...(knownLabels === null ? [] : undeclaredLabels(value, knownLabels))
      ].sort((a, b) => a.offset - b.offset),
    [value, vocabulary, knownLabels, elsewhere]
  )
  const undeclaredLines = useMemo(
    () => new Set(undeclared.map((entry) => entry.line)),
    [undeclared]
  )

  const gutterLines = lines.map((_, index) => {
    const number = index + 1
    const className =
      number === errorLine
        ? 'is-error'
        : number === focusLine
          ? 'is-focus'
          : undeclaredLines.has(number)
            ? 'is-unknown'
            : undefined
    return (
      <div
        className={className}
        key={number}
        title={
          className === 'is-unknown'
            ? `Not declared in this project: ${undeclared
                .filter((entry) => entry.line === number)
                .map((entry) => entry.name)
                .join(', ')}`
            : undefined
        }
      >
        {number + firstLine - 1}
      </div>
    )
  })

  return (
    <div>
      <div
        className="pory-editor"
        style={editorHeight !== null ? { height: editorHeight } : undefined}
      >
        <div aria-hidden className="pory-editor__gutter" ref={gutterRef}>
          {gutterLines}
        </div>
        <div className="pory-editor__body">
          <pre aria-hidden className="pory-editor__mirror" ref={mirrorRef}>
            {lines.map((line, index) => (
              <div className={index + 1 === errorLine ? 'line is-error' : 'line'} key={index}>
                {highlightPoryLine(line).map((span, position) => (
                  <span className={`pory-hl-${span.kind}`} key={position}>
                    {span.text}
                  </span>
                ))}
                {line.length === 0 ? ' ' : null}
              </div>
            ))}
          </pre>
          <textarea
            aria-label="Poryscript"
            className="pory-editor__input"
            onBlur={() => setTimeout(() => setCompletion(null), 120)}
            onChange={(event) => {
              typedRef.current = event.target.value
              onChange(event.target.value)
              setCaret(event.target.selectionStart)
              refreshCompletion(event.target.value, event.target.selectionStart)
            }}
            onClick={(event) => {
              setCaret(event.currentTarget.selectionStart)
              setCompletion(null)
            }}
            onKeyDown={onKeyDown}
            onKeyUp={(event) => {
              if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(event.key)) {
                setCaret(event.currentTarget.selectionStart)
              }
            }}
            onScroll={syncScroll}
            ref={textareaRef}
            rows={rows}
            spellCheck={false}
            value={value}
            wrap="off"
          />
          {completion !== null ? (
            <ul
              className="pory-editor__completion"
              role="listbox"
              style={{ top: completion.top, left: completion.left }}
            >
              {completion.items.map((item, position) => (
                <li
                  aria-selected={position === completion.active}
                  className={position === completion.active ? 'is-active' : undefined}
                  key={item}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    accept(item)
                  }}
                  role="option"
                >
                  {item}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      {undeclared.length > 0 ? (
        <p className="pory-editor__undeclared">
          Not declared in this project, so the build will stop on{' '}
          {undeclared.length === 1 ? 'it' : 'them'}:{' '}
          {undeclared.slice(0, 8).map((entry) => (
            <button
              className="button button--quiet"
              key={entry.offset}
              onClick={() => jumpTo(entry.line)}
              title={`Line ${entry.line + firstLine - 1}`}
              type="button"
            >
              {entry.name}
            </button>
          ))}
          {undeclared.length > 8 ? ` and ${undeclared.length - 8} more` : ''}
        </p>
      ) : null}
      {dialogue !== null && fit !== null && metrics !== null ? (
        <div className="pory-editor__status">
          <span className="crud-command-note">
            <span className={fit.problem === null ? 'is-ok' : 'is-problem'}>
              {describeFit(fit)}
            </span>{' '}
            {dialogue.form === 'format'
              ? 'format() places the line breaks when the project builds, as shown. Enter: new box · Shift+Enter: continue on the next line.'
              : dialogue.form === 'auto'
                ? 'A multi-line string: each line is a line of the box, a blank line a new box.'
                : 'Enter: next line, or a new box on the bottom row · Shift+Enter: scroll.'}
            {metrics.source === 'vanilla' ? ' Measured with the vanilla font.' : ''}
            {unspellable !== null ? <span className="is-problem"> {unspellable}</span> : null}
          </span>
          {dialogue.form !== 'format' ? (
            <button
              className="button button--quiet"
              onClick={() => {
                const fitted = fitPoryText(metrics.config, dialogue.text, {
                  fontId: dialogue.format?.fontId
                })
                const indent = quoteIndent(value, dialogue.start)
                const written =
                  dialogue.form === 'auto'
                    ? `"${toAutoString(fitted, `${indent} `) ?? fitted}"`
                    : asQuotedPieces(fitted, indent)
                applyEdit(
                  value.slice(0, dialogue.start) + written + value.slice(dialogue.end),
                  dialogue.start + 1
                )
              }}
              title="Re-flow this string to the box, breaking it exactly where format() would. Your new boxes (\p) stay."
              type="button"
            >
              Fit to box
            </button>
          ) : null}
          <DialogueScreens
            numLines={poryFontMetrics(metrics.config, dialogue.format?.fontId).numLines}
            prepare={(text) => applyPoryTextReplacements(metrics.config, text)}
            screens={fit.screens}
            sessionId={sessionId}
          />
        </div>
      ) : null}
    </div>
  )
}
