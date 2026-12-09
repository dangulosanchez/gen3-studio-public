import { describe, expect, it } from 'vitest'
import { editMidiSource, readMidiSource } from '@gen3/rom-audio'
import { exampleMidi } from '../../rom-audio/src/midi-test-fixture'
import { blankSongMidi, prepareImportedMidi } from './song-create'

const events = (bytes: Uint8Array): string[] =>
  readMidiSource(bytes).tracks.flatMap((track, index) =>
    track.events.map((event) => `${index}@${event.tick}:${[...event.message].join(',')}`)
  )

describe('an outside MIDI made ready for mid2agb', () => {
  it('keeps every event and adds loop markers only when asked', () => {
    const input = exampleMidi()
    const once = prepareImportedMidi(input, { loop: false })
    expect(once.bytes).toEqual(input)
    expect(once.notices.join(' ')).toMatch(/plays once/)
    const looped = prepareImportedMidi(input, { loop: true })
    expect(looped.parts).toBe(4)
    expect(looped.notes).toBe(readMidiSource(input).notes.length)
    const added = events(looped.bytes).filter((event) => !events(input).includes(event))
    const end =
      480 *
      4 *
      Math.ceil(
        Math.max(...readMidiSource(input).tracks.flatMap((t) => t.events.map((e) => e.tick))) /
          (480 * 4)
      )
    // End of track moves out to the loop's end with it.
    expect(added).toEqual(['0@0:255,6,1,91', `0@${end}:255,6,1,93`, `0@${end}:255,47,0`])
    expect(
      events(input).every(
        (event) => events(looped.bytes).includes(event) || event.includes(':255,47,0')
      )
    ).toBe(true)
  })
  it('leaves a file that already loops alone', () => {
    const input = prepareImportedMidi(exampleMidi(), { loop: true }).bytes
    expect(prepareImportedMidi(input, { loop: true }).bytes).toEqual(input)
  })
  it('gives a file with no tempo 120 and refuses what cannot play', () => {
    const blank = blankSongMidi({ beatsPerMinute: 90, loopBeats: 4, voices: [0] })
    expect(() => prepareImportedMidi(blank, { loop: false })).toThrow(/no notes/)
    const eleven = readMidiSource(
      blankSongMidi({ beatsPerMinute: 90, loopBeats: 4, voices: Array(11).fill(0) })
    )
    const crowded = editMidiSource(
      eleven,
      eleven.tracks.slice(1).map((_, index) => ({
        id: `${index + 1}:9`,
        insert: { track: index + 1, channel: index, key: 60, velocity: 90, tick: 0, duration: 24 }
      }))
    )
    expect(() => prepareImportedMidi(crowded, { loop: false })).toThrow(/11 parts/)
    // One track, one note, no tempo: format 0 at 96 ticks per beat.
    const track = [0, 0x90, 60, 100, 96, 0x80, 60, 0, 0, 0xff, 0x2f, 0]
    const bare = Uint8Array.from([
      ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96],
      ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]
    ])
    const ready = prepareImportedMidi(bare, { loop: false })
    expect(ready.notices.join(' ')).toMatch(/120 BPM/)
    expect(events(ready.bytes)).toContain('0@0:255,81,3,7,161,32')
  })
})
