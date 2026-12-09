import { describe, expect, it } from 'vitest'
import {
  animationLabel,
  animationPlaybackPlan,
  commandsFromPlan,
  nextPlaybackStep,
  stepDurationMs
} from './animation-player'

const frame = (
  frameIndex: number,
  duration = 8,
  hFlip = false
): { kind: 'frame'; frameIndex: number; duration: number; hFlip: boolean; vFlip: boolean } => ({
  kind: 'frame',
  frameIndex,
  duration,
  hFlip,
  vFlip: false
})

describe('animation playback planning', () => {
  it('turns the standard walking loop into four steps looping to the first', () => {
    const plan = animationPlaybackPlan([
      frame(3),
      frame(0),
      frame(4),
      frame(0),
      { kind: 'jump', target: 0 }
    ])

    expect(plan.steps.map((step) => step.frameIndex)).toEqual([3, 0, 4, 0])
    expect(plan.loopToStep).toBe(0)
    expect(nextPlaybackStep(plan, 3)).toBe(0)
    expect(nextPlaybackStep(plan, 1)).toBe(2)
  })

  it('stops a one-shot sequence at its end command', () => {
    const plan = animationPlaybackPlan([frame(0, 16), { kind: 'end' }])
    expect(plan.loopToStep).toBeNull()
    expect(nextPlaybackStep(plan, 0)).toBeNull()
  })

  it('maps a jump to a non-zero command onto the right step', () => {
    const plan = animationPlaybackPlan([frame(1), frame(2), frame(3), { kind: 'jump', target: 1 }])
    expect(plan.loopToStep).toBe(1)
  })

  it('keeps flips on their steps and clamps zero durations to one tick', () => {
    const plan = animationPlaybackPlan([frame(3, 0, true), { kind: 'end' }])
    expect(plan.steps[0]).toMatchObject({ frameIndex: 3, hFlip: true })
    expect(stepDurationMs(plan.steps[0]!)).toBeCloseTo(1000 / 60)
    expect(stepDurationMs({ frameIndex: 0, hFlip: false, vFlip: false, durationTicks: 8 })).toBe(
      (8 * 1000) / 60
    )
  })

  it('round-trips vanilla-shaped sequences through the editor model', () => {
    const looped = [
      frame(3),
      frame(0),
      frame(4, 8, true),
      frame(0),
      { kind: 'jump' as const, target: 0 }
    ]
    expect(commandsFromPlan(animationPlaybackPlan(looped))).toEqual(looped)

    const oneShot = [frame(1, 16), { kind: 'end' as const }]
    expect(commandsFromPlan(animationPlaybackPlan(oneShot))).toEqual(oneShot)
  })

  it('names the twenty standard slots and stays numeric otherwise', () => {
    expect(animationLabel(4, 20)).toBe('Walk south')
    expect(animationLabel(19, 20)).toBe('Fastest east')
    expect(animationLabel(0, 1)).toBe('Anim 0')
    expect(animationLabel(21, 22)).toBe('Anim 21')
  })
})
