import { useRef, useState } from 'react'
import { readMidi } from '@gen3/rom-audio'
import {
  applySectionImport,
  planSectionEntries,
  planSectionImport,
  sectionBars,
  sectionsFromMarkers,
  type SectionImportPlan,
  type SongSection
} from './sections'
import type { SectionHistory, SectionSnapshot } from './section-history'
interface Props {
  readonly history: SectionHistory & SectionSnapshot
  readonly name: string
  readonly startTick: number
  readonly endTick: number
  readonly songEnd: number
  readonly ticksPerBar: number
  readonly busy: boolean
  readonly select: (start: number, end: number, name: string) => void
}
export function SectionMarkers({
  history,
  name,
  startTick,
  endTick,
  songEnd,
  ticksPerBar,
  busy,
  select
}: Props): React.JSX.Element {
  const { sections, save, undo, redo, canUndo, canRedo, notice } = history
  const [editing, setEditing] = useState<SongSection | null>(null)
  const [importing, setImporting] = useState<{ file: string; plan: SectionImportPlan } | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const importCounts = importing
    ? {
        new: importing.plan.rows.filter((row) => row.status === 'new').length,
        duplicate: importing.plan.rows.filter((row) => row.status === 'duplicate').length,
        conflict: importing.plan.rows.filter((row) => row.status === 'conflict').length
      }
    : null
  // One save is one entry in the marker history, so a whole import undoes in one step.
  const applyImport = (replace: boolean): void => {
    if (!importing) return
    const next = applySectionImport(sections, importing.plan, replace)
    if (next && save(next)) setImporting(null)
  }
  const valid =
    Number.isSafeInteger(startTick) &&
    Number.isSafeInteger(endTick) &&
    startTick >= 0 &&
    endTick > startTick &&
    endTick <= songEnd &&
    name.trim().length > 0
  return (
    <section className="timeline-sections" aria-label="Named song sections">
      <div className="timeline-expression-controls">
        <strong>Sections</strong>
        <button
          type="button"
          disabled={busy || !valid || sections.length >= 128}
          onClick={() =>
            save(
              [
                ...sections,
                { id: crypto.randomUUID(), name: name.trim().slice(0, 60), startTick, endTick }
              ].sort((a, b) => a.startTick - b.startTick)
            )
          }
        >
          Save section
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => picker.current?.click()}
          title="A sections JSON ({ id, name, startTick, endTick } in 24-tick beats), or a MIDI file whose marker events name its sections"
        >
          Import sections (JSON or MIDI)…
        </button>
        <button
          type="button"
          disabled={sections.length === 0}
          onClick={() => {
            // The same SongSection[] the import reads, so a score's markers can be
            // kept beside the music and brought back into any score.
            const link = document.createElement('a')
            link.href = URL.createObjectURL(
              new Blob([`${JSON.stringify(sections, null, 2)}\n`], { type: 'application/json' })
            )
            link.download = 'sections.json'
            link.click()
            URL.revokeObjectURL(link.href)
          }}
        >
          Export sections JSON
        </button>
        <input
          ref={picker}
          type="file"
          accept=".json,application/json,.mid,.midi,audio/midi"
          hidden
          aria-label="Sections file"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            const midi = /\.midi?$/i.test(file.name)
            const plan = midi
              ? file.arrayBuffer().then((buffer): SectionImportPlan => {
                  const markers = readMidi(new Uint8Array(buffer)).markers
                  return markers.length === 0
                    ? {
                        errors: ['This MIDI has no marker events to turn into sections.'],
                        rows: []
                      }
                    : planSectionEntries(
                        sectionsFromMarkers(markers, songEnd),
                        sections,
                        songEnd,
                        ticksPerBar
                      )
                })
              : file.text().then((text) => planSectionImport(text, sections, songEnd, ticksPerBar))
            void plan
              .catch((error: unknown): SectionImportPlan => ({
                errors: [
                  `Could not read ${file.name}: ${error instanceof Error ? error.message : String(error)}`
                ],
                rows: []
              }))
              .then((result) => setImporting({ file: file.name, plan: result }))
          }}
        />
        <button type="button" disabled={busy || !canUndo} onClick={undo}>
          Undo section change
        </button>
        <button type="button" disabled={busy || !canRedo} onClick={redo}>
          Redo section change
        </button>
        {sections.map((section) => (
          <span key={section.id}>
            <button
              type="button"
              disabled={busy || section.endTick > songEnd}
              onClick={() => select(section.startTick, section.endTick, section.name)}
              title={
                section.endTick > songEnd
                  ? 'Extend the score to reach this saved section'
                  : 'Seek to and select this section'
              }
            >
              {section.name} · bars {1 + section.startTick / ticksPerBar}–
              {section.endTick / ticksPerBar}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={`Edit section ${section.name}`}
              onClick={() => setEditing({ ...section })}
            >
              Edit
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={`Remove section ${section.name}`}
              onClick={() => save(sections.filter((s) => s.id !== section.id))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      {importing && importCounts && (
        <fieldset disabled={busy} className="timeline-expression-controls section-import">
          <legend>Import sections from {importing.file}</legend>
          {importing.plan.errors.length > 0 ? (
            <ul aria-label="Problems with this file">
              {importing.plan.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : (
            <>
              <p>
                {importCounts.new} new · {importCounts.duplicate} already marked ·{' '}
                {importCounts.conflict} conflicting. Existing markers are kept unless you choose to
                replace the conflicting ones.
              </p>
              <ol aria-label="Sections to import">
                {importing.plan.rows.map((row) => (
                  <li key={row.section.id} data-status={row.status}>
                    {row.section.name} · {sectionBars(row.section, ticksPerBar)}
                    {row.status !== 'new' ? ` · ${row.status}: ${row.detail}` : ''}
                  </li>
                ))}
              </ol>
            </>
          )}
          <button
            type="button"
            disabled={importing.plan.errors.length > 0 || importCounts.new === 0}
            onClick={() => applyImport(false)}
          >
            Add {importCounts.new} section{importCounts.new === 1 ? '' : 's'}
          </button>
          {importCounts.conflict > 0 && (
            <button type="button" onClick={() => applyImport(true)}>
              Replace the conflicting markers ({importCounts.conflict})
            </button>
          )}
          <button type="button" onClick={() => setImporting(null)}>
            Cancel import
          </button>
          {applySectionImport(sections, importing.plan, true) === null && (
            <p role="alert">This would pass the 128-marker limit; remove some markers first.</p>
          )}
        </fieldset>
      )}
      {editing && (
        <fieldset disabled={busy} className="timeline-expression-controls">
          <legend>Edit section marker</legend>
          <label>
            Name{' '}
            <input
              aria-label="Section name"
              maxLength={60}
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </label>
          <label>
            From bar{' '}
            <input
              aria-label="Section start bar"
              type="number"
              min={1}
              max={Math.ceil(songEnd / ticksPerBar)}
              value={1 + editing.startTick / ticksPerBar}
              onChange={(e) =>
                setEditing({ ...editing, startTick: (Number(e.target.value) - 1) * ticksPerBar })
              }
            />
          </label>
          <label>
            Through bar{' '}
            <input
              aria-label="Section end bar"
              type="number"
              min={1}
              max={Math.ceil(songEnd / ticksPerBar)}
              value={Math.ceil(editing.endTick / ticksPerBar)}
              onChange={(e) =>
                setEditing({
                  ...editing,
                  endTick: Math.min(songEnd, Number(e.target.value) * ticksPerBar)
                })
              }
            />
          </label>
          <button
            type="button"
            disabled={
              !editing.name.trim() ||
              !Number.isSafeInteger(editing.startTick) ||
              !Number.isSafeInteger(editing.endTick) ||
              editing.startTick < 0 ||
              editing.endTick <= editing.startTick ||
              editing.endTick > songEnd
            }
            onClick={() => {
              const saved = save(
                sections
                  .map((s) => (s.id === editing.id ? { ...editing, name: editing.name.trim() } : s))
                  .sort((a, b) => a.startTick - b.startTick)
              )
              if (saved) setEditing(null)
            }}
          >
            Apply section changes
          </button>
          <button type="button" onClick={() => setEditing(null)}>
            Cancel section edit
          </button>
        </fieldset>
      )}
      <small>
        Save the range and name above. Markers do not move notes. They are kept with the music: a
        ROM song’s when it reopens, a project song’s across saves, and an imported MIDI’s when the
        same file is opened again. A blank score’s last only as long as that score.
      </small>
      <p role="status">{notice}</p>
    </section>
  )
}
