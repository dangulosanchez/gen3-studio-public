import { describe, expect, it } from 'vitest'
import type { SongBundle } from './bundle'
import {
  packNotes,
  packSongBundle,
  sameScheduleStructure,
  sortScheduleNotes,
  unpackNotes,
  unpackSongBundle
} from './bundle-wire'
import type { ControlChange } from './sequencer'

function song(overrides: Partial<SongBundle> = {}): SongBundle {
  return {
    songId: 7,
    loopTicks: 384,
    loopStartTicks: 96,
    ticksPerBeat: 24,
    trackCount: 3,
    reverb: 40,
    tempoChanges: [
      { tick: 0, beatsPerMinute: 120 },
      { tick: 192, beatsPerMinute: 97.5 }
    ],
    controlChanges: [
      { track: 0, tick: 0, kind: 'volume', value: 100 },
      { track: 1, tick: 12, kind: 'pan', value: -30 },
      { track: 2, tick: 48, kind: 'echoLength', value: 5 },
      { track: 2, tick: 60, kind: 'priority', value: 20 }
    ],
    notes: [
      { track: 0, tick: 0, gateTicks: 12, velocity: 100, key: 60, voiceRef: 0, eventId: 'rom:0:1' },
      { track: 1, tick: 6, gateTicks: 1, velocity: 1, voiceRef: 1 },
      { track: 2, tick: 6, gateTicks: 300, velocity: 127, key: 0, voiceRef: 0, eventId: '' }
    ],
    auditionVoices: [{ track: 0, key: 60, voiceRef: 0 }],
    voices: [],
    samples: [{ data: new Int8Array([1, -2, 3]), sampleRate: 13379, loopStart: null }],
    waveTables: [new Uint8Array(16)],
    ...overrides
  }
}

describe('bundles on the wire to the audio thread', () => {
  it('arrives as the bundle that was sent', () => {
    const original = song()
    const { bundle } = packSongBundle(original)
    const arrived = unpackSongBundle(structuredClone(bundle))
    expect(arrived).toEqual(original)
    // An absent key or event id stays absent rather than becoming undefined.
    expect('key' in arrived.notes[1]).toBe(false)
    expect('eventId' in arrived.notes[1]).toBe(false)
    expect(arrived.notes[2].eventId).toBe('')
  })

  it('leaves behind what the synth never reads', () => {
    const withSource: ControlChange = {
      track: 0,
      tick: 0,
      kind: 'volume',
      value: 90,
      source: { blockOffset: 0x1234, eventIndex: 3 }
    }
    const arrived = unpackSongBundle(packSongBundle(song({ controlChanges: [withSource] })).bundle)
    expect(arrived.controlChanges).toEqual([{ track: 0, tick: 0, kind: 'volume', value: 90 }])
  })

  it('transfers its own columns, and samples only when asked and only whole buffers', () => {
    const shared = new ArrayBuffer(8)
    const bundle = song({
      samples: [
        { data: new Int8Array(4), sampleRate: 1, loopStart: 0 },
        { data: new Int8Array(shared, 2, 4), sampleRate: 1, loopStart: 0 }
      ]
    })
    expect(packSongBundle(bundle).transfer).toHaveLength(2)
    const { transfer } = packSongBundle(bundle, { transferSamples: true })
    expect(transfer).toHaveLength(3)
    expect(transfer).toContain(bundle.samples[0].data.buffer)
    expect(transfer).not.toContain(shared)
  })

  it('packs notes alone for a loop-boundary replacement', () => {
    const notes = song().notes
    const { notes: packed, transfer } = packNotes(notes)
    expect(transfer).toEqual([packed.numbers.buffer])
    expect(unpackNotes(structuredClone(packed, { transfer }))).toEqual(notes)
  })

  it('sorts a schedule as the synth walks it', () => {
    const sorted = sortScheduleNotes([
      { track: 2, tick: 6, gateTicks: 1, velocity: 1, voiceRef: 0 },
      { track: 0, tick: 6, gateTicks: 1, velocity: 1, voiceRef: 0 },
      { track: 1, tick: 0, gateTicks: 1, velocity: 1, voiceRef: 0 }
    ])
    expect(sorted.map((note) => `${note.tick}:${note.track}`)).toEqual(['0:1', '6:0', '6:2'])
  })
})

describe('notes-only replacement', () => {
  /** The comparison the synth made on the audio thread before it moved. */
  function previousCheck(next: SongBundle, current: SongBundle): boolean {
    const controls = (bundle: SongBundle): string =>
      JSON.stringify(
        bundle.controlChanges.map(({ track, tick, kind, value }) => ({ track, tick, kind, value }))
      )
    return (
      next.trackCount === current.trackCount &&
      next.loopTicks === current.loopTicks &&
      next.loopStartTicks === current.loopStartTicks &&
      next.reverb === current.reverb &&
      next.ticksPerBeat === current.ticksPerBeat &&
      JSON.stringify(next.tempoChanges) === JSON.stringify(current.tempoChanges) &&
      controls(next) === controls(current)
    )
  }

  it('accepts and refuses exactly what the audio-thread check did', () => {
    const base = song()
    const variants: SongBundle[] = [
      song({ notes: [] }),
      song({ trackCount: 4 }),
      song({ loopTicks: 400 }),
      song({ loopStartTicks: 0 }),
      song({ reverb: 0 }),
      song({ ticksPerBeat: 48 }),
      song({ tempoChanges: [{ tick: 0, beatsPerMinute: 120 }] }),
      song({ tempoChanges: [...base.tempoChanges.slice(0, 1), { tick: 192, beatsPerMinute: 98 }] }),
      song({ controlChanges: base.controlChanges.slice(0, 2) }),
      song({
        controlChanges: base.controlChanges.map((change, index) =>
          index === 1 ? { ...change, value: change.value + 1 } : change
        )
      }),
      song({
        controlChanges: base.controlChanges.map((change, index) =>
          index === 2 ? { ...change, kind: 'echoVolume' as const } : change
        )
      }),
      song({
        controlChanges: base.controlChanges.map((change) => ({
          ...change,
          source: { blockOffset: 1, eventIndex: 2 }
        }))
      })
    ]
    for (const variant of variants) {
      expect(sameScheduleStructure(variant, base)).toBe(previousCheck(variant, base))
    }
    expect(sameScheduleStructure(variants[0], base)).toBe(true)
    expect(sameScheduleStructure(variants[1], base)).toBe(false)
  })
})
