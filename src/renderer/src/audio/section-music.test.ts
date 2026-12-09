import { expect, it } from 'vitest'
import type { SongTimelineResult } from '@gen3/contracts'
import { sectionMusicEdit } from './section-music'
import { createSectionMusicHistory, applySectionChange } from './section-music-history'
const section = { id: 'verse', name: 'Verse', startTick: 96, endTick: 192 }
const note = (tick: number, track = 0): Partial<SongTimelineResult['notes'][number]> => ({
  track,
  tick,
  ticks: 48,
  key: 60,
  velocity: 90,
  eventId: `${track}:${tick}`,
  source: { blockOffset: 512 + track * 100, eventIndex: tick }
})
const control = (tick: number, value: number): SongTimelineResult['controls'][number] => ({
  track: 0,
  tick,
  kind: 'volume',
  value,
  source: { blockOffset: 800, eventIndex: tick }
})
const score = {
  loopTicks: 480,
  tracks: [{ track: 0 }, { track: 1 }],
  notes: [note(80), note(96), note(180, 1), note(288), note(390)],
  controls: [control(0, 100), control(96, 80), control(140, 60), control(300, 70)]
} as SongTimelineResult
it('moves all parts with held gates and automation, replacing only destination onsets', () => {
  const { edits, change } = sectionMusicEdit(score, section, 'move', 288, 'replace', 'copy')
  expect(edits.filter((e) => e.operation === 'delete').map((e) => e.source)).toEqual([
    score.notes[1].source,
    score.notes[2].source,
    score.notes[3].source
  ])
  expect(edits.filter((e) => e.operation === 'insert')).toEqual([
    { operation: 'insert', track: 0, localTick: 288, key: 60, velocity: 90, gateTicks: 48 },
    { operation: 'insert', track: 1, localTick: 372, key: 60, velocity: 90, gateTicks: 48 }
  ])
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 96,
    controller: 'volume',
    value: 100
  })
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 192,
    controller: 'volume',
    value: 60
  })
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 288,
    controller: 'volume',
    value: 80
  })
  expect(edits).toContainEqual({
    operation: 'insertControl',
    track: 0,
    localTick: 384,
    controller: 'volume',
    value: 70
  })
  expect(change.after[0]).toEqual({ ...section, startTick: 288, endTick: 384 })
})
it('copies automation-only sections and deletes sections without shifting later music', () => {
  const blank = { ...score, notes: [] }
  const copy = sectionMusicEdit(blank, section, 'copy', 288, 'layer', 'copy')
  expect(copy.edits.some((e) => e.operation === 'insertControl')).toBe(true)
  expect(copy.change.before).toEqual([])
  expect(copy.change.after[0].id).toBe('copy')
  const clear = sectionMusicEdit(score, section, 'clear', 0, 'replace', '')
  expect(clear.edits.filter((e) => e.operation === 'delete')).toHaveLength(2)
  expect(clear.edits.some((e) => e.operation === 'insert')).toBe(false)
  expect(clear.change.after).toEqual([])
})
it('handles adjacent destinations without duplicate controller commands', () => {
  for (const target of [0, 192]) {
    const { edits } = sectionMusicEdit(score, section, 'move', target, 'replace', '')
    const points = edits.filter((e) => e.operation === 'insertControl')
    const ids = points.map((p) => `${p.track}:${p.localTick}:${p.controller}`)
    expect(new Set(ids).size).toBe(ids.length)
    expect(points).toContainEqual({
      operation: 'insertControl',
      track: 0,
      localTick: target,
      controller: 'volume',
      value: 80
    })
  }
})
it('rejects overlap, out-of-bounds and shared-command damage before committing', () => {
  expect(() => sectionMusicEdit(score, section, 'move', 144, 'layer', '')).toThrow(
    'outside the source'
  )
  expect(() => sectionMusicEdit(score, section, 'copy', 430, 'layer', '')).toThrow('fits')
  const shared = { ...score, notes: [...score.notes, { ...score.notes[1], tick: 400 }] }
  expect(() => sectionMusicEdit(shared, section, 'clear', 0, 'layer', '')).toThrow('share commands')
})
it('links marker Undo and Redo to stable musical entries while preserving unrelated markers', () => {
  const history = createSectionMusicHistory()
  const change = sectionMusicEdit(score, section, 'move', 288, 'layer', '').change
  const other = { id: 'intro', name: 'Intro', startTick: 0, endTick: 96 }
  history.record(7, change)
  let markers = applySectionChange([section, other], change, true)
  markers = [...history.reconcile(markers, [1, 7, 8], [])]
  expect(markers).toContainEqual(change.after[0])
  markers = [...history.reconcile(markers, [1], [8, 7])]
  expect(markers).toEqual([other, section])
  markers = [...history.reconcile(markers, [1, 7], [8])]
  expect(markers).toContainEqual(change.after[0])
  expect(markers).toContainEqual(other)
  markers = [...history.reconcile(markers, [1], [7])]
  history.reconcile(markers, [1, 9], []) // abandon the redo branch
  expect(history.reconcile(markers, [1, 9, 10], [])).toEqual([other, section])
})

it('reverting music restores its section markers and can itself be undone', () => {
  const history = createSectionMusicHistory()
  const change = sectionMusicEdit(score, section, 'move', 288, 'layer', '').change
  history.record(1, change)
  const moved = applySectionChange([section], change, true)
  const revert = history.revertChange(moved)!
  history.record(2, revert)
  const reverted = applySectionChange(moved, revert, true)
  expect(reverted).toEqual([section])
  expect(history.reconcile(reverted, [1], [2])).toEqual(moved)
  expect(history.reconcile(moved, [1, 2], [])).toEqual([section])
})

it('retains the original marker state for Revert after musical Undo history is evicted', () => {
  const history = createSectionMusicHistory()
  const change = sectionMusicEdit(score, section, 'move', 288, 'layer', '').change
  history.record(1, change)
  const moved = applySectionChange([section], change, true)
  history.reconcile(moved, [101, 102], [])
  expect(history.revertChange(moved)?.after).toEqual([section])
})
