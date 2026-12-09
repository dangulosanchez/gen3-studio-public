import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { tryReadSample } from './sample'
import {
  MP2K_TICKS_PER_BEAT,
  type ControlChange,
  type ScheduledNote,
  type SequencedSong
} from './sequencer'
import { resolveVoice, type ResolvedVoice } from './voicegroup'

/** Square duty cycles, indexed by the value MP2K stores in the wave field. */
export const DUTY_CYCLES: readonly number[] = [0.125, 0.25, 0.5, 0.75]

/** `gNoiseTable` from m4a_tables.c: NR43 register values for keys 21 to 80. */
const NOISE_TABLE: readonly number[] = [
  0xd7, 0xd6, 0xd5, 0xd4, 0xc7, 0xc6, 0xc5, 0xc4, 0xb7, 0xb6, 0xb5, 0xb4, 0xa7, 0xa6, 0xa5, 0xa4,
  0x97, 0x96, 0x95, 0x94, 0x87, 0x86, 0x85, 0x84, 0x77, 0x76, 0x75, 0x74, 0x67, 0x66, 0x65, 0x64,
  0x57, 0x56, 0x55, 0x54, 0x47, 0x46, 0x45, 0x44, 0x37, 0x36, 0x35, 0x34, 0x27, 0x26, 0x25, 0x24,
  0x17, 0x16, 0x15, 0x14, 0x07, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01, 0x00
]
const NOISE_FIRST_KEY = 21

export function noiseFrequency(key: number): number {
  const index = Math.max(0, Math.min(NOISE_TABLE.length - 1, key - NOISE_FIRST_KEY))
  const register = NOISE_TABLE[index]
  const divisorCode = register & 0x07
  return 524_288 / (divisorCode === 0 ? 0.5 : divisorCode) / Math.pow(2, (register >> 4) + 1)
}

export type BundleVoiceKind = 'sampled' | 'square' | 'wave' | 'noise'

export interface BundleSample {
  /** Signed 8-bit PCM, the engine's native format. */
  readonly data: Int8Array
  readonly sampleRate: number
  /** Sample index the loop returns to, or null for a one-shot. */
  readonly loopStart: number | null
}

/**
 * A voice already resolved for one specific note key.
 *
 * Resolution has to happen before the bundle leaves the main process: key
 * splits and percussion pick a *different* instrument per key, so "voice 56"
 * alone is not enough to play a note. Resolving each (voice, key) pair the song
 * actually uses keeps that ROM-dependent work out of the audio thread.
 */
export interface BundleVoice {
  readonly kind: BundleVoiceKind
  /** Index into `samples`, or -1 for a CGB voice. */
  readonly sampleIndex: number
  /** Playback rate in hertz for a sampled voice, already pitched for its key. */
  readonly playbackRate: number
  /** Oscillator frequency in hertz for a CGB voice. */
  readonly frequency: number
  readonly duty: number
  /** Index into `waveTables`, or -1. */
  readonly waveTableIndex: number
  /** Which hardware channel a CGB voice occupies; each holds one voice. */
  readonly cgbChannel: number
  readonly attack: number
  readonly decay: number
  readonly sustain: number
  readonly release: number
  /**
   * A drum's own pan, from its kit entry (`pan_sweep` with bit 7 set): -128
   * left to 126 right, applied on top of the track's pan as ChnVolSetAsm does.
   * Absent for everything else, which is centred.
   */
  readonly rhythmPan?: number
}

export interface BundleNote {
  readonly track: number
  readonly tick: number
  readonly gateTicks: number
  readonly velocity: number
  /** Present on freshly built bundles; useful when deriving audition packs. */
  readonly key?: number
  /** Index into `voices`. */
  readonly voiceRef: number
  /** Stable score-command identity; every playing of one pattern shares it. */
  readonly eventId?: string
}

/** One key the live editor can start directly, outside score transport. */
export interface BundleAuditionVoice {
  readonly track: number
  readonly key: number
  readonly voiceRef: number
}

