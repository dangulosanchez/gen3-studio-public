import React from 'react'
import { encodeGen3Text, layoutGen3Text } from '@gen3/rom-text'
import { requireStudioApi } from '@renderer/studio-api'
import { DialoguePreview, DialogueTextEditor } from './DialogueTextEditor'

/**
 * Authoring dialogue text from nothing — the text analogue of Script
 * Creator. Preview allocates real free space and writes the encoded text;
 * Apply commits it and hands back a real GBA pointer.
 *
 * Nothing can point at that pointer yet: `buildCommand` refuses every
 * pointer-domain operand by design, so a hand-typed text address cannot be
 * used inside Script Creator or block resize/recompile. `msgbox`'s idiom
 * macro (which does compute and validate its own text pointer) already
 * exists, but only for text it allocates itself, inline, at authoring
 * time — retargeting it at an *existing* pointer like the one this panel
 * hands back is a separate, still-unbuilt gap (`docs/what-it-does.md`'s
 * "can't yet" list). This panel says so plainly rather than implying a
 * wiring step that doesn't exist yet.
 */
export function DialogueCreator({
  sessionId
}: {
  readonly sessionId: string | null
}): React.JSX.Element {
  const [text, setText] = React.useState('')
  const [staged, setStaged] = React.useState<{
    readonly id: string
    readonly changedByteCount: number
    readonly pointer: number
    readonly decoded: string
  } | null>(null)
  const [created, setCreated] = React.useState<{
    readonly pointer: number
    readonly decoded: string
    /** The `{XX}`-escape source text, frozen at the moment it was applied,
     *  so the success screen's preview can lay it out the same way the
     *  editor did rather than re-deriving it from the lossy display decode. */
    readonly sourceText: string
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const createdPages = React.useMemo(() => {
    if (created === null) return []
    try {
      return layoutGen3Text(encodeGen3Text(created.sourceText, { terminate: true }))
    } catch {
      return []
    }
  }, [created])

  const updateText = (next: string): void => {
    setText(next)
    setStaged(null)
  }

  const preview = async (): Promise<void> => {
    if (sessionId === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewDialogueCreate({ sessionId, text })
      setStaged({
        id: result.id,
        changedByteCount: result.changedByteCount,
        pointer: result.pointer,
        decoded: result.decoded
      })
    } catch (cause) {
      setStaged(null)
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (staged === null || sessionId === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setCreated({ pointer: staged.pointer, decoded: staged.decoded, sourceText: text })
      setStaged(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const startAnother = (): void => {
    setCreated(null)
    setText('')
    setError(null)
  }

  return (
    <div className="event-workbench dialogue-creator">
      <header className="event-workbench-hero">
        <div>
          <span className="overview-kicker">Author from nothing</span>
          <h1>Dialogue Creator</h1>
        </div>
        <p>
          Write a line of dialogue and get back a real address in the ROM. Nothing points at it yet:
          pointing an existing <code>msgbox</code> at different text isn&apos;t built here.
        </p>
      </header>

      {sessionId === null ? (
        <section className="workbench-welcome">
          <strong>Open a ROM to create dialogue text.</strong>
        </section>
      ) : created !== null ? (
        <section className="workbench-welcome">
          <strong>Created.</strong>
          <p className="crud-command-note">
            0x{created.pointer.toString(16).toUpperCase()}: paste this into any event&apos;s Script
            field to use it.
          </p>
          <DialoguePreview pages={createdPages} />
          <div className="script-text-actions">
            <button className="script-viewer-button" onClick={startAnother} type="button">
              Create more dialogue
            </button>
          </div>
        </section>
      ) : (
        <div className="script-text-editor">
          <DialogueTextEditor busy={busy} onChange={updateText} value={text} />
          {error !== null ? <p className="crud-command-note script-text-error">{error}</p> : null}
          {staged !== null ? (
            <p className="crud-command-note">
              Ready · {staged.changedByteCount} bytes at 0x
              {staged.pointer.toString(16).toUpperCase()}.
            </p>
          ) : null}
          <div className="script-text-actions">
            <button
              className="script-viewer-button"
              disabled={busy}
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
      )}
    </div>
  )
}
