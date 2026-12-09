import type { ScriptPointerRetargetPreview, ScriptView } from '@gen3/contracts'
import { encodeGen3Text, layoutGen3Text } from '@gen3/rom-text'
import React from 'react'
import { requireStudioApi } from '@renderer/studio-api'
import { CommandTextEditor } from '../scripts/CommandTextEditor'
import { formatCommandLines, parseCommandLines, parseOperandValue } from '../scripts/command-rows'
import { useScriptNameResolver, useScriptNameSprites } from '../scripts/use-script-name-resolver'
import { DialoguePreview, DialogueTextEditor } from '../dialogue-creator/DialogueTextEditor'
import type { OpenCreatorDraftRequest, OpenScriptRequest } from '../shell/script-target'

/**
 * A decoded script, read.
 *
 * Everything on screen came from the projection in `rom-scripts`: blocks are
 * labelled rather than addressed, message text is inlined, and multi-command
 * idioms like `msgbox` arrive as one line. The renderer only lays it out.
 *
 * Two things are shown that a tool is usually tempted to hide. A block reached
 * from more than one place says so, because editing it changes every caller.
 * And coverage is stated whenever the walker could not follow something, so a
 * script that is *not* fully understood never looks like one that is.
 *
 * It renders in two places. Inline in the inspector it is a preview: dialogue
 * clamps to a couple of lines and the layout stacks when the panel is narrow.
 * Expanded it takes the window, because a branching script is unreadable in a
 * sidebar and the inspector is the wrong shape for that job.
 */

type Argument = ScriptView['blocks'][number]['statements'][number]['args'][number]

function ArgumentText({
  value,
  onFollow,
  onEdit,
  onRetarget
}: {
  readonly value: Argument
  readonly onFollow: (label: string) => void
  readonly onEdit: ((value: Argument) => void) | null
  readonly onRetarget: ((value: Argument) => void) | null
}): React.JSX.Element {
  // Retargeting is offered by domain, independent of whichever branch below
  // renders the primary button — a resolved goto/call target below gets a
  // retarget control even though it has no edit affordance at all today.
  const retargetable = onRetarget !== null && (value.domain === 'text' || value.domain === 'script')
  const retargetButton = retargetable ? (
    <button
      className="script-arg-retarget"
      onClick={(event) => {
        event.stopPropagation()
        onRetarget(value)
      }}
      title="Point this at a different existing address"
      type="button"
    >
      ⇥
    </button>
  ) : null

  if (value.domain === 'text' && onEdit !== null) {
    return (
      <span className="script-arg-group">
        <button
          className="script-arg script-arg-text script-arg-editable"
          onClick={() => onEdit(value)}
          title="Rewrite this line"
          type="button"
        >
          {value.text}
        </button>
        {retargetButton}
      </span>
    )
  }

  if (value.blockLabel !== null) {
    return (
      <span className="script-arg-group">
        <button
          className="script-arg script-arg-link"
          onClick={() => onFollow(value.blockLabel!)}
          type="button"
        >
          {value.text}
        </button>
        {retargetButton}
      </span>
    )
  }

  // Unresolved is not an error state: it is a number this ROM could not name,
  // and it reads differently so nobody mistakes it for a label.
  const kind = value.domain === 'text' ? 'text' : value.resolved ? 'named' : 'raw'

  // Every argument — idiom-collapsed or raw — now carries the command and
  // operand key it can be written back to, so editability no longer depends
  // on the statement's shape. A pointer-shaped non-text argument
  // (`movement`, `mart`, an unresolved jump target) can still reach the
  // backend this way, which refuses it by name — accepted, not a gap: the
  // same refusal path "two NPCs share this text" already uses.
  if (onEdit !== null) {
    return (
      <span className="script-arg-group">
        <button
          className={`script-arg script-arg-${kind} script-arg-editable`}
          onClick={() => onEdit(value)}
          title={`${value.key} = ${value.value} — click to change`}
          type="button"
        >
          {value.text}
        </button>
        {retargetButton}
      </span>
    )
  }

  return (
    <span className="script-arg-group">
      <span className={`script-arg script-arg-${kind}`} title={`${value.key} = ${value.value}`}>
        {value.text}
      </span>
      {retargetButton}
    </span>
  )
}

