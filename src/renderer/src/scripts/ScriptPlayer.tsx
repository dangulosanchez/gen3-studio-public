import { parsePory } from '@gen3/rom-scripts'
import { applyPoryTextReplacements, poryFontMetrics, type PoryScreenLayout } from '@gen3/rom-text'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { measureDialogue } from '../dialogue-creator/dialogue-fit'
import { GameScreen } from '../dialogue-creator/GameScreen'
import { useProjectFont } from '../dialogue-creator/use-project-font'
import type { ProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import { EMPTY_WORLD, playInputs, playScript, type PlayBeat, type PlayWorld } from './pory-play'

/**
 * A script, played: the boxes as the game shows them, A to go on, a question
 * answered with the buttons it offers, and what the script did as it did it.
 *
 * Nothing is kept about where the run has got to except the answers given and
 * which screen is showing, so it plays the draft as it is now; edit the
 * script and the run replays from the top with the same answers. The world it
 * starts in — which flags are set, which trainers beaten — is chosen above it
 * from what the script actually reads.
 */

interface Frame {
  readonly screen: PoryScreenLayout
  /** Which beat the screen belongs to, so the log shows what came before it. */
  readonly beat: number
}

export function ScriptPlayer({
  source,
  entry,
  metrics,
  sessionId,
  onClose,
  onShowSource
}: {
  readonly source: string
  readonly entry: string
  readonly metrics: ProjectTextMetrics | null
  readonly sessionId: string | null
  readonly onClose: () => void
  readonly onShowSource: (offset: number) => void
}): React.JSX.Element {
  const [choices, setChoices] = useState<readonly number[]>([])
  const [at, setAt] = useState(0)
  const [world, setWorld] = useState<PlayWorld>(EMPTY_WORLD)
  const font = useProjectFont(sessionId)
  const screenRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => screenRef.current?.focus(), [])

  const file = useMemo(() => parsePory(source), [source])
  const inputs = useMemo(() => playInputs(file, entry), [file, entry])
  const result = useMemo(
    () => playScript(source, entry, world, choices, file),
    [source, entry, world, choices, file]
  )
  const config = metrics?.config ?? null
  const numLines = config === null ? 2 : poryFontMetrics(config, null).numLines
  const prepare = useCallback(
    (text: string): string => (config === null ? text : applyPoryTextReplacements(config, text)),
    [config]
  )
  const frames = useMemo(() => {
    const list: Frame[] = []
    if (config === null) return list
    result.beats.forEach((beat, index) => {
      if (beat.kind !== 'say') return
      for (const screen of measureDialogue(config, beat.text, beat.form).screens)
        list.push({ screen, beat: index })
    })
    return list
  }, [config, result])

  const restart = (next: PlayWorld = world): void => {
    setWorld(next)
    setChoices([])
    setAt(0)
  }
  const shown = Math.min(at, frames.length)
  const frame = frames[shown] as Frame | undefined
  const onLastFrame = shown >= frames.length - 1
  const waiting = result.pending !== null && onLastFrame
  const finished = shown >= frames.length
  // The log is everything the script did before the screen now showing; at
  // the end, or at a question, everything it did.
  const upTo = frame === undefined || waiting ? result.beats.length : frame.beat
  const log = result.beats
    .slice(0, upTo)
    .filter((beat): beat is Exclude<PlayBeat, { kind: 'say' }> => beat.kind !== 'say')

  const pressA = (): void => {
    if (waiting) return
    if (!finished) setAt(shown + 1)
  }
  const answer = (option: number): void => {
    setChoices([...choices, option])
    // The run replays to the same screens and goes on past them, so the next
    // screen is the first one past those — even when the question came
    // before anything was said.
    setAt(frames.length)
  }
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' || event.key === ' ' || event.key.toLowerCase() === 'z') {
      event.preventDefault()
      pressA()
    }
  }

  const toggleFlag = (name: string): void => {
    const flags = new Map(world.flags)
    flags.set(name, !(flags.get(name) ?? false))
    restart({ ...world, flags })
  }
  const toggleTrainer = (name: string): void => {
    const defeated = new Set(world.defeated)
    if (defeated.has(name)) defeated.delete(name)
    else defeated.add(name)
    restart({ ...world, defeated })
  }
  const setVar = (name: string, value: string): void => {
    const vars = new Map(world.vars)
    const number = Number.parseInt(value, 10)
    if (value.trim() === '' || Number.isNaN(number)) vars.delete(name)
    else vars.set(name, number)
    restart({ ...world, vars })
  }
  const starts = inputs.flags.length + inputs.vars.length + inputs.trainers.length

  return (
    <section aria-label={`Playing ${entry}`} className="script-player">
      <header className="script-player__head">
        <span className="script-player__title">▶ Playing</span>
        <span className="script-player__counter">
          {frames.length === 0
            ? 'no boxes'
            : `box ${Math.min(shown + 1, frames.length)} of ${frames.length}`}
        </span>
        <button className="script-actions__button" onClick={() => restart()} type="button">
          Restart
        </button>
        <button className="script-actions__button" onClick={onClose} type="button">
          Close
        </button>
      </header>
      {starts > 0 ? (
        <fieldset className="script-player__world">
          <legend>Starting from</legend>
          {inputs.flags.map((name) => (
            <label className="script-player__toggle" key={name}>
              <input
                checked={world.flags.get(name) ?? false}
                onChange={() => toggleFlag(name)}
                type="checkbox"
              />
              <code>{name}</code> set
            </label>
          ))}
          {inputs.trainers.map((name) => (
            <label className="script-player__toggle" key={name}>
              <input
                checked={world.defeated.has(name)}
                onChange={() => toggleTrainer(name)}
                type="checkbox"
              />
              <code>{name}</code> beaten
            </label>
          ))}
          {inputs.vars.map((name) => (
            <label className="script-player__toggle" key={name}>
              <code>{name}</code> =
              <input
                className="script-player__number"
                onChange={(event) => setVar(name, event.target.value)}
                placeholder="?"
                value={world.vars.get(name) ?? ''}
              />
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="script-player__stage">
        <div
          aria-label="The game screen: press Enter, Space or Z for A"
          className="script-player__screen"
          onClick={pressA}
          onKeyDown={onKeyDown}
          ref={screenRef}
          role="button"
          tabIndex={0}
        >
          {config === null ? (
            <p className="crud-command-note">Reading the project’s font…</p>
          ) : frame !== undefined && font !== null && sessionId !== null ? (
            <GameScreen
              font={font}
              numLines={numLines}
              prepare={prepare}
              screen={frame.screen}
              sessionId={sessionId}
              showLimit={false}
            />
          ) : frame !== undefined ? (
            <p className="script-player__plain">
              {frame.screen.lines.map((line) => line.text).join(' ')}
            </p>
          ) : (
            <p className="script-player__ending">
              {result.ending ?? (result.pending !== null ? '' : 'Nothing is said.')}
            </p>
          )}
        </div>
        <div className="script-player__controls">
          {waiting && result.pending !== null ? (
            <>
              <span className="script-player__prompt">{result.pending.prompt}</span>
              {result.pending.options
                .map((label, index) => ({ label, index }))
                // Yes before No, as the game's box lists them.
                .sort((a, b) =>
                  a.label === 'Yes' ? -1 : b.label === 'Yes' ? 1 : a.index - b.index
                )
                .map(({ label, index }) => (
                  <button
                    className="script-actions__button is-primary"
                    key={index}
                    onClick={() => answer(index)}
                    type="button"
                  >
                    {label}
                  </button>
                ))}
            </>
          ) : finished ? (
            <button className="script-actions__button" onClick={() => restart()} type="button">
              Play again
            </button>
          ) : (
            <button
              className="script-actions__button is-primary"
              onClick={pressA}
              title="Enter, Space or Z"
              type="button"
            >
              A
            </button>
          )}
        </div>
      </div>
      <ol className="script-player__log" aria-label="What the script did">
        {log.length === 0 ? <li className="script-player__quiet">Nothing done yet.</li> : null}
        {log.map((beat, index) => (
          <li className={`script-player__beat is-${beat.kind}`} key={index}>
            <button
              onClick={() => onShowSource(beat.offset)}
              title="Show this step in Source"
              type="button"
            >
              {beat.text}
            </button>
          </li>
        ))}
        {finished && result.ending !== null ? (
          <li className="script-player__beat is-end">{result.ending}</li>
        ) : null}
      </ol>
    </section>
  )
}
