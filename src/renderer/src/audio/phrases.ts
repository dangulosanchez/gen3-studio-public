import type { ScoreClipboard } from './song-editing'
interface PhraseNote {
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}
/** Bar ranges preserve leading/trailing rests; notes beginning in the range retain their tails. */
export function phraseClipboard(
  notes: readonly PhraseNote[],
  startTick: number,
  endTick: number,
  track: number | null
): ScoreClipboard | null {
  if (endTick <= startTick) return null
  const selected = notes.filter(
    (n) => n.tick >= startTick && n.tick < endTick && (track === null || n.track === track)
  )
  if (!selected.length) return null
  return {
    anchorTick: startTick,
    spanTicks: endTick - startTick,
    notes: selected.map((n) => ({
      track: n.track,
      offsetTick: n.tick - startTick,
      key: n.key,
      velocity: n.velocity,
      ticks: n.ticks
    }))
  }
}
