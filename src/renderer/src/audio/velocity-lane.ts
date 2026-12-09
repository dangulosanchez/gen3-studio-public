export interface VelocityNote {
  readonly eventId: string
  readonly tick: number
  readonly velocity: number
  readonly key: number
}
export function paintVelocity(
  notes: readonly VelocityNote[],
  from: { tick: number; value: number },
  to: { tick: number; value: number },
  tolerance: number
): Record<string, number> {
  const result: Record<string, number> = {}
  for (const note of notes) {
    if (
      note.tick < Math.min(from.tick, to.tick) - tolerance ||
      note.tick > Math.max(from.tick, to.tick) + tolerance
    )
      continue
    const fraction =
      from.tick === to.tick
        ? 1
        : Math.max(0, Math.min(1, (note.tick - from.tick) / (to.tick - from.tick)))
    result[note.eventId] = Math.max(
      1,
      Math.min(127, Math.round(from.value + (to.value - from.value) * fraction))
    )
  }
  return result
}
