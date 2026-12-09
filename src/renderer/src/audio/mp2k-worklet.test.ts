import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SongBundle } from '@gen3/rom-audio'
interface Processor {
  port: { onmessage: (event: { data: unknown }) => void; postMessage: ReturnType<typeof vi.fn> }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}
let ProcessorClass: new () => Processor
beforeAll(async () => {
  vi.stubGlobal('currentTime', 0)
  vi.stubGlobal(
    'AudioWorkletProcessor',
    class {
      port = { onmessage: () => {}, postMessage: vi.fn() }
    }
  )
  vi.stubGlobal('registerProcessor', (_name: string, constructor: new () => Processor) => {
    ProcessorClass = constructor
  })
  await import('./mp2k-worklet')
})
afterAll(() => vi.unstubAllGlobals())
const bundle: SongBundle = {
  songId: 1,
  loopTicks: 96,
  loopStartTicks: 0,
  ticksPerBeat: 24,
  trackCount: 1,
  reverb: 0,
  tempoChanges: [{ tick: 0, beatsPerMinute: 120 }],
  controlChanges: [],
  notes: [],
  voices: [],
  samples: [],
  waveTables: []
}
function setup(): Processor {
  const p = new ProcessorClass()
  p.port.onmessage({
    data: {
      type: 'load',
      bundle,
      sampleRate: 48000,
      loop: true,
      maxDirectSoundVoices: 5,
      requestId: 1
    }
  })
  return p
}
function render(p: Processor, frames: number): Float32Array {
  const left = new Float32Array(frames)
  p.process([], [[left, new Float32Array(frames)]])
  return left
}
describe('worklet monitor and pre-roll', () => {
  it('retires replaced processors instead of keeping disconnected synths running', () => {
    const p = setup()
    p.port.onmessage({ data: { type: 'play' } })
    render(p, 4800)
    p.port.onmessage({ data: { type: 'dispose' } })
    p.port.onmessage({ data: { type: 'play' } })
    p.port.postMessage.mockClear()
    const left = new Float32Array(128).fill(1)
    expect(p.process([], [[left]])).toBe(false)
    expect(left.every((n) => n === 0)).toBe(true)
    expect(p.port.postMessage).not.toHaveBeenCalled()
  })
  it('holds score time during pre-roll and starts inside the exact output block', () => {
    const p = setup()
    p.port.onmessage({ data: { type: 'play', countInBeats: 1, bpm: 120 } })
    expect(render(p, 23999).some((v) => v !== 0)).toBe(true)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'position')).toBe(false)
    render(p, 128)
    expect(p.port.postMessage.mock.calls.filter(([m]) => m.type === 'started')).toHaveLength(1)
    const position = p.port.postMessage.mock.calls.find(([m]) => m.type === 'position')?.[0]
    expect(position.tick).toBeGreaterThan(0)
    expect(position.tick).toBeLessThan(1)
    expect(position.noteCount).toBe(0)
    expect(position.stolenVoices).toBe(0)
    expect(position.clippedSamples).toBe(0)
    expect(position.outputPeak).toBe(0)
  })
  it('reports engine voice replacements when simultaneous notes exceed the channel budget', () => {
    const p = setup()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: false,
        maxDirectSoundVoices: 1,
        requestId: 2,
        bundle: {
          ...bundle,
          notes: [0, 1].map((track) => ({
            track: 0,
            tick: 0,
            gateTicks: 24,
            velocity: 100,
            voiceRef: track
          })),
          voices: [0, 1].map(() => ({
            kind: 'sampled',
            sampleIndex: 0,
            playbackRate: 48000,
            frequency: 440,
            duty: 0.5,
            waveTableIndex: -1,
            cgbChannel: -1,
            attack: 255,
            decay: 255,
            sustain: 255,
            release: 200
          })),
          samples: [{ data: new Int8Array([100, -100]), sampleRate: 48000, loopStart: 0 }]
        }
      }
    })
    p.port.onmessage({ data: { type: 'play' } })
    render(p, 128)
    const position = p.port.postMessage.mock.calls.find(([m]) => m.type === 'position')?.[0]
    expect(position.stolenVoices).toBe(1)
    expect(position.voiceReplacements).toHaveLength(1)
    render(p, 2400)
    expect(
      p.port.postMessage.mock.calls.filter(([m]) => m.type === 'position').at(-1)?.[0]
        .voiceReplacements
    ).toBeUndefined()
    p.port.onmessage({ data: { type: 'resetDiagnostics' } })
    render(p, 2400)
    const reset = p.port.postMessage.mock.calls.filter(([m]) => m.type === 'position').at(-1)?.[0]
    expect(reset.stolenVoices).toBe(0)
    expect(reset.voiceReplacements).toEqual([])
  })
  it('reports overload without silently limiting the musical signal', () => {
    const p = setup()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: false,
        maxDirectSoundVoices: 12,
        requestId: 3,
        bundle: {
          ...bundle,
          notes: Array.from({ length: 8 }, () => ({
            track: 0,
            tick: 0,
            gateTicks: 24,
            velocity: 127,
            voiceRef: 0
          })),
          voices: [
            {
              kind: 'sampled',
              sampleIndex: 0,
              playbackRate: 48000,
              frequency: 440,
              duty: 0.5,
              waveTableIndex: -1,
              cgbChannel: -1,
              attack: 255,
              decay: 255,
              sustain: 255,
              release: 200
            }
          ],
          samples: [{ data: new Int8Array([127, 127]), sampleRate: 48000, loopStart: 0 }]
        }
      }
    })
    p.port.onmessage({ data: { type: 'play' } })
    expect(render(p, 128).some((v) => v > 1)).toBe(true)
    const position = p.port.postMessage.mock.calls.find(([m]) => m.type === 'position')?.[0]
    expect(position.clippedSamples).toBeGreaterThan(0)
    expect(position.outputPeak).toBeGreaterThan(1)
    p.port.onmessage({ data: { type: 'mute', tracks: [0] } })
    render(p, 4800) // Drain the synth frame already mixed before mute.
    p.port.onmessage({ data: { type: 'resetDiagnostics' } })
    render(p, 4800)
    const resetPosition = p.port.postMessage.mock.calls
      .filter(([m]) => m.type === 'position')
      .at(-1)?.[0]
    expect(resetPosition.clippedSamples).toBe(0)
    expect(resetPosition.outputPeak).toBe(0)
  })
  it('cancels pre-roll without a delayed start', () => {
    const p = setup()
    p.port.onmessage({ data: { type: 'play', countInBeats: 4, bpm: 120 } })
    render(p, 128)
    p.port.onmessage({ data: { type: 'pause' } })
    expect(render(p, 96000).every((v) => v === 0)).toBe(true)
    expect(p.port.postMessage.mock.calls.some(([m]) => m.type === 'started')).toBe(false)
  })
  it('adds a monitor click to a silent score only when enabled', () => {
    const p = setup()
    p.port.onmessage({ data: { type: 'metronome', enabled: true, beatsPerBar: 4 } })
    p.port.onmessage({ data: { type: 'play' } })
    expect(render(p, 128).some((v) => v !== 0)).toBe(true)
    p.port.onmessage({ data: { type: 'metronome', enabled: false, beatsPerBar: 4 } })
    expect(render(p, 128).every((v) => v === 0)).toBe(true)
  })
})

