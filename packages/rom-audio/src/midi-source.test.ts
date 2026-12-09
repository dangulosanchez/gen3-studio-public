import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readMidiSource, editMidiSource } from './midi-source'

function fixture(): Uint8Array {
  // Running status, a loop marker, proprietary controller, pitch bend and SysEx.
  const track = [
    0, 0xff, 1, 1, 91, 0, 0xb0, 20, 7, 0, 0xe0, 0, 65, 0, 0x90, 60, 96, 24, 60, 0, 0, 0xf0, 2, 1,
    0xf7, 0, 0xff, 1, 1, 93, 0, 0xff, 0x2f, 0
  ]
  return Uint8Array.from([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    0,
    24,
    77,
    84,
    114,
    107,
    0,
    0,
    0,
    track.length,
    ...track
  ])
}
const musical = (bytes: Uint8Array): number[][] =>
  readMidiSource(bytes).tracks[0].events.map((event) => [event.tick, ...event.message])

describe('source-preserving MIDI note edits', () => {
  it('appends a part as a new track without touching the existing one', () => {
    const source = readMidiSource(fixture())
    const bytes = editMidiSource(source, [
      { id: '1:track', appendTrack: { track: 1, channel: 3, program: 17 } },
      {
        id: '1:5',
        insert: { track: 1, channel: 3, key: 64, velocity: 90, tick: 12, duration: 6 }
      }
    ])
    const edited = readMidiSource(bytes)
    expect(new DataView(bytes.buffer).getUint16(8)).toBe(1)
    expect(edited.tracks).toHaveLength(2)
    expect(musical(bytes)).toEqual(musical(fixture()))
    expect(edited.tracks[1].events.map((event) => [event.tick, ...event.message])).toEqual([
      [0, 0xc3, 17],
      [12, 0x93, 64, 90],
      [18, 0x83, 64, 0],
      [18, 0xff, 0x2f, 0]
    ])
    expect(() =>
      editMidiSource(source, [{ id: '2:track', appendTrack: { track: 2, channel: 3, program: 1 } }])
    ).toThrow(/part addition/)
  })
  it('moves, removes and rewrites meta events, and inserts new ones', () => {
    const source = readMidiSource(fixture())
    // Fixture events: 0 text "[", 1 CC20, 2 bend, 3 note on, 4 note off, 5 SysEx, 6 text "]", 7 end.
    const edited = musical(
      editMidiSource(source, [
        { id: '0:6', tick: 48 },
        { id: '0:0', remove: true },
        { id: 'tempo', event: { track: 0, tick: 0, message: [0xff, 0x51, 3, 7, 0xa1, 0x20] } }
      ])
    )
    expect(edited).toContainEqual([48, 0xff, 1, 1, 93])
    expect(edited).toContainEqual([0, 0xff, 0x51, 3, 7, 0xa1, 0x20])
    expect(edited.some((event) => event[1] === 0xff && event[4] === 91)).toBe(false)
    expect(edited.at(-1)).toEqual([48, 0xff, 0x2f, 0])
    expect(() => editMidiSource(source, [{ id: '0:7', tick: 4 }])).toThrow(/end of a MIDI track/)
    expect(() => editMidiSource(source, [{ id: '0:6', data: [2, 1, 93] }])).toThrow(/Invalid/)
  })
  it('rewrites only the data of a controller or program message', () => {
    const source = readMidiSource(fixture())
    const edited = musical(editMidiSource(source, [{ id: '0:1', data: [20, 9] }]))
    expect(edited[1]).toEqual([0, 0xb0, 20, 9])
    expect(edited.filter((_, index) => index !== 1)).toEqual(
      musical(fixture()).filter((_, index) => index !== 1)
    )
    const note = source.notes[0]
    expect(() => editMidiSource(source, [{ id: note.id, data: [61, 96] }])).toThrow(/new data/)
    expect(() => editMidiSource(source, [{ id: '0:1', data: [9] }])).toThrow(/Invalid/)
  })
  it('copies Buffer views without their backing offset or aliasing', () => {
    const buffer = Buffer.concat([Buffer.alloc(17), Buffer.from(fixture())]).subarray(17)
    const source = readMidiSource(buffer)
    buffer[0] = 0
    expect(editMidiSource(source, [])).toEqual(fixture())
  })
  it('returns byte-identical files for no edits and unchanged values', () => {
    const source = readMidiSource(fixture())
    expect(editMidiSource(source, [])).toEqual(fixture())
    expect(
      editMidiSource(source, [
        { id: source.notes[0].id, key: 60, velocity: 96, tick: 0, duration: 24 }
      ])
    ).toEqual(fixture())
  })
  it('edits a running-status note and retains every non-note event and its time', () => {
    const source = readMidiSource(fixture())
    const output = editMidiSource(source, [
      { id: source.notes[0].id, key: 48, velocity: 80, tick: 6, duration: 12 }
    ])
    const parsed = readMidiSource(output)
    expect(parsed.notes[0]).toMatchObject({ key: 48, velocity: 80, tick: 6, duration: 12 })
    const other = (events: number[][]): number[][] => events.filter((event) => event[1] >> 4 !== 9)
    expect(other(musical(output))).toEqual(other(musical(fixture())))
    expect(source.bytes).toEqual(fixture())
  })
  it('inserts and deletes notes while retaining loop markers, controllers and SysEx', () => {
    const source = readMidiSource(fixture())
    const insert = {
      id: '0:100',
      insert: { track: 0, channel: 0, key: 60, velocity: 80, tick: 24, duration: 12 }
    }
    const output = editMidiSource(source, [insert])
    expect(readMidiSource(output).notes).toHaveLength(2)
    const metadata = (bytes: Uint8Array): number[][] =>
      musical(bytes).filter(
        (event) => event[1] >> 4 !== 8 && event[1] >> 4 !== 9 && event[2] !== 0x2f
      )
    expect(metadata(output)).toEqual(metadata(fixture()))
    expect(editMidiSource(source, [{ ...insert, remove: true }])).toEqual(fixture())
    expect(
      readMidiSource(editMidiSource(source, [{ id: source.notes[0].id, remove: true }])).notes
    ).toHaveLength(0)
    expect(() => editMidiSource(source, [{ ...insert, tick: 12 }])).toThrow(/ambiguous/)
  })
  it('rejects malformed input and stale or invalid note edits', () => {
    expect(() => readMidiSource(fixture().subarray(0, 20))).toThrow(/Truncated/)
    const source = readMidiSource(fixture())
    expect(() => editMidiSource(source, [{ id: 'missing', key: 12 }])).toThrow(/missing/)
    expect(() => editMidiSource(source, [{ id: source.notes[0].id, velocity: 0 }])).toThrow(
      /Invalid/
    )
  })
})

