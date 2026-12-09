import { RomImage } from '@gen3/rom-core'
import {
  encodeWavFromInt16,
  readSong,
  renderSong,
  sequenceSong,
  songSecondsForTicks
} from '@gen3/rom-audio'
import { songSymbolToLabel } from './profiles/emerald-us-songs'

export interface SongDetailsDefinition {
  /** `gSongTable`. Entry 0 is a dummy, as are the reserved middle slots. */
  readonly tableOffset: number
  readonly slotCount: number
  /** Vanilla song symbols in table order; a hint about a slot, not proof. */
  readonly symbols: readonly string[]
  /** ROM offset of the word passed to `m4aSoundMode` during sound-engine setup. */
  readonly soundModeOffset?: number
}

/** Emerald's retail DirectSound budget when a profile cannot prove another one. */
export const DEFAULT_DIRECT_SOUND_VOICES = 5

/** The MP2K mixer allocates twelve DirectSound channel structures at most. */
export const MAX_DIRECT_SOUND_VOICES = 12

/**
 * Reads the live ROM's DirectSound voice budget from its `m4aSoundMode` word.
 *
 * Bits 8–11 are `maxchn`. Keeping this profile-driven matters for hacks: the
 * score, import preview, live player and fallback renderer must all audition
 * the same voice stealing the cartridge will perform. Unknown or damaged mode
 * data falls back to Emerald's measured retail value instead of flattering the
 * song with the engine's twelve-channel allocation ceiling.
 */
export function directSoundVoiceLimit(rom: RomImage, details: SongDetailsDefinition): number {
  const offset = details.soundModeOffset
  if (offset === undefined || offset < 0 || offset + 4 > rom.size) {
    return DEFAULT_DIRECT_SOUND_VOICES
  }

  const voices = (rom.readU32LE(offset) >>> 8) & 0x0f
  return voices >= 1 && voices <= MAX_DIRECT_SOUND_VOICES ? voices : DEFAULT_DIRECT_SOUND_VOICES
}

export interface SongAudio {
  readonly songId: number
  readonly symbol: string
  readonly label: string
  readonly trackCount: number
  readonly voicegroup: number
  readonly notes: number
  readonly notesRendered: number
  /** Voices skipped because they are CGB rather than sampled. */
  readonly notesSkipped: number
  readonly beatsPerMinute: number
  readonly durationSeconds: number
  /** One full traversal, before any render cap. */
  readonly loopSeconds: number
  readonly truncated: boolean
  readonly wavBase64: string
}

export function songLabel(details: SongDetailsDefinition, songId: number): string {
  const symbol = details.symbols[songId]
  return symbol ? songSymbolToLabel(symbol) : `Song ${songId}`
}

/** Nothing renders longer than this, however long its loop claims to be. */
const RENDER_CEILING_SECONDS = 240

/** Tail so the final notes ring out instead of being clipped mid-release. */
const RELEASE_TAIL_SECONDS = 2

/**
 * Renders one song to a playable WAV.
 *
 * Rendering happens here, in the main process, rather than shipping the note
 * events and letting the renderer synthesise them. That is the simpler half of
 * the eventual design and it costs a few megabytes per song over IPC, but it
 * gets a song playing without an AudioWorklet in the loop.
 *
 * Returns null when the slot holds no playable song, which is true of the dummy
 * entries and of any slot a hack has emptied.
 */
export function readSongAudio(
  rom: RomImage,
  details: SongDetailsDefinition,
  songId: number,
  /** Omit to render exactly one full loop of the song. */
  maximumSeconds?: number,
  interpolation: 'linear' | 'hardware' = 'linear'
): SongAudio | null {
  if (songId < 0 || songId >= details.slotCount) return null

  const song = readSong(rom, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return null

  const sequenced = sequenceSong(rom, song.headerOffset)
  if (sequenced.notes.length === 0) return null

  // Default to the song's own length rather than a fixed window: Route 104's
  // loop is 88 beats, which at its tempo runs past any thirty-second cap.
  const loopTicks = sequenced.canonicalTicks ?? sequenced.lengthTicks
  const loopSeconds = songSecondsForTicks(sequenced, loopTicks)
  const seconds =
    maximumSeconds ?? Math.min(RENDER_CEILING_SECONDS, loopSeconds + RELEASE_TAIL_SECONDS)

  const rendered = renderSong(rom, sequenced, {
    maximumSeconds: seconds,
    interpolation,
    maxDirectSoundVoices: directSoundVoiceLimit(rom, details)
  })
  if (rendered.samples.length === 0) return null

  const wav = encodeWavFromInt16(rendered.samples, {
    sampleRate: rendered.sampleRate,
    channels: rendered.channels
  })

  const symbol = details.symbols[songId] ?? `song_${songId}`
  return {
    songId,
    symbol,
    label: songLabel(details, songId),
    trackCount: song.header.trackCount,
    voicegroup: song.header.voicegroup,
    notes: sequenced.notes.length,
    notesRendered: rendered.notesRendered,
    notesSkipped: rendered.notesDropped,
    beatsPerMinute: sequenced.tempoChanges[0]?.beatsPerMinute ?? 0,
    durationSeconds: rendered.durationSeconds,
    loopSeconds: loopSeconds,
    truncated: rendered.durationSeconds + 0.5 < loopSeconds,
    wavBase64: toBase64(wav)
  }
}

function toBase64(bytes: Uint8Array): string {
  // Chunked so a multi-megabyte render does not blow the argument limit.
  const chunk = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}
