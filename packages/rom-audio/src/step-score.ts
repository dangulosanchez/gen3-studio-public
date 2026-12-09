import { type ImportedNote } from './song-import'

/**
 * A step-grid score, written as text.
 *
 * The sketchpad emits this shape and a person can edit it, which is the whole
 * point: rhythm is the thing that needs the most iteration, and a grid of
 * sixteenth positions is the least lossy way to state one. Positions are taken
 * literally — nothing here quantises, averages or "corrects" what was written.
 *
 *   tempo 162
 *   gate 62
 *
 *   [intro] loop 32 repeat 2
 *   Bb1  0* 8* 17
 *   D2   3 11 19
 *   A1   5 14* 22*
 *
 * A `*` marks an accent. Numbers are sixteenth steps from the section's start.
 */

const SEMITONES: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11
}

const DEFAULT_TEMPO = 120
const DEFAULT_GATE = 62
const ACCENT_VELOCITY = 120
const NORMAL_VELOCITY = 96

/** Sixteenths, which is what a step grid means unless told otherwise. */
const DEFAULT_GRID = 4

/**
 * The engine's own resolution.
 *
 * Worth knowing because a figure that divides a beat into thirds cannot be
 * written on a sixteenth grid at all: three even notes across two beats land on
 * 16-tick boundaries, which only exist at `grid 24`.
 */
const MP2K_GRID = 24

export interface StepSection {
  readonly name: string
  /** Length in sixteenth steps. */
  readonly loop: number
  readonly repeat: number
  /** Step where this section begins in the finished part. */
  readonly startStep: number
}

export interface StepScore {
  readonly beatsPerMinute: number
  /** Units per beat. 4 is sixteenths; 24 is the engine's own tick. */
  readonly grid: number
  /** Percentage of the distance to the next onset that a note sounds. */
  readonly gate: number
  /** Percentage of a step that offbeat sixteenths are delayed by. */
  readonly swing: number
  readonly voice: string
  readonly sections: readonly StepSection[]
  readonly notes: readonly ImportedNote[]
  readonly totalSteps: number
}

export class StepScoreError extends Error {}

