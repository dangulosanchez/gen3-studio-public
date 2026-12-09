import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeSetPreview, ProjectTextSearchResult, ProjectTextString } from '@gen3/contracts'
import { ProjectDialogueEditor } from '../dialogue-creator/ProjectDialogueEditor'
import { useProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import { requireStudioApi } from '../studio-api'

/**
 * Every string a pokeemerald-expansion project declares, searchable and
 * editable.
 *
 * Search rather than a list, and that is the shape of the thing: this project
 * declares 29,501 strings across 5,018 files, so "show me all of them" is not a
 * question anybody is asking. The index is built once on the main side and held
 * on the session, so only the first search pays for it.
 *
 * **The box holds the source, not the rendering.** `charmap.txt` defines three
 * escapes that all look like a line break — `\n` starts a new line, `\l`
 * scrolls the box up one, `\p` clears it and starts a new one — and choosing
 * between them is the author's job, so they are typed rather than inferred. The
 * pane beside the box shows how the text lays out; it is one-way and nothing
 * reads it back.
 *
 * Two kinds of string are shown and refused rather than hidden:
 *
 * - **Generated.** `src/data/trainers.h` and four others open with a "DO NOT
 *   MODIFY" banner; their 1,727 strings are real text a person may well be
 *   searching for, and hiding 1,478 trainer names from a project-wide search
 *   would be the worse trade. The refusal names the file to edit instead.
 * - **Conditional.** Eleven strings are split across `#if IS_FRLG` or
 *   `.if OW_BERRY_SIX_STAGES`, so the source holds two texts and only the build
 *   knows which. They read as visibly wrong text rather than a confident wrong
 *   answer, and they are not writable.
 */

const FORM_NOTES: Record<ProjectTextString['form'], string> = {
  _: 'C, terminator added by the build',
  __: 'C, terminator must be written',
  COMPOUND_STRING: 'C, content-addressed and deduplicated',
  '.string': 'assembly, terminator must be written',
  '.braille': 'assembly, braille charmap'
}

export function ProjectTextPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<ProjectTextSearchResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [caseSensitive, setCaseSensitive] = useState(false)

  // The first search builds the index, which opens five thousand files. Typing
  // straight through to it would queue one of those per keystroke, so the
  // request is held until the typing stops.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const run = useCallback(
    (text: string): void => {
      if (!sessionId) return
      setBusy(true)
      void requireStudioApi()
        .searchProjectText({
          sessionId,
          query: text,
          caseSensitive,
          includeGenerated: true,
          limit: 200
        })
        .then((found) => {
          setResult(found)
          setError(null)
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : 'Searching the project text failed.')
        })
        .finally(() => setBusy(false))
    },
    [caseSensitive, sessionId]
  )

  useEffect(() => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = setTimeout(() => run(query), 250)
    return () => {
      if (timer.current !== null) clearTimeout(timer.current)
    }
  }, [query, run, version])

  const selected = useMemo(
    () => result?.strings.find((entry) => entry.id === selectedId) ?? result?.strings[0] ?? null,
    [result, selectedId]
  )

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to search the text it declares.</p>
      </div>
    )
  }

  if (result !== null && result.status === 'unavailable') {
    return (
      <div className="entity-empty-state">
        <p>{result.reason}</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Text</h2>
        <p className="crud-command-note">
          {result === null
            ? 'Indexing the project’s sources…'
            : `${result.indexed.toLocaleString()} strings over ${result.filesScanned.toLocaleString()} files. An edit rewrites only the lines it has to, so a change to the last line of a ten-line text box is one line in the diff.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <section className="card card--wide">
        <input
          aria-label="Search project text"
          className="learn__search"
          onChange={(changeEvent) => setQuery(changeEvent.target.value)}
          placeholder="POKéMON, sText_Hello, {PLAYER} rescued"
          type="search"
          value={query}
        />
        <label className="checkbox-label">
          <input
            checked={caseSensitive}
            onChange={(changeEvent) => setCaseSensitive(changeEvent.target.checked)}
            type="checkbox"
          />
          Match case
        </label>
        <p className="crud-command-note">
          Both the raw source and a flattened copy are searched, so <code>great\nabout</code> and{' '}
          <code>great about</code> find the same string — the line break you saw in the game is a{' '}
          <code>\n</code> sitting between the words. Symbols are searched too.{' '}
          {result === null
            ? ''
            : query === ''
              ? 'Type to search.'
              : result.truncated
                ? `Showing ${result.strings.length} of ${result.total.toLocaleString()} matches — narrow the search to see the rest.`
                : `${result.total.toLocaleString()} ${result.total === 1 ? 'match' : 'matches'}.`}
        </p>

        <div className="learn__layout">
          <ol className="learn__species" hidden={query === ''}>
            {(result?.strings ?? []).map((entry) => (
              <li key={entry.id}>
                <button
                  className={
                    entry.id === selected?.id ? 'shops__entry shops__entry--active' : 'shops__entry'
                  }
                  onClick={() => setSelectedId(entry.id)}
                  type="button"
                >
                  <span
                    className="shops__entry-name"
                    title={entry.symbol ?? entry.declaration ?? entry.form}
                  >
                    {entry.symbol ?? entry.declaration ?? entry.form}
                  </span>
                  <span className="shops__entry-meta">
                    <span className="shops__kind">{entry.form}</span>
                    {entry.preview.split('\n')[0].slice(0, 60)}
                  </span>
                  <span className="shops__entry-meta">
                    {entry.file}:{entry.line}
                  </span>
                </button>
              </li>
            ))}
            {result !== null && query !== '' && result.strings.length === 0 && !busy && (
              <li className="crud-command-note">Nothing here matches that.</li>
            )}
          </ol>

          <div className="learn__detail">
            {selected === null ? (
              <div className="entity-empty-state">
                <strong>Search for something.</strong>
                <p>
                  Half of these strings have no symbol — they are written straight into a struct
                  field or content-addressed by the build — so searching the text itself is how most
                  of them are found at all.
                </p>
              </div>
            ) : (
              <StringDetail
                key={`${selected.id}:${version}`}
                sessionId={sessionId}
                string={selected}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  )
}

/** One string: what it says, how it lays out, and rewriting it. */
function StringDetail({
  sessionId,
  string
}: {
  readonly sessionId: string
  readonly string: ProjectTextString
}): React.JSX.Element {
  const [draft, setDraft] = useState(string.text)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const metrics = useProjectTextMetrics(sessionId)

  const blocked =
    string.generatedFrom !== null
      ? `${string.file} is generated from ${string.generatedFrom}. An edit written here is gone on the next make — edit ${string.generatedFrom} instead.`
      : string.conditional
        ? 'This string is split across a build conditional, so the source holds more than one text here and only the build knows which. The text shown is both of them run together; edit the file by hand.'
        : null

  const stage = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectTextEdit({ sessionId, id: string.id, text: draft })
      )
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header className="card-heading-row">
        <h2>{string.symbol ?? 'Unnamed'}</h2>
        <code>
          {string.file}:{string.line}
        </code>
      </header>

      <p className="crud-command-note">
        {FORM_NOTES[string.form]}
        {string.partCount > 1
          ? ` · written as ${string.partCount} literals across lines ${string.line}–${string.endLine}`
          : ''}
        {string.symbol === null && string.declaration !== null
          ? ` · declared at ${string.declaration}`
          : ''}
      </p>

      {blocked !== null && <div className="error-card error-card--compact">{blocked}</div>}
      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <label className="field-label">
        The source <em>escapes exactly as the file writes them</em>
      </label>
      {/* Braille has its own charmap and keeps a plain box and layout.
          Everything else gets the dialogue editor: a line of the box per line,
          measured with this project's font config, Enter choosing the break. */}
      {string.form === '.braille' ? (
        <>
          <textarea
            aria-label="String source text"
            className="project-text__source"
            disabled={blocked !== null}
            onChange={(changeEvent) => setDraft(changeEvent.target.value)}
            rows={6}
            spellCheck={false}
            value={draft}
          />
          <label className="field-label">How it lays out</label>
          <pre className="project-text__preview">{decode(draft)}</pre>
        </>
      ) : (
        <>
          <ProjectDialogueEditor
            disabled={blocked !== null}
            label="String source text"
            metrics={metrics}
            sessionId={sessionId}
            minRows={4}
            onChange={setDraft}
            value={draft}
          />
          <p className="crud-command-note">
            Measured against the dialogue box. Menus, item descriptions and the Pokédex draw in
            other windows, so a width warning on one of those is not a problem.
            {string.terminatorIsWritten
              ? ' This form needs its own $ terminator; the build does not add one.'
              : ' The build appends this form’s $ terminator for you.'}
          </p>
        </>
      )}

      <div className="shops__actions">
        <button
          className="button"
          disabled={busy || blocked !== null || draft === string.text}
          onClick={() => void stage()}
          type="button"
        >
          Preview this rewrite
        </button>
        <button
          className="button button--quiet"
          disabled={busy || draft === string.text}
          onClick={() => setDraft(string.text)}
          type="button"
        >
          Reset
        </button>
      </div>

      {preview !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{preview.title}</h2>
            <code>{preview.changedByteCount.toLocaleString()} bytes</code>
          </header>
          <ol className="learn__egg-moves">
            {(preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>{' '}
                  <span className="learn__count">
                    {entry.byteDelta > 0 ? `+${entry.byteDelta}` : entry.byteDelta} bytes
                  </span>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          {!preview.canApply && preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{preview.blockedReason}</div>
          )}
          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * The draft laid out as a text box shows it. **One-way, and only for display.**
 *
 * Done here rather than asked of the main process, because it has to follow
 * every keystroke and a round trip per character would be absurd for something
 * nothing reads back. It mirrors `previewText` in the expansion package.
 */
function decode(text: string): string {
  return text
    .replace(/\$$/, '')
    .replace(/\\p/g, '\n\n')
    .replace(/\\[nl]/g, '\n')
}
