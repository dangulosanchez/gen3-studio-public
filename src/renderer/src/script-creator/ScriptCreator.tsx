import React from 'react'
import type { ProjectScriptEntry } from '@gen3/contracts'
import { requireStudioApi } from '@renderer/studio-api'
import { ScriptViewer } from '../map/ScriptViewer'
import { CommandTextEditor } from '../scripts/CommandTextEditor'
import { formatScriptBlocks, parseOperandValue, parseScriptBlocks } from '../scripts/command-rows'
import { EXAMPLE_SCRIPTS } from '../scripts/example-scripts'
import { useScriptNameResolver, useScriptNameSprites } from '../scripts/use-script-name-resolver'

/**
 * Authoring a script from nothing — one block, or several joined by real
 * `goto`/`call`/`goto_if`/`call_if`.
 *
 * Mostly raw commands (`mnemonic 0xVALUE, 0xVALUE`, one per line, same
 * shape the block recompile editor already uses) — plus idiom macros:
 * `msgbox "text", 0xTYPE`, `giveitem`, `finditem`, `givedecoration`, and
 * five `trainerbattle_*` shapes (`trainerbattle_single`/`_no_intro`/
 * `_double`/`_rematch`/`_rematch_double`) write and allocate the commands
 * (and, for `msgbox`/`trainerbattle_*`, the dialogue text itself) they
 * stand for, rather than needing their raw `loadword`/`callstd`/
 * `setorcopyvar` expansion typed by hand, or (for `trainerbattle`) an
 * already-known-good pointer for every trailing operand — the raw
 * mnemonic itself is authorable too, for the rarer battle-type values
 * these five idioms don't cover, but only with pointers already vouched
 * for some other way. A line reading `name:` on its own starts a new
 * labeled block; `goto`/`call`/`goto_if`/`call_if` reference one by that
 * name instead of a hand-typed address — real loops and multi-screen
 * scripts, not just one straight line. XSE's own spelling of the same
 * thing, `#org @name` in place of `name:` and `@name` in place of a bare
 * name, is accepted too — a script copied from a real XSE source doesn't
 * need its labels translated first. A `'` starts a line or trailing
 * comment, same as XSE — ignored everywhere except inside quoted dialogue
 * text, where an apostrophe is just text. A flag or variable operand also
 * accepts this project's own name for it (`FLAG_BADGE01_GRANITE` instead of
 * its number) once the name table has loaded (`useScriptNameResolver`);
 * `msgbox`'s type accepts a name too (`MSGBOX_YESNO`), always, since that
 * table is static and needs no fetch. Everything else (a hand-typed numeric
 * pointer) is still refused — the same boundary `buildCommand` draws
 * everywhere else. Preview allocates real free space and writes every
 * block; Apply commits it and hands back a real GBA pointer addressing the
 * first one.
 * Wiring an event up to that pointer is deliberately not this panel's
 * job — paste it into any event's Script field, which already accepts
 * any address that decodes as a script.
 */
