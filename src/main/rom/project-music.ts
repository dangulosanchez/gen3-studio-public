import { projectMusicDraft } from './project-music-draft'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import {
  readSongInventory,
  planNewSong,
  blankSongMidi,
  planEmit,
  prepareImportedMidi
} from '@gen3/expansion'
import { projectWrites } from '../project-build/coordination'
import { readSong, sequenceSong } from '@gen3/rom-audio'
import {
  directSoundVoiceLimit,
  readSongBundle,
  readSongAuditionBundle,
  readSongTimeline,
  readSongLevels,
  readSongAudio,
  readVoice,
  readVoicePreview
} from '@gen3/rom-tables'
import {
  songTimelineSchema,
  songBundleSchema,
  songLevelsSchema,
  songAudioSchema,
  songVoicesSchema,
  voicePreviewSchema,
  voicePaletteSchema,
  songEditPlanSchema,
  importToSongSchema,
  type BlankSongRequest,
  type ImportToSongResult,
  type EditorAvailability,
  type EntityPageResult,
  type EditorEntityResult
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { projectMusicBuild } from './project-music-build'
import { drumMap } from './drum-map'

export const PROJECT_MUSIC_READ_ONLY =
  'Last built version · playback and inspection. Source-preserving editing is not enabled yet.'
const inventories = new WeakMap<
  ExpansionDocumentSession,
  { signature: string; result: ReturnType<typeof readSongInventory> }
>()
/** Re-read when the table or converter config changes: a new song, or its project Undo. */
function inventory(session: ExpansionDocumentSession): ReturnType<typeof readSongInventory> {
  const signature = ['sound/song_table.inc', 'sound/songs/midi/midi.cfg']
    .map((file) => {
      const stat = statSync(join(session.rootPath, file))
      return `${stat.size}:${stat.mtimeMs}`
    })
    .join('/')
  let held = inventories.get(session)
  if (held?.signature !== signature) {
    held = { signature, result: readSongInventory(session.rootPath) }
    inventories.set(session, held)
  }
  return held.result
}

/**
 * New music score, on a project: registers a song in the project's own files
 * (see `planNewSong`) as one project change under the write lease, with a
 * blank MIDI of the chosen tempo, loop and instruments. The donor song lends
 * its voicegroup and mid2agb options. The song then opens as a source draft.
 */
export function createProjectSong(
  session: ExpansionDocumentSession,
  request: Pick<BlankSongRequest, 'songId' | 'reverb' | 'name'> &
    Partial<Pick<BlankSongRequest, 'voices' | 'beatsPerMinute' | 'loopBeats'>>,
  /** An imported file, already made ready by `prepareImportedMidi`; blank otherwise. */
  imported?: {
    readonly bytes: Uint8Array
    readonly parts: number
    readonly notes: number
    readonly notices: readonly string[]
  }
): ImportToSongResult {
  const result = (
    status: 'ready' | 'unavailable',
    reason: string,
    songId: number,
    bytes = 0
  ): ImportToSongResult =>
    importToSongSchema.parse({
      status,
      reason,
      songId,
      trackCount: status === 'ready' ? (imported?.parts ?? request.voices?.length ?? 0) : 0,
      noteCount: imported?.notes ?? 0,
      bytes,
      shortenedNotes: 0
    })
  if (!request.name?.trim()) return result('unavailable', 'Name the new song.', request.songId)
  const donor = inventory(session).songs.find((song) => song.id === request.songId)
  const group =
    donor?.midiOptions?.match(/(?:^|\s)-G(\w+)/)?.[1] ??
    donor?.voicegroup?.replace(/^voicegroup/, '')
  if (!group) return result('unavailable', 'That song has no voicegroup to borrow.', request.songId)
  const options = donor?.midiOptions
    ? /(^|\s)-R\d+/.test(donor.midiOptions)
      ? donor.midiOptions.replace(/(^|\s)-R\d+/, `$1-R${request.reverb}`)
      : `${donor.midiOptions} -R${request.reverb}`
    : `-E -R${request.reverb} -G${group} -V100`
  const midi =
    imported?.bytes ??
    blankSongMidi({
      voices: request.voices ?? [0],
      beatsPerMinute: request.beatsPerMinute ?? 120,
      loopBeats: request.loopBeats ?? 64
    })
  return projectWrites.writeSync(session.rootPath, 'Create song', () => {
    let plan: ReturnType<typeof planNewSong>
    try {
      plan = planNewSong(session.rootPath, { name: request.name!, options, midi })
    } catch (error) {
      // A taken name or an unexpected songs.h is the person's to fix, not a crash.
      return result(
        'unavailable',
        error instanceof Error ? error.message : String(error),
        request.songId
      )
    }
    session.apply(planEmit(session.rootPath, `Create ${plan.constant}`, plan.files))
    return result(
      'ready',
      [
        `Created ${plan.constant} as song ${plan.id} in ${plan.files.map((file) => file.path).join(', ')}.`,
        ...(imported?.notices ?? [])
      ].join(' '),
      plan.id,
      midi.length
    )
  })
}
/** Import music, on a project: an outside .mid becomes a new song, kept as written. */
export function importProjectMidi(
  session: ExpansionDocumentSession,
  request: {
    readonly songId: number
    readonly reverb: number
    readonly loop: boolean
    readonly name?: string
  },
  file: { readonly name: string; readonly bytes: Uint8Array }
): ImportToSongResult {
  let imported: ReturnType<typeof prepareImportedMidi>
  try {
    imported = prepareImportedMidi(file.bytes, { loop: request.loop })
  } catch (error) {
    return importToSongSchema.parse({
      status: 'unavailable',
      reason: `${file.name}: ${error instanceof Error ? error.message : String(error)}`,
      songId: request.songId,
      trackCount: 0,
      noteCount: 0,
      bytes: 0,
      shortenedNotes: 0
    })
  }
  const name = request.name?.trim() || file.name.replace(/\.midi?$/i, '')
  return createProjectSong(session, { ...request, name }, imported)
}
export function projectSongsAvailability(session: ExpansionDocumentSession): EditorAvailability {
  return {
    editorId: 'songs',
    profileId: null,
    status: 'ready',
    entityCount: inventory(session).songs.length,
    writableFields: [],
    reason: 'Project songs. Playback reads the last matching ROM/ELF build.',
    probes: []
  }
}
export function listProjectSongs(
  session: ExpansionDocumentSession,
  query: { search: string; offset: number; limit: number }
): EntityPageResult {
  const songs = inventory(session).songs.filter((song) =>
    `${song.id} ${song.constant} ${song.symbol}`.toLowerCase().includes(query.search.toLowerCase())
  )
  return {
    total: songs.length,
    items: songs.slice(query.offset, query.offset + query.limit).map((song) => ({
      id: String(song.id),
      numericId: song.id,
      label: song.constant ?? song.symbol,
      description: song.symbol,
      // Carries the `song` macro's player column out to the wrapper in
      // `expansion-tables.ts`, which shapes the label and secondary text a
      // catalog row actually shows — see backlog item "Songs reads like a
      // catalog, not a symbol dump."
      badges: [song.musicPlayer]
    }))
  }
}
export function readProjectSongEntity(
  session: ExpansionDocumentSession,
  id: string
): EditorEntityResult {
  const song = inventory(session).songs.find((item) => String(item.id) === id)
  if (!song) throw new Error(`Unknown project song ${id}`)
  let reason = PROJECT_MUSIC_READ_ONLY
  let score: ReturnType<typeof readSongTimeline> = null
  let builtAt = ''
  let editable = false
  try {
    const build = projectMusicBuild(session.rootPath)
    score = readSongTimeline(build.image, build.details, song.id)
    builtAt = build.builtAt
    reason += ` Built ${new Date(builtAt).toLocaleString()}. Source edits require rebuilding.`
    if (song.midiPath) {
      try {
        score = projectMusicDraft(session, song.id).timeline()
        editable = true
        reason =
          'MIDI source draft · write notes and audition changes using instruments from the verified build. Draft recovery is saved in Studio; Save writes the project .mid.'
      } catch (error) {
        reason += ` Source draft unavailable: ${error instanceof Error ? error.message : String(error)}`
      }
    }
    if (build.details.soundModeOffset === undefined)
      reason += ' Mixer budget could not be resolved; preview assumes five sampled voices.'
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error)
  }
  return {
    id,
    revision: builtAt || 'source-inventory',
    values: {
      songId: song.id,
      name: song.constant ?? song.symbol,
      symbol: song.symbol,
      category: song.symbol.startsWith('mus_') ? 'Music' : 'Sound effect',
      songAudioId: score ? song.id : -1,
      trackCount: score?.tracks.length ?? song.trackCount ?? 0,
      tempo: score?.tempoChanges[0]?.beatsPerMinute ?? 0,
      noteCount: score?.notes.length ?? 0,
      voicesUsed: score ? new Set(score.notes.map((note) => note.voice)).size : 0,
      loopBeats: score ? score.loopTicks / score.ticksPerBeat : 0,
      voicegroup: song.voicegroup ?? '',
      musicPlayer: song.musicPlayer,
      projectMusicReason: reason,
      projectMusicEditable: editable,
      midiSource: song.midiPath ?? song.assemblyPath ?? ''
    }
  }
}
export function projectSongEditPlan(
  songId: number,
  session?: ExpansionDocumentSession
): ReturnType<typeof songEditPlanSchema.parse> {
  if (session) {
    try {
      return projectMusicDraft(session, songId).plan()
    } catch {
      /* Built playback remains available. */
    }
  }
  return songEditPlanSchema.parse({
    status: 'unavailable',
    reason: PROJECT_MUSIC_READ_ONLY,
    songId,
    hasChanges: false,
    headerChanged: false,
    canUndo: false,
    canRedo: false,
    source: null,
    eventId: null,
    eventIds: [],
    refusals: [],
    editedBlocks: 0,
    relocations: 0,
    bytesToReserve: 0,
    pointersToRewrite: 0,
    blocks: []
  })
}
export function projectSongTimeline(
  session: ExpansionDocumentSession,
  songId: number
): ReturnType<typeof songTimelineSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  try {
    return projectMusicDraft(session, songId).timeline()
  } catch {
    /* Fall back to the labeled build. */
  }
  const timeline = readSongTimeline(image, details, songId)
  if (!timeline) throw new Error('This compiled slot has no playable score.')
  return songTimelineSchema.parse({
    ...timeline,
    status: 'ready',
    reason: PROJECT_MUSIC_READ_ONLY,
    voicegroupSongId: songId
  })
}
export function projectSongBundle(
  session: ExpansionDocumentSession,
  songId: number,
  track?: number
): ReturnType<typeof songBundleSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  let bundle =
    track === undefined
      ? readSongBundle(image, details, songId)
      : readSongAuditionBundle(image, details, songId, track)
  if (bundle && track === undefined) {
    try {
      const score = projectMusicDraft(session, songId).timeline()
      const ids = new Map(
        score.notes.map((note) => [`${note.track}:${note.tick}:${note.key}`, note.eventId])
      )
      bundle = {
        ...bundle,
        notes: bundle.notes.map((note) => ({
          ...note,
          eventId: ids.get(`${note.track}:${note.tick}:${note.key}`)
        }))
      }
    } catch {
      /* Compiled-only playback has no MIDI identities. */
    }
  }
  return songBundleSchema.parse({
    status: bundle ? 'ready' : 'unavailable',
    reason: bundle ? PROJECT_MUSIC_READ_ONLY : 'No playable notes in this compiled song.',
    songId,
    maxDirectSoundVoices: directSoundVoiceLimit(image, details),
    bundle
  })
}
export function projectSongLevels(
  session: ExpansionDocumentSession,
  songId: number
): ReturnType<typeof songLevelsSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  const levels = readSongLevels(image, details, songId)
  return songLevelsSchema.parse({
    status: levels ? 'ready' : 'unavailable',
    reason: '',
    songId,
    buckets: levels?.buckets ?? 0,
    tracks: levels?.tracks ?? []
  })
}
export function projectSongAudio(
  session: ExpansionDocumentSession,
  songId: number,
  seconds?: number,
  interpolation?: 'linear' | 'hardware'
): ReturnType<typeof songAudioSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  const audio = readSongAudio(image, details, songId, seconds, interpolation)
  if (!audio) throw new Error('This compiled song has no playable audio.')
  return songAudioSchema.parse({ ...audio, status: 'ready', reason: PROJECT_MUSIC_READ_ONLY })
}
export function projectSongVoices(
  session: ExpansionDocumentSession,
  songId: number
): ReturnType<typeof songVoicesSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  const song = readSong(image, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null)
    throw new Error('This compiled song has no voicegroup.')
  const used = new Set(sequenceSong(image, song.headerOffset).notes.map((note) => note.voice))
  return songVoicesSchema.parse({
    status: 'ready',
    reason: '',
    songId,
    voicegroup: inventory(session).songs.find((item) => item.id === songId)?.voicegroup ?? '',
    voices: [...used]
      .sort((a, b) => a - b)
      .map((voice) => readVoice(image, song.header!.voicegroup - 0x08000000, voice))
  })
}
export function projectVoicePreview(
  session: ExpansionDocumentSession,
  songId: number,
  voice: number
): ReturnType<typeof voicePreviewSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  const song = readSong(image, details.tableOffset, songId)
  const preview = song.header ? readVoicePreview(image, song.header.voicegroup, voice) : null
  return voicePreviewSchema.parse({
    status: preview ? 'ready' : 'unavailable',
    reason: preview ? '' : 'This instrument has no playable sound.',
    wavBase64: preview?.wavBase64 ?? ''
  })
}
export function projectVoicePalette(
  session: ExpansionDocumentSession,
  songId: number
): ReturnType<typeof voicePaletteSchema.parse> {
  const { image, details } = projectMusicAudioContext(session, songId)
  const song = readSong(image, details.tableOffset, songId)
  if (!song.header) throw new Error('This compiled song has no voicegroup.')
  const bank = song.header.voicegroup - 0x08000000
  const voices = Array.from({ length: 128 }, (_, voice) => {
    const summary = readVoice(image, bank, voice)
    const percussion = summary.typeFlags.includes('percussion')
    return {
      voice,
      kind: summary.kind,
      flags: summary.typeFlags,
      pitched: !percussion && !summary.typeFlags.includes('fixed frequency'),
      lowKey: null,
      highKey: null,
      used: false,
      label: `${voice} · ${summary.kind}`,
      ...(percussion ? { drums: drumMap(image, bank, voice, () => null) } : {})
    }
  }).filter((voice) => voice.kind !== 'unreadable')
  return voicePaletteSchema.parse({
    status: 'ready',
    reason: '',
    songId,
    voicegroup: song.header.voicegroup,
    voices
  })
}

export function projectMusicAudioContext(
  session: ExpansionDocumentSession,
  songId: number
): Pick<ReturnType<typeof projectMusicBuild>, 'image' | 'details'> {
  try {
    return projectMusicDraft(session, songId)
  } catch {
    return projectMusicBuild(session.rootPath)
  }
}