it('clears visual activity on pause and seek even without another render block', () => {
  const p = setup()
  p.port.onmessage({ data: { type: 'pause' } })
  expect(p.port.postMessage).toHaveBeenLastCalledWith({ type: 'activity', voices: [] })
  p.port.postMessage.mockClear()
  p.port.onmessage({ data: { type: 'seek', tick: 24 } })
  expect(p.port.postMessage).toHaveBeenCalledWith({ type: 'activity', voices: [] })
})

describe('an editor keyboard instrument', () => {
  const sampled = {
    kind: 'sampled',
    sampleIndex: 0,
    playbackRate: 48000,
    frequency: 440,
    duty: 0.5,
    waveTableIndex: -1,
    cgbChannel: -1,
    attack: 255,
    decay: 255,
    sustain: 255,
    release: 128
  }
  // CGB envelope fields count frames per step, so 0 is an instant attack.
  const square = {
    ...sampled,
    kind: 'square',
    sampleIndex: -1,
    cgbChannel: 1,
    attack: 0,
    decay: 0,
    sustain: 15,
    release: 1
  }
  const keys = [48, 52, 55, 60, 64, 67]
  function instrument(voice: object = sampled): Processor {
    const p = new ProcessorClass()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: true,
        // The cartridge's budget; an instrument plays past it.
        maxDirectSoundVoices: 5,
        instrument: true,
        requestId: 1,
        bundle: {
          ...bundle,
          voices: [voice],
          samples: [{ data: new Int8Array([100, -100]), sampleRate: 48000, loopStart: 0 }],
          auditionVoices: keys.map((key) => ({ track: 0, key, voiceRef: 0 }))
        }
      }
    })
    return p
  }
  const positions = (p: Processor): { activeVoices: { key: number }[]; finished: boolean }[] =>
    p.port.postMessage.mock.calls.filter(([m]) => m.type === 'position').map(([m]) => m)

  it('sounds every key of a chord beyond the cartridge budget', () => {
    const p = instrument()
    keys.forEach((key, index) =>
      p.port.onmessage({
        data: { type: 'auditionOn', id: `k${index}`, track: 0, key, velocity: 90 }
      })
    )
    render(p, 4800)
    expect(
      positions(p)
        .at(-1)
        ?.activeVoices.map((voice) => voice.key)
    ).toEqual(keys)
  })

  it('stops rendering and posting once silent, and wakes on the next key', () => {
    const p = instrument()
    p.port.onmessage({ data: { type: 'auditionOn', id: 'a', track: 0, key: 60, velocity: 90 } })
    expect(render(p, 128).some((v) => v !== 0)).toBe(true)
    p.port.onmessage({ data: { type: 'auditionOff', id: 'a' } })
    render(p, 48000)
    expect(positions(p).at(-1)).toMatchObject({ finished: true, activeVoices: [] })

    p.port.postMessage.mockClear()
    expect(render(p, 48000).every((v) => v === 0)).toBe(true)
    expect(p.port.postMessage).not.toHaveBeenCalled()

    p.port.onmessage({ data: { type: 'auditionOn', id: 'b', track: 0, key: 64, velocity: 90 } })
    expect(render(p, 128).some((v) => v !== 0)).toBe(true)
  })

  it('wakes to hand a monophonic channel back to a key still held', () => {
    const p = instrument(square)
    p.port.onmessage({ data: { type: 'auditionOn', id: 'a', track: 0, key: 60, velocity: 90 } })
    p.port.onmessage({ data: { type: 'auditionOn', id: 'b', track: 0, key: 64, velocity: 90 } })
    render(p, 4800)
    p.port.onmessage({ data: { type: 'auditionOff', id: 'b' } })
    render(p, 4800)
    expect(
      positions(p)
        .at(-1)
        ?.activeVoices.map((voice) => voice.key)
    ).toEqual([60])
  })
})

