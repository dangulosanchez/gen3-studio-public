export interface SongSection {
  readonly id: string
  readonly name: string
  readonly startTick: number
  readonly endTick: number
}
/** How one imported section relates to the markers the score already has. */
export interface SectionImportRow {
  readonly section: SongSection
  /** `duplicate` is already present exactly; `conflict` would collide with a marker that is. */
  readonly status: 'new' | 'duplicate' | 'conflict'
  readonly detail: string
}

export interface SectionImportPlan {
  /** Problems with the file itself. Any one of them means nothing is applied. */
  readonly errors: readonly string[]
  readonly rows: readonly SectionImportRow[]
}

const MAX_SECTIONS = 128

/** Bars as the ribbon and the marker list print them: 1-based, end inclusive. */
export function sectionBars(section: SongSection, ticksPerBar: number): string {
  return `bars ${1 + section.startTick / ticksPerBar}–${Math.ceil(section.endTick / ticksPerBar)}`
}

/**
 * Reads a sections file and says what importing it would do, before anything changes.
 *
 * The file is the same `SongSection[]` the editor stores: native MP2K ticks,
 * not the MIDI's own resolution. A section is compared with the markers already
 * on the score: an exact copy is a duplicate and is skipped; one that shares an
 * id, a range under another name, or part of a range with an existing marker is
 * a conflict, and nothing existing is replaced unless the person asks for it.
 */
export function planSectionImport(
  text: string,
  existing: readonly SongSection[],
  songEnd: number,
  ticksPerBar: number
): SectionImportPlan {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return {
      errors: [`This is not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
      rows: []
    }
  }
  if (!Array.isArray(value)) {
    return {
      errors: ['Expected a JSON array of sections ({ id, name, startTick, endTick }).'],
      rows: []
    }
  }
  return planSectionEntries(value, existing, songEnd, ticksPerBar)
}

/** MP2K's beat, which every section tick is counted in. */
const SECTION_TICKS_PER_BEAT = 24

/**
 * A MIDI file's marker events as sections: each runs from its marker to the next,
 * and the last to the end of the score.
 *
 * Section-map writers often append the range to the name ("Chorus [bars 53-68]");
 * that repeats what the marker's position already says, so it is dropped.
 */
export function sectionsFromMarkers(
  markers: readonly { readonly beat: number; readonly text: string }[],
  songEnd: number
): { name: string; startTick: number; endTick: number }[] {
  const points = markers
    .map((marker) => ({
      name: marker.text.replace(/\s*\[bars?\s*\d+\s*[-–]\s*\d+\]\s*$/i, '').trim(),
      tick: Math.round(marker.beat * SECTION_TICKS_PER_BEAT)
    }))
    .filter((point) => point.name && point.tick < songEnd)
  // Two markers on one tick name one place; the later one wins, as it would on screen.
  const byTick = new Map(points.map((point) => [point.tick, point.name]))
  const ticks = [...byTick.keys()].sort((a, b) => a - b)
  return ticks.map((tick, index) => ({
    name: byTick.get(tick)!.slice(0, 60),
    startTick: tick,
    endTick: ticks[index + 1] ?? songEnd
  }))
}

/** The plan for sections already parsed, from a JSON file or a MIDI's markers. */
export function planSectionEntries(
  value: readonly unknown[],
  existing: readonly SongSection[],
  songEnd: number,
  ticksPerBar: number
): SectionImportPlan {
  const errors: string[] = []
  const incoming: SongSection[] = []
  const lastBar = Math.ceil(songEnd / ticksPerBar)
  value.forEach((entry: unknown, index) => {
    const at = `Section ${index + 1}`
    if (!entry || typeof entry !== 'object') {
      errors.push(`${at} is not an object.`)
      return
    }
    const raw = entry as Record<string, unknown>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name || name.length > 60) {
      errors.push(`${at} needs a name of 1–60 characters.`)
      return
    }
    const { startTick, endTick } = raw
    if (
      !Number.isSafeInteger(startTick) ||
      !Number.isSafeInteger(endTick) ||
      (startTick as number) < 0 ||
      (endTick as number) <= (startTick as number)
    ) {
      errors.push(
        `${at} (${name}) needs whole-number ticks with startTick ≥ 0 and endTick > startTick.`
      )
      return
    }
    if ((endTick as number) > songEnd) {
      errors.push(
        `${at} (${name}) ends at bar ${Math.ceil((endTick as number) / ticksPerBar)}, past the score's last bar ${lastBar}.`
      )
      return
    }
    if (raw.id !== undefined && (typeof raw.id !== 'string' || raw.id.length === 0)) {
      errors.push(`${at} (${name}) has an id that is not a string.`)
      return
    }
    incoming.push({
      id: typeof raw.id === 'string' ? raw.id : crypto.randomUUID(),
      name,
      startTick: startTick as number,
      endTick: endTick as number
    })
  })
  const ids = new Set<string>()
  for (const section of incoming) {
    if (ids.has(section.id)) errors.push(`Two sections share the id ${section.id}.`)
    ids.add(section.id)
  }
  if (errors.length > 0) return { errors, rows: [] }

  const rows = incoming.map((section): SectionImportRow => {
    const same = existing.find(
      (s) =>
        s.name === section.name &&
        s.startTick === section.startTick &&
        s.endTick === section.endTick
    )
    if (same) return { section, status: 'duplicate', detail: `already marked as ${same.name}` }
    const colliding = existing.filter(
      (s) => s.id === section.id || (s.startTick < section.endTick && section.startTick < s.endTick)
    )
    if (colliding.length > 0) {
      return {
        section,
        status: 'conflict',
        detail: `overlaps ${colliding.map((s) => `${s.name} (${sectionBars(s, ticksPerBar)})`).join(', ')}`
      }
    }
    return { section, status: 'new', detail: '' }
  })
  return { errors: [], rows }
}

/**
 * The markers after an import. Existing markers are kept unless `replace` is set,
 * in which case the ones the conflicting imports collide with give way to them.
 * Returns null when the result would pass the editor's 128-marker limit.
 */
export function applySectionImport(
  existing: readonly SongSection[],
  plan: SectionImportPlan,
  replace: boolean
): SongSection[] | null {
  const adding = plan.rows.filter(
    (row) => row.status === 'new' || (replace && row.status === 'conflict')
  )
  const displaced = (s: SongSection): boolean =>
    replace &&
    plan.rows.some(
      (row) =>
        row.status === 'conflict' &&
        (s.id === row.section.id ||
          (s.startTick < row.section.endTick && row.section.startTick < s.endTick))
    )
  const next = [...existing.filter((s) => !displaced(s)), ...adding.map((row) => row.section)].sort(
    (a, b) => a.startTick - b.startTick
  )
  return next.length > MAX_SECTIONS ? null : next
}

export function readSections(storage: Pick<Storage, 'getItem'>, key: string): SongSection[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(`daw.sections.v1:${key}`) ?? '[]')
    if (!Array.isArray(value)) return []
    return value
      .filter(
        (s): s is SongSection =>
          s &&
          typeof s.id === 'string' &&
          typeof s.name === 'string' &&
          s.name.length > 0 &&
          s.name.length <= 60 &&
          Number.isSafeInteger(s.startTick) &&
          s.startTick >= 0 &&
          Number.isSafeInteger(s.endTick) &&
          s.endTick > s.startTick
      )
      .slice(0, 128)
  } catch {
    return []
  }
}
