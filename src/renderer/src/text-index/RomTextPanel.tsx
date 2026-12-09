import type { RomTextEditPreview, RomTextSummary } from '@gen3/contracts'
import React, { useCallback, useEffect, useState } from 'react'
import { DialogueTextEditor } from '../dialogue-creator/DialogueTextEditor'
import { requireStudioApi } from '../studio-api'

/**
 * Every string in the ROM something points at.
 *
 * The tool could already edit any line a script reaches and any description a
 * catalogued table row names. This is the rest of the words in the game — the
 * main menu, the options screen, "It's super effective!", every menu label and
 * trainer class — none of which hangs off a script or a table, and none of
 * which any editor could previously see.
 *
 * The index is seeded from pointers rather than from a byte scan, which is what
 * makes it usable: an offset is a candidate only because some word in the ROM
 * addresses it. That also hands an edit its owner, so a string that grows can
 * be moved and repointed instead of refused.
 *
 * Search folds case and the ROM's accents, because nobody types POKéMON.
 */
export function RomTextPanel({
  sessionId,
  version,
  initialQuery
}: {
  readonly sessionId: string | null
  readonly version: number
  /**
   * What the palette was searching for when it sent the user here.
   *
   * Only an initial value: the panel is remounted with a new key when it
   * changes, so this never fights with what is typed afterwards.
   */
  readonly initialQuery?: string
}): React.JSX.Element {
  const [query, setQuery] = useState(initialQuery ?? '')
  const [includeInterior, setIncludeInterior] = useState(false)
  const [matches, setMatches] = useState<readonly RomTextSummary[]>([])
  const [stats, setStats] = useState<{ indexed: number; elapsedMs: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  // Carries the document it was opened against, so an applied change drops the
  // selection during render instead of in an effect.
  const [selectedState, setSelected] = useState<{
    readonly entry: RomTextSummary
    readonly version: number
  } | null>(null)
  const [draft, setDraft] = useState('')
  const [staged, setStaged] = useState<{ preview: RomTextEditPreview; version: number } | null>(
    null
  )
  const [busy, setBusy] = useState(false)

  const preview = staged !== null && staged.version === version ? staged.preview : null
  const selected =
    selectedState !== null && selectedState.version === version ? selectedState.entry : null

  // Debounced so typing does not queue a search per keystroke. The first one
  // pays for building the index; the rest are a substring pass over it.
  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    const timer = setTimeout(() => {
      setSearching(true)
      void requireStudioApi()
        .searchRomText({ sessionId, query, includeInterior, limit: 300 })
        .then((result) => {
          if (canceled) return
          // An empty query returns the first 300 strings in ROM order, which
          // on any real hack is control codes and fragments. Keep the index
          // statistics, show nothing until there is something to look for.
          setMatches(query.trim().length === 0 ? [] : result.matches)
          setStats({ indexed: result.indexed, elapsedMs: result.elapsedMs })
          setError(null)
        })
        .catch((cause: unknown) => {
          if (!canceled) {
            setError(cause instanceof Error ? cause.message : 'Searching failed.')
          }
        })
        .finally(() => {
          if (!canceled) setSearching(false)
        })
    }, 200)

    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [includeInterior, query, sessionId, version])

  const open = useCallback(
    (entry: RomTextSummary): void => {
      setSelected({ entry, version })
      // The reversible form, not the rendered one: three different control
      // bytes render as a newline and the encoder refuses to guess between
      // them, so the display text cannot be handed back to it.
      setDraft(entry.source)
      setStaged(null)
    },
    [version]
  )

  const stage = useCallback(async (): Promise<void> => {
    if (!sessionId || selected === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewRomTextEdit({
        sessionId,
        offset: selected.offset,
        text: draft
      })
      setStaged({ preview: result, version })
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [draft, selected, sessionId, version])

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setStaged(null)
      setSelected(null)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to search its text.</p>
      </div>
    )
  }

  return (
    <div className="rom-text">
      <div className="panel-heading">
        <h2>Text Search</h2>
        <p className="crud-command-note">
          {stats === null
            ? 'Indexing every string the ROM points at…'
            : `${stats.indexed.toLocaleString()} strings indexed. This finds text no script and no table row names — menus, battle messages, the opening.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <div className="rom-text__controls">
        <input
          aria-label="Search the ROM’s text"
          autoFocus
          onChange={(changeEvent) => setQuery(changeEvent.target.value)}
          placeholder="super effective"
          type="search"
          value={query}
        />
        <label>
          <input
            checked={includeInterior}
            onChange={(changeEvent) => setIncludeInterior(changeEvent.target.checked)}
            type="checkbox"
          />
          Include strings that start inside another
        </label>
      </div>

      <div className="rom-text__layout">
        <ol className="rom-text__results">
          {searching && matches.length === 0 ? (
            <li className="crud-command-note">Searching…</li>
          ) : matches.length === 0 ? (
            <li className="crud-command-note">
              {query.trim().length === 0
                ? stats
                  ? `Type to search ${stats.indexed.toLocaleString()} strings.`
                  : 'Type to search.'
                : 'Nothing in this ROM matches.'}
            </li>
          ) : (
            matches.map((entry) => (
              <li key={entry.offset}>
                <button
                  className={
                    selected?.offset === entry.offset
                      ? 'rom-text__result rom-text__result--active'
                      : 'rom-text__result'
                  }
                  onClick={() => open(entry)}
                  type="button"
                >
                  <span className="rom-text__preview">{entry.text}</span>
                  <span className="rom-text__meta">
                    0x{entry.offset.toString(16).toUpperCase()} · {entry.byteLength} B ·{' '}
                    {entry.alignedReferrers} aligned ref
                    {entry.alignedReferrers === 1 ? '' : 's'}
                  </span>
                </button>
              </li>
            ))
          )}
        </ol>

        <section className="rom-text__detail">
          {selected === null ? (
            <div className="entity-empty-state">
              <strong>Pick a result to edit it.</strong>
              <p>
                Every string here is one something in the ROM points at, so each has an owner and
                can be rewritten — and moved, if the new text no longer fits.
              </p>
            </div>
          ) : (
            <>
              <header className="card-heading-row">
                <h2>0x{selected.offset.toString(16).toUpperCase()}</h2>
                <code>{selected.byteLength} bytes</code>
              </header>

              <p className="crud-command-note">
                {selected.referrers === selected.alignedReferrers
                  ? `${selected.referrers} word${selected.referrers === 1 ? '' : 's'} in the ROM point here.`
                  : `${selected.alignedReferrers} aligned word${selected.alignedReferrers === 1 ? '' : 's'} point here, out of ${selected.referrers} byte windows that match. The unaligned ones may be coincidence; the edit re-derives ownership properly.`}
              </p>

              {/* The Dialogue Creator's editor, unchanged: token buttons for
                  the line-break and placeholder codes, an Enter key that picks
                  a sensible break, and each line measured against the real
                  message-box width. All of this is the game's own text, so it
                  wants the tool the game's own dialogue already has. */}
              <DialogueTextEditor busy={busy} onChange={setDraft} value={draft} />

              <div className="rom-text__actions">
                <button
                  disabled={busy || draft === selected.source}
                  onClick={() => void stage()}
                  type="button"
                >
                  Prepare change
                </button>
                <button onClick={() => setDraft(selected.source)} type="button">
                  Revert
                </button>
              </div>

              {preview !== null && (
                <div className="card card--transaction">
                  {preview.refusal !== null ? (
                    <div className="error-card error-card--compact">{preview.refusal}</div>
                  ) : (
                    <>
                      <p>
                        {preview.strategy === 'relocated'
                          ? 'The new text did not fit, so it was written somewhere free and every word that named the old address was repointed.'
                          : 'Written over the old bytes; nothing moved.'}{' '}
                        {preview.changedByteCount} bytes.
                      </p>
                      <button
                        disabled={busy || !preview.canApply}
                        onClick={() => void apply()}
                        type="button"
                      >
                        Apply
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
