import { describe, expect, it } from 'vitest'
import { StepScoreError, parseNoteName, parseStepScore } from './step-score'

describe('parseNoteName', () => {
  it('reads the pitches the bass part uses', () => {
    expect(parseNoteName('A1')).toBe(33)
    expect(parseNoteName('Bb1')).toBe(34)
    expect(parseNoteName('D2')).toBe(38)
    expect(parseNoteName('C3')).toBe(48)
    expect(parseNoteName('C4')).toBe(60)
  })

  it('accepts both spellings of an accidental', () => {
    expect(parseNoteName('B♭1')).toBe(parseNoteName('Bb1'))
    expect(parseNoteName('A♯1')).toBe(parseNoteName('A#1'))
    expect(parseNoteName('A#1')).toBe(parseNoteName('Bb1'))
  })

  it('rejects anything that is not a pitch', () => {
    expect(() => parseNoteName('H2')).toThrow(StepScoreError)
    expect(() => parseNoteName('Bb')).toThrow(StepScoreError)
  })
})

describe('parseStepScore', () => {
  // The pattern exactly as the sketchpad emitted it.
  const source = `
tempo 162
gate 62

[riff] loop 32 repeat 2
Bb1  0* 8* 17
D2   3 11 19
A1   5 14* 22*
`

  it('keeps every onset exactly where it was written', () => {
    const score = parseStepScore(source)
    const firstPass = score.notes.filter((note) => note.beat < 8).map((note) => note.beat * 4)

    expect(firstPass).toEqual([0, 3, 5, 8, 11, 14, 17, 19, 22])
  })

  it('does not average or quantise uneven cells', () => {
    // Cells here are 3+2+3, 3+3+2 and 2+3+2. An earlier version replaced them
    // with their median, which silently rewrote what the author played.
    const steps = parseStepScore(source).notes.map((note) => note.beat * 4)
    const gaps = steps.slice(1, 9).map((step, index) => step - steps[index])

    expect(gaps).toEqual([3, 2, 3, 3, 3, 3, 2, 3])
  })

  it('repeats a section by its loop length, not by its last note', () => {
    const score = parseStepScore(source)
    const steps = score.notes.map((note) => note.beat * 4)

    expect(steps).toHaveLength(18)
    expect(steps.slice(9)).toEqual([32, 35, 37, 40, 43, 46, 49, 51, 54])
  })

  it('marks accents with a higher velocity', () => {
    const score = parseStepScore(source)
    const byStep = new Map(score.notes.map((note) => [note.beat * 4, note.velocity]))

    expect(byStep.get(0)).toBeGreaterThan(byStep.get(3)!)
    expect(byStep.get(14)).toBeGreaterThan(byStep.get(5)!)
    expect(byStep.get(17)).toBe(byStep.get(3))
  })

  it('runs each note to the next onset, scaled by gate', () => {
    const score = parseStepScore(source)
    const [first, second] = score.notes

    // 3 steps to the next onset is 0.75 beats; 62% of that is 0.465.
    expect(first.beats).toBeCloseTo(0.465, 5)
    expect(second.beats).toBeCloseTo(0.31, 5)
  })

  it('leaves no overlapping notes, as one track can only hold one voice', () => {
    const score = parseStepScore(source)
    for (let index = 1; index < score.notes.length; index += 1) {
      const previous = score.notes[index - 1]
      expect(previous.beat + previous.beats).toBeLessThanOrEqual(score.notes[index].beat + 1e-9)
    }
  })

  it('places sections one after another', () => {
    const score = parseStepScore(`
[a] loop 16 repeat 2
C2 0
[b] loop 8 repeat 1
D2 0
`)
    expect(score.sections.map((section) => [section.name, section.startStep])).toEqual([
      ['a', 0],
      ['b', 32]
    ])
    expect(score.notes.map((note) => note.beat * 4)).toEqual([0, 16, 32])
  })

  it('delays offbeat steps when swung', () => {
    const straight = parseStepScore('[a] loop 8 repeat 1\nC2 0 1')
    const swung = parseStepScore('swing 50\n[a] loop 8 repeat 1\nC2 0 1')

    expect(straight.notes[1].beat).toBeCloseTo(0.25, 5)
    expect(swung.notes[1].beat).toBeCloseTo(0.375, 5)
    expect(swung.notes[0].beat).toBe(0)
  })

  it('divides a beat into thirds when the grid is the engine tick', () => {
    // Three even notes across two beats land on 16-tick boundaries. There is no
    // sixteenth that falls there, so this figure is unwritable at grid 4 — the
    // reason `grid` exists at all.
    const score = parseStepScore(`
grid 24
[riff] loop 96 repeat 2
Bb1  0* 48*
D2   16 64
A1   32 80
`)
    const beats = score.notes.map((note) => note.beat)

    expect(score.grid).toBe(24)
    expect(beats).toEqual([0, 2 / 3, 4 / 3, 2, 8 / 3, 10 / 3, 4, 14 / 3, 16 / 3, 6, 20 / 3, 22 / 3])

    // Perfectly even: every gap identical, which is the whole point.
    const gaps = beats.slice(1).map((beat, index) => beat - beats[index])
    for (const gap of gaps) expect(gap).toBeCloseTo(2 / 3, 10)
  })

  it('keeps a sixteenth score meaning the same thing when no grid is given', () => {
    const score = parseStepScore('[a] loop 16 repeat 1\nC2 0 4 8 12')
    expect(score.grid).toBe(4)
    expect(score.notes.map((note) => note.beat)).toEqual([0, 1, 2, 3])
  })

  it('refuses a grid set after notes have been placed', () => {
    expect(() => parseStepScore('[a] loop 8 repeat 1\nC2 0\ngrid 24')).toThrow(
      /before the first \[section\]/
    )
  })

  it('refuses a step that falls outside its own section', () => {
    expect(() => parseStepScore('[a] loop 8 repeat 1\nC2 9')).toThrow(/past the section/)
  })

  it('refuses a note row that has no section', () => {
    expect(() => parseStepScore('C2 0')).toThrow(/before any \[section\]/)
  })
})
