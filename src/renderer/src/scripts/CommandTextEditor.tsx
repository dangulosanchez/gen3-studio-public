import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { encodeGen3Text, layoutGen3Text, type PageLayout } from '@gen3/rom-text'
import { DialoguePreview } from '../dialogue-creator/DialogueTextEditor'
import {
  LINE_BREAK_TOKENS,
  PLACEHOLDER_TOKENS,
  PUNCTUATION_TOKENS
} from '../dialogue-creator/dialogue-tokens'
import { getCaretCoordinates } from './caret-position'
import {
  currentMovementActionSpan,
  currentOperandContext,
  currentOperandTokenSpan,
  currentQuotedTextSpan,
  leadingMnemonicToken,
  operandDomainAt,
  type MovementActionSpan,
  type OperandNameCandidates,
  type OperandTokenSpan
} from './command-rows'
import {
  commandSuggestionFor,
  filterCommandSuggestions,
  filterMovementActionNames,
  type CommandSuggestion,
  type OperandInfo
} from './command-suggestions'
import { MOVEMENT_TOOLBAR_GROUPS } from './movement-tokens'
import { highlightScriptLine } from './script-highlight'
import type { OperandNameSprites } from './use-script-name-resolver'
import { DialogueFitEditor } from './DialogueFitEditor'

/**
 * Whichever candidate list is currently navigable by arrow keys/Enter/Tab —
 * the mnemonic dropdown (stage 1) or the movement-action list nested inside
 * the operand hint (stage 2, `applymovement`-only). One shared concept
 * rather than a second parallel `dropdownOpen`/`highlighted` pair: the two
 * are already mutually exclusive by construction (the movement-action list
 * only exists once `leading === null`, exactly like the operand hint
 * itself), so keyboard handling and the highlighted index can be shared
 * too, instead of hand-kept in sync.
 */
type ActiveCandidates =
  | { readonly kind: 'mnemonic'; readonly items: readonly CommandSuggestion[] }
  | { readonly kind: 'movement-action'; readonly items: readonly string[] }
  | { readonly kind: 'operand-name'; readonly items: readonly string[] }

/**
 * A whole script, typed as plain text — one command per line, Enter starts
 * the next one, exactly like any other text editor. Shared between
 * `ScriptViewer.tsx`'s block recompile editor and the script creator; both
 * hand this the current text and get the edited text back, and own parsing
 * and validity display themselves, since what counts as "the current line"
 * differs slightly between the two (recompile always has a fixed set of
 * commands to fill back in; the creator starts from nothing).
 *
 * Also owns the mnemonic typeahead, in two stages that hand off to each
 * other as typing continues:
 *
 * 1. While the caret sits inside a line's first (whitespace-free) token, a
 *    dropdown lists every matching raw command or idiom
 *    (`command-suggestions.ts`), each row showing its signature and a short
 *    description. Arrow keys move the highlight, Enter/Tab/click accepts.
 * 2. Once that token is a recognized mnemonic and a space follows it, the
 *    dropdown becomes an operand hint instead of just closing: which
 *    operand the caret is on (by position, counting commas outside any
 *    quoted span), its own description, and every valid value where the
 *    operand's domain is small and fixed enough to list (a message-box
 *    type, a comparison condition).
 *
 * While the caret sits inside any `kind: 'text'` operand's own quoted text
 * (`currentQuotedTextSpan`) — `msgbox`'s dialogue, or one of a
 * `trainerbattle_*` idiom's 1-3 dialogue strings — the operand hint
 * additionally grows the same line-break/placeholder toolbar and live width
 * preview the standalone Dialogue Creator has (`dialogue-tokens.ts`,
 * `DialoguePreview` — both reused directly, not reimplemented) — so a
 * person never has to leave Script Creator, memorize a hex escape, or guess
 * whether a line fits, just because the message happens to live inside a
 * script instead of on its own. A toolbar click inserts literally at the
 * caret; none of these tokens contain a quote or backslash character, so
 * inserting one is always safe wherever the caret sits inside the quotes.
 *
 * Escape dismisses any of these until the next real edit or caret move.
 * Both callers get this for free — neither passes anything new, it's
 * entirely internal state here.
 */
