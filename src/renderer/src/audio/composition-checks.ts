interface Note {
  readonly eventId: string
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
}
export interface CompositionFinding {
  readonly message: string
  readonly noteIds: readonly string[]
  readonly tick: number
}
export function compositionChecks(
  notes: readonly Note[],
  songEnd: number
): { findings: CompositionFinding[]; peak: number; peakIds: string[]; peakTick: number } {
  const groups = new Map<string, Note[]>()
  for (const note of notes) {
    const k = `${note.track}:${note.tick}:${note.key}`
    groups.set(k, [...(groups.get(k) ?? []), note])
  }
  const duplicates = [...groups.values()].filter((g) => g.length > 1).flat()
  const silent = notes.filter((n) => n.velocity === 0)
  const tails = notes.filter((n) => n.tick + n.ticks > songEnd)
  const findings: CompositionFinding[] = []
  for (const [group, message] of [
    [
      duplicates,
      'Notes share the same part, pitch and onset. Check for accidental duplicate hits.'
    ],
    [silent, 'Zero-velocity notes are silent. Raise their strength or remove them.'],
    [tails, 'Notes extend beyond the score ending. Check the ending or extend the score.']
  ] as const)
    if (group.length)
      findings.push({
        message: `${group.length} ${message}`,
        noteIds: [...new Set(group.map((n) => n.eventId))],
        tick: Math.min(...group.map((n) => n.tick))
      })
  const events = notes
    .filter((n) => n.velocity > 0)
    .flatMap((n, index) => [
      { tick: n.tick, delta: 1, index },
      { tick: n.tick + n.ticks, delta: -1, index }
    ])
    .sort((a, b) => a.tick - b.tick || a.delta - b.delta)
  const audible = notes.filter((n) => n.velocity > 0),
    active = new Set<number>()
  let peak = 0,
    peakTick = 0,
    peakIds: string[] = []
  for (const event of events) {
    if (event.delta === 1) active.add(event.index)
    else active.delete(event.index)
    if (active.size > peak) {
      peak = active.size
      peakTick = event.tick
      peakIds = [...active].map((i) => audible[i].eventId)
    }
  }
  return { findings, peak, peakIds, peakTick }
}
