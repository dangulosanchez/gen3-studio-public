import { describe, expect, it } from 'vitest'
import { heightsTerraces } from './overlays'

describe('heightsTerraces', () => {
  it('counts terraces where ground lies, so the middle of a stacked cliff gets no shade', () => {
    // 30 ground squares at 0, 30 at 3, two cliff squares between them at 1
    // and 2, and a three-square terrace at 5.
    const levels = [...Array(30).fill(0), 1, 2, ...Array(30).fill(3), 5, 5, 5]
    const cliff = levels.map((_, i) => (i === 30 || i === 31 ? 1 : 0))
    const keeper = levels.map(() => 0)
    const { steps, count } = heightsTerraces(levels, cliff, keeper)
    expect(count).toBe(3)
    expect(steps[0]).toBe(0)
    expect(steps[30]).toBe(0) // a face reads as the ground at its foot
    expect(steps[31]).toBe(0)
    expect(steps[32]).toBe(1)
    expect(steps.at(-1)).toBe(2) // small, but a terrace
  })
})
