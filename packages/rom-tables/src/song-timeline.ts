import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  MP2K_TICKS_PER_BEAT,
  readSong,
  readTrack,
  resolveVoice,
  sequenceSong,
  songSecondsForTicks,
  type NoteSource
} from '@gen3/rom-audio'
import type { SongDetailsDefinition } from './songs'

export interface TimelineNote {
  readonly track: number
  readonly tick: number
  readonly ticks: number
  readonly key: number
  readonly velocity: number
  /** The instrument in force when the note began, for describing its key. */
  readonly voice: number
  /** Stable for the lifetime of the owning song edit session. */
  readonly eventId: string
  /**
   * The command that produced this note, so it can be edited.
   *
   * Carried all the way to the piano roll because a note drawn on screen is a
   * performance, and editing has to reach the score behind it. One command in a
   * pattern called four times draws four notes that all share this address.
   */
  readonly source: { readonly blockOffset: number; readonly eventIndex: number }
}

export interface TimelineControl {
  readonly track: number
  readonly tick: number
  readonly kind: string
  readonly value: number
  readonly source: { readonly blockOffset: number; readonly eventIndex: number } | null
}

export interface TimelineTrack {
  readonly track: number
  /** Where this track's commands live, so a note can be written into it. */
  readonly blockOffset: number
  /**
   * The command that chooses this track's instrument, so it can be changed.
   *
   * Null when the track never selects one, which means it plays whatever the
   * engine's default happens to be — nothing to point an editor at.
   */
  readonly voiceSource: { readonly blockOffset: number; readonly eventIndex: number } | null
  /**
   * The instrument that command selects.
   *
   * Read from the command rather than from the notes, because a part with no
   * notes yet still has an instrument — and that is exactly the part somebody
   * is about to write into.
   */
  readonly voice: number | null
  /** First directly editable mixer values in this track's head block. */
  readonly volumeSource: { readonly blockOffset: number; readonly eventIndex: number } | null
  readonly volume: number | null
  readonly panSource: { readonly blockOffset: number; readonly eventIndex: number } | null
  readonly pan: number | null
  /** Voices this track selects; more than one means it changes instrument. */
  readonly voices: readonly number[]
  /** How the mixer resolves its first voice — sampled, or which PSG channel. */
  readonly kind: string
  readonly noteCount: number
  readonly lowKey: number
  readonly highKey: number
  readonly meanKey: number
  /** Notes per beat, which is what separates a lead from a pedal at a glance. */
  readonly density: number
}

export interface SongTimeline {
  readonly songId: number
  /** One traversal. Everything below is measured over exactly this span. */
  readonly loopTicks: number
  readonly loopSeconds: number
  /** Whether the score itself contains a repeat jump, independent of playback repeat. */
  readonly loops: boolean
  /** Where the score's repeat jump lands; null for one-shot or ambiguous tracks. */
  readonly loopLandingTick: number | null
  /** ROM-native MP2K reverb depth; zero is disabled. */
  readonly reverb: number
  readonly voicegroup: number
  /** A playable ROM song that lends this exact bank, when one exists. */
  readonly voicegroupSongId: number | null
  readonly ticksPerBeat: number
  readonly tempoChanges: readonly { readonly tick: number; readonly beatsPerMinute: number }[]
  readonly tracks: readonly TimelineTrack[]
  /** Header slots available without relocating the song header. */
  readonly trackCapacity: number
  readonly notes: readonly TimelineNote[]
  readonly controls: readonly TimelineControl[]
  readonly lowKey: number
  readonly highKey: number
}

/**
 * A song as a timeline, rather than as audio.
 *
 * Everything here already exists inside the sequencer; this only shapes it for
 * display and clips it to one traversal, because a piano roll of five identical
 * repeats tells you nothing. The result is around 15 KB for a full song — three
 * orders of magnitude smaller than the rendered audio, so it can be fetched
 * eagerly where audio cannot.
 */
