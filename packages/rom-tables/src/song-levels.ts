import { RomImage } from '@gen3/rom-core'
import {
  HARDWARE_TIME_SCALE,
  Mp2kSynth,
  buildSongBundle,
  readSong,
  sequenceSong
} from '@gen3/rom-audio'
import type { SongDetailsDefinition } from './songs'

export interface TrackLevels {
  readonly track: number
  /** Peak level per bucket, 0 to 1, across one traversal. */
  readonly peaks: readonly number[]
}

export interface SongLevels {
  readonly songId: number
  readonly loopTicks: number
  readonly buckets: number
  readonly tracks: readonly TrackLevels[]
}

/**
 * A loudness envelope per track, across one traversal.
 *
 * The obvious approach — render each track alone and measure it — costs one full
 * render per track. It is not needed: the synth already reports a level per
 * track for every frame it renders, so a single pass yields every envelope at
 * once. Ten tracks for the price of one.
 *
 * These are envelope levels rather than output peaks, which is what a meter
 * shows anyway: it answers "how hard is this part working" without the sample
 * detail that would be invisible at this size.
 */
export function readSongLevels(
  rom: RomImage,
  details: SongDetailsDefinition,
  songId: number,
  buckets = 240
): SongLevels | null {
  const song = readSong(rom, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return null

  const sequenced = sequenceSong(rom, song.headerOffset)
  if (sequenced.notes.length === 0) return null

  const bundle = buildSongBundle(rom, sequenced, songId)
  if (bundle.notes.length === 0) return null

  // A lower rate than playback: this is measuring an envelope, not listening.
  const sampleRate = 16_000
  const synth = new Mp2kSynth(bundle, { sampleRate })
  const framesPerPull = Math.max(1, Math.round(sampleRate / 60))
  const scratch = new Float32Array(framesPerPull * 2)

  const trackCount = Math.max(1, bundle.trackCount)
  const peaks: Float32Array[] = Array.from({ length: trackCount }, () => new Float32Array(buckets))

  // Total frames the loop occupies, so buckets map onto musical time.
  let elapsedTicks = 0
  let cursor = 0
  let beatsPerMinute = bundle.tempoChanges[0]?.beatsPerMinute ?? 150
  let loopSeconds = 0
  while (elapsedTicks < bundle.loopTicks) {
    while (
      cursor < bundle.tempoChanges.length &&
      bundle.tempoChanges[cursor].tick <= elapsedTicks
    ) {
      beatsPerMinute = bundle.tempoChanges[cursor].beatsPerMinute
      cursor += 1
    }
    const next =
      cursor < bundle.tempoChanges.length
        ? Math.min(bundle.tempoChanges[cursor].tick, bundle.loopTicks)
        : bundle.loopTicks
    loopSeconds +=
      ((next - elapsedTicks) * 60) / (Math.max(1, beatsPerMinute) * bundle.ticksPerBeat)
    elapsedTicks = next
  }

  // Pulls of 1/60 s; the console takes HARDWARE_TIME_SCALE longer than the tempo says.
  const totalFrames = Math.max(1, Math.ceil(loopSeconds * HARDWARE_TIME_SCALE * 60))
  for (let frame = 0; frame < totalFrames && !synth.finished; frame += 1) {
    synth.pull(scratch, framesPerPull)
    const bucket = Math.min(buckets - 1, Math.floor((frame / totalFrames) * buckets))
    const levels = synth.trackLevels
    for (let track = 0; track < trackCount && track < levels.length; track += 1) {
      if (levels[track] > peaks[track][bucket]) peaks[track][bucket] = levels[track]
    }
  }

  return {
    songId,
    loopTicks: bundle.loopTicks,
    buckets,
    tracks: peaks
      .map((values, track) => ({
        track,
        peaks: Array.from(values, (value) => Math.round(value * 1000) / 1000)
      }))
      // Tracks with no notes at all contribute nothing worth drawing.
      .filter((entry) => entry.peaks.some((value) => value > 0))
  }
}
