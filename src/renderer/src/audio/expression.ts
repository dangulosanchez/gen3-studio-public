export interface ExpressionNote {
  readonly eventId: string
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly velocity: number
}
export interface ExpressionSettings {
  readonly velocityStart: number
  readonly velocityEnd: number
  readonly velocityRamp: boolean
  readonly quantizeStrength: number
  readonly swing: number
  readonly grid: number
  readonly gate: 'original' | 'legato' | 'staccato'
}
export interface ExpressionChange {
  readonly eventId: string
  readonly deltaTicks: number
  readonly gateTicks: number
  readonly velocity: number
}
export const velocityValue = (value: number): number =>
  Math.max(1, Math.min(127, Math.round(value)))

/** Pure preview calculation; chords share ramp levels and legato follows each part. */
export function expressionChanges(
  notes: readonly ExpressionNote[],
  settings: ExpressionSettings
): ExpressionChange[] {
  const start = Math.min(...notes.map((n) => n.tick))
  const end = Math.max(...notes.map((n) => n.tick))
  const changes = notes.map((note) => {
    let target = note.tick
    if (settings.grid > 0) {
      const nearest = Math.round(note.tick / settings.grid)
      // Compare nearby swung grid points, so the result remains the nearest beat.
      let distance = Infinity
      for (let index = Math.max(0, nearest - 2); index <= nearest + 2; index++) {
        const tick =
          index * settings.grid + (index % 2 ? (settings.grid * settings.swing) / 100 : 0)
        if (Math.abs(tick - note.tick) < distance) {
          target = tick
          distance = Math.abs(tick - note.tick)
        }
      }
    }
    const deltaTicks = Math.round(((target - note.tick) * settings.quantizeStrength) / 100)
    let gateTicks = note.ticks
    if (settings.gate === 'staccato') gateTicks = Math.max(1, Math.round(note.ticks / 2))
    return {
      eventId: note.eventId,
      deltaTicks,
      gateTicks,
      velocity: settings.velocityRamp
        ? velocityValue(
            settings.velocityStart +
              (settings.velocityEnd - settings.velocityStart) *
                (end === start ? 0 : (note.tick - start) / (end - start))
          )
        : note.velocity
    }
  })
  if (settings.gate === 'legato') {
    return changes.map((change, index) => {
      const note = notes[index]
      const nextTick = Math.min(
        ...notes.filter((n) => n.track === note.track && n.tick > note.tick).map((n) => n.tick)
      )
      const nextIndex = notes.findIndex((n) => n.track === note.track && n.tick === nextTick)
      return nextIndex < 0
        ? change
        : {
            ...change,
            gateTicks: Math.max(
              1,
              nextTick + changes[nextIndex].deltaTicks - note.tick - change.deltaTicks
            )
          }
    })
  }
  return changes
}
