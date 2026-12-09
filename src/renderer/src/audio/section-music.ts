import type { SongTimelineResult, SongEditRequest } from '@gen3/contracts'
import { captureAutomation, pasteAutomation } from './phrase-automation'
import { clipboardInsertions, selectedEventNotes } from './song-editing'
import type { SongSection } from './sections'
import type { SectionChange } from './section-music-history'

type Batch = Extract<SongEditRequest, { operation: 'batch' }>['edits']
export type SectionAction = 'copy' | 'move' | 'clear'
/** Fixed-length arrangement editing: never shifts unrelated bars or truncates held notes. */
export function sectionMusicEdit(
  score: SongTimelineResult,
  section: SongSection,
  action: SectionAction,
  target: number,
  mode: 'layer' | 'replace',
  copyId: string
): { edits: Batch; change: SectionChange; label: string } {
  const start = section.startTick,
    end = section.endTick,
    span = end - start
  if (start < 0 || end > score.loopTicks || span <= 0)
    throw new Error('The section must fit inside the score.')
  if (
    action !== 'clear' &&
    (!Number.isSafeInteger(target) || target < 0 || target + span > score.loopTicks)
  )
    throw new Error('Choose a destination that fits inside the score.')
  if (action !== 'clear' && target < end && target + span > start)
    throw new Error(
      'Choose a destination outside the source section. Overlapping section moves and copies are not supported.'
    )
  if (action !== 'clear' && score.tracks.some((t) => t.voices?.length > 1))
    throw new Error(
      'Section moves and copies currently require one instrument per part. This score changes instruments within a part.'
    )
  const tracks = score.tracks.map((t) => t.track)
  const source = score.notes.filter((n) => n.tick >= start && n.tick < end)
  const phrase = {
    anchorTick: start,
    spanTicks: span,
    notes: source.map((n) => ({
      track: n.track,
      offsetTick: n.tick - start,
      key: n.key,
      velocity: n.velocity,
      ticks: n.ticks
    })),
    controls: captureAutomation(score.controls, tracks, start, end)
  }
  const removed = score.notes.filter(
    (n) =>
      (action !== 'copy' && n.tick >= start && n.tick < end) ||
      (action !== 'clear' && mode === 'replace' && n.tick >= target && n.tick < target + span)
  )
  const ids = new Set(removed.map((n) => n.eventId))
  if (score.notes.some((n) => ids.has(n.eventId) && !removed.includes(n)))
    throw new Error(
      'These notes share commands outside the section. Import the song as an editable score first.'
    )
  const edits: Batch = selectedEventNotes(removed, ids).map((n) => ({
    operation: 'delete',
    source: n.source
  }))
  if (action !== 'copy') {
    // Hold the state immediately before the removed passage, then restore the
    // original end state. Clearing music must not change the following section.
    const held = captureAutomation(
      score.controls.filter((p) => p.tick < start),
      tracks,
      start,
      start
    )
    edits.push(
      ...pasteAutomation(
        { anchorTick: start, spanTicks: span, notes: [], controls: held },
        score.controls,
        start,
        score.loopTicks
      )
    )
  }
  if (action !== 'clear') {
    edits.push(...pasteAutomation(phrase, score.controls, target, score.loopTicks))
    edits.push(
      ...clipboardInsertions(phrase, target).map((n) => ({ operation: 'insert' as const, ...n }))
    )
  }
  // Adjacent source/destination spans can both emit a boundary controller. The
  // destination wins at its start; source restoration wins at its own end.
  const insertions = new Map<string, number>()
  const deduped: Batch = []
  for (const edit of edits) {
    if (edit.operation === 'insertControl') {
      const key = `${edit.track}:${edit.localTick}:${edit.controller}`
      const previous = insertions.get(key)
      if (previous !== undefined) {
        deduped[previous] = edit
        continue
      }
      insertions.set(key, deduped.length)
    }
    deduped.push(edit)
  }
  if (deduped.length > 4096)
    throw new Error('This section exceeds 4,096 edits. Work on a shorter section.')
  const next = {
    ...section,
    id: action === 'copy' ? copyId : section.id,
    name: action === 'copy' ? `${section.name.slice(0, 55)} copy` : section.name,
    startTick: target,
    endTick: target + span
  }
  return {
    edits: deduped,
    change: { before: action === 'copy' ? [] : [section], after: action === 'clear' ? [] : [next] },
    label: `${action === 'copy' ? 'Duplicate' : action === 'move' ? 'Move' : 'Delete'} section: ${section.name}`
  }
}
