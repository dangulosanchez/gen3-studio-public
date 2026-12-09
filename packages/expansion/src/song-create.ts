import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EmitFile } from './emit'
import { editMidiSource, readMidiSource, type MidiSourceNoteEdit } from '@gen3/rom-audio'
import { SONG_PATHS, readSongTable } from './songs'

/**
 * Registering a new song in a pokeemerald-expansion project.
 *
 * The project has no tool for this; people follow the decomp's tutorial, and
 * these are its steps as file edits. A song is four facts that must agree: its
 * `.mid` (the Makefile builds every one it finds), a `midi.cfg` line giving
 * mid2agb its voicegroup and options, a `song` line in `song_table.inc` whose
 * position is the song's id, and the `MUS_*` constant in `songs.h` naming that
 * id. `charmap.txt` repeats each constant's bytes for text, so it follows.
 *
 * The id is `END_MUS + 1`, the slot after the last music: inside the
 * `START_MUS`..`END_MUS` range that code such as the night-music table indexes
 * by, which a slot appended after the phonemes would not be. The phonemes that
 * held that slot and after move up one, in all three files. They are only ever
 * referred to relative to `PH_TRAP_BLEND` or by name, so nothing else moves.
 */
export interface NewSongPlan {
  readonly id: number
  readonly symbol: string
  readonly constant: string
  /** Project-relative, ready for `planEmit`. */
  readonly files: readonly EmitFile[]
}

