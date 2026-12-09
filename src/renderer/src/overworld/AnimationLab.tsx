import React, { useEffect, useMemo, useState } from 'react'
import type {
  ChangeSetPreview,
  OverworldAnimationCommandPayload,
  OverworldGraphicPayload
} from '@gen3/contracts'
import { PixelGrid } from '../graphics/PixelGrid'
import { requireStudioApi } from '../studio-api'
import {
  animationLabel,
  animationPlaybackPlan,
  commandsFromPlan,
  nextPlaybackStep,
  stepDurationMs,
  type AnimationPlaybackStep
} from './animation-player'

const MAX_FRAMES = 64

/**
 * Plays a character's decoded ROM animations against its current draft frames,
 * and grows them: appended frames and rewritten sequences become one staged
 * "growth" — a private, freshly allocated copy of the image and animation
 * tables with only this descriptor repointed, so shared originals keep their
 * other users untouched.
 */
export function AnimationLab({
  graphic,
  frames,
  palette,
  sessionId
}: {
  readonly graphic: OverworldGraphicPayload
  readonly frames: readonly (readonly number[])[]
  readonly palette: readonly number[]
  readonly sessionId: string | null
}): React.JSX.Element {
  const [selectedAnimation, setSelectedAnimation] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [stepIndex, setStepIndex] = useState(0)
  const [playbackKey, setPlaybackKey] = useState('')

  const [extraFrames, setExtraFrames] = useState<number[][]>([])
  const [drafts, setDrafts] = useState<OverworldAnimationCommandPayload[][] | null>(null)
  const [copySource, setCopySource] = useState(0)
  const [acceptShared, setAcceptShared] = useState(false)
  const [growthBusy, setGrowthBusy] = useState(false)
  const [growthError, setGrowthError] = useState<string | null>(null)
  const [growthNotice, setGrowthNotice] = useState<string | null>(null)
  const [growthPreview, setGrowthPreview] = useState<ChangeSetPreview | null>(null)
  const [growthKey, setGrowthKey] = useState<number | null>(null)

  // Reset during render when the subject changes, not in an effect: the reset
  // must be visible in the same paint that shows the new character/animation.
  const nextKey = `${graphic.graphicsId}:${selectedAnimation}`
  if (nextKey !== playbackKey) {
    setPlaybackKey(nextKey)
    setStepIndex(0)
    setPlaying(true)
  }
  if (growthKey !== graphic.graphicsId) {
    setGrowthKey(graphic.graphicsId)
    setExtraFrames([])
    setDrafts(null)
    setCopySource(0)
    setAcceptShared(false)
    setGrowthError(null)
    setGrowthNotice(null)
    setGrowthPreview(null)
    setSelectedAnimation(0)
  }

  const allFrames = useMemo(() => [...frames, ...extraFrames], [frames, extraFrames])
  const romCommands = useMemo(
    () =>
      graphic.animations.map((sequence) => sequence.commands.map((command) => ({ ...command }))),
    [graphic.animations]
  )
  const activeCommands = drafts ?? romCommands
  const animationCount = activeCommands.length
  const commands = activeCommands[selectedAnimation] ?? activeCommands[0] ?? null
  const plan = useMemo(() => (commands ? animationPlaybackPlan(commands) : null), [commands])
  const dirty = extraFrames.length > 0 || drafts !== null

  useEffect(() => {
    if (!playing || !plan || plan.steps.length === 0) return
    const current = Math.min(stepIndex, plan.steps.length - 1)
    const timer = window.setTimeout(() => {
      const next = nextPlaybackStep(plan, current)
      if (next === null) setPlaying(false)
      else setStepIndex(next)
    }, stepDurationMs(plan.steps[current]!))
    return () => window.clearTimeout(timer)
  }, [playing, plan, stepIndex])

  if (graphic.animations.length === 0) {
    return (
      <section className="overworld-animation-lab">
        <div className="overworld-section-title">
          <div>
            <span className="eyebrow">Animation lab</span>
            <strong>No decodable animation table</strong>
          </div>
        </div>
        <p className="crud-command-note">
          This descriptor’s animation pointer could not be read as a valid table, so only its still
          frames are shown above — and growth is off the table too, because nothing can say how many
          animations the engine expects of it.
        </p>
      </section>
    )
  }

  const editSequence = (
    edit: (current: { steps: AnimationPlaybackStep[]; loopToStep: number | null }) => {
      steps: AnimationPlaybackStep[]
      loopToStep: number | null
    }
  ): void => {
    if (!commands) return
    const current = animationPlaybackPlan(commands)
    const next = edit({ steps: [...current.steps], loopToStep: current.loopToStep })
    const nextDrafts = (drafts ?? romCommands).map((sequence, index) =>
      index === selectedAnimation ? commandsFromPlan(next) : sequence
    )
    setDrafts(nextDrafts)
    setGrowthPreview(null)
    setGrowthNotice(null)
  }

  const referencedBound = (): number => {
    let bound = 0
    for (const sequence of activeCommands) {
      for (const command of sequence) {
        if (command.kind === 'frame' && command.frameIndex + 1 > bound) {
          bound = command.frameIndex + 1
        }
      }
    }
    return bound
  }

  const prepare = async (): Promise<void> => {
    if (!sessionId) return
    const api = requireStudioApi()
    if (typeof api.previewOverworldFrameGrowth !== 'function') {
      setGrowthError('This build cannot stage frame growth yet; the operation is unavailable.')
      return
    }
    setGrowthBusy(true)
    setGrowthError(null)
    setGrowthNotice(null)
    try {
      setGrowthPreview(
        await api.previewOverworldFrameGrowth({
          sessionId,
          graphicsId: graphic.graphicsId,
          frames: allFrames.map((frame) => [...frame]),
          animations: activeCommands.map((sequence) => ({
            commands: sequence.map((command) => ({ ...command }))
          })),
          acceptSharedGraphics: acceptShared
        })
      )
    } catch (cause) {
      setGrowthError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setGrowthBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !growthPreview?.canApply) return
    setGrowthBusy(true)
    setGrowthError(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, growthPreview.id)
      setGrowthPreview(null)
      setExtraFrames([])
      setDrafts(null)
      setGrowthNotice(
        'Growth applied. This character now owns a private copy of its frames and animation table.'
      )
    } catch (cause) {
      setGrowthError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setGrowthBusy(false)
    }
  }

  const step = plan?.steps[Math.min(stepIndex, (plan?.steps.length ?? 1) - 1)] ?? null
  const pixels = step ? (allFrames[step.frameIndex] ?? allFrames[0]) : allFrames[0]
  const sharedIds = graphic.descriptorSharedByIds.filter((id) => id !== graphic.graphicsId)

  return (
    <section className="overworld-animation-lab">
      <div className="overworld-section-title">
        <div>
          <span className="eyebrow">Animation lab</span>
          <strong>The ROM’s own animation table, played back and grown</strong>
        </div>
        <span className="overview-datum">
          {animationCount} animations · {allFrames.length} frames
          {extraFrames.length > 0 ? ` (${extraFrames.length} new)` : ''}
        </span>
      </div>
      <div className="overworld-animation-layout">
        <div className="overworld-animation-stage">
          {pixels ? (
            <span
              className={
                step?.hFlip
                  ? 'overworld-sprite-preview overworld-sprite-preview--flip'
                  : 'overworld-sprite-preview'
              }
            >
              <PixelGrid
                height={graphic.height}
                palette={palette}
                pixels={pixels}
                scale={4}
                showGrid={false}
                width={graphic.width}
              />
            </span>
          ) : null}
          <div className="overworld-animation-transport">
            <button
              className="button button--quiet"
              onClick={() => {
                if (!playing && plan && nextPlaybackStep(plan, stepIndex) === null) setStepIndex(0)
                setPlaying((current) => !current)
              }}
              type="button"
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <span className="overview-datum">
              {step
                ? `Frame ${step.frameIndex}${step.hFlip ? ' · mirrored' : ''} · ${Math.max(step.durationTicks, 1)} ticks`
                : 'No frame commands'}
            </span>
          </div>
        </div>
        <div className="overworld-animation-list" role="listbox" aria-label="Animations">
          {activeCommands.map((sequence, index) => (
            <button
              aria-selected={index === selectedAnimation}
              className={
                index === selectedAnimation
                  ? 'overworld-animation-chip overworld-animation-chip--selected'
                  : 'overworld-animation-chip'
              }
              key={index}
              onClick={() => setSelectedAnimation(index)}
              role="option"
              type="button"
            >
              {animationLabel(index, animationCount)}
              {drafts && !sequencesEqual(sequence, romCommands[index] ?? []) ? ' *' : ''}
              <small>{sequence.filter((command) => command.kind === 'frame').length} steps</small>
            </button>
          ))}
        </div>
      </div>

      {sessionId ? (
        <div className="overworld-growth-editor">
          <div className="overworld-section-title">
            <div>
              <span className="eyebrow">Grow this character</span>
              <strong>
                Add frames, rewrite {animationLabel(selectedAnimation, animationCount)}
              </strong>
            </div>
            <span className="overview-datum">
              {dirty ? 'Unstaged growth draft' : 'Matches the ROM'}
            </span>
          </div>

          <div className="overworld-growth-frames">
            {extraFrames.map((extra, index) => (
              <span className="overworld-growth-frame" key={frames.length + index}>
                <PixelGrid
                  height={graphic.height}
                  palette={palette}
                  pixels={extra}
                  scale={2}
                  showGrid={false}
                  width={graphic.width}
                />
                <small>Frame {frames.length + index}</small>
              </span>
            ))}
            <label className="overworld-growth-add">
              Copy of frame
              <input
                max={allFrames.length - 1}
                min={0}
                onChange={(event) => setCopySource(Number(event.target.value))}
                type="number"
                value={Math.min(copySource, allFrames.length - 1)}
              />
              <button
                className="button button--quiet"
                disabled={growthBusy || allFrames.length >= MAX_FRAMES}
                onClick={() => {
                  const source = allFrames[Math.min(copySource, allFrames.length - 1)]
                  if (!source) return
                  setExtraFrames((current) => [...current, [...source]])
                  setGrowthPreview(null)
                  setGrowthNotice(null)
                }}
                type="button"
              >
                Add frame
              </button>
              <button
                className="button button--quiet"
                disabled={
                  growthBusy || extraFrames.length === 0 || referencedBound() > allFrames.length - 1
                }
                onClick={() => {
                  setExtraFrames((current) => current.slice(0, -1))
                  setGrowthPreview(null)
                }}
                title={
                  referencedBound() > allFrames.length - 1
                    ? 'An animation still plays the last frame'
                    : undefined
                }
                type="button"
              >
                Remove last
              </button>
            </label>
          </div>

          <div className="overworld-growth-steps">
            {(plan?.steps ?? []).map((stepDraft, index) => (
              <div className="overworld-growth-step" key={index}>
                <span className="overview-datum">Step {index}</span>
                <label>
                  Frame
                  <input
                    max={allFrames.length - 1}
                    min={0}
                    onChange={(event) =>
                      editSequence((current) => {
                        current.steps[index] = {
                          ...current.steps[index]!,
                          frameIndex: clamp(Number(event.target.value), 0, allFrames.length - 1)
                        }
                        return current
                      })
                    }
                    type="number"
                    value={stepDraft.frameIndex}
                  />
                </label>
                <label>
                  Ticks
                  <input
                    max={63}
                    min={1}
                    onChange={(event) =>
                      editSequence((current) => {
                        current.steps[index] = {
                          ...current.steps[index]!,
                          durationTicks: clamp(Number(event.target.value), 1, 63)
                        }
                        return current
                      })
                    }
                    type="number"
                    value={Math.max(stepDraft.durationTicks, 1)}
                  />
                </label>
                <label className="map-toggle">
                  <input
                    checked={stepDraft.hFlip}
                    onChange={(event) =>
                      editSequence((current) => {
                        current.steps[index] = {
                          ...current.steps[index]!,
                          hFlip: event.target.checked
                        }
                        return current
                      })
                    }
                    type="checkbox"
                  />
                  Mirror
                </label>
                <button
                  aria-label={`Remove step ${index}`}
                  className="button button--quiet"
                  disabled={growthBusy || (plan?.steps.length ?? 0) <= 1}
                  onClick={() =>
                    editSequence((current) => {
                      current.steps.splice(index, 1)
                      if (current.loopToStep !== null && current.loopToStep >= current.steps.length)
                        current.loopToStep = 0
                      return current
                    })
                  }
                  type="button"
                >
                  ✕
                </button>
              </div>
            ))}
            <div className="overworld-growth-step-actions">
              <button
                className="button button--quiet"
                disabled={growthBusy || (plan?.steps.length ?? 0) >= 63}
                onClick={() =>
                  editSequence((current) => {
                    const last = current.steps[current.steps.length - 1]
                    current.steps.push(
                      last ?? { frameIndex: 0, durationTicks: 8, hFlip: false, vFlip: false }
                    )
                    return current
                  })
                }
                type="button"
              >
                Add step
              </button>
              <label className="map-toggle">
                <input
                  checked={(plan?.loopToStep ?? null) !== null}
                  onChange={(event) =>
                    editSequence((current) => {
                      current.loopToStep = event.target.checked ? 0 : null
                      return current
                    })
                  }
                  type="checkbox"
                />
                Loops back to step 0
              </label>
            </div>
          </div>

          {sharedIds.length > 0 ? (
            <label className="map-toggle map-toggle--warning">
              <input
                checked={acceptShared}
                onChange={(event) => setAcceptShared(event.target.checked)}
                type="checkbox"
              />
              This descriptor is shared by IDs {sharedIds.join(', ')} — growth changes all of them
            </label>
          ) : null}
          {graphic.rig === 'standard-human-16x32' && dirty ? (
            <p className="crud-command-note">
              Growth gives this human a private animation table, so the nine-pose creator will stop
              recognising it. Its pixels stay editable right here — send another growth.
            </p>
          ) : null}
          {growthError ? <span className="map-head-problem">{growthError}</span> : null}
          {growthNotice ? <div className="overworld-artifact-notice">{growthNotice}</div> : null}
          <div className="event-editor-actions">
            <span className="overview-datum">
              {growthPreview
                ? `${growthPreview.changedByteCount} bytes ready in ${growthPreview.patches.length} patches`
                : dirty
                  ? 'Unstaged growth'
                  : 'No changes'}
            </span>
            {growthPreview ? (
              <button
                className="button button--primary"
                disabled={growthBusy || !growthPreview.canApply}
                onClick={() => void apply()}
                type="button"
              >
                Apply growth
              </button>
            ) : (
              <button
                className="button button--primary"
                disabled={growthBusy || !dirty}
                onClick={() => void prepare()}
                type="button"
              >
                Prepare growth
              </button>
            )}
            <button
              className="button button--quiet"
              disabled={growthBusy || !dirty}
              onClick={() => {
                setExtraFrames([])
                setDrafts(null)
                setGrowthPreview(null)
                setGrowthError(null)
              }}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function sequencesEqual(
  left: readonly OverworldAnimationCommandPayload[],
  right: readonly OverworldAnimationCommandPayload[]
): boolean {
  if (left.length !== right.length) return false
  return left.every((command, index) => {
    const other = right[index]!
    if (command.kind !== other.kind) return false
    if (command.kind === 'frame' && other.kind === 'frame') {
      return (
        command.frameIndex === other.frameIndex &&
        command.duration === other.duration &&
        command.hFlip === other.hFlip &&
        command.vFlip === other.vFlip
      )
    }
    if (command.kind === 'jump' && other.kind === 'jump') return command.target === other.target
    if (command.kind === 'loop' && other.kind === 'loop') return command.count === other.count
    return true
  })
}

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low
  return Math.min(Math.max(Math.round(value), low), high)
}
