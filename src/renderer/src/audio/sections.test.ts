import { describe, expect, it } from 'vitest'
import {
  applySectionImport,
  planSectionEntries,
  planSectionImport,
  readSections,
  sectionBars,
  sectionsFromMarkers
} from './sections'
it('loads valid local markers and rejects malformed or corrupt storage', () => {
  const valid = { id: 'a', name: 'Intro', startTick: 0, endTick: 96 }
  expect(
    readSections(
      { getItem: () => JSON.stringify([valid, { ...valid, endTick: -1 }, { ...valid, name: 7 }]) },
      'song'
    )
  ).toEqual([valid])
  expect(readSections({ getItem: () => '{bad' }, 'song')).toEqual([])
})

describe('importing a sections file', () => {
  const bar = 96
  const intro = { id: 'i', name: 'Intro', startTick: 0, endTick: 4 * bar }
  const verse = { id: 'v', name: 'Verse', startTick: 4 * bar, endTick: 20 * bar }
  const file = (sections: unknown): string => JSON.stringify(sections)

  it('previews every section against an empty score as new', () => {
    const plan = planSectionImport(file([intro, verse]), [], 141 * bar, bar)
    expect(plan.errors).toEqual([])
    expect(
      plan.rows.map((row) => [row.section.name, row.status, sectionBars(row.section, bar)])
    ).toEqual([
      ['Intro', 'new', 'bars 1–4'],
      ['Verse', 'new', 'bars 5–20']
    ])
    expect(applySectionImport([], plan, false)).toEqual([intro, verse])
  })

  it('keeps existing markers, skips exact copies and holds back conflicts until asked', () => {
    const mine = { id: 'mine', name: 'My verse', startTick: 8 * bar, endTick: 12 * bar }
    const plan = planSectionImport(file([intro, verse]), [intro, mine], 141 * bar, bar)
    expect(plan.rows.map((row) => row.status)).toEqual(['duplicate', 'conflict'])
    expect(plan.rows[1]!.detail).toContain('My verse (bars 9–12)')
    // Default: nothing existing is touched and the conflict is not added.
    expect(applySectionImport([intro, mine], plan, false)).toEqual([intro, mine])
    // Only when asked does the conflicting marker give way.
    expect(applySectionImport([intro, mine], plan, true)).toEqual([intro, verse])
  })

  it('refuses a file it cannot apply whole, and says why', () => {
    expect(planSectionImport('{', [], 96, 96).errors[0]).toContain('not valid JSON')
    expect(planSectionImport(file({ sections: [] }), [], 96, 96).errors[0]).toContain('JSON array')
    const bad = planSectionImport(
      file([
        { name: '', startTick: 0, endTick: 96 },
        { name: 'Late', startTick: 96, endTick: 400 },
        intro,
        intro
      ]),
      [],
      2 * bar,
      bar
    )
    expect(bad.rows).toEqual([])
    expect(bad.errors).toEqual([
      'Section 1 needs a name of 1–60 characters.',
      "Section 2 (Late) ends at bar 5, past the score's last bar 2.",
      "Section 3 (Intro) ends at bar 4, past the score's last bar 2.",
      "Section 4 (Intro) ends at bar 4, past the score's last bar 2."
    ])
  })
})

describe("sections from a MIDI file's markers", () => {
  it('runs each marker to the next and drops a trailing bar note from the name', () => {
    const sections = sectionsFromMarkers(
      [
        { beat: 0, text: 'Guitar intro [bars 1-4]' },
        { beat: 16, text: 'Opening verse [bars 5-20]' },
        { beat: 528, text: 'Coda - exposed lead [bars 133-141]' }
      ],
      141 * 96
    )
    expect(sections).toEqual([
      { name: 'Guitar intro', startTick: 0, endTick: 384 },
      { name: 'Opening verse', startTick: 384, endTick: 12672 },
      { name: 'Coda - exposed lead', startTick: 12672, endTick: 13536 }
    ])
    const plan = planSectionEntries(sections, [], 141 * 96, 96)
    expect(plan.errors).toEqual([])
    expect(plan.rows.map((row) => sectionBars(row.section, 96))).toEqual([
      'bars 1–4',
      'bars 5–132',
      'bars 133–141'
    ])
  })

  it('ignores markers past the end and lets a later name win on a shared tick', () => {
    expect(
      sectionsFromMarkers(
        [
          { beat: 0, text: 'A' },
          { beat: 0, text: 'B' },
          { beat: 8, text: 'Beyond' }
        ],
        96
      )
    ).toEqual([{ name: 'B', startTick: 0, endTick: 96 }])
  })
})
