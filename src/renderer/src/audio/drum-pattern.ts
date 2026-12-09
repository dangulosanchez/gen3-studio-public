export interface DrumHit {
  readonly key: number
  readonly tick: number
  readonly velocity: number
  readonly ticks: number
}
/** Shift a single row within its bar; preserve human timing and held lengths. */
export function shiftDrumRow(
  hits: readonly DrumHit[],
  start: number,
  length: number,
  delta: number
): DrumHit[] {
  return hits.map((hit) => ({
    ...hit,
    tick: start + ((((hit.tick - start + delta) % length) + length) % length)
  }))
}
export function fillDrumRow(
  key: number,
  start: number,
  length: number,
  step: number,
  velocity: number
): DrumHit[] {
  const hits: DrumHit[] = []
  for (let tick = start; tick < start + length; tick += Math.max(1, step))
    hits.push({ key, tick, velocity, ticks: Math.max(1, Math.min(step, start + length - tick)) })
  return hits
}

/** Swing straight offbeats only; intentional off-grid timing and gates remain intact. */
export function grooveDrumRow(
  hits: readonly DrumHit[],
  start: number,
  end: number,
  step: number,
  swing: number,
  variation: number,
  seed: number
): DrumHit[] {
  let state = seed >>> 0
  const random = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
  step = Math.max(1, step)
  const delay = Math.round(step * (Math.max(50, Math.min(75, swing)) / 50 - 1))
  return hits.map((hit) => {
    const offset = hit.tick - start
    const shifted = offset % step === 0 && Math.round(offset / step) % 2 === 1
    const target = shifted ? Math.min(end - 1, hit.tick + delay) : hit.tick
    const collision =
      target !== hit.tick &&
      hits.some((other) => other !== hit && other.key === hit.key && other.tick === target)
    return {
      ...hit,
      tick: collision ? hit.tick : target,
      velocity:
        hit.velocity === 0
          ? 0
          : Math.max(
              1,
              Math.min(127, hit.velocity + Math.round((random() * 2 - 1) * Math.max(0, variation)))
            )
    }
  })
}
/** Display a human-timed onset in the nearest step without quantizing its stored timing. */
export function drumStepTick(tick: number, start: number, step: number, end: number): number {
  return (
    start +
    Math.max(
      0,
      Math.min(
        Math.ceil((end - start) / step) - 1,
        Math.floor((tick - start + step / 2 - 0.001) / step)
      )
    ) *
      step
  )
}