function Coverage({ view }: { readonly view: ScriptView }): React.JSX.Element | null {
  const { pendingStdCalls, unresolvableBranches, decodeFailures } = view.coverage
  if (pendingStdCalls === 0 && unresolvableBranches === 0 && decodeFailures === 0) return null

  const notes: string[] = []
  if (decodeFailures > 0) notes.push(`${decodeFailures} command(s) could not be decoded`)
  if (unresolvableBranches > 0) notes.push(`${unresolvableBranches} branch(es) computed at runtime`)
  if (pendingStdCalls > 0) notes.push(`${pendingStdCalls} standard-script call(s) not followed`)

  return <p className="crud-command-note script-coverage">{notes.join(' · ')}.</p>
}

/**
 * Rewriting one line, through the paths every other edit already uses.
 *
 * Preview stages a verified `ChangeSet` and says how many bytes it touches;
 * apply is the existing channel; undo is the existing history. Nothing here is
 * a second way to write — a refusal from the planner arrives as its own
 * sentence, because "two NPCs show this line" is something to read, not a
 * failure to swallow.
 */
function TextEditor({
  sessionId,
  scriptPointer,
  argument,
  source,
  onCancel,
  onApplied
}: {
  readonly sessionId: string
  readonly scriptPointer: number
  readonly argument: Argument
  /** The same text losslessly, from the statement's `source`; null if it could not be found. */
  readonly source: string | null
  readonly onCancel: () => void
  readonly onApplied: () => void
}): React.JSX.Element {
  // The display text draws every break as ' ¶ ', which cannot say which of
  // the three it was — and a real newline is one the encoder refuses as
  // ambiguous, so editing any multi-line message used to fail on Preview. The
  // statement's source keeps each break as the `{XX}` escape it is.
  const initial = source ?? argument.text.replace(/^"|"$/gu, '').replace(/ ¶ /gu, '\n')
  const [draft, setDraft] = React.useState(initial)
  const [staged, setStaged] = React.useState<{ id: string; changedByteCount: number } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const preview = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewScriptTextEdit({
        sessionId,
        scriptPointer,
        textPointer: argument.value,
        text: draft
      })
      setStaged({ id: result.id, changedByteCount: result.changedByteCount })
    } catch (cause) {
      setStaged(null)
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (staged === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      onApplied()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="script-text-editor">
      <DialogueTextEditor
        busy={busy}
        onChange={(text) => {
          setDraft(text)
          setStaged(null)
        }}
        value={draft}
      />
      {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
      {staged !== null ? (
        <p className="crud-command-note">
          Ready · {staged.changedByteCount} bytes. Longer text is written to free space and the
          script repointed; the old bytes are left alone.
        </p>
      ) : null}
      <div className="script-text-actions">
        <button className="script-viewer-button" disabled={busy} onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          className="script-viewer-button"
          disabled={busy || draft === initial}
          onClick={() => void preview()}
          type="button"
        >
          Preview
        </button>
        <button
          className="script-viewer-button script-viewer-button--go"
          disabled={busy || staged === null}
          onClick={() => void apply()}
          type="button"
        >
          Apply
        </button>
      </div>
    </div>
  )
}

/**
 * Changing one scalar operand — of a raw command or one folded into an
 * idiom, the argument itself carries which — through the same paths as
 * `TextEditor` above: preview stages a verified `ChangeSet`, apply is the
 * existing channel, undo is the existing history.
 */
function OperandEditor({
  sessionId,
  scriptPointer,
  argument,
  onCancel,
  onApplied
}: {
  readonly sessionId: string
  readonly scriptPointer: number
  readonly argument: Argument
  readonly onCancel: () => void
  readonly onApplied: () => void
}): React.JSX.Element {
  const nameableKind = isNameableDomain(argument.domain) ? argument.domain : null
  const initial = `0x${argument.value.toString(16)}`
  const [draft, setDraft] = React.useState(initial)
  const [staged, setStaged] = React.useState<{ id: string; changedByteCount: number } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const parsed = parseOperandValue(draft)

  const preview = async (): Promise<void> => {
    if (parsed === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewScriptOperandEdit({
        sessionId,
        scriptPointer,
        commandOffset: argument.commandOffset,
        operandKey: argument.operandKey,
        value: parsed
      })
      setStaged({ id: result.id, changedByteCount: result.changedByteCount })
    } catch (cause) {
      setStaged(null)
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (staged === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      onApplied()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="script-text-editor">
      <p className="crud-command-note">
        {argument.key} — currently {argument.text} (0x{argument.value.toString(16)})
      </p>
      <input
        className="script-text-input"
        onChange={(event) => {
          setDraft(event.target.value)
          setStaged(null)
        }}
        value={draft}
      />
      {parsed === null ? (
        <p className="crud-command-note script-text-error">
          Enter a whole number, decimal or 0x-prefixed hex.
        </p>
      ) : null}
      {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
      {staged !== null ? (
        <p className="crud-command-note">Ready · {staged.changedByteCount} bytes.</p>
      ) : null}
      <div className="script-text-actions">
        <button className="script-viewer-button" disabled={busy} onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          className="script-viewer-button"
          disabled={busy || parsed === null || parsed === argument.value}
          onClick={() => void preview()}
          type="button"
        >
          Preview
        </button>
        <button
          className="script-viewer-button script-viewer-button--go"
          disabled={busy || staged === null}
          onClick={() => void apply()}
          type="button"
        >
          Apply
        </button>
      </div>
      {nameableKind !== null ? (
        <ProjectNameEditor
          currentName={argument.resolved ? argument.text : null}
          id={argument.value}
          kind={nameableKind}
          onNamed={onApplied}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  )
}

/**
 * Pointing an existing msgbox/text command, or an existing goto/call, at a
 * different address that already exists — through the same Preview/Apply
 * shape as `OperandEditor`, but backed by `previewScriptPointerRetarget`
 * instead, since the underlying planner refuses to treat a pointer as a
 * scalar. The preview panel shows what the new address actually holds: the
 * dialogue text itself for a text retarget, or which blocks (if any) stop
 * being reachable from this script's root for a control-flow retarget —
 * informational, never a reason Apply is disabled.
 */
function PointerRetargetEditor({
  sessionId,
  scriptPointer,
  argument,
  view,
  onCancel,
  onApplied
}: {
  readonly sessionId: string
  readonly scriptPointer: number
  readonly argument: Argument
  readonly view: ScriptView
  readonly onCancel: () => void
  readonly onApplied: () => void
}): React.JSX.Element {
  const initial = `0x${argument.value.toString(16)}`
  const [draft, setDraft] = React.useState(initial)
  const [staged, setStaged] = React.useState<{
    id: string
    changedByteCount: number
    target: ScriptPointerRetargetPreview['target']
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const parsed = parseOperandValue(draft)

  const preview = async (): Promise<void> => {
    if (parsed === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewScriptPointerRetarget({
        sessionId,
        scriptPointer,
        commandOffset: argument.commandOffset,
        operandKey: argument.operandKey,
        // The argument's own domain is what the idiom-projection layer
        // labelled it as for display — already correct for both a raw
        // command (`message`.text, `goto`.destination) and an idiom's
        // relabeled one (`msgbox`'s text, decoded as `loadword.value`'s
        // generic `raw-pointer` domain underneath).
        targetKind: argument.domain === 'text' ? 'text' : 'script',
        newTarget: parsed
      })
      setStaged({ id: result.id, changedByteCount: result.changedByteCount, target: result.target })
    } catch (cause) {
      setStaged(null)
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (staged === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      onApplied()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const unreachableLabels =
    staged !== null && staged.target.kind === 'script'
      ? staged.target.unreachable.map(
          (address) =>
            view.blocks.find((block) => block.address === address)?.label ??
            `0x${address.toString(16)}`
        )
      : []

  return (
    <div className="script-text-editor">
      <p className="crud-command-note">
        {argument.key} — currently {argument.text} (0x{argument.value.toString(16)})
      </p>
      <input
        className="script-text-input"
        onChange={(event) => {
          setDraft(event.target.value)
          setStaged(null)
        }}
        value={draft}
      />
      {parsed === null ? (
        <p className="crud-command-note script-text-error">
          Enter a whole number, decimal or 0x-prefixed hex.
        </p>
      ) : null}
      {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
      {staged !== null && staged.target.kind === 'text' ? (
        <DialoguePreview
          pages={layoutGen3Text(encodeGen3Text(staged.target.decoded, { terminate: true }))}
        />
      ) : null}
      {staged !== null && staged.target.kind === 'script' && unreachableLabels.length > 0 ? (
        <p className="crud-command-note script-text-warning">
          No longer reachable from @{view.entryLabel ?? 'start'} after this change (not necessarily
          unused elsewhere): {unreachableLabels.join(', ')}.
        </p>
      ) : null}
      {staged !== null ? (
        <p className="crud-command-note">Ready · {staged.changedByteCount} bytes.</p>
      ) : null}
      <div className="script-text-actions">
        <button className="script-viewer-button" disabled={busy} onClick={onCancel} type="button">
          Cancel
        </button>
        <button
          className="script-viewer-button"
          disabled={busy || parsed === null || parsed === argument.value}
          onClick={() => void preview()}
          type="button"
        >
          Preview
        </button>
        <button
          className="script-viewer-button script-viewer-button--go"
          disabled={busy || staged === null}
          onClick={() => void apply()}
          type="button"
        >
          Apply
        </button>
      </div>
    </div>
  )
}

type NameableDomain = 'flag' | 'variable' | 'special'

function isNameableDomain(domain: string): domain is NameableDomain {
  return domain === 'flag' || domain === 'variable' || domain === 'special'
}

/**
 * A project's own name for one flag, variable, or special.
 *
 * Not a ROM write — no preview, no `ChangeSet`, no undo entry — so it is its
 * own small form rather than a second Preview/Apply pair bolted onto
 * `OperandEditor`'s. Saving takes effect immediately, and `onNamed` triggers
 * the same re-read `onApplied` does, because a renamed flag should show its
 * new name everywhere it appears the moment it's saved.
 */
function ProjectNameEditor({
  sessionId,
  kind,
  id,
  currentName,
  onNamed
}: {
  readonly sessionId: string
  readonly kind: NameableDomain
  readonly id: number
  /** The currently-resolved text, vanilla or project — null if unnamed. */
  readonly currentName: string | null
  readonly onNamed: () => void
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(currentName ?? '')
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const save = async (name: string | null): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await requireStudioApi().setProjectName({ sessionId, kind, id, name })
      onNamed()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Saving the name failed.')
    } finally {
      setBusy(false)
    }
  }

  const trimmed = draft.trim()

  return (
    <div className="script-project-name">
      <p className="crud-command-note">
        Project name for this {kind} — shown everywhere it appears, saved beside the ROM.
      </p>
      <input
        className="script-text-input"
        onChange={(event) => setDraft(event.target.value)}
        placeholder={`${kind.toUpperCase()}_${id}`}
        value={draft}
      />
      {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
      <div className="script-text-actions">
        {currentName !== null ? (
          <button
            className="script-viewer-button"
            disabled={busy}
            onClick={() => void save(null)}
            type="button"
          >
            Clear
          </button>
        ) : null}
        <button
          className="script-viewer-button script-viewer-button--go"
          disabled={busy || trimmed.length === 0 || trimmed === currentName}
          onClick={() => void save(trimmed)}
          type="button"
        >
          Save name
        </button>
      </div>
    </div>
  )
}

/**
 * Reshaping one block — which commands it holds, in what order — with no
 * allocation. The prerequisite before a script creator: a block whose new
 * commands encode to *exactly* its original byte length writes in place;
 * anything else is refused by the same backend that already refuses a
 * pointer operand or a mid-block terminator, both explained here rather than
 * discovered only after Preview.
 */
function BlockRecompileEditor({
  sessionId,
  scriptPointer,
  blockOffset,
  blockLabel,
  isStartingBlock,
  onCancel,
  onApplied
}: {
  readonly sessionId: string
  readonly scriptPointer: number
  readonly blockOffset: number
  readonly blockLabel: string
  /** Whether this is the script's own entry block — the only case a relocation moves the script itself. */
  readonly isStartingBlock: boolean
  readonly onCancel: () => void
  /**
   * Reports the write's own outcome, not just "something changed" — a
   * relocated *starting* block moved the whole script, and the viewer above
   * this one needs the new address to keep reading the right place. A
   * relocated interior block only ever moves itself.
   */
  readonly onApplied: (result: { strategy: 'in-place' | 'relocated'; pointer: number }) => void
}): React.JSX.Element {
  const [loaded, setLoaded] = React.useState<{
    readonly byteLength: number
    readonly eligible: boolean
    readonly ineligibleReason: string | null
    readonly resizeEligible: boolean
    readonly resizeIneligibleReason: string | null
  } | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [text, setText] = React.useState('')
  const [staged, setStaged] = React.useState<{
    id: string
    changedByteCount: number
    strategy: 'in-place' | 'relocated'
    pointer: number
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    let live = true
    requireStudioApi()
      .readScriptBlockCommands({ sessionId, scriptPointer, blockOffset })
      .then((view) => {
        if (!live) return
        if (view.status !== 'ready') {
          setLoadError(view.reason)
          return
        }
        setLoaded({
          byteLength: view.byteLength,
          eligible: view.eligible,
          ineligibleReason: view.ineligibleReason,
          resizeEligible: view.resizeEligible,
          resizeIneligibleReason: view.resizeIneligibleReason
        })
        setText(formatCommandLines(view.commands))
      })
      .catch((cause: unknown) => {
        if (live)
          setLoadError(cause instanceof Error ? cause.message : 'Reading this block failed.')
      })
    return () => {
      live = false
    }
  }, [sessionId, scriptPointer, blockOffset])

  const nameResolver = useScriptNameResolver(sessionId)
  const nameSprites = useScriptNameSprites(sessionId)
  const { commands, firstBadLine } = parseCommandLines(text, nameResolver)

  const updateText = (next: string): void => {
    setText(next)
    setStaged(null)
  }

  const preview = async (): Promise<void> => {
    if (commands === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewScriptBlockRecompile({
        sessionId,
        scriptPointer,
        blockOffset,
        commands
      })
      setStaged({
        id: result.id,
        changedByteCount: result.changedByteCount,
        strategy: result.strategy,
        pointer: result.pointer
      })
    } catch (cause) {
      setStaged(null)
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (staged === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      onApplied({ strategy: staged.strategy, pointer: staged.pointer })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  if (loadError !== null) {
    return (
      <div className="script-text-editor">
        <p className="crud-command-note script-text-error">{loadError}</p>
        <div className="script-text-actions">
          <button className="script-viewer-button" onClick={onCancel} type="button">
            Close
          </button>
        </div>
      </div>
    )
  }

  if (loaded === null) {
    return (
      <div className="script-text-editor">
        <p className="crud-command-note">Reading @{blockLabel}…</p>
      </div>
    )
  }

  return (
    <div className="script-text-editor">
      <p className="crud-command-note">
        @{blockLabel} — {loaded.byteLength} bytes, raw commands
      </p>
      {!loaded.eligible ? (
        <>
          <p className="crud-command-note script-text-error">{loaded.ineligibleReason}</p>
          <div className="script-text-actions">
            <button className="script-viewer-button" onClick={onCancel} type="button">
              Close
            </button>
          </div>
        </>
      ) : (
        <>
          <CommandTextEditor
            badLine={firstBadLine}
            busy={busy}
            nameCandidates={nameResolver?.candidates}
            nameSprites={nameSprites}
            onChange={updateText}
            value={text}
          />
          {firstBadLine !== null ? (
            <p className="crud-command-note script-text-error">
              Line {firstBadLine}: enter a mnemonic and its operand values, e.g. {'"'}setflag 0x900
              {'"'}.
            </p>
          ) : null}
          {!loaded.resizeEligible ? (
            <p className="crud-command-note script-text-warning">
              {loaded.resizeIneligibleReason} Same-length edits still work.
            </p>
          ) : null}
          {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
          {staged !== null ? (
            <p className="crud-command-note">
              Ready · {staged.changedByteCount} bytes.
              {staged.strategy === 'relocated'
                ? isStartingBlock
                  ? ` Also updated automatically — this script now lives at 0x${staged.pointer.toString(16).toUpperCase()}.`
                  : ` This block now lives at 0x${staged.pointer.toString(16).toUpperCase()} — repointed automatically.`
                : ''}
            </p>
          ) : null}
          <div className="script-text-actions">
            <button
              className="script-viewer-button"
              disabled={busy}
              onClick={onCancel}
              type="button"
            >
              Cancel
            </button>
            <button
              className="script-viewer-button"
              disabled={busy || commands === null || commands.length === 0}
              onClick={() => void preview()}
              type="button"
            >
              Preview
            </button>
            <button
              className="script-viewer-button script-viewer-button--go"
              disabled={busy || staged === null}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * The whole decoded script as Script Creator source, block by block — each
 * statement's server-computed `source` line (parser-legal tokens, unlike
 * the display text), under the same `label:` convention the creator
 * parses. The entry block is written first even when a lower-addressed
 * block precedes it in the view: the creator hands back a pointer to the
 * *first* block it compiles, so any other order would recompile to a
 * script whose address is the wrong block.
 *
 * Only blocks reachable from the entry through label references are
 * emitted. The walker also follows a `msgbox`'s `callstd` into the shared
 * vanilla std-script body and lists it as a block — showing that is the
 * viewer being honest, but *authoring* a private copy of shared vanilla
 * code is never what an edit means, and nothing in the emitted source
 * references it (the collapsed `msgbox` line reaches it at its vanilla
 * address at runtime). Nothing recompilable is lost by the filter: a block
 * no label reaches could only be entered by fallthrough, which separately
 * allocated blocks cannot express and the creator refuses anyway.
 */
function formatScriptViewText(view: ScriptView): string {
  const byLabel = new Map(view.blocks.map((block) => [block.label, block]))
  const kept: ScriptView['blocks'][number][] = []
  const queued = new Set<string>()
  const queue: string[] = []
  const enqueue = (label: string | null): void => {
    if (label !== null && byLabel.has(label) && !queued.has(label)) {
      queued.add(label)
      queue.push(label)
    }
  }
  enqueue(view.entryLabel ?? view.blocks[0]?.label ?? null)
  while (queue.length > 0) {
    const block = byLabel.get(queue.shift()!)!
    kept.push(block)
    for (const statement of block.statements) {
      for (const argument of statement.args) enqueue(argument.blockLabel)
    }
  }
  return kept
    .map((block) => [`${block.label}:`, ...block.statements.map((s) => s.source)].join('\n'))
    .join('\n\n')
}

/**
 * A text argument as its `{XX}` source, which the display text cannot give.
 *
 * `source` quotes each text operand losslessly, in operand order, so this
 * argument's string is the quoted one at its position among the text ones.
 */
function losslessText(
  statement: ScriptView['blocks'][number]['statements'][number],
  argument: Argument
): string | null {
  const position = statement.args.filter((entry) => entry.domain === 'text').indexOf(argument)
  const quoted = [...statement.source.matchAll(/"((?:\\.|[^"\\])*)"/gu)]
  const match = position === -1 ? undefined : quoted[position]
  return match === undefined ? null : match[1].replace(/\\(.)/gu, '$1')
}

function Listing({
  view,
  onEdit,
  onRecompile,
  onRetarget
}: {
  readonly view: ScriptView
  readonly onEdit: ((value: Argument, source: string | null) => void) | null
  readonly onRecompile: ((blockOffset: number, blockLabel: string) => void) | null
  readonly onRetarget: ((value: Argument) => void) | null
}): React.JSX.Element {
  const follow = (label: string): void => {
    document
      .querySelector(`[data-script-block="${label}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  return (
    <div className="script-listing">
      {view.blocks.map((block) => (
        <div className="script-block" data-script-block={block.label} key={block.label}>
          <div className="script-block-head">
            <span className="script-block-label">@{block.label}</span>
            {block.knownInbound > 1 ? (
              <span className="script-block-shared">shared · {block.knownInbound} referrers</span>
            ) : null}
            <span className="overview-datum">
              0x{block.address.toString(16).toUpperCase()} · {block.byteLength} B
            </span>
            {onRecompile !== null ? (
              <button
                className="script-viewer-button"
                onClick={() => onRecompile(block.address, block.label)}
                type="button"
              >
                Edit commands
              </button>
            ) : null}
          </div>
          {block.statements.map((statement) => (
            <div className="script-line" key={statement.id}>
              <span
                className={
                  statement.idiom === null
                    ? 'script-mnemonic'
                    : 'script-mnemonic script-mnemonic-idiom'
                }
                title={statement.idiom === null ? undefined : `${statement.commandCount} commands`}
              >
                {statement.mnemonic}
              </span>
              {statement.args.length > 0 ? (
                <span className="script-args">
                  {statement.args.map((argument, index) => (
                    <React.Fragment key={`${statement.id}:${argument.key}:${index}`}>
                      {index > 0 ? <span className="script-arg-sep">, </span> : null}
                      <ArgumentText
                        onEdit={
                          onEdit === null
                            ? null
                            : (value) => onEdit(value, losslessText(statement, value))
                        }
                        onFollow={follow}
                        onRetarget={onRetarget}
                        value={argument}
                      />
                    </React.Fragment>
                  ))}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function ScriptViewer({
  sessionId,
  pointer,
  title,
  origin = null,
  presentation = 'inline',
  onOpenScript,
  onEditInCreator,
  onClose
}: {
  readonly sessionId: string
  readonly pointer: number
  readonly title: string
  /**
   * `'inline'` renders the card in place with an Expand control — the map
   * inspector's shape. `'overlay'` renders only the full-screen reading
   * surface, and closing it closes the viewer — for Script Creator, whose
   * workspace shouldn't reflow around a decoded script.
   */
  readonly presentation?: 'inline' | 'overlay'
  /** The map this was opened from, so the debugger can say where you came from. */
  readonly origin?: string | null
  /**
   * Hand the script to the Script Debugger instead of expanding here.
   *
   * Absent when this viewer is mounted outside the shell, and absent until the
   * debugger consumes the request — in both cases the expand overlay is still
   * the answer, so the control keeps working rather than becoming a dead click.
   */
  readonly onOpenScript?: OpenScriptRequest
  /**
   * Hand the decompiled source to Script Creator for editing — Apply there
   * writes a new script and repoints everything stored that referenced this
   * one. Absent when mounted somewhere with no creator to hand it to.
   */
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onClose: () => void
}): React.JSX.Element {
  // The result carries the pointer it belongs to, so switching scripts shows
  // "Decoding…" without clearing state from inside the effect — the previous
  // answer is simply no longer the current one.
  const [answer, setAnswer] = React.useState<{
    readonly pointer: number
    readonly view: ScriptView | null
    readonly failure: string | null
  } | null>(null)
  // Normally just the `pointer` prop. Diverges only when growing or
  // shrinking a script's own starting block relocates it out from under this
  // very viewer — the one write this file makes that moves the address it is
  // itself reading from, rather than something nested inside it. Adjusted
  // during render rather than in an effect, the documented React pattern for
  // resetting derived state when a prop changes.
  const [activePointer, setActivePointer] = React.useState(pointer)
  const [syncedPointer, setSyncedPointer] = React.useState(pointer)
  if (pointer !== syncedPointer) {
    setSyncedPointer(pointer)
    setActivePointer(pointer)
  }
  const [expanded, setExpanded] = React.useState(false)
  const [editing, setEditing] = React.useState<Argument | null>(null)
  const [editingSource, setEditingSource] = React.useState<string | null>(null)
  const [retargeting, setRetargeting] = React.useState<Argument | null>(null)
  const [recompiling, setRecompiling] = React.useState<{
    readonly blockOffset: number
    readonly blockLabel: string
  } | null>(null)
  // Bumped after an apply so the effect re-reads: the script now points
  // somewhere else and the old view is describing a ROM that no longer exists.
  const [revision, setRevision] = React.useState(0)
  const [scriptCopied, setScriptCopied] = React.useState(false)

  React.useEffect(() => {
    if (!scriptCopied) return
    const timer = setTimeout(() => setScriptCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [scriptCopied])

  React.useEffect(() => {
    let live = true

    requireStudioApi()
      .readScript(sessionId, activePointer)
      .then((result) => {
        if (live) setAnswer({ pointer: activePointer, view: result, failure: null })
      })
      .catch((error: unknown) => {
        if (live) {
          setAnswer({
            pointer: activePointer,
            view: null,
            failure: error instanceof Error ? error.message : String(error)
          })
        }
      })

    return () => {
      live = false
    }
  }, [sessionId, activePointer, revision])

  React.useEffect(() => {
    if (!expanded && presentation !== 'overlay') return undefined

    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (presentation === 'overlay') onClose()
      else setExpanded(false)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [expanded, presentation, onClose])

  const current = answer !== null && answer.pointer === activePointer ? answer : null
  const view = current?.view ?? null
  const failure = current?.failure ?? null
  const ready = view !== null && view.status === 'ready'

  const copyScript = async (): Promise<void> => {
    if (view === null) return
    try {
      await navigator.clipboard.writeText(formatScriptViewText(view))
      setScriptCopied(true)
    } catch {
      setScriptCopied(false)
    }
  }

  const body = (
    <>
      {failure !== null ? <p className="crud-command-note">{failure}</p> : null}
      {view === null && failure === null ? <p className="crud-command-note">Decoding…</p> : null}
      {view !== null && view.status === 'unavailable' ? (
        <p className="crud-command-note">{view.reason}</p>
      ) : null}
      {ready ? (
        <>
          <Coverage view={view} />
          {editing !== null && editing.domain === 'text' ? (
            <TextEditor
              argument={editing}
              source={editingSource}
              onApplied={() => {
                setEditing(null)
                setRevision((count) => count + 1)
              }}
              onCancel={() => setEditing(null)}
              scriptPointer={activePointer}
              sessionId={sessionId}
            />
          ) : null}
          {editing !== null && editing.domain !== 'text' ? (
            <OperandEditor
              argument={editing}
              onApplied={() => {
                setEditing(null)
                setRevision((count) => count + 1)
              }}
              onCancel={() => setEditing(null)}
              scriptPointer={activePointer}
              sessionId={sessionId}
            />
          ) : null}
          {retargeting !== null ? (
            <PointerRetargetEditor
              argument={retargeting}
              onApplied={() => {
                setRetargeting(null)
                setRevision((count) => count + 1)
              }}
              onCancel={() => setRetargeting(null)}
              scriptPointer={activePointer}
              sessionId={sessionId}
              view={view}
            />
          ) : null}
          {recompiling !== null ? (
            <BlockRecompileEditor
              blockLabel={recompiling.blockLabel}
              blockOffset={recompiling.blockOffset}
              isStartingBlock={recompiling.blockLabel === view.entryLabel}
              onApplied={(result) => {
                setRecompiling(null)
                // A relocated *interior* block moves only itself — its own
                // predecessor was repointed, not this viewer's own root.
                // Only a relocated starting block moves the address this
                // viewer is itself reading from.
                if (result.strategy === 'relocated' && recompiling.blockLabel === view.entryLabel) {
                  setActivePointer(result.pointer)
                }
                setRevision((count) => count + 1)
              }}
              onCancel={() => setRecompiling(null)}
              scriptPointer={activePointer}
              sessionId={sessionId}
            />
          ) : null}
          <Listing
            onEdit={(argument, source) => {
              setRecompiling(null)
              setRetargeting(null)
              setEditing(argument)
              setEditingSource(source)
            }}
            onRecompile={(blockOffset, blockLabel) => {
              setEditing(null)
              setRetargeting(null)
              setRecompiling({ blockOffset, blockLabel })
            }}
            onRetarget={(argument) => {
              setEditing(null)
              setRecompiling(null)
              setRetargeting(argument)
            }}
            view={view}
          />
        </>
      ) : null}
    </>
  )

  // The action set is the same wherever the header renders; only which
  // dismissal it carries differs.
  const actions = (
    <>
      {ready ? (
        <button className="script-viewer-button" onClick={() => void copyScript()} type="button">
          {scriptCopied ? 'Copied!' : 'Copy script'}
        </button>
      ) : null}
      {ready && view !== null && onEditInCreator ? (
        <button
          className="script-viewer-button"
          onClick={() =>
            onEditInCreator({
              text: formatScriptViewText(view),
              rewriteOf: activePointer,
              title
            })
          }
          title="Decompile into Script Creator; applying repoints everything that referenced this address"
          type="button"
        >
          Edit in Script Creator
        </button>
      ) : null}
      {/* Two destinations, and the label says which one you get. The
          debugger is the better answer — it has the state panel and the
          room — but it is another lane's surface, so this degrades to the
          overlay rather than depending on it. */}
      {ready && onOpenScript ? (
        <button
          className="script-viewer-button"
          onClick={() => onOpenScript({ pointer: activePointer, title, origin })}
          title="Open this script in the Script Debugger"
          type="button"
        >
          Open in Script Debugger
        </button>
      ) : null}
    </>
  )

  if (presentation === 'overlay') {
    return (
      <div
        className="script-overlay"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
        role="presentation"
      >
        <div className="script-viewer script-viewer--full">
          <div className="script-viewer-head">
            <strong className="script-viewer-title">{title}</strong>
            <span className="script-viewer-actions">
              <span className="overview-datum">Esc</span>
              {actions}
              <button className="script-viewer-button" onClick={onClose} type="button">
                Close
              </button>
            </span>
          </div>
          {body}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="script-viewer script-viewer--inline">
        <div className="script-viewer-head">
          <strong className="script-viewer-title">{title}</strong>
          <span className="script-viewer-actions">
            {actions}
            {ready ? (
              <button
                className="script-viewer-button"
                onClick={() => setExpanded(true)}
                type="button"
              >
                {onOpenScript ? 'Expand' : 'Open in script editor'}
              </button>
            ) : null}
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </span>
        </div>
        {body}
      </div>

      {expanded ? (
        <div
          className="script-overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) setExpanded(false)
          }}
          role="presentation"
        >
          <div className="script-viewer script-viewer--full">
            <div className="script-viewer-head">
              <strong className="script-viewer-title">{title}</strong>
              <span className="script-viewer-actions">
                <span className="overview-datum">Esc</span>
                {actions}
                <button
                  className="script-viewer-button"
                  onClick={() => setExpanded(false)}
                  type="button"
                >
                  Close
                </button>
              </span>
            </div>
            {body}
          </div>
        </div>
      ) : null}
    </>
  )
}
