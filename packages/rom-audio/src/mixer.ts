import { RomImage } from '@gen3/rom-core'
import { buildSongBundle } from './bundle'
import type { SequencedSong } from './sequencer'
import { Mp2kSynth } from './synth'

export interface RenderOptions {
  /** Restart from the loop point instead of stopping, until maximumSeconds. */
  readonly loop?: boolean
  readonly sampleRate?: number
  /** Stop after this many seconds; looping songs never end on their own. */
  readonly maximumSeconds?: number
  readonly gain?: number
  /**
   * How sample playback fills between stored samples.
   *
   * `linear` interpolates, which is cleaner than the console ever was but avoids
   * the aliasing that pitching a sample up an octave otherwise causes.
   * `hardware` truncates, the way the engine does. Defaults to `linear`.
   */
  readonly interpolation?: 'linear' | 'hardware'
  /**
   * Sampled voices the mixer may sound at once. Emerald asks the engine for 5;
   * a ROM patched at the `m4aSoundMode` call site allows more.
   */
  readonly maxDirectSoundVoices?: number
}

export interface RenderedSong {
  /** Interleaved stereo, signed 16-bit. */
  readonly samples: Int16Array
  readonly sampleRate: number
  readonly channels: number
  readonly durationSeconds: number
  readonly notesRendered: number
  readonly notesDropped: number
  /** Voices cut short to respect the engine's channel limits. */
  readonly notesStolen: number
  readonly sampledNotes: number
  readonly cgbNotes: number
}

/**
 * Renders a song to PCM, offline.
 *
 * A thin wrapper over `Mp2kSynth`: this and the AudioWorklet drive the same
 * synthesiser, so what is exported is what is heard. The only difference is who
 * asks for samples and how fast.
 */
export function renderSong(
  rom: RomImage,
  song: SequencedSong,
  options: RenderOptions = {}
): RenderedSong {
  const sampleRate = options.sampleRate ?? 32_768
  const maximumSeconds = options.maximumSeconds ?? 30

  const bundle = buildSongBundle(rom, song)
  if (bundle.notes.length === 0) return emptyRender(sampleRate)

  const synth = new Mp2kSynth(bundle, {
    sampleRate,
    gain: options.gain,
    interpolation: options.interpolation,
    loop: options.loop,
    ...(options.maxDirectSoundVoices === undefined
      ? {}
      : { maxDirectSoundVoices: options.maxDirectSoundVoices })
  })

  const maximumFrames = Math.ceil(maximumSeconds * sampleRate)
  const chunkFrames = Math.max(1, Math.round(sampleRate / 60))
  const chunks: Float32Array[] = []
  let produced = 0

  while (produced < maximumFrames && !synth.finished) {
    const wanted = Math.min(chunkFrames, maximumFrames - produced)
    const chunk = new Float32Array(wanted * 2)
    const written = synth.pull(chunk, wanted)
    if (written === 0) break
    chunks.push(written === wanted ? chunk : chunk.subarray(0, written * 2))
    produced += written
  }

  const samples = new Int16Array(produced * 2)
  let offset = 0
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.length; index += 1) {
      const value = chunk[index]
      samples[offset + index] =
        value > 1 ? 32_767 : value < -1 ? -32_768 : Math.round(value * 32_767)
    }
    offset += chunk.length
  }

  const cgbNotes = bundle.notes.filter(
    (note) => bundle.voices[note.voiceRef].cgbChannel >= 0
  ).length
  const inScope = song.notes.filter((note) => note.startTick < bundle.loopTicks).length

  return {
    samples,
    sampleRate,
    channels: 2,
    durationSeconds: produced / sampleRate,
    notesRendered: bundle.notes.length,
    // Notes whose voice resolved to nothing playable never reach the bundle.
    notesDropped: inScope - bundle.notes.length,
    notesStolen: synth.stolenVoices,
    sampledNotes: bundle.notes.length - cgbNotes,
    cgbNotes
  }
}

function emptyRender(sampleRate: number): RenderedSong {
  return {
    samples: new Int16Array(0),
    sampleRate,
    channels: 2,
    durationSeconds: 0,
    notesRendered: 0,
    notesDropped: 0,
    notesStolen: 0,
    sampledNotes: 0,
    cgbNotes: 0
  }
}
