import type { OverworldAnimationCommandPayload } from '@gen3/contracts'

/** One visible moment of a playing animation. */
export interface AnimationPlaybackStep {
  readonly frameIndex: number
  readonly hFlip: boolean
  readonly vFlip: boolean
  /** 60Hz ticks; the decoder allows 0, which the player clamps to 1. */
  readonly durationTicks: number
}

export interface AnimationPlaybackPlan {
  readonly steps: readonly AnimationPlaybackStep[]
  /** Step to continue from after the last one, or null for a one-shot. */
  readonly loopToStep: number | null
}

/**
 * Flattens a decoded command list into a linear playback plan.
 *
 * The overworld data only ever ends a looping sequence with a JUMP back to an
 * earlier command, so a jump becomes the plan's loop point (mapped from
 * command index to step index). LOOP commands never appear in vanilla
 * overworld tables; a plan simply steps past one rather than guessing at
 * repeat semantics it cannot verify.
 */
export function animationPlaybackPlan(
  commands: readonly OverworldAnimationCommandPayload[]
): AnimationPlaybackPlan {
  const steps: AnimationPlaybackStep[] = []
  const stepIndexByCommand = new Map<number, number>()

  for (let index = 0; index < commands.length; index += 1) {
    const command = commands[index]!
    if (command.kind === 'frame') {
      stepIndexByCommand.set(index, steps.length)
      steps.push({
        frameIndex: command.frameIndex,
        hFlip: command.hFlip,
        vFlip: command.vFlip,
        durationTicks: command.duration
      })
      continue
    }
    if (command.kind === 'jump') {
      return { steps, loopToStep: stepIndexByCommand.get(command.target) ?? 0 }
    }
    if (command.kind === 'end') {
      return { steps, loopToStep: null }
    }
  }
  return { steps, loopToStep: null }
}

/** The step after `current`, or null when a one-shot plan has finished. */
export function nextPlaybackStep(plan: AnimationPlaybackPlan, current: number): number | null {
  if (current + 1 < plan.steps.length) return current + 1
  return plan.loopToStep
}

/** Milliseconds a step stays visible: its 60Hz ticks, never less than one. */
export function stepDurationMs(step: AnimationPlaybackStep): number {
  return (Math.max(step.durationTicks, 1) * 1000) / 60
}

/**
 * The editor's inverse of `animationPlaybackPlan`: steps become frame
 * commands, and the plan's loop point becomes a JUMP (or an END for a
 * one-shot). Vanilla overworld sequences are exactly this shape, so a
 * round trip through the editor reproduces them byte for byte.
 */
export function commandsFromPlan(plan: AnimationPlaybackPlan): OverworldAnimationCommandPayload[] {
  const commands: OverworldAnimationCommandPayload[] = plan.steps.map((step) => ({
    kind: 'frame',
    frameIndex: step.frameIndex,
    duration: step.durationTicks,
    hFlip: step.hFlip,
    vFlip: step.vFlip
  }))
  if (plan.loopToStep !== null) commands.push({ kind: 'jump', target: plan.loopToStep })
  else commands.push({ kind: 'end' })
  return commands
}

const STANDARD_ANIMATION_NAMES = [
  'Face south',
  'Face north',
  'Face west',
  'Face east',
  'Walk south',
  'Walk north',
  'Walk west',
  'Walk east',
  'Fast south',
  'Fast north',
  'Fast west',
  'Fast east',
  'Faster south',
  'Faster north',
  'Faster west',
  'Faster east',
  'Fastest south',
  'Fastest north',
  'Fastest west',
  'Fastest east'
] as const

/**
 * Labels an animation slot. The engine addresses the first twenty slots with
 * the ANIM_STD_* constants, so any table of exactly twenty gets those names;
 * anything else is honest about being just an index.
 */
export function animationLabel(index: number, tableLength: number): string {
  if (tableLength === STANDARD_ANIMATION_NAMES.length && index < STANDARD_ANIMATION_NAMES.length) {
    return STANDARD_ANIMATION_NAMES[index]!
  }
  return `Anim ${index}`
}