export interface SongBundle {
  readonly songId: number
  readonly loopTicks: number
  /**
   * Tick the loop lands on. 0 for almost every song; nonzero when every track's
   * closing jump resolves to the same mid-track tick — an intro played once.
   */
  readonly loopStartTicks: number
  readonly ticksPerBeat: number
  readonly trackCount: number
  /** Already masked: 0 when the song's reverb bit is clear. */
  readonly reverb: number
  readonly tempoChanges: readonly { readonly tick: number; readonly beatsPerMinute: number }[]
  readonly controlChanges: readonly ControlChange[]
  readonly notes: readonly BundleNote[]
  /** Optional manual note-on lookup; ordinary playback bundles leave it empty. */
  readonly auditionVoices?: readonly BundleAuditionVoice[]
  readonly voices: readonly BundleVoice[]
  readonly samples: readonly BundleSample[]
  readonly waveTables: readonly Uint8Array[]
}

const REVERB_ENABLED = 0x80
const REVERB_AMOUNT_MASK = 0x7f
const WAVE_TABLE_BYTES = 16

/**
 * Everything needed to play a song, without the ROM.
 *
 * This is what makes live synthesis possible: the audio thread cannot read a
 * cartridge, so every lookup that depends on one — voice resolution, sample
 * decoding, wave tables — is done here and shipped as plain data. A song's
 * bundle is a few hundred kilobytes against several megabytes of rendered
 * audio, and unlike audio it can be replayed, muted, and seeked.
 */