export function readSongTimeline(
  rom: RomImage,
  details: SongDetailsDefinition,
  songId: number,
  identify: (source: NoteSource) => { readonly source: NoteSource; readonly eventId: string } = (
    source
  ) => ({
    source,
    eventId: `source:${source.blockOffset.toString(16)}:${source.eventIndex}`
  })
): SongTimeline | null {
  const song = readSong(rom, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return null

  const sequenced = sequenceSong(rom, song.headerOffset)

  const loopTicks = sequenced.canonicalTicks ?? sequenced.lengthTicks
  const notes = sequenced.notes.filter((note) => note.startTick < loopTicks)

  const voicegroupOffset = new GbaAddressSpace(rom.size).tryToOffset(song.header.voicegroup)
  const byTrack = new Map<number, typeof notes>()
  for (const note of notes) {
    const list = byTrack.get(note.track) ?? []
    list.push(note)
    byTrack.set(note.track, list)
  }

  const beats = Math.max(1, loopTicks / MP2K_TICKS_PER_BEAT)
  const addressSpace = new GbaAddressSpace(rom.size)

  // Every track the header declares, not only the ones that play something. A
  // silent track is where the next part gets written, and one that never
  // appeared could never be written into.
  const tracks: TimelineTrack[] = song.header.tracks
    .map((pointer, track) => ({ track, pointer }))
    .map(({ track, pointer }) => {
      const trackNotes = byTrack.get(track) ?? []
      const blockOffset = addressSpace.tryToOffset(pointer) ?? -1
      // The first `voice` command in the track is the one an instrument picker
      // should change; later ones are deliberate changes mid-piece.
      const events = blockOffset < 0 ? [] : readTrack(rom, blockOffset).events
      const at = events.findIndex((event) => event.kind === 'voice')
      const chosen = events[at]
      const voiceSource = at >= 0 ? identify({ blockOffset, eventIndex: at }).source : null
      const voice = chosen?.kind === 'voice' ? chosen.voice : null
      const volumeAt = events.findIndex((event) => event.kind === 'volume')
      const volumeEvent = events[volumeAt]
      const volumeSource =
        volumeAt >= 0 ? identify({ blockOffset, eventIndex: volumeAt }).source : null
      const volume = volumeEvent?.kind === 'volume' ? volumeEvent.value : null
      const panAt = events.findIndex((event) => event.kind === 'pan')
      const panEvent = events[panAt]
      const panSource = panAt >= 0 ? identify({ blockOffset, eventIndex: panAt }).source : null
      const pan = panEvent?.kind === 'pan' ? panEvent.value : null
      if (trackNotes.length === 0) {
        return {
          track,
          blockOffset,
          voiceSource,
          voice,
          volumeSource,
          volume,
          panSource,
          pan,
          // The instrument it would play, so an empty part is not blank.
          voices: voice === null ? [] : [voice],
          kind: 'empty',
          noteCount: 0,
          // No notes means no range of its own, so it borrows the song's —
          // which is where the part being written will most likely sit.
          lowKey: sequenced.notes.length > 0 ? Math.min(...notes.map((note) => note.key)) : 48,
          highKey: sequenced.notes.length > 0 ? Math.max(...notes.map((note) => note.key)) : 72,
          meanKey: 60,
          density: 0
        }
      }
      const keys = trackNotes.map((note) => note.key)
      const voices = [...new Set(trackNotes.map((note) => note.voice))]
      const resolved =
        voicegroupOffset === null
          ? null
          : resolveVoice(rom, voicegroupOffset, voices[0], trackNotes[0].key)
      return {
        track,
        blockOffset,
        voiceSource,
        voice,
        volumeSource,
        volume,
        panSource,
        pan,
        voices,
        kind: resolved?.kind ?? 'unknown',
        noteCount: trackNotes.length,
        lowKey: Math.min(...keys),
        highKey: Math.max(...keys),
        meanKey: Math.round(keys.reduce((total, key) => total + key, 0) / keys.length),
        density: Math.round((trackNotes.length / beats) * 100) / 100
      }
    })

  const allKeys = notes.map((note) => note.key)
  const loopLandings = sequenced.trackLoops
    .map((loop) => loop.toTick)
    .filter((tick): tick is number => tick !== null)
  const loopLandingTick =
    loopLandings.length > 0 && loopLandings.every((tick) => tick === loopLandings[0])
      ? loopLandings[0]
      : null
  return {
    songId,
    loopTicks,
    loopSeconds: songSecondsForTicks(sequenced, loopTicks),
    loops: sequenced.loops,
    loopLandingTick,
    reverb: (song.header.reverb & 0x80) !== 0 ? song.header.reverb & 0x7f : 0,
    voicegroup: song.header.voicegroup >>> 0,
    voicegroupSongId: songId,
    ticksPerBeat: MP2K_TICKS_PER_BEAT,
    tempoChanges: sequenced.tempoChanges
      .filter((change) => change.tick < loopTicks)
      .map((change) => ({ tick: change.tick, beatsPerMinute: change.beatsPerMinute })),
    tracks,
    trackCapacity: tracks.length,
    notes: notes.map((note) => {
      const identity = identify(note.source)
      return {
        track: note.track,
        tick: note.startTick,
        ticks: note.gateTicks,
        key: note.key,
        velocity: note.velocity,
        voice: note.voice,
        eventId: identity.eventId,
        source: identity.source
      }
    }),
    controls: sequenced.controlChanges
      .filter((change) => change.tick < loopTicks)
      .map((change) => ({
        track: change.track,
        tick: change.tick,
        kind: change.kind,
        value: change.value,
        source: change.source ? identify(change.source).source : null
      })),
    lowKey: allKeys.length > 0 ? Math.min(...allKeys) : 48,
    highKey: allKeys.length > 0 ? Math.max(...allKeys) : 72
  }
}