const root = process.env.GEN3_EXPANSION_PROJECT
it.skipIf(!root)('preserves the entire expansion MIDI corpus, including unknown events', () => {
  const directory = join(root!, 'sound/songs/midi')
  const paths = readdirSync(directory).filter((file) => file.endsWith('.mid'))
  expect(paths.length).toBeGreaterThan(100)
  let changed = 0
  for (const file of paths) {
    const input = new Uint8Array(readFileSync(join(directory, file)))
    let source: ReturnType<typeof readMidiSource>
    try {
      source = readMidiSource(input)
    } catch (error) {
      throw new Error(`${file}: ${error}`)
    }
    expect(editMidiSource(source, []), file).toEqual(input)
    const note = source.notes[0]
    if (!note) continue
    const edited = readMidiSource(
      editMidiSource(source, [
        { id: note.id, velocity: note.velocity === 127 ? 126 : note.velocity + 1 }
      ])
    )
    const untouched = (doc: typeof source): unknown =>
      doc.tracks.map((track) =>
        track.events
          .filter((event) => event.id !== note.id)
          .map((event) => [event.tick, ...event.message])
      )
    expect(untouched(edited), file).toEqual(untouched(source))
    expect(edited.notes.length, file).toBe(source.notes.length)
    changed++
  }
  expect(changed).toBeGreaterThan(100)
})
