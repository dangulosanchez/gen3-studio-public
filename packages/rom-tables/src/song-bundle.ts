import { RomImage } from '@gen3/rom-core'
import {
  buildSongBundle,
  readSong,
  sequenceSong,
  songToParts,
  SYNTHETIC_BLOCK,
  type NoteSource,
  type SongBundle
} from '@gen3/rom-audio'
import type { SongDetailsDefinition } from './songs'

/** A bundle shaped for IPC: typed arrays become base64. */
export interface WireSongBundle extends Omit<SongBundle, 'samples' | 'waveTables'> {
  readonly samples: readonly {
    readonly pcmBase64: string
    readonly sampleRate: number
    readonly loopStart: number | null
  }[]
  readonly waveTables: readonly string[]
}

function toBase64(bytes: Uint8Array): string {
  const chunk = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

/**
 * Reshapes a bundle for the bridge.
 *
 * Exposed on its own because a bundle does not have to come from the song
 * table — an imported file is built the same way and has to cross the same
 * bridge.
 */
export function toWireBundle(bundle: SongBundle): WireSongBundle {
  return {
    ...bundle,
    samples: bundle.samples.map((sample) => ({
      pcmBase64: toBase64(
        new Uint8Array(sample.data.buffer, sample.data.byteOffset, sample.data.length)
      ),
      sampleRate: sample.sampleRate,
      loopStart: sample.loopStart
    })),
    waveTables: bundle.waveTables.map((table) => toBase64(table))
  }
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** The inverse of `toWireBundle`, for main-side code that runs the synth itself. */
export function fromWireBundle(wire: WireSongBundle): SongBundle {
  return {
    ...wire,
    samples: wire.samples.map((sample) => {
      const bytes = fromBase64(sample.pcmBase64)
      return {
        data: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length),
        sampleRate: sample.sampleRate,
        loopStart: sample.loopStart
      }
    }),
    waveTables: wire.waveTables.map(fromBase64)
  }
}

/**
 * Everything the renderer needs to synthesise a song itself.
 *
 * A couple of hundred kilobytes against several megabytes of rendered audio,
 * and unlike audio it can be muted per track, seeked, and looped — none of
 * which a finished WAV can do.
 */
export function readSongBundle(
  rom: RomImage,
  details: SongDetailsDefinition,
  songId: number,
  identify?: (source: NoteSource) => { readonly eventId: string }
): WireSongBundle | null {
  const song = readSong(rom, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return null

  const sequenced = sequenceSong(rom, song.headerOffset)
  if (sequenced.notes.length === 0) return null

  const bundle = buildSongBundle(rom, sequenced, songId, true, identify)
  if (bundle.notes.length === 0) return null
  return toWireBundle(bundle)
}

/**
 * One part resolved across the keyboard for direct editor note-on/note-off.
 *
 * Silent tracks are intentionally valid. Probe notes exist only long enough to
 * make the ordinary bundle builder follow percussion, key-split and fixed-voice
 * indirections exactly as playback would; the returned schedule itself is empty.
 */
export function readSongAuditionBundle(
  rom: RomImage,
  details: SongDetailsDefinition,
  songId: number,
  track: number
): WireSongBundle | null {
  const song = readSong(rom, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return null

  const sequenced = sequenceSong(rom, song.headerOffset)
  const part = songToParts(sequenced, rom)[track]
  if (!part) return null

  const probeNotes = Array.from({ length: 128 }, (_, key) => ({
    track,
    startTick: 0,
    gateTicks: 1,
    key,
    velocity: 100,
    voice: part.voice,
    trackVolume: part.volume ?? 110,
    pan: part.pan ?? 0,
    tied: false,
    source: { blockOffset: SYNTHETIC_BLOCK, eventIndex: key }
  }))
  const probed = buildSongBundle(rom, { ...sequenced, notes: probeNotes }, songId, false)
  const auditionVoices = probed.notes.flatMap((note) =>
    note.key === undefined ? [] : [{ track, key: note.key, voiceRef: note.voiceRef }]
  )
  if (auditionVoices.length === 0) return null
  return toWireBundle({ ...probed, notes: [], auditionVoices })
}