describe('bundles sent packed', () => {
  it('loads a packed bundle and swaps in packed notes at the next seek', async () => {
    const { packNotes, packSongBundle } = await import('@gen3/rom-audio')
    const voice = {
      kind: 'sampled' as const,
      sampleIndex: 0,
      playbackRate: 48000,
      frequency: 440,
      duty: 0.5,
      waveTableIndex: -1,
      cgbChannel: -1,
      attack: 255,
      decay: 255,
      sustain: 255,
      release: 200
    }
    const silent: SongBundle = {
      ...bundle,
      controlChanges: [{ track: 0, tick: 0, kind: 'volume', value: 120 }],
      voices: [voice],
      samples: [{ data: new Int8Array([100, -100]), sampleRate: 48000, loopStart: 0 }]
    }
    const p = new ProcessorClass()
    const packed = packSongBundle(silent, { transferSamples: true })
    p.port.onmessage({
      data: {
        type: 'load',
        bundle: structuredClone(packed.bundle, { transfer: packed.transfer }),
        packed: true,
        sampleRate: 48000,
        loop: true,
        maxDirectSoundVoices: 5,
        requestId: 1
      }
    })
    p.port.onmessage({ data: { type: 'play' } })
    expect(render(p, 4800).every((v) => v === 0)).toBe(true)

    const notes = packNotes([{ track: 0, tick: 0, gateTicks: 48, velocity: 127, voiceRef: 0 }])
    p.port.onmessage({ data: { type: 'queueNotes', requestId: 'next', notes: notes.notes } })
    expect(p.port.postMessage).toHaveBeenCalledWith({
      type: 'scheduleQueued',
      requestId: 'next',
      accepted: true
    })
    // Queued notes wait for the loop or a seek, so the current pass is untouched.
    expect(render(p, 4800).every((v) => v === 0)).toBe(true)
    p.port.onmessage({ data: { type: 'seek', tick: 0 } })
    expect(render(p, 4800).some((v) => v !== 0)).toBe(true)
  })
})

