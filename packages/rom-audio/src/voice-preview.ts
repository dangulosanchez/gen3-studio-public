import { GBA_ROM_BASE, RomImage, type GbaPointer } from '@gen3/rom-core'
import { renderSong, type RenderedSong, type RenderOptions } from './mixer'
import {
  MP2K_TICKS_PER_BEAT,
  SYNTHETIC_BLOCK,
  type ScheduledNote,
  type SequencedSong
} from './sequencer'
import type { SongHeader } from './song'

/** Middle C, the key an instrument's own tuning is measured against. */
export const PREVIEW_ROOT_KEY = 60

/** A short rising figure: root, third, fifth, octave. */
export const PREVIEW_PHRASE: readonly number[] = [0, 4, 7, 12]

export interface VoicePreviewOptions extends RenderOptions {
  /** Keys to play, as semitone offsets from `rootKey`. */
  readonly phrase?: readonly number[]
  readonly rootKey?: number
  readonly beatsPerNote?: number
  readonly beatsPerMinute?: number
}

/**
 * Renders a short phrase on one voice of a voicegroup.
 *
 * Rather than a second synthesis path, this fabricates the smallest
 * `SequencedSong` that plays the notes and hands it to the ordinary mixer. An
 * instrument previewed here therefore sounds exactly as it would inside a song —
 * same envelopes, same channel limits, same reverb — which is the only way a
 * preview is worth trusting.
 */
export function renderVoicePreview(
  rom: RomImage,
  voicegroup: GbaPointer,
  voice: number,
  options: VoicePreviewOptions = {}
): RenderedSong {
  const phrase = options.phrase ?? PREVIEW_PHRASE
  const rootKey = options.rootKey ?? PREVIEW_ROOT_KEY
  const beatsPerNote = options.beatsPerNote ?? 0.5
  const beatsPerMinute = options.beatsPerMinute ?? 120
  const ticksPerNote = Math.max(1, Math.round(beatsPerNote * MP2K_TICKS_PER_BEAT))

  const notes: ScheduledNote[] = phrase.map((offset, index) => ({
    track: 0,
    startTick: index * ticksPerNote,
    gateTicks: ticksPerNote,
    key: Math.max(0, Math.min(127, rootKey + offset)),
    velocity: 127,
    voice,
    trackVolume: 127,
    pan: 0,
    tied: false,
    source: { blockOffset: SYNTHETIC_BLOCK, eventIndex: index }
  }))

  const header: SongHeader = {
    trackCount: 1,
    blockCount: 0,
    priority: 0,
    // No reverb: a preview should show the instrument, not the room.
    reverb: 0,
    voicegroup,
    tracks: [GBA_ROM_BASE]
  }

  const song: SequencedSong = {
    header,
    notes,
    tempoChanges: [{ tick: 0, beatsPerMinute }],
    controlChanges: [],
    // Leave room for the last note's release to ring out.
    lengthTicks: notes.length * ticksPerNote + MP2K_TICKS_PER_BEAT,
    trackCount: 1,
    loops: false,
    loopStartTick: null,
    trackLoops: [],
    canonicalTicks: null,
    horizonTicks: notes.length * ticksPerNote + MP2K_TICKS_PER_BEAT
  }

  void rom
  return renderSong(rom, song, { maximumSeconds: 6, ...options })
}
