import type { NoteSourceRef } from './song-editing'
import type { ScoreClipboard } from './song-editing'

export const PHRASE_CONTROLLERS = ['volume', 'pan', 'modulation', 'bend'] as const
export type PhraseController = (typeof PHRASE_CONTROLLERS)[number]
const DEFAULTS: Record<PhraseController, number> = { volume: 100, pan: 0, modulation: 0, bend: 64 }
export interface PhraseControl {
  readonly track: number
  readonly tick: number
  readonly kind: string
  readonly value: number
  readonly source: NoteSourceRef | null
}
export interface ArrangementPhrase extends ScoreClipboard {
  readonly controls?: readonly {
    track: number
    offsetTick: number
    controller: PhraseController
    value: number
  }[]
}
export type AutomationEdit =
  | { operation: 'deleteControl'; source: NoteSourceRef }
  | {
      operation: 'insertControl'
      track: number
      localTick: number
      controller: PhraseController
      value: number
    }

function heldValue(
  points: readonly PhraseControl[],
  tick: number,
  controller: PhraseController
): number {
  return (
    points
      .filter((p) => p.tick <= tick)
      .sort((a, b) => a.tick - b.tick)
      .at(-1)?.value ?? DEFAULTS[controller]
  )
}
/** Capture held values at the left edge, even when no command occurs inside the phrase. */
export function captureAutomation(
  controls: readonly PhraseControl[],
  tracks: readonly number[],
  start: number,
  end: number
): NonNullable<ArrangementPhrase['controls']> {
  return tracks.flatMap((track) =>
    PHRASE_CONTROLLERS.flatMap((controller) => {
      const points = controls.filter((p) => p.track === track && p.kind === controller)
      return [
        { track, offsetTick: 0, controller, value: heldValue(points, start, controller) },
        ...points
          .filter((p) => p.tick > start && p.tick < end)
          .map((p) => ({ track, offsetTick: p.tick - start, controller, value: p.value }))
      ]
    })
  )
}
const sourceKey = (source: NoteSourceRef): string => `${source.blockOffset}:${source.eventIndex}`
/** Replace automation only within the copied span and restore the destination's original state afterward. */
export function pasteAutomation(
  phrase: ArrangementPhrase,
  controls: readonly PhraseControl[],
  target: number,
  songEnd: number
): readonly AutomationEdit[] {
  const copied = phrase.controls ?? []
  const end = target + phrase.spanTicks
  const edits: AutomationEdit[] = []
  const removed = new Set<string>()
  const pairs = [...new Map(copied.map((p) => [`${p.track}:${p.controller}`, p])).values()]
  for (const pair of pairs) {
    const points = controls.filter((p) => p.track === pair.track && p.kind === pair.controller)
    for (const point of points.filter((p) => p.tick >= target && p.tick < end)) {
      if (!point.source)
        throw new Error(
          'This automation has no editable source. Import the song as an editable score first.'
        )
      const key = sourceKey(point.source)
      if (
        controls.some(
          (p) =>
            p.source &&
            sourceKey(p.source) === key &&
            (p.tick < target || p.tick >= end || p.track !== point.track)
        )
      )
        throw new Error(
          'This automation is shared outside the destination phrase. Import the song as an editable score first.'
        )
      if (!removed.has(key)) {
        edits.push({ operation: 'deleteControl', source: point.source })
        removed.add(key)
      }
    }
    // An existing point exactly at the end already restores the destination state.
    if (end < songEnd && !points.some((p) => p.tick === end))
      edits.push({
        operation: 'insertControl',
        track: pair.track,
        localTick: end,
        controller: pair.controller,
        value: heldValue(points, end, pair.controller)
      })
  }
  return [
    ...edits,
    ...copied.map((p) => ({
      operation: 'insertControl' as const,
      track: p.track,
      localTick: target + p.offsetTick,
      controller: p.controller,
      value: p.value
    }))
  ]
}