export function ScriptCreator({
  sessionId,
  initialText,
  rewriteOf = null
}: {
  readonly sessionId: string | null
  /** Pre-loaded source — a script handed over for editing by a viewer. */
  readonly initialText?: string
  /**
   * The stored pointer the pre-loaded script lives at. Apply then writes
   * the edit to free space and repoints every stored reference to it. The
   * shell remounts this component per handoff (the key carries the draft's
   * seq), so these two props only ever seed state.
   */
  readonly rewriteOf?: number | null
}): React.JSX.Element {
  const [text, setText] = React.useState(initialText ?? '')
  const [rewriteTarget, setRewriteTarget] = React.useState<number | null>(rewriteOf)
  const [staged, setStaged] = React.useState<{
    readonly id: string
    readonly changedByteCount: number
    readonly pointer: number
    readonly repointedCount: number
  } | null>(null)
  const [created, setCreated] = React.useState<{
    readonly pointer: number
    readonly repointedCount: number
    readonly rewroteFrom: number | null
  } | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [addressCopied, setAddressCopied] = React.useState(false)
  const [decodeInput, setDecodeInput] = React.useState('')
  const [decodeError, setDecodeError] = React.useState<string | null>(null)
  const [viewingPointer, setViewingPointer] = React.useState<number | null>(null)
  const [ledger, setLedger] = React.useState<readonly ProjectScriptEntry[]>([])
  const [ledgerVersion, setLedgerVersion] = React.useState(0)
  const [renaming, setRenaming] = React.useState<{
    readonly pointer: number
    readonly draft: string
  } | null>(null)
  const [guideOpen, setGuideOpen] = React.useState(false)

  React.useEffect(() => {
    if (!addressCopied) return
    const timer = setTimeout(() => setAddressCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [addressCopied])

  React.useEffect(() => {
    if (sessionId === null) return
    let live = true
    requireStudioApi()
      .readProjectScripts(sessionId)
      .then((entries) => {
        if (live) setLedger(entries)
      })
      .catch(() => {
        // The ledger is a convenience — a failed read renders as empty, and
        // creating still records new entries which the next read will show.
      })
    return () => {
      live = false
    }
  }, [sessionId, ledgerVersion])

  /** Records or renames one ledger entry, then re-reads the list. */
  const nameScript = async (pointer: number, name: string | null): Promise<void> => {
    if (sessionId === null) return
    try {
      await requireStudioApi().setProjectName({ sessionId, kind: 'script', id: pointer, name })
    } finally {
      setLedgerVersion((version) => version + 1)
    }
  }

  const nameResolver = useScriptNameResolver(sessionId)
  const nameSprites = useScriptNameSprites(sessionId)
  const { blocks, firstBadLine, dynamicOffset } = parseScriptBlocks(text, nameResolver)

  // A server-side refusal names the physical line too ("Line 5: …") — mark
  // it in the gutter the same way a client-side parse failure is marked.
  const serverBadLine = error === null ? null : (/Line (\d+):/u.exec(error)?.[1] ?? null)
  const badLine = firstBadLine ?? (serverBadLine === null ? null : Number(serverBadLine))

  const updateText = (next: string): void => {
    setText(next)
    setStaged(null)
  }

  const loadExample = (index: number): void => {
    setText(formatScriptBlocks(EXAMPLE_SCRIPTS[index].blocks))
    setStaged(null)
    setError(null)
  }

  const preview = async (): Promise<void> => {
    if (blocks === null || blocks.length === 0 || sessionId === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewScriptCreate({
        sessionId,
        blocks,
        dynamicOffset,
        rewriteOf: rewriteTarget
      })
      setStaged({
        id: result.id,
        changedByteCount: result.changedByteCount,
        pointer: result.pointer,
        repointedCount: result.repointedCount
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
      setCreated({
        pointer: staged.pointer,
        repointedCount: staged.repointedCount,
        rewroteFrom: rewriteTarget
      })
      // Every applied script lands in the ledger, so its address is findable
      // after this panel is gone. A rewrite carries the old entry's name to
      // the new address and drops the stale pointer.
      const carried =
        rewriteTarget !== null
          ? (ledger.find((entry) => entry.pointer === rewriteTarget)?.name ?? null)
          : null
      if (rewriteTarget !== null) void nameScript(rewriteTarget, null)
      void nameScript(
        staged.pointer,
        carried ?? `script_0x${staged.pointer.toString(16).toUpperCase()}`
      )
      setStaged(null)
      setRewriteTarget(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const startAnother = (): void => {
    setCreated(null)
    setStaged(null)
    setText('')
    setError(null)
    setRewriteTarget(null)
  }

  /** A viewer below handed a decompiled script over for editing, locally. */
  const editDecompiled = (draft: { readonly text: string; readonly rewriteOf: number }): void => {
    setText(draft.text)
    setRewriteTarget(draft.rewriteOf)
    setCreated(null)
    setStaged(null)
    setViewingPointer(null)
    setError(null)
  }

  const copyAddress = async (): Promise<void> => {
    if (created === null) return
    try {
      await navigator.clipboard.writeText(`0x${created.pointer.toString(16).toUpperCase()}`)
      setAddressCopied(true)
    } catch {
      setAddressCopied(false)
    }
  }

  const decodeAddress = (): void => {
    const parsed = parseOperandValue(decodeInput)
    if (parsed === null) {
      setDecodeError('Enter a hex (0x...) or decimal address.')
      return
    }
    setDecodeError(null)
    setViewingPointer(parsed)
  }

  return (
    <div className="event-workbench script-creator">
      <header className="event-workbench-hero">
        <div>
          <span className="overview-kicker">Author from nothing</span>
          <h1>Script Creator</h1>
        </div>
      </header>

      {viewingPointer !== null && sessionId !== null ? (
        <ScriptViewer
          onClose={() => setViewingPointer(null)}
          onEditInCreator={editDecompiled}
          pointer={viewingPointer}
          presentation="overlay"
          sessionId={sessionId}
          title={`0x${viewingPointer.toString(16).toUpperCase()}`}
        />
      ) : null}

      {guideOpen ? <SyntaxGuide onClose={() => setGuideOpen(false)} /> : null}

      {sessionId === null ? (
        <section className="workbench-welcome">
          <strong>Open a ROM to create a script.</strong>
        </section>
      ) : (
        <>
          {rewriteTarget !== null ? (
            <p className="crud-command-note script-creator-rewrite-banner">
              Rewriting 0x{rewriteTarget.toString(16).toUpperCase()} — Apply writes the edited
              script to free space and repoints every stored reference to it.{' '}
              <button
                className="script-viewer-button"
                onClick={() => {
                  setRewriteTarget(null)
                  setStaged(null)
                }}
                type="button"
              >
                Create as new instead
              </button>
            </p>
          ) : null}

          <div className="script-creator-toolbar">
            <button
              className="script-viewer-button"
              disabled={busy || blocks === null || blocks.length === 0}
              onClick={() => void preview()}
              title="Compile against real free space and stage the write — nothing changes until Apply"
              type="button"
            >
              Preview
            </button>
            <button
              className="script-viewer-button script-viewer-button--go"
              disabled={busy || staged === null}
              onClick={() => void apply()}
              title="Commit the previewed write"
              type="button"
            >
              Apply
            </button>
            <button
              className="script-viewer-button"
              disabled={busy || (text.length === 0 && created === null)}
              onClick={startAnother}
              title="Clear the editor for a fresh script"
              type="button"
            >
              New
            </button>
            <span className="script-creator-toolbar__status">
              {staged !== null
                ? `Ready · ${staged.changedByteCount} bytes at 0x${staged.pointer.toString(16).toUpperCase()}.${
                    rewriteTarget !== null
                      ? staged.repointedCount > 0
                        ? ` ${staged.repointedCount} stored reference${staged.repointedCount === 1 ? '' : 's'} will be repointed.`
                        : ' No stored references found to repoint.'
                      : ''
                  }`
                : dynamicOffset !== null && firstBadLine === null
                  ? `Free-space search starts at 0x${dynamicOffset.toString(16).toUpperCase()}.`
                  : ''}
            </span>
            <span className="script-creator-toolbar__spacer" />
            <input
              className="script-text-input script-creator-toolbar__address"
              onChange={(event) => {
                setDecodeInput(event.target.value)
                setDecodeError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') decodeAddress()
              }}
              placeholder="0x8EF02EC"
              title="Any script address — decode it to read or edit"
              type="text"
              value={decodeInput}
            />
            <button
              className="script-viewer-button"
              onClick={decodeAddress}
              title="Decompile the script at this address"
              type="button"
            >
              Decode
            </button>
            <button
              className="script-viewer-button"
              onClick={() => setGuideOpen(true)}
              title="The whole syntax on one page"
              type="button"
            >
              Syntax
            </button>
          </div>

          {decodeError !== null ? (
            <p className="crud-command-note script-text-error script-creator-rewrite-banner">
              {decodeError}
            </p>
          ) : null}

          {created !== null ? (
            <div className="script-creator-successbar">
              <strong>{created.rewroteFrom !== null ? 'Rewritten' : 'Written'}</strong>
              <span>
                0x{created.pointer.toString(16).toUpperCase()}
                {created.rewroteFrom !== null
                  ? created.repointedCount > 0
                    ? ` — ${created.repointedCount} stored reference${created.repointedCount === 1 ? '' : 's'} to 0x${created.rewroteFrom.toString(16).toUpperCase()} now point${created.repointedCount === 1 ? 's' : ''} here.`
                    : ` — nothing stored referenced 0x${created.rewroteFrom.toString(16).toUpperCase()}; update any event still pointing there by hand.`
                  : " — paste this into any event's Script field to use it."}
              </span>
              <button
                className="script-viewer-button"
                onClick={() => void copyAddress()}
                type="button"
              >
                {addressCopied ? 'Copied!' : 'Copy address'}
              </button>
              <button
                className="script-viewer-button"
                onClick={() => setViewingPointer(created.pointer)}
                type="button"
              >
                View
              </button>
            </div>
          ) : null}

          <div className="script-creator-workspace">
            <div className="script-text-editor script-creator-editor">
              <CommandTextEditor
                badLine={badLine}
                busy={busy}
                nameCandidates={nameResolver?.candidates}
                nameSprites={nameSprites}
                onChange={updateText}
                value={text}
              />
              {firstBadLine !== null ? (
                <p className="crud-command-note script-text-error">
                  Line {firstBadLine}: enter a mnemonic and its operand values (e.g. {'"'}setflag
                  0x900{'"'}) or a block label on its own (e.g. {'"'}loop:{'"'}).
                </p>
              ) : null}
              {error !== null ? (
                <p className="crud-command-note script-text-error">{error}</p>
              ) : null}
            </div>

            <aside className="script-creator-rail">
              <section className="workbench-welcome script-creator-rail__section">
                <strong>Your scripts</strong>
                {ledger.length === 0 ? (
                  <p className="crud-command-note">
                    Every script you Apply lands here, named — saved beside the ROM.
                  </p>
                ) : (
                  ledger.map((entry) => (
                    <div className="script-creator-rail__entry" key={entry.pointer}>
                      {renaming?.pointer === entry.pointer ? (
                        <div className="script-text-actions">
                          <input
                            className="script-text-input"
                            onChange={(event) =>
                              setRenaming({ pointer: entry.pointer, draft: event.target.value })
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && renaming.draft.trim().length > 0) {
                                void nameScript(entry.pointer, renaming.draft.trim())
                                setRenaming(null)
                              }
                              if (event.key === 'Escape') setRenaming(null)
                            }}
                            value={renaming.draft}
                          />
                          <button
                            className="script-viewer-button"
                            disabled={renaming.draft.trim().length === 0}
                            onClick={() => {
                              void nameScript(entry.pointer, renaming.draft.trim())
                              setRenaming(null)
                            }}
                            type="button"
                          >
                            Save
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="script-creator-rail__entry-name">
                            <span>{entry.name}</span>
                            <span className="overview-datum">
                              0x{entry.pointer.toString(16).toUpperCase()}
                            </span>
                          </div>
                          <div className="script-text-actions">
                            <button
                              className="script-viewer-button"
                              onClick={() => setViewingPointer(entry.pointer)}
                              title="Decompile and read — Edit lives inside the view"
                              type="button"
                            >
                              View
                            </button>
                            <button
                              className="script-viewer-button"
                              onClick={() =>
                                setRenaming({ pointer: entry.pointer, draft: entry.name })
                              }
                              type="button"
                            >
                              Rename
                            </button>
                            <button
                              className="script-viewer-button"
                              onClick={() => void nameScript(entry.pointer, null)}
                              title="Remove from this list — the script's bytes stay in the ROM"
                              type="button"
                            >
                              Forget
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  ))
                )}
              </section>

              <section className="workbench-welcome script-creator-rail__section">
                <strong>Start from an example</strong>
                <div className="script-text-actions">
                  {EXAMPLE_SCRIPTS.map((example, index) => (
                    <button
                      className="script-viewer-button"
                      disabled={busy}
                      key={example.title}
                      onClick={() => loadExample(index)}
                      title={example.description}
                      type="button"
                    >
                      {example.title}
                    </button>
                  ))}
                </div>
              </section>
            </aside>
          </div>
        </>
      )}
    </div>
  )
}

/**
 * The whole authoring syntax on one page — the reference the old header
 * paragraph tried to be, structured for looking things up instead of
 * reading through. Everything here is enforced by tests elsewhere; this
 * page only states it.
 */
function SyntaxGuide({ onClose }: { readonly onClose: () => void }): React.JSX.Element {
  React.useEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [onClose])

  const row = (example: string, note: string): React.JSX.Element => (
    <div className="syntax-guide__row" key={example}>
      <code>{example}</code>
      <span>{note}</span>
    </div>
  )

  return (
    <div
      className="script-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      role="presentation"
    >
      <div className="script-viewer script-viewer--full syntax-guide">
        <div className="script-viewer-head">
          <strong className="script-viewer-title">Script syntax</strong>
          <span className="script-viewer-actions">
            <span className="overview-datum">Esc</span>
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </span>
        </div>
        <div className="syntax-guide__body">
          <section>
            <strong>Lines</strong>
            {row('setflag 0x900', 'one command per line — operands in hex (0x…) or decimal')}
            {row('lock', 'commands with no operands stand alone')}
            {row(
              "release ' done here",
              'a straight quote starts a comment, to the end of the line'
            )}
          </section>
          <section>
            <strong>Names — always optional, numbers always work</strong>
            {row(
              'giveitem ITEM_ORAN_BERRY, 1',
              'items, species, moves, trainers, flags, variables, and specials all accept names'
            )}
            {row(
              'giveitem 0x85, 1',
              'the same line numerically — indices never stop working, and numeric always wins'
            )}
            {row('special HealPlayerParty', 'a special by its function name')}
            {row(
              'setflag FLAG_BADGE01_GET',
              'names come from this ROM and your own renames; the dropdown offers them with pictures as you type'
            )}
          </section>
          <section>
            <strong>Dialogue</strong>
            {row(
              'msgbox "Hello!", MSGBOX_NPC',
              'writes the text and the message-box call together; the type takes a name or a number'
            )}
            {row(
              '"First page.{FA}Second."',
              '{FA} line break · {FB} paragraph · {FE} scroll · [.] ellipsis — a toolbar appears while typing inside quotes'
            )}
            {row(
              '"Can\'t stop now."',
              'straight apostrophes become the font\u2019s curly one automatically'
            )}
            {row(
              'message "…" · loadhelp "…"',
              'the six raw single-text commands take a quoted string the same way'
            )}
          </section>
          <section>
            <strong>Movement, shops, battles</strong>
            {row(
              'applymovement 0xFF, [right up face_down]',
              '0xFF is the player; actions by name, terminator added for you'
            )}
            {row(
              'pokemart [ITEM_POTION ITEM_ORAN_BERRY]',
              'a bracketed, space-separated stock list — names or numbers'
            )}
            {row(
              'trainerbattle_single TRAINER_NAME, "Go!", "Argh."',
              'also _no_intro, _double, _rematch, _rematch_double — dialogue is written for you'
            )}
          </section>
          <section>
            <strong>Blocks and flow</strong>
            {row(
              'start: … done:',
              'a name and colon on its own line starts a block; the first block is the script\u2019s address'
            )}
            {row(
              'goto done · goto_if_set FLAG_X, done',
              'branches reference blocks by name — goto/call/goto_if/call_if and the goto_if_*/call_if_* sugar'
            )}
            {row(
              '#org @start · @start',
              'XSE\u2019s own spelling of the same thing — paste XSE scripts unchanged'
            )}
            {row(
              '#dynamic 0xF00000',
              'first line only: start the free-space search at this ROM offset'
            )}
          </section>
          <section>
            <strong>The cycle</strong>
            {row(
              'Preview → Apply',
              'Preview compiles into real free space and verifies every byte; Apply commits and hands back the address'
            )}
            {row(
              'Decode 0x…',
              'any script decompiles into readable, re-compilable source — Edit in Script Creator rewrites it and repoints every stored reference'
            )}
            {row(
              'Your scripts',
              'every Apply is recorded by name beside the ROM, so no address is ever lost'
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
