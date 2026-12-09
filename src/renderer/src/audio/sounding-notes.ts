import type { ActiveVoice } from '@gen3/rom-audio'
import type { SongTimelineResult, VoicePaletteResult } from '@gen3/contracts'

export type SoundingClass = 'is-sounding' | 'is-releasing'

/**
 * Whether two telemetry reports describe the same sounding voices.
 *
 * Every report arrives as a fresh array, so identity never matches. Comparing
 * what they say lets a held chord stop redrawing its highlights thirty times
 * a second when nothing about it has changed.
 */
export function sameActiveVoices(
  left: readonly ActiveVoice[],
  right: readonly ActiveVoice[]
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (
      a.eventId !== b.eventId ||
      a.key !== b.key ||
      a.tick !== b.tick ||
      a.track !== b.track ||
      a.releasing !== b.releasing
    ) {
      return false
    }
  }
  return true
}

/** What a highlight pass needs to ask the DOM, and how to read each answer. */
export interface SoundingTargets {
  /** One selector for every element any voice could light; empty when none. */
  readonly selector: string
  /** The class an element returned by `selector` should carry, or null. */
  readonly classFor: (attributes: {
    readonly noteEvent: string | null
    readonly noteTick: string | null
    readonly pitch: string | null
  }) => SoundingClass | null
}

/**
 * Names only the elements the current voices can light.
 *
 * A score element lights for a voice playing its command (and, for a command
 * a pattern repeats, its own occurrence). A piano or helper key lights for a
 * voice on the input part at that pitch. Asking for exactly those, in one
 * query, replaces a pass over every note and key in the score.
 */
export function soundingTargets(
  voices: readonly ActiveVoice[],
  inputTrack: number | null,
  pitchOf: (voice: ActiveVoice) => number | undefined,
  escape: (value: string) => string
): SoundingTargets {
  const byEvent = new Map<string, ActiveVoice[]>()
  const byPitch = new Map<number, ActiveVoice[]>()
  for (const voice of voices) {
    if (voice.eventId !== undefined) {
      const list = byEvent.get(voice.eventId) ?? []
      list.push(voice)
      byEvent.set(voice.eventId, list)
    }
    const pitch = voice.track === inputTrack ? pitchOf(voice) : undefined
    if (pitch !== undefined) {
      const list = byPitch.get(pitch) ?? []
      list.push(voice)
      byPitch.set(pitch, list)
    }
  }

  const selectors = [
    ...[...byEvent.keys()].map((id) => `.song-timeline [data-note-event="${escape(id)}"]`),
    ...[...byPitch.keys()].flatMap((pitch) => [
      `.song-timeline [data-piano-key="${pitch}"]`,
      `.song-timeline [data-helper-pitch="${pitch}"]`
    ])
  ]

  return {
    selector: selectors.join(', '),
    classFor: ({ noteEvent, noteTick, pitch }) => {
      const matching =
        noteEvent !== null
          ? (byEvent.get(noteEvent) ?? []).filter(
              (voice) => voice.tick === undefined || voice.tick === Number(noteTick)
            )
          : (byPitch.get(Number(pitch)) ?? [])
      if (matching.length === 0) return null
      return matching.some((voice) => !voice.releasing) ? 'is-sounding' : 'is-releasing'
    }
  }
}

/**
 * Names what a voice is sounding: the drum, for a kit, else the pitch, and
 * "(tail)" while it fades.
 */
export function soundingLabeler(
  timeline: SongTimelineResult,
  palette: VoicePaletteResult | null
): (voice: ActiveVoice) => string {
  const notesById = new Map<string, SongTimelineResult['notes'][number]>()
  for (const note of timeline.notes)
    if (!notesById.has(note.eventId)) notesById.set(note.eventId, note)
  const partVoice = new Map(timeline.tracks.map((track) => [track.track, track.voice]))
  return (voice) => {
    const note = voice.eventId === undefined ? undefined : notesById.get(voice.eventId)
    const key = voice.key ?? note?.key
    if (key === undefined) return 'Note'
    const instrument = palette?.voices.find(
      (entry) => entry.voice === (note?.voice ?? partVoice.get(voice.track))
    )
    const name =
      instrument?.drums?.find((drum) => drum.key === key)?.label ??
      `${['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][key % 12]}${Math.floor(key / 12) - 1}`
    return voice.releasing ? `${name} (tail)` : name
  }
}