export function CommandTextEditor({
  value,
  onChange,
  busy,
  badLine = null,
  nameCandidates,
  nameSprites
}: {
  readonly value: string
  readonly onChange: (text: string) => void
  readonly busy: boolean
  /** Completable names per domain, for the operand typeahead. */
  readonly nameCandidates?: OperandNameCandidates
  /** Pictures for those names — item icons, species icons, trainer portraits. */
  readonly nameSprites?: OperandNameSprites
  /**
   * 1-indexed physical line to mark as failing — the caller's own
   * `firstBadLine`, or the line a server-side error named. Marks the gutter
   * number and tints the line; never blocks typing.
   */
  readonly badLine?: number | null
}): React.JSX.Element {
  const listboxId = useId()
  const movementListboxId = useId()
  const operandListboxId = useId()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const gutterRef = useRef<HTMLDivElement | null>(null)
  const highlightRef = useRef<HTMLPreElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const pendingCaretRef = useRef<number | null>(null)
  const [caret, setCaret] = useState(0)
  // The highlighted index, read back clamped rather than reconciled via an
  // effect — a stale index from a wider candidate list just reads as 0
  // until the user moves it again, no separate "keep it in range" sync step.
  const [highlighted, setHighlighted] = useState(0)
  // Escape only suppresses the popup until the next real edit or caret
  // move. Modeled as "the value/caret pair it was dismissed at," not a
  // plain boolean plus a reset effect — the moment either changes,
  // `dismissed` below is false again on its own, nothing to synchronize.
  const [dismissedAt, setDismissedAt] = useState<{ value: string; caret: number } | null>(null)
  const [popupPos, setPopupPos] = useState<{
    top: number
    left: number
    lineHeight: number
  } | null>(null)
  // How far left the popup got nudged to stay on screen — a long line (or
  // a caret near the right edge) would otherwise position it starting
  // past the viewport, with no way to reach the rest of it.
  const [popupShift, setPopupShift] = useState(0)
  // The quoted span the dialogue modal opened over — captured at open, so
  // the splice on accept targets exactly the text that was handed over.
  const [dialogueSpan, setDialogueSpan] = useState<{ start: number; end: number } | null>(null)

  const dismissed = dismissedAt?.value === value && dismissedAt?.caret === caret

  const leading = leadingMnemonicToken(value, caret)
  const candidates =
    leading !== null && leading.token.length > 0 ? filterCommandSuggestions(leading.token) : []
  const dropdownOpen = candidates.length > 0 && !dismissed && !busy

  // Only reachable once the mnemonic is finished (leading === null) — the
  // two states are mutually exclusive by construction, never both open.
  const operandContext = leading === null ? currentOperandContext(value, caret) : null
  const operandEntry =
    operandContext !== null ? commandSuggestionFor(operandContext.mnemonic) : null
  const operandInfo: OperandInfo | null =
    operandEntry !== null && operandContext !== null
      ? (operandEntry.operands[operandContext.operandIndex] ?? null)
      : null
  const operandHintOpen = operandInfo !== null && !dismissed && !busy

  // Only meaningful once the operand hint is open on a `kind: 'text'`
  // operand — `msgbox`'s own text (always operand 0), one of the six
  // single-text-pointer idioms (`message`/`braillemessage`/
  // `messageautoscroll`/`loadhelp`/`messageinstant`/`pokenavcall`, also
  // operand 0), or one of a `trainerbattle_*` idiom's 1-3 dialogue strings
  // (operand 2, 3, or 4, depending on which). `currentQuotedTextSpan` finds
  // whichever quoted span the caret is actually in, by operand position,
  // not by mnemonic.
  const quotedTextSpan =
    operandHintOpen && operandInfo?.kind === 'text' && operandContext !== null
      ? currentQuotedTextSpan(value, caret, operandContext.operandIndex)
      : null
  const dialoguePreviewPages: readonly PageLayout[] | null = (() => {
    if (quotedTextSpan === null) return null
    const raw = value.slice(quotedTextSpan.start, quotedTextSpan.end)
    const unescaped = raw.replace(/\\(.)/gu, '$1')
    try {
      return layoutGen3Text(encodeGen3Text(unescaped, { terminate: true }))
    } catch {
      return null
    }
  })()

  // Same nesting shape as `quotedTextSpan` above, one sibling condition:
  // only meaningful once the operand hint is open on `applymovement`'s own
  // movement-list operand.
  const movementSpan: MovementActionSpan | null =
    operandHintOpen && operandInfo?.kind === 'movement-list'
      ? currentMovementActionSpan(value, caret)
      : null
  const movementCandidates =
    movementSpan !== null ? filterMovementActionNames(movementSpan.partial) : []

  // The name typeahead: caret on an operand whose domain the ROM can name,
  // with candidates loaded for it. Prefix matches rank first, then
  // substring matches (`ORAN` finds `ITEM_ORAN_BERRY`), capped so the list
  // stays a suggestion rather than a catalogue. Once the token IS the one
  // match, there is nothing left to offer.
  const operandDomain =
    operandHintOpen && operandContext !== null
      ? operandDomainAt(operandContext.mnemonic, operandContext.operandIndex)
      : null
  const domainCandidates = operandDomain === null ? undefined : nameCandidates?.[operandDomain]
  const operandTokenSpan: OperandTokenSpan | null =
    domainCandidates !== undefined ? currentOperandTokenSpan(value, caret) : null
  const operandNameCandidates = (() => {
    if (operandTokenSpan === null || operandTokenSpan.partial.length === 0) return []
    const partial = operandTokenSpan.partial.toLowerCase()
    const starts: string[] = []
    const contains: string[] = []
    for (const name of domainCandidates ?? []) {
      const lower = name.toLowerCase()
      if (lower.startsWith(partial)) starts.push(name)
      else if (lower.includes(partial)) contains.push(name)
    }
    const ranked = [...starts, ...contains].slice(0, 12)
    return ranked.length === 1 && ranked[0] === operandTokenSpan.partial ? [] : ranked
  })()

  const activeCandidates: ActiveCandidates | null = dropdownOpen
    ? { kind: 'mnemonic', items: candidates }
    : movementSpan !== null && movementCandidates.length > 0 && !dismissed && !busy
      ? { kind: 'movement-action', items: movementCandidates }
      : operandTokenSpan !== null && operandNameCandidates.length > 0 && !dismissed && !busy
        ? { kind: 'operand-name', items: operandNameCandidates }
        : null
  const activeCount = activeCandidates?.items.length ?? 0
  const safeHighlighted = activeCount === 0 ? 0 : Math.min(highlighted, activeCount - 1)

  const popupOpen = dropdownOpen || operandHintOpen

  // One number per `\n`-delimited line — requires the textarea to never
  // soft-wrap a long line into extra visual rows (`wrap="off"` below), or
  // this count would silently fall out of sync with what's actually on
  // screen.
  const lineCount = value.split('\n').length

  useLayoutEffect(() => {
    if (!popupOpen || textareaRef.current === null) {
      setPopupPos(null)
      return
    }
    setPopupPos(getCaretCoordinates(textareaRef.current, caret))
  }, [popupOpen, value, caret])

  // Runs after the popup has actually rendered at its natural position, so
  // it measures the real thing rather than guessing its width up front.
  // One correction is always enough — nudging it left doesn't change its
  // own width, so there's nothing left to chase after this.
  useLayoutEffect(() => {
    if (popupPos === null || popupRef.current === null) {
      setPopupShift(0)
      return
    }
    const margin = 12
    const rect = popupRef.current.getBoundingClientRect()
    const overflowRight = rect.right - (window.innerWidth - margin)
    const shift = overflowRight > 0 ? Math.min(overflowRight, Math.max(rect.left - margin, 0)) : 0
    setPopupShift(shift)
  }, [popupPos])

  // A controlled textarea's DOM selection doesn't follow a programmatic
  // value change on its own — restore it once the new value has actually
  // rendered.
  useLayoutEffect(() => {
    if (pendingCaretRef.current === null || textareaRef.current === null) return
    const position = pendingCaretRef.current
    textareaRef.current.setSelectionRange(position, position)
    pendingCaretRef.current = null
    setCaret(position)
  }, [value])

  // Neither the gutter nor the highlight layer has a scrollbar of its own —
  // both mirror the textarea's, via their own scrollTop/scrollLeft. A user
  // dragging the textarea's real scrollbar is caught by the textarea's own
  // `onScroll` below; this effect catches the other case, where typing (not
  // scrolling) moves the scroll position — e.g. the browser auto-scrolling
  // down as new lines are typed past the bottom.
  const syncScroll = (): void => {
    const textarea = textareaRef.current
    if (textarea === null) return
    if (gutterRef.current !== null) gutterRef.current.scrollTop = textarea.scrollTop
    if (highlightRef.current !== null) {
      highlightRef.current.scrollTop = textarea.scrollTop
      highlightRef.current.scrollLeft = textarea.scrollLeft
    }
  }
  useLayoutEffect(syncScroll, [value])

  const acceptCandidate = (candidate: CommandSuggestion): void => {
    if (leading === null) return
    const insertion = `${candidate.mnemonic} `
    const nextValue = value.slice(0, leading.start) + insertion + value.slice(caret)
    pendingCaretRef.current = leading.start + insertion.length
    onChange(nextValue)
  }

  // Distinct from `acceptCandidate`: this replaces one sub-token's own
  // span inside the bracket list, not the whole line's leading mnemonic.
  const acceptMovementAction = (name: string, span: MovementActionSpan): void => {
    const insertion = `${name} `
    const nextValue = value.slice(0, span.start) + insertion + value.slice(span.end)
    pendingCaretRef.current = span.start + insertion.length
    onChange(nextValue)
  }

  // Same span-replacement shape for a comma-delimited operand token — no
  // trailing space, since the next thing typed is usually `,` or Enter.
  const acceptOperandName = (name: string, span: OperandTokenSpan): void => {
    const nextValue = value.slice(0, span.start) + name + value.slice(span.end)
    pendingCaretRef.current = span.start + name.length
    onChange(nextValue)
  }

  const insertAtCaret = (text: string): void => {
    const nextValue = value.slice(0, caret) + text + value.slice(caret)
    pendingCaretRef.current = caret + text.length
    onChange(nextValue)
  }

  const readCaret = (target: HTMLTextAreaElement): void => {
    setCaret(target.selectionStart ?? target.value.length)
  }

  return (
    <div className="command-text-editor">
      <div aria-hidden="true" className="command-text-editor__gutter" ref={gutterRef}>
        {Array.from({ length: lineCount }, (_, index) => (
          <div
            className={
              index + 1 === badLine
                ? 'command-text-editor__line-number is-error'
                : 'command-text-editor__line-number'
            }
            key={index}
          >
            {index + 1}
          </div>
        ))}
      </div>
      <div className="command-text-editor__editor">
        <pre aria-hidden="true" className="command-text-editor__highlight" ref={highlightRef}>
          {value.split('\n').map((line, index, all) => (
            <React.Fragment key={index}>
              <span className={index + 1 === badLine ? 'command-text-editor__bad-line' : undefined}>
                {highlightScriptLine(line).map((span, spanIndex) =>
                  span.kind === 'plain' ? (
                    span.text
                  ) : (
                    <span className={`tok-${span.kind}`} key={spanIndex}>
                      {span.text}
                    </span>
                  )
                )}
              </span>
              {index < all.length - 1 ? '\n' : null}
            </React.Fragment>
          ))}
          {'\n'}
        </pre>
        <textarea
          aria-controls={
            activeCandidates?.kind === 'mnemonic'
              ? listboxId
              : activeCandidates?.kind === 'movement-action'
                ? movementListboxId
                : activeCandidates?.kind === 'operand-name'
                  ? operandListboxId
                  : undefined
          }
          aria-expanded={activeCandidates !== null}
          aria-haspopup="listbox"
          className="script-text-input"
          disabled={busy}
          onChange={(event) => {
            onChange(event.target.value)
            readCaret(event.target)
          }}
          onKeyDown={(event) => {
            if (activeCandidates !== null) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setHighlighted((safeHighlighted + 1) % activeCount)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setHighlighted((safeHighlighted - 1 + activeCount) % activeCount)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                if (activeCandidates.kind === 'mnemonic') {
                  // What's actually typed wins over wherever arrow keys last
                  // left the highlight: typing "lock" in full and pressing
                  // Enter must accept "lock", never "lockall", even if an
                  // earlier keystroke happened to highlight it.
                  const typed = leading?.token.toLowerCase()
                  const exactIndex = activeCandidates.items.findIndex(
                    (item) => item.mnemonic.toLowerCase() === typed
                  )
                  const candidate =
                    activeCandidates.items[exactIndex === -1 ? safeHighlighted : exactIndex]
                  if (candidate !== undefined) acceptCandidate(candidate)
                } else if (activeCandidates.kind === 'movement-action' && movementSpan !== null) {
                  const typed = movementSpan.partial.toLowerCase()
                  const exactIndex = activeCandidates.items.findIndex(
                    (name) => name.toLowerCase() === typed
                  )
                  const name =
                    activeCandidates.items[exactIndex === -1 ? safeHighlighted : exactIndex]
                  if (name !== undefined) acceptMovementAction(name, movementSpan)
                } else if (activeCandidates.kind === 'operand-name' && operandTokenSpan !== null) {
                  const name = activeCandidates.items[safeHighlighted]
                  if (name !== undefined) acceptOperandName(name, operandTokenSpan)
                }
                return
              }
            }
            if (popupOpen && event.key === 'Escape') {
              event.preventDefault()
              setDismissedAt({ value, caret })
            }
          }}
          onScroll={syncScroll}
          onSelect={(event) => readCaret(event.currentTarget)}
          ref={textareaRef}
          rows={10}
          spellCheck={false}
          value={value}
          wrap="off"
        />
        {dropdownOpen && popupPos !== null ? (
          <div
            className="command-suggestions"
            id={listboxId}
            ref={popupRef}
            role="listbox"
            style={{
              top: popupPos.top + popupPos.lineHeight,
              left: popupPos.left - popupShift
            }}
          >
            {candidates.map((candidate, index) => (
              <button
                aria-selected={index === safeHighlighted}
                className={
                  index === safeHighlighted ? 'command-suggestion is-active' : 'command-suggestion'
                }
                key={candidate.mnemonic}
                onClick={() => acceptCandidate(candidate)}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setHighlighted(index)}
                role="option"
                type="button"
              >
                <span className="command-suggestion__mnemonic">{candidate.mnemonic}</span>
                <span className="command-suggestion__signature">{candidate.signature}</span>
                {candidate.description !== undefined ? (
                  <span className="command-suggestion__description">{candidate.description}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {operandHintOpen && operandEntry !== null && operandInfo !== null && popupPos !== null ? (
          <div
            className="command-suggestions command-operand-hint"
            ref={popupRef}
            style={{
              top: popupPos.top + popupPos.lineHeight,
              left: popupPos.left - popupShift
            }}
          >
            <div className="command-operand-hint__signature">
              <span className="command-suggestion__mnemonic">{operandEntry.mnemonic}</span>{' '}
              {operandEntry.operands.map((operand, index) => (
                <React.Fragment key={`${operand.name}-${index}`}>
                  {index > 0 ? ', ' : ''}
                  <span
                    className={
                      index === operandContext?.operandIndex
                        ? 'command-operand-hint__slot is-current'
                        : 'command-operand-hint__slot'
                    }
                  >
                    {operand.kind === 'text'
                      ? '"text"'
                      : operand.kind === 'movement-list'
                        ? '[action action ...]'
                        : operand.kind === 'item-list'
                          ? '[item item ...]'
                          : `<${operand.name}>`}
                  </span>
                </React.Fragment>
              ))}
            </div>
            {operandInfo.description !== undefined ? (
              <p className="command-operand-hint__description">{operandInfo.description}</p>
            ) : null}
            {operandInfo.options !== undefined ? (
              <ul className="command-operand-hint__options">
                {operandInfo.options.map((option) => (
                  <li key={option.value}>
                    <code>{option.value}</code> {option.name}
                  </li>
                ))}
              </ul>
            ) : null}
            {quotedTextSpan !== null ? (
              <>
                <div className="dialogue-toolbar">
                  <div className="dialogue-toolbar__group">
                    <button
                      className="script-viewer-button script-viewer-button--go"
                      onClick={() => setDialogueSpan({ ...quotedTextSpan })}
                      title="A proper multi-line editor with pixel-exact auto-fit"
                      type="button"
                    >
                      Edit dialogue…
                    </button>
                  </div>
                  <div className="dialogue-toolbar__group">
                    <span className="dialogue-toolbar__group-label">Line breaks</span>
                    {LINE_BREAK_TOKENS.map((token) => (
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
                  </div>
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
                  </div>
                  <div className="dialogue-toolbar__group">
                    <span className="dialogue-toolbar__group-label">Punctuation</span>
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
                  </div>
                </div>
                {dialoguePreviewPages !== null ? (
                  <DialoguePreview pages={dialoguePreviewPages} />
                ) : null}
              </>
            ) : null}
            {movementSpan !== null ? (
              <div className="dialogue-toolbar">
                {MOVEMENT_TOOLBAR_GROUPS.map((group) => (
                  <div className="dialogue-toolbar__group" key={group.label}>
                    <span className="dialogue-toolbar__group-label">{group.label}</span>
                    {group.buttons.map((button) => (
                      <button
                        className="dialogue-toolbar__button"
                        key={button.token}
                        onClick={() => acceptMovementAction(button.token, movementSpan)}
                        title={button.description}
                        type="button"
                      >
                        {button.label}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
            {operandTokenSpan !== null && activeCandidates?.kind === 'operand-name' ? (
              <div className="command-movement-actions" id={operandListboxId} role="listbox">
                {activeCandidates.items.map((name, index) => (
                  <button
                    aria-selected={index === safeHighlighted}
                    className={
                      index === safeHighlighted
                        ? 'command-suggestion is-active'
                        : 'command-suggestion'
                    }
                    key={name}
                    onClick={() => acceptOperandName(name, operandTokenSpan)}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setHighlighted(index)}
                    role="option"
                    type="button"
                  >
                    {(() => {
                      const sprite =
                        operandDomain === null ? undefined : nameSprites?.[operandDomain]?.[name]
                      return sprite !== undefined && sprite.startsWith('data:image/') ? (
                        <img alt="" className="command-suggestion__icon" src={sprite} />
                      ) : null
                    })()}
                    <span className="command-suggestion__mnemonic">{name}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {movementSpan !== null && activeCandidates?.kind === 'movement-action' ? (
              <div className="command-movement-actions" id={movementListboxId} role="listbox">
                {activeCandidates.items.map((name, index) => (
                  <button
                    aria-selected={index === safeHighlighted}
                    className={
                      index === safeHighlighted
                        ? 'command-suggestion is-active'
                        : 'command-suggestion'
                    }
                    key={name}
                    onClick={() => acceptMovementAction(name, movementSpan)}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setHighlighted(index)}
                    role="option"
                    type="button"
                  >
                    <span className="command-suggestion__mnemonic">{name}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {dialogueSpan !== null ? (
        <DialogueFitEditor
          initialText={value.slice(dialogueSpan.start, dialogueSpan.end).replace(/\\(.)/gsu, '$1')}
          onAccept={(text) => {
            const escaped = text.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')
            const nextValue =
              value.slice(0, dialogueSpan.start) + escaped + value.slice(dialogueSpan.end)
            pendingCaretRef.current = dialogueSpan.start + escaped.length
            setDialogueSpan(null)
            onChange(nextValue)
          }}
          onCancel={() => setDialogueSpan(null)}
        />
      ) : null}
    </div>
  )
}
