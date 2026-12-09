import type { RecentPerformanceNote, PerformanceNoteInsertion } from './performance-input'
/** Current-tempo recovery, preserving the played spacing and chord overlaps without quantization. */
export function recoverPerformance(
  notes: readonly RecentPerformanceNote[],
  target: number,
  bpm: number,
  ticksPerBeat: number
): readonly PerformanceNoteInsertion[] {
  if (!notes.length || bpm <= 0 || ticksPerBeat <= 0) return []
  const first = Math.min(...notes.map((n) => n.startedAt))
  const scale = (bpm * ticksPerBeat) / 60_000
  return [...notes]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((n) => ({
      track: n.track,
      key: n.key,
      velocity: n.velocity,
      localTick: target + Math.round((n.startedAt - first) * scale),
      gateTicks: Math.max(1, Math.round((n.endedAt - n.startedAt) * scale))
    }))
}