/** `Bb1`, `B♭1`, `A#2`, `C3` — to a MIDI key number. */
export function parseNoteName(text: string): number {
  const match = /^([A-Ga-g])([#♯b♭]?)(-?\d+)$/.exec(text.trim())
  if (!match) throw new StepScoreError(`"${text}" is not a note name like Bb1 or D2`)

  const [, letter, accidental, octave] = match
  const base = SEMITONES[letter.toUpperCase()]
  const shift = accidental === '#' || accidental === '♯' ? 1 : accidental ? -1 : 0
  const key = (Number(octave) + 1) * 12 + base + shift

  if (key < 0 || key > 127) throw new StepScoreError(`"${text}" is outside MIDI's range`)
  return key
}

interface RawNote {
  readonly key: number
  readonly step: number
  readonly accent: boolean
}

/**
 * Reads a step score.
 *
 * Onsets are used exactly as written. The only derived value is each note's
 * length, which runs to the next onset scaled by `gate` — the engine plays one
 * voice per track, so a note has nowhere to go but out of the way of the next.
 */
export function parseStepScore(source: string): StepScore {
  let beatsPerMinute = DEFAULT_TEMPO
  let gate = DEFAULT_GATE
  let swing = 0
  let voice = ''
  let grid = DEFAULT_GRID

  const sections: StepSection[] = []
  const raw: RawNote[] = []
  let current: { name: string; loop: number; repeat: number; startStep: number } | null = null
  let pending: RawNote[] = []
  let cursor = 0

  const closeSection = (): void => {
    if (!current) return
    for (let pass = 0; pass < current.repeat; pass += 1) {
      const offset = current.startStep + pass * current.loop
      for (const note of pending) raw.push({ ...note, step: offset + note.step })
    }
    sections.push({ ...current })
    cursor = current.startStep + current.loop * current.repeat
    current = null
    pending = []
  }

  const lines = source.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (!line || line.startsWith('#') || line.startsWith('(')) continue
    const where = `line ${index + 1}`

    const header = /^\[([^\]]+)\]\s*(.*)$/.exec(line)
    if (header) {
      closeSection()
      const [, name, rest] = header
      const loop = Number(/\bloop\s+(\d+)/.exec(rest)?.[1] ?? 16)
      const repeat = Number(/\brepeat\s+(\d+)/.exec(rest)?.[1] ?? 1)
      if (!Number.isFinite(loop) || loop <= 0) throw new StepScoreError(`${where}: bad loop length`)
      if (!Number.isFinite(repeat) || repeat <= 0) throw new StepScoreError(`${where}: bad repeat`)
      current = { name: name.trim(), loop, repeat, startStep: cursor }
      continue
    }

    const directive = /^(tempo|gate|swing|voice|grid)\s+(.+)$/.exec(line)
    if (directive) {
      const [, keyword, value] = directive
      if (keyword === 'voice') voice = value.trim()
      else {
        const amount = Number(value.replace('%', '').trim())
        if (!Number.isFinite(amount))
          throw new StepScoreError(`${where}: ${keyword} needs a number`)
        if (keyword === 'tempo') beatsPerMinute = amount
        if (keyword === 'gate') gate = amount
        if (keyword === 'swing') swing = amount
        if (keyword === 'grid') {
          if (!Number.isInteger(amount) || amount <= 0) {
            throw new StepScoreError(`${where}: grid must be a whole number of units per beat`)
          }
          if (sections.length || current) {
            throw new StepScoreError(`${where}: grid must be set before the first [section]`)
          }
          grid = amount
        }
      }
      continue
    }

    // Otherwise it is a note row: a name, then the steps it sounds on.
    const parts = line.split(/\s+/)
    const key = parseNoteName(parts[0])
    if (!current) throw new StepScoreError(`${where}: note row before any [section]`)
    for (const token of parts.slice(1)) {
      const accent = token.endsWith('*')
      const step = Number(accent ? token.slice(0, -1) : token)
      if (!Number.isInteger(step) || step < 0)
        throw new StepScoreError(`${where}: bad step "${token}"`)
      if (step >= current.loop) {
        throw new StepScoreError(
          `${where}: step ${step} is past the section's loop of ${current.loop}`
        )
      }
      pending.push({ key, step, accent })
    }
  }
  closeSection()

  return { beatsPerMinute, grid, gate, swing, voice, sections, ...schedule(raw, gate, swing, grid) }
}

/** Turns raw onsets into notes whose lengths respect one-voice-per-track. */
function schedule(
  raw: readonly RawNote[],
  gate: number,
  swing: number,
  grid: number
): { notes: ImportedNote[]; totalSteps: number } {
  const sorted = [...raw].sort((left, right) => left.step - right.step || left.key - right.key)
  const onsets = [...new Set(sorted.map((note) => note.step))].sort((left, right) => left - right)

  // Swing delays the offbeat sixteenths, leaving the downbeats where they are.
  // Expressed against sixteenths rather than the grid, so the same swing value
  // means the same thing however finely the score is written.
  const stepToBeats = (step: number): number => {
    const sixteenth = (step * 4) / grid
    const offbeat = Number.isInteger(sixteenth) && Math.abs(sixteenth % 2) === 1
    return step / grid + (offbeat ? swing / 100 / 4 : 0)
  }

  const notes = sorted.map((note) => {
    const index = onsets.indexOf(note.step)
    const nextStep = index + 1 < onsets.length ? onsets[index + 1] : note.step + grid
    const beat = stepToBeats(note.step)
    const span = stepToBeats(nextStep) - beat
    return {
      key: note.key,
      beat,
      beats: Math.max(1 / MP2K_GRID, (gate / 100) * span),
      velocity: note.accent ? ACCENT_VELOCITY : NORMAL_VELOCITY
    }
  })

  const totalSteps = onsets.length ? onsets[onsets.length - 1] + 1 : 0
  return { notes, totalSteps }
}