describe('the keyboard limiter', () => {
  const loud = {
    kind: 'sampled',
    sampleIndex: 0,
    playbackRate: 48000,
    frequency: 440,
    duty: 0.5,
    waveTableIndex: -1,
    cgbChannel: -1,
    attack: 255,
    decay: 255,
    sustain: 255,
    release: 200
  }
  const keys = [48, 52, 55, 60, 64, 67]
  function keyboard(instrument: boolean): Processor {
    const p = new ProcessorClass()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: true,
        maxDirectSoundVoices: 12,
        instrument,
        requestId: 1,
        bundle: {
          ...bundle,
          controlChanges: [{ track: 0, tick: 0, kind: 'volume', value: 127 }],
          voices: [loud],
          samples: [{ data: new Int8Array([127, -127]), sampleRate: 48000, loopStart: 0 }],
          auditionVoices: keys.map((key) => ({ track: 0, key, voiceRef: 0 }))
        }
      }
    })
    if (!instrument) p.port.onmessage({ data: { type: 'play' } })
    return p
  }
  const peakOf = (samples: Float32Array): number =>
    samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)

  it('keeps a loud chord under full scale on the keyboard', () => {
    const p = keyboard(true)
    keys.forEach((key, index) =>
      p.port.onmessage({
        data: { type: 'auditionOn', id: `k${index}`, track: 0, key, velocity: 127 }
      })
    )
    const out = render(p, 9600)
    expect(peakOf(out)).toBeLessThanOrEqual(0.8911)
    expect(peakOf(out)).toBeGreaterThan(0.85)
  })

  it('leaves a key below the ceiling exactly as the synth made it', async () => {
    const { Mp2kSynth } = await import('@gen3/rom-audio')
    const quiet: SongBundle = {
      ...bundle,
      controlChanges: [{ track: 0, tick: 0, kind: 'volume', value: 60 }],
      voices: [loud as SongBundle['voices'][number]],
      samples: [{ data: new Int8Array([60, -60]), sampleRate: 48000, loopStart: 0 }],
      auditionVoices: keys.map((key) => ({ track: 0, key, voiceRef: 0 }))
    }
    const p = new ProcessorClass()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: true,
        maxDirectSoundVoices: 12,
        instrument: true,
        requestId: 1,
        bundle: quiet
      }
    })
    p.port.onmessage({ data: { type: 'auditionOn', id: 'a', track: 0, key: 60, velocity: 60 } })
    const synth = new Mp2kSynth(quiet, {
      sampleRate: 48000,
      loop: true,
      maxDirectSoundVoices: 12,
      instrument: true
    })
    synth.auditionNoteOn('a', 0, 60, 60)
    const expected = new Float32Array(4800 * 2)
    synth.pull(expected, 4800)
    const out = render(p, 4800)
    expect(peakOf(out)).toBeGreaterThan(0)
    expect(Array.from(out)).toEqual(Array.from(expected).filter((_, index) => index % 2 === 0))
  })

  it('does not touch score playback, which still reports its clipping', () => {
    const p = new ProcessorClass()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: false,
        maxDirectSoundVoices: 12,
        requestId: 1,
        bundle: {
          ...bundle,
          notes: keys.map((key) => ({
            track: 0,
            tick: 0,
            gateTicks: 48,
            velocity: 127,
            voiceRef: 0,
            key
          })),
          controlChanges: [{ track: 0, tick: 0, kind: 'volume', value: 127 }],
          voices: [loud],
          samples: [{ data: new Int8Array([127, -127]), sampleRate: 48000, loopStart: 0 }]
        }
      }
    })
    p.port.onmessage({ data: { type: 'play' } })
    expect(peakOf(render(p, 4800))).toBeGreaterThan(1)
  })
})

describe('output mode', () => {
  it('switches the playing synth to Mono on a message', () => {
    const data = new Int8Array(64).map((_, index) => (index < 32 ? 100 : -100))
    const p = new ProcessorClass()
    p.port.onmessage({
      data: {
        type: 'load',
        sampleRate: 48000,
        loop: true,
        maxDirectSoundVoices: 5,
        requestId: 1,
        bundle: {
          ...bundle,
          controlChanges: [{ track: 0, tick: 0, kind: 'pan', value: -64 }],
          notes: [{ track: 0, tick: 0, gateTicks: 90, velocity: 127, voiceRef: 0 }],
          voices: [
            {
              kind: 'sampled',
              sampleIndex: 0,
              playbackRate: 8000,
              frequency: 0,
              duty: 0.5,
              waveTableIndex: -1,
              cgbChannel: -1,
              attack: 255,
              decay: 255,
              sustain: 255,
              release: 128
            }
          ],
          samples: [{ data, sampleRate: 8000, loopStart: 0 }]
        }
      }
    })
    p.port.onmessage({ data: { type: 'play' } })
    const block = (): [Float32Array, Float32Array] => {
      const left = new Float32Array(2048)
      const right = new Float32Array(2048)
      p.process([], [[left, right]])
      return [left, right]
    }
    expect(block()[1].every((value) => value === 0)).toBe(true)
    p.port.onmessage({ data: { type: 'outputMode', mono: true } })
    block()
    const [left, right] = block()
    expect(right.some((value) => value !== 0)).toBe(true)
    expect(Array.from(right)).toEqual(Array.from(left))
  })
})