const SONG_DEFINE = /^(#define[ \t]+)(\w+)([ \t]+)(\d+)\b(.*)$/

export function planNewSong(
  rootPath: string,
  request: { readonly name: string; readonly options: string; readonly midi: Uint8Array }
): NewSongPlan {
  const slug = request.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  if (!/^[a-z][a-z0-9_]*$/.test(slug))
    throw new Error('Name the song with letters and numbers, starting with a letter.')
  const symbol = `mus_${slug}`
  const constant = symbol.toUpperCase()
  const midiPath = `${SONG_PATHS.midiDirectory}/${symbol}.mid`
  if (!/^[\w\- ]+$/.test(request.options) || !/(^|\s)-G\w+/.test(request.options))
    throw new Error('A new song needs mid2agb options with a voicegroup (-G).')

  const table = readSongTable(rootPath)
  const headerPath = join(rootPath, SONG_PATHS.constants)
  const header = readFileSync(headerPath, 'utf8')
  const lines = header.split('\n')
  if (
    table.entries.some((entry) => entry.symbol === symbol) ||
    existsSync(join(rootPath, midiPath))
  )
    throw new Error(`${symbol} already exists in this project.`)
  if (lines.some((line) => SONG_DEFINE.exec(line)?.[2] === constant))
    throw new Error(`${constant} is already defined.`)

  const endAt = lines.findIndex((line) => SONG_DEFINE.exec(line)?.[2] === 'END_MUS')
  if (endAt < 0) throw new Error('songs.h has no numeric END_MUS, so there is no music range.')
  const end = Number(SONG_DEFINE.exec(lines[endAt])![4])
  const id = end + 1
  if (id > table.entries.length) throw new Error('END_MUS is past the end of the song table.')
  const width = (value: number, old: string): string => String(value).padStart(old.length, ' ')

  // Every song id at or after the new slot moves up one; sentinels are hex.
  const moved = new Map<string, number>()
  const renumbered = lines.map((line, index) => {
    const match = SONG_DEFINE.exec(line)
    if (!match) return line
    const value = Number(match[4])
    if (index === endAt) return `${match[1]}${match[2]}${match[3]}${width(id, match[4])}${match[5]}`
    if (value < id || value >= table.entries.length) return line
    moved.set(match[2], value + 1)
    return `${match[1]}${match[2]}${match[3]}${width(value + 1, match[4])}${match[5]}`
  })
  // After the last line of the music block, the blank lines before END_MUS.
  let insertAt = endAt
  while (insertAt > 0 && renumbered[insertAt - 1].trim() === '') insertAt--
  renumbered.splice(insertAt, 0, `#define ${constant.padEnd(27)} ${id}`)

  const tablePath = join(rootPath, SONG_PATHS.songTable)
  const tableSource = readFileSync(tablePath, 'utf8')
  const songLines = [...tableSource.matchAll(/^[ \t]*song[ \t]+\w+[^\n]*\n/gm)]
  const before = songLines[id] ?? songLines.at(-1)!
  const tableAt = songLines[id] ? before.index! : before.index! + before[0].length
  const tableText =
    tableSource.slice(0, tableAt) +
    `\tsong ${symbol}, MUSIC_PLAYER_BGM, 0\n` +
    tableSource.slice(tableAt)

  const configPath = join(rootPath, SONG_PATHS.midiConfig)
  const config = readFileSync(configPath, 'utf8')
  const configText = `${config}${config.endsWith('\n') ? '' : '\n'}${symbol}.mid: ${request.options.trim()}\n`

  const files: EmitFile[] = [
    { path: midiPath, contents: request.midi, mode: 'create' },
    { path: SONG_PATHS.midiConfig, contents: configText, mode: 'rewrite' },
    { path: SONG_PATHS.constants, contents: renumbered.join('\n'), mode: 'rewrite' },
    { path: SONG_PATHS.songTable, contents: tableText, mode: 'rewrite' }
  ]

  // charmap.txt spells each constant as two little-endian bytes for text.
  const charmapPath = join(rootPath, 'charmap.txt')
  if (existsSync(charmapPath)) {
    const bytes = (value: number): string =>
      [value & 255, value >> 8]
        .map((byte) => byte.toString(16).toUpperCase().padStart(2, '0'))
        .join(' ')
    const lastMusic = lines
      .map((line) => SONG_DEFINE.exec(line))
      .find((match) => match && match[2] !== 'END_MUS' && Number(match[4]) === end)?.[2]
    const charmap = readFileSync(charmapPath, 'utf8').split('\n')
    const out: string[] = []
    for (const line of charmap) {
      const match = /^(\w+)(\s*=\s*)[0-9A-Fa-f]{2} [0-9A-Fa-f]{2}(.*)$/.exec(line)
      const value = match ? moved.get(match[1]) : undefined
      out.push(value === undefined ? line : `${match![1]}${match![2]}${bytes(value)}${match![3]}`)
      if (match && match[1] === lastMusic) out.push(`${constant} = ${bytes(id)}`)
    }
    if (out.join('\n') !== charmap.join('\n'))
      files.push({ path: 'charmap.txt', contents: out.join('\n'), mode: 'rewrite' })
  }

  return { id, symbol, constant, files }
}

/**
 * A new song's MIDI: a conductor track with metre, tempo and loop markers,
 * then one track per part holding only its program change, volume and pan.
 * mid2agb emits nothing for a part until it has notes; Studio's draft still
 * shows it as a part to write into. 24 ticks per beat, the game's own grid.
 */
export function blankSongMidi(request: {
  readonly beatsPerMinute: number
  readonly loopBeats: number
  readonly voices: readonly number[]
}): Uint8Array {
  const division = 24
  const end = Math.round(request.loopBeats * division)
  const vlq = (value: number): number[] => {
    const out = [value & 127]
    while ((value = Math.floor(value / 128))) out.unshift((value & 127) | 128)
    return out
  }
  const chunk = (events: readonly (readonly [number, readonly number[]])[]): number[] => {
    const payload: number[] = []
    let tick = 0
    for (const [at, message] of events) {
      payload.push(...vlq(at - tick), ...message)
      tick = at
    }
    payload.push(...vlq(end - tick), 0xff, 0x2f, 0)
    const length = payload.length
    return [
      0x4d,
      0x54,
      0x72,
      0x6b,
      length >>> 24,
      (length >> 16) & 255,
      (length >> 8) & 255,
      length & 255,
      ...payload
    ]
  }
  const tempo = Math.round(60_000_000 / request.beatsPerMinute)
  const conductor = chunk([
    [0, [0xff, 0x58, 4, 4, 2, 24, 8]],
    [0, [0xff, 0x51, 3, tempo >> 16, (tempo >> 8) & 255, tempo & 255]],
    [0, [0xff, 0x06, 1, 0x5b]],
    [end, [0xff, 0x06, 1, 0x5d]]
  ])
  const parts = request.voices.map((voice, channel) =>
    chunk([
      [0, [0xc0 | channel, voice]],
      [0, [0xb0 | channel, 7, 100]],
      [0, [0xb0 | channel, 10, 64]]
    ])
  )
  const count = parts.length + 1
  return Uint8Array.from([
    0x4d,
    0x54,
    0x68,
    0x64,
    0,
    0,
    0,
    6,
    0,
    1,
    count >> 8,
    count & 255,
    0,
    division,
    ...conductor,
    ...parts.flat()
  ])
}

/**
 * An outside MIDI made ready for mid2agb, changed only where it must be.
 *
 * The file is the person's own: notes, programs, controllers and metadata are
 * kept byte for byte. A file with no tempo gets MIDI's own default, 120, said
 * out loud; one with no `[`/`]` loop markers gets them around the whole song
 * (rounded up to a bar) only when asked, since mid2agb otherwise plays it once.
 * What mid2agb or the game cannot take is refused with the reason.
 */
export function prepareImportedMidi(
  input: Uint8Array,
  options: { readonly loop: boolean }
): {
  readonly bytes: Uint8Array
  readonly parts: number
  readonly notes: number
  readonly notices: string[]
} {
  const source = readMidiSource(input)
  const notices = [...source.warnings]
  const events = source.tracks.flatMap((track, index) =>
    track.events.map((event) => ({ ...event, track: index }))
  )
  const parts = new Set(
    events
      .filter((event) => event.message[0] >> 4 === 9 && event.message[2] > 0)
      .map((event) => `${event.track}:${event.message[0] & 15}`)
  ).size
  if (parts === 0) throw new Error('This MIDI file has no notes.')
  if (parts > 10)
    throw new Error(
      `This MIDI file has ${parts} parts (track and channel pairs with notes); the music player sounds at most ten. Merge or drop parts first.`
    )
  const meta = (type: number): typeof events =>
    events.filter((event) => event.message[0] === 0xff && event.message[1] === type)
  const conductor = source.tracks[0].events
  const edits: MidiSourceNoteEdit[] = []
  if (!conductor.some((event) => event.message[0] === 0xff && event.message[1] === 0x51)) {
    if (meta(0x51).length > 0)
      throw new Error(
        'This MIDI file keeps its tempo outside the first track, where mid2agb reads it.'
      )
    edits.push({
      id: 'import:tempo',
      event: { track: 0, tick: 0, message: [0xff, 0x51, 3, 0x07, 0xa1, 0x20] }
    })
    notices.push('No tempo in the file; it plays at MIDI’s default, 120 BPM.')
  }
  const marked = conductor.some(
    (event) =>
      event.message[0] === 0xff &&
      event.message[1] >= 1 &&
      event.message[1] <= 7 &&
      event.message.length === 4 &&
      (event.message[3] === 0x5b || event.message[3] === 0x5d)
  )
  if (options.loop && !marked) {
    const bar = source.division * 4
    const end = Math.max(bar, Math.ceil(Math.max(...events.map((event) => event.tick)) / bar) * bar)
    edits.push(
      { id: 'import:loop-start', event: { track: 0, tick: 0, message: [0xff, 0x06, 1, 0x5b] } },
      { id: 'import:loop-end', event: { track: 0, tick: end, message: [0xff, 0x06, 1, 0x5d] } }
    )
    notices.push(`Loops the whole song: ${end / source.division} beats.`)
  } else if (!marked) notices.push('No loop markers: the song plays once and stops.')
  if (source.division % 24 !== 0)
    notices.push(
      `${source.division} ticks per beat is not a multiple of the game's 24, so the studio cannot move notes by exact game ticks.`
    )
  return {
    bytes: edits.length > 0 ? editMidiSource(source, edits) : source.bytes.slice(),
    parts,
    notes: source.notes.length,
    notices
  }
}