export function buildSongBundle(
  rom: RomImage,
  song: SequencedSong,
  songId = 0,
  /** Limit to one traversal; the synth loops by itself. */
  clipToLoop = true,
  /** Gives ROM-backed commands the same identity used by the score editor. */
  identify?: (source: ScheduledNote['source']) => { readonly eventId: string }
): SongBundle {
  const addressSpace = new GbaAddressSpace(rom.size)
  const voicegroupOffset = addressSpace.tryToOffset(song.header.voicegroup)

  const loopTicks = (clipToLoop ? song.canonicalTicks : null) ?? song.lengthTicks
  // Only an agreed landing counts: tracks that disagree, or whose jump target
  // was never reached going forwards, leave the repeat at the top as before.
  const landings = song.trackLoops.map((entry) => entry.toTick)
  const loopStartTicks =
    clipToLoop &&
    landings.length > 0 &&
    landings.every((tick) => tick !== null && tick === landings[0]) &&
    landings[0]! > 0 &&
    landings[0]! < loopTicks
      ? landings[0]!
      : 0
  const notesInScope = song.notes.filter((note) => !clipToLoop || note.startTick < loopTicks)

  const samples: BundleSample[] = []
  const sampleIndexByOffset = new Map<number, number>()
  const waveTables: Uint8Array[] = []
  const waveIndexByOffset = new Map<number, number>()
  const voices: BundleVoice[] = []
  const voiceRefByKey = new Map<string, number>()

  const notes: BundleNote[] = []
  for (const note of notesInScope) {
    const cacheKey = `${note.voice}:${note.key}`
    let voiceRef = voiceRefByKey.get(cacheKey)

    if (voiceRef === undefined) {
      voiceRef = -1
      const resolved =
        voicegroupOffset === null ? null : resolveVoice(rom, voicegroupOffset, note.voice, note.key)

      if (resolved) {
        if (resolved.kind === 'directSound' && resolved.sampleOffset !== null) {
          const decoded = tryReadSample(rom, resolved.sampleOffset)
          if (decoded && decoded.samples.length > 0) {
            let sampleIndex = sampleIndexByOffset.get(resolved.sampleOffset)
            if (sampleIndex === undefined) {
              sampleIndex = samples.length
              samples.push({
                data: decoded.samples,
                sampleRate: decoded.sampleRate,
                loopStart:
                  decoded.header.looped && decoded.header.loopStart < decoded.samples.length
                    ? decoded.header.loopStart
                    : null
              })
              sampleIndexByOffset.set(resolved.sampleOffset, sampleIndex)
            }

            // The tone's own key is the pitch the sample was recorded at.
            const semitones = resolved.fixedFrequency
              ? 0
              : resolved.effectiveKey - resolved.tone.key
            voiceRef = voices.length
            voices.push({
              kind: 'sampled',
              sampleIndex,
              playbackRate: decoded.sampleRate * Math.pow(2, semitones / 12),
              frequency: 0,
              duty: 0.5,
              waveTableIndex: -1,
              cgbChannel: -1,
              attack: resolved.tone.attack,
              decay: resolved.tone.decay,
              sustain: resolved.tone.sustain,
              release: resolved.tone.release,
              ...rhythmPanOf(resolved)
            })
          }
        } else if (resolved.kind !== 'directSound' && resolved.kind !== 'unsupported') {
          const channel = ['square1', 'square2', 'wave', 'noise'].indexOf(resolved.kind)
          let waveTableIndex = -1
          if (resolved.kind === 'wave') {
            const waveOffset = addressSpace.tryToOffset(resolved.tone.wave)
            if (waveOffset !== null && waveOffset + WAVE_TABLE_BYTES <= rom.size) {
              waveTableIndex = waveIndexByOffset.get(waveOffset) ?? waveTables.length
              if (!waveIndexByOffset.has(waveOffset)) {
                waveTables.push(rom.readBytes(waveOffset, WAVE_TABLE_BYTES))
                waveIndexByOffset.set(waveOffset, waveTableIndex)
              }
            }
          }

          voiceRef = voices.length
          voices.push({
            kind:
              resolved.kind === 'wave' ? 'wave' : resolved.kind === 'noise' ? 'noise' : 'square',
            sampleIndex: -1,
            playbackRate: 0,
            frequency:
              resolved.kind === 'noise'
                ? noiseFrequency(resolved.effectiveKey)
                : 440 * Math.pow(2, (resolved.effectiveKey - 69) / 12),
            duty: DUTY_CYCLES[resolved.tone.wave & 0x03] ?? 0.5,
            waveTableIndex,
            cgbChannel: channel,
            attack: resolved.tone.attack,
            decay: resolved.tone.decay,
            sustain: resolved.tone.sustain,
            release: resolved.tone.release,
            ...rhythmPanOf(resolved)
          })
        }
      }
      voiceRefByKey.set(cacheKey, voiceRef)
    }

    if (voiceRef < 0) continue
    const identified = identify?.(note.source)
    notes.push({
      track: note.track,
      tick: note.startTick,
      gateTicks: note.gateTicks,
      velocity: note.velocity,
      key: note.key,
      voiceRef,
      ...(identified ? { eventId: identified.eventId } : {})
    })
  }

  return {
    songId,
    loopTicks,
    loopStartTicks,
    ticksPerBeat: MP2K_TICKS_PER_BEAT,
    trackCount: Math.max(1, song.trackCount),
    reverb:
      (song.header.reverb & REVERB_ENABLED) !== 0 ? song.header.reverb & REVERB_AMOUNT_MASK : 0,
    tempoChanges: song.tempoChanges
      .filter((change) => !clipToLoop || change.tick < loopTicks)
      .map((change) => ({ tick: change.tick, beatsPerMinute: change.beatsPerMinute })),
    controlChanges: song.controlChanges.filter((change) => !clipToLoop || change.tick < loopTicks),
    notes,
    auditionVoices: [],
    voices,
    samples,
    waveTables
  }
}

/**
 * ply_note: a kit entry whose `pan_sweep` has bit 7 set pans that drum, by
 * `(pan_sweep - 0xC0) * 2`. Only a drum kit's entries do; elsewhere the byte is
 * a square's sweep.
 */
function rhythmPanOf(resolved: ResolvedVoice): { readonly rhythmPan?: number } {
  if (resolved.indirection !== 'percussion' || (resolved.tone.panSweep & 0x80) === 0) return {}
  const rhythmPan = (resolved.tone.panSweep - 0xc0) * 2
  return rhythmPan === 0 ? {} : { rhythmPan }
}
