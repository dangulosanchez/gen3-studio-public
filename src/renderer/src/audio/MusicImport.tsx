import type {
  ChangeSetPreview,
  ImportToSongResult,
  MidiImportResult,
  SongTimelineResult,
  VoicePaletteResult
} from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { useLiveBundle } from './useLiveSong'
import { programVoiceInBank } from './midi-import-settings'
import { SearchableSongPicker } from './SearchableSongPicker'
import { SongTimeline } from './SongTimeline'
import { VoicePalette } from './VoicePalette'
import { importWorkflowStages } from './music-import-workflow'
import { usePlayableSongs } from './song-catalog'

/**
 * Bringing outside music in, and hearing what the engine makes of it.
 *
 * The screen answers three questions in order, because that is the order they
 * actually matter in. Does this file survive MP2K's clock? Which instrument
 * should each part play? And — the only one that really decides anything — what
 * does it sound like?
 *
 * The preview is built by the same bundler and played by the same synthesiser
 * as the cartridge's own music, through a real voicegroup. A preview that
 * flattered the arrangement would be worse than none: the point is to find out
 * whether the piece works inside the engine's limits before anyone commits to
 * it.
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

function noteName(key: number): string {
  return `${NOTE_NAMES[key % 12]}${Math.floor(key / 12) - 1}`
}

/** MIDI's drum channel, where a key names an instrument rather than a pitch. */
const DRUM_CHANNEL = 9
/** The most parts `importPreviewRequestSchema` accepts in one preview. */
const MAX_PREVIEW_PARTS = 16

/**
 * Where the instrument bank is remembered independent of any one file.
 *
 * Per-file memory (below) is right for track assignments, which genuinely
 * differ file to file, but the instrument bank is usually a property of the
 * *ongoing piece* — the same choice across a dozen revisions with a dozen
 * different filenames. Keying it only to the exact filename means every new
 * export (a fresh name on purpose, to dodge a stale-file cache) forgets the
 * bank and falls back to the hardcoded default instead of what was actually
 * chosen last.
 */
const LAST_VOICEGROUP_KEY = 'gen3-import-settings:last-voicegroup'

const QUANTISE_CHOICES: readonly { readonly label: string; readonly beats: number }[] = [
  { label: 'None', beats: 0 },
  { label: '1/4', beats: 1 },
  { label: '1/8', beats: 0.5 },
  { label: '1/8 triplet', beats: 1 / 3 },
  { label: '1/16', beats: 0.25 },
  { label: '1/32', beats: 0.125 }
]

interface PartSetting {
  readonly enabled: boolean
  readonly voice: number
  readonly transpose: number
  readonly volume: number
  readonly pan: number
  readonly volumeOverride: boolean
  readonly panOverride: boolean
}

/** The exact interpretation that produced an editable score. */
interface ImportRecipeSnapshot {
  readonly voicegroupSong: number
  readonly voicegroupLabel: string
  readonly voices: Readonly<
    Record<
      number,
      { readonly label: string; readonly pitched: boolean; readonly flags: readonly string[] }
    >
  >
  readonly quantiseBeats: number
  readonly monophonic: boolean
  readonly tempo: number
  readonly extraTracks: number
  readonly loopBeats: number
  readonly reverb: number
  readonly parts: Readonly<Record<number, PartSetting>>
}

interface AppliedWrite {
  readonly destinationSongId: number
  readonly destinationLabel: string
  readonly scoreRevision: number
  readonly changedByteCount: number
}

const DEFAULT_PART: PartSetting = {
  enabled: true,
  voice: -1,
  transpose: 0,
  volume: 110,
  pan: 0,
  volumeOverride: false,
  panOverride: false
}

export function MusicImport({
  sessionId,
  onDraftStateChange,
  isProject = false
}: {
  readonly sessionId: string | null
  readonly onDraftStateChange?: (dirty: boolean, label: string) => void
  /**
   * A project's new score is a real song in its source from the moment it is
   * created: its .mid, midi.cfg line, constant and table entry. The studio then
   * edits it as a MIDI source draft and Save writes its .mid. MIDI import and
   * the ROM write step do not apply.
   */
  readonly isProject?: boolean
}): React.JSX.Element {
  const [midi, setMidi] = useState<MidiImportResult | null>(null)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  /** Bumped on every open and reload, so the preview never replays stale notes. */
  const [fileRevision, setFileRevision] = useState(0)
  /** Overrides the file's tempo; 0 plays it as written. */
  const [tempo, setTempo] = useState(0)

  const songs = usePlayableSongs(sessionId)
  /** The song whose voicegroup lends its instruments; Littleroot by default. */
  const [voicegroupSong, setVoicegroupSong] = useState(350)
  const activeVoicegroupSong =
    songs && !songs.some((song) => song.songId === voicegroupSong)
      ? (songs[0]?.songId ?? voicegroupSong)
      : voicegroupSong
  const [parts, setParts] = useState<Record<number, PartSetting>>({})
  /**
   * Tagged with the bank it describes, rather than cleared when the bank
   * changes: a palette that arrives after the user has moved on is then simply
   * ignored instead of being shown against the wrong instruments.
   */
  const [loadedPalette, setLoadedPalette] = useState<VoicePaletteResult | null>(null)
  const [quantiseBeats, setQuantiseBeats] = useState(0)
  /** Silent parts to lay out alongside the file's own, for writing into. */
  const [extraTracks, setExtraTracks] = useState(1)
  /** New-score setup is a sibling of MIDI import, never a synthetic MIDI. */
  const [blankSetupOpen, setBlankSetupOpen] = useState(isProject)
  const [songName, setSongName] = useState('')
  /** A project import with no loop markers loops whole unless this is off. */
  const [importLoop, setImportLoop] = useState(true)
  /** A created project song is project content; its own draft reports dirty state. */
  const [projectDraftDirty, setProjectDraftDirty] = useState(false)
  const [blankTempo, setBlankTempo] = useState(120)
  const [blankTrackCount, setBlankTrackCount] = useState(4)
  const [blankLoopBeats, setBlankLoopBeats] = useState(64)
  const [blankReverb, setBlankReverb] = useState(50)
  const [blankVoices, setBlankVoices] = useState<Record<number, number>>({})
  /** Set once the file has been laid out as a song the score editor can open. */
  const [scratch, setScratch] = useState<ImportToSongResult | null>(null)
  /** Frozen when the score is created; this is evidence, not live score state. */
  const [sourceRecipe, setSourceRecipe] = useState<ImportRecipeSnapshot | null>(null)
  /** Refreshes the shared instrument browser without remounting the score. */
  const [scratchContentRevision, setScratchContentRevision] = useState(0)
  const [scoreRevision, setScoreRevision] = useState(0)
  /** Changes whenever the source A/B player takes the transport. */
  const [scorePauseSignal, setScorePauseSignal] = useState(0)
  const [monophonic, setMonophonic] = useState(false)
  /** Which song slot the finished piece replaces; null until chosen. */
  const [destination, setDestination] = useState<number | null>(null)
  /** Beats from the top the song loops over; 0 writes a song that just ends. */
  const [loopBeats, setLoopBeats] = useState(0)
  const [reverb, setReverb] = useState(50)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [preparedRevision, setPreparedRevision] = useState<number | null>(null)
  const [appliedWrite, setAppliedWrite] = useState<AppliedWrite | null>(null)
  const [writeInvalidatedReason, setWriteInvalidatedReason] = useState('')
  const [operation, setOperation] = useState<'creating' | 'preparing' | 'applying' | null>(null)
  const appliedScoreIsCurrent = appliedWrite?.scoreRevision === scoreRevision
  const appliedIsCurrent = appliedScoreIsCurrent && appliedWrite?.destinationSongId === destination
  const scratchRef = React.useRef<ImportToSongResult | null>(null)
  scratchRef.current = scratch

  useEffect(() => {
    onDraftStateChange?.(
      isProject ? projectDraftDirty : scratch !== null && !appliedIsCurrent,
      scratch && sourceRecipe === null ? 'new music score' : 'music import'
    )
    return () => onDraftStateChange?.(false, 'music import')
  }, [onDraftStateChange, scratch, sourceRecipe, appliedIsCurrent, isProject, projectDraftDirty])

  useEffect(
    () => () => {
      const draft = scratchRef.current
      if (!sessionId || !draft) return
      void requireStudioApi()
        .discardScratchSong(sessionId, draft.songId)
        .catch(() => undefined)
    },
    [sessionId]
  )

  /**
   * The instruments the chosen bank offers.
   *
   * Fetched whenever the bank changes, because an instrument number means
   * something different in every one of them — entry 0 is a drum kit in
   * Littleroot's and something else entirely in the next.
   */
  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    void requireStudioApi()
      .readVoicePalette(sessionId, activeVoicegroupSong)
      .then((result) => {
        if (!cancelled && result.status === 'ready') {
          setLoadedPalette(result)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, activeVoicegroupSong])

  const palette = loadedPalette?.songId === activeVoicegroupSong ? loadedPalette : null

  /**
   * The instrument a part should start on.
   *
   * Not zero. Entry 0 of Littleroot's bank is a drum kit, so a part called
   * "Piano" defaulting to it turns into percussion — which is a confusing way
   * to meet a new tool. The first pitched instrument the ROM's own songs
   * actually use is a far better guess, and it is one the data can make.
   */
  const defaultVoice = useMemo(() => {
    const pitched = (palette?.voices ?? []).filter((voice) => voice.pitched && voice.used)
    return pitched[0]?.voice ?? 0
  }, [palette])

  /**
   * The instrument the file itself asks for, honored when the bank can.
   *
   * Files exported by this project carry real voicegroup slots as program
   * changes, so "program 56" means the trumpet, not a GM suggestion. Honor an
   * explicit slot whenever the selected bank contains it, including wave and
   * noise voices: replacing voice 127 with a melodic fallback would make a
   * correctly self-described hi-hat wrong. The row still warns when a melodic
   * part resolves to fixed pitch or percussion.
   */
  const programVoiceOf = useMemo(() => {
    const map = new Map<number, number>()
    if (!midi || midi.status !== 'ready' || !palette) return map
    for (const track of midi.tracks) {
      const program = track.initialProgram
      const voice = programVoiceInBank(program, palette.voices)
      if (voice !== null) map.set(track.index, voice)
    }
    return map
  }, [midi, palette])

  /**
   * A drum part wants the bank's kit, not its first melodic voice — a groove
   * arriving as piano is the same surprise as a melody arriving as drums.
   */
  const drumDefaultVoice = useMemo(() => {
    const kit = (palette?.voices ?? []).find((voice) => voice.flags.includes('percussion'))
    return kit?.voice ?? 0
  }, [palette])

  /** Useful, distinct voices from the chosen bank make a better blank band. */
  const suggestedBlankVoices = useMemo(() => {
    const used = (palette?.voices ?? []).filter((voice) => voice.pitched && voice.used)
    const pitched = (palette?.voices ?? []).filter((voice) => voice.pitched)
    return (used.length > 0 ? used : pitched).map((voice) => voice.voice)
  }, [palette])

  const blankVoiceAt = (track: number): number =>
    blankVoices[track] ?? suggestedBlankVoices[track] ?? defaultVoice

  const drumTracks = useMemo(
    () =>
      new Set(
        (midi?.tracks ?? [])
          .filter((track) => track.channels.includes(DRUM_CHANNEL))
          .map((track) => track.index)
      ),
    [midi]
  )

  const settingOf = useCallback(
    (track: number): PartSetting => {
      const remembered = parts[track]
      const source =
        midi?.status === 'ready' ? midi.tracks.find((entry) => entry.index === track) : null
      return {
        ...DEFAULT_PART,
        ...remembered,
        voice:
          remembered?.voice ??
          programVoiceOf.get(track) ??
          (drumTracks.has(track) ? drumDefaultVoice : defaultVoice),
        volume: remembered?.volumeOverride
          ? remembered.volume
          : (source?.initialVolume ?? DEFAULT_PART.volume),
        pan: remembered?.panOverride ? remembered.pan : (source?.initialPan ?? DEFAULT_PART.pan),
        volumeOverride: remembered?.volumeOverride ?? false,
        panOverride: remembered?.panOverride ?? false
      }
    },
    [parts, midi, programVoiceOf, drumTracks, drumDefaultVoice, defaultVoice]
  )

  const update = (track: number, change: Partial<PartSetting>): void => {
    setParts((current) => ({ ...current, [track]: { ...settingOf(track), ...change } }))
  }

  /**
   * Choices, remembered per file.
   *
   * Assigning five instruments again on every visit is the kind of friction
   * that ends with nobody listening. The file's name is identity enough: the
   * same piece comes back with the same band.
   */
  const storageKey = midi?.status === 'ready' ? `gen3-import-settings:${midi.fileName}` : null
  const restoredKeyRef = React.useRef<string | null>(null)

  useEffect(() => {
    if (!storageKey || restoredKeyRef.current === storageKey) return
    let voicegroupRestored = false
    try {
      const raw = localStorage.getItem(storageKey)
      if (raw) {
        const saved = JSON.parse(raw) as {
          version?: number
          voicegroupSong?: number
          parts?: Record<number, PartSetting>
          quantiseBeats?: number
          monophonic?: boolean
          tempo?: number
        }
        if (typeof saved.voicegroupSong === 'number') {
          setVoicegroupSong(saved.voicegroupSong)
          voicegroupRestored = true
        }
        if (saved.parts) {
          // Version 1 stored the old hardcoded 110/centre defaults inside any
          // row whose instrument was touched. They were not intentional mix
          // overrides, so only version 2's explicit flags may beat the MIDI.
          setParts(
            Object.fromEntries(
              Object.entries(saved.parts).map(([track, part]) => [
                track,
                {
                  ...part,
                  volumeOverride: saved.version === 2 && part.volumeOverride === true,
                  panOverride: saved.version === 2 && part.panOverride === true
                }
              ])
            )
          )
        }
        if (typeof saved.quantiseBeats === 'number') setQuantiseBeats(saved.quantiseBeats)
        if (typeof saved.monophonic === 'boolean') setMonophonic(saved.monophonic)
        if (typeof saved.tempo === 'number') setTempo(saved.tempo)
      }
    } catch {
      // A malformed saved blob should not stop the screen from working.
    }
    // A file seen for the first time has no memory of its own -- fall back to
    // whichever bank was last chosen for any file, rather than the hardcoded
    // default. This is what makes a fresh filename stop meaning a fresh bank.
    if (!voicegroupRestored) {
      try {
        const stored = localStorage.getItem(LAST_VOICEGROUP_KEY)
        const lastUsed = stored === null ? NaN : Number(stored)
        if (Number.isFinite(lastUsed)) setVoicegroupSong(lastUsed)
      } catch {
        // Best effort; the hardcoded default still works.
      }
    }
    restoredKeyRef.current = storageKey
  }, [storageKey])

  useEffect(() => {
    // Only after this file's saved choices have been applied, so the defaults
    // of a fresh mount never overwrite what was remembered.
    if (!storageKey || restoredKeyRef.current !== storageKey) return
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 2,
        voicegroupSong: activeVoicegroupSong,
        parts,
        quantiseBeats,
        monophonic,
        tempo
      })
    )
    try {
      localStorage.setItem(LAST_VOICEGROUP_KEY, String(activeVoicegroupSong))
    } catch {
      // Best effort -- per-file memory above still works even if this fails.
    }
  }, [storageKey, activeVoicegroupSong, parts, quantiseBeats, monophonic, tempo])

  // A fresh file proposes its own length as the loop: an arrangement written
  // to a bar boundary loops over exactly the beats it contains.
  useEffect(() => {
    if (midi?.status === 'ready') setLoopBeats(Math.round(midi.lengthBeats))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [midi?.status, midi?.fileName])

  // Reloading rather than resetting: a file stays open across a visit away.
  useEffect(() => {
    if (!sessionId || isProject) return
    let cancelled = false
    void requireStudioApi()
      .readImportedMidi(sessionId)
      .then((result) => {
        if (!cancelled && result.status === 'ready') setMidi(result)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, isProject])

  const enabled = useMemo(
    () => (midi?.tracks ?? []).filter((track) => settingOf(track.index).enabled),
    [midi, settingOf]
  )
  const requestedTrackCount = enabled.length + extraTracks
  const overTrackLimit = requestedTrackCount > 10

  const currentRecipe = useMemo<ImportRecipeSnapshot>(
    () => ({
      voicegroupSong: activeVoicegroupSong,
      voicegroupLabel:
        songs?.find((song) => song.songId === activeVoicegroupSong)?.label ||
        `Song ${activeVoicegroupSong}`,
      voices: Object.fromEntries(
        (palette?.voices ?? []).map((voice) => [
          voice.voice,
          { label: voice.label, pitched: voice.pitched, flags: voice.flags }
        ])
      ),
      quantiseBeats,
      monophonic,
      tempo,
      extraTracks,
      loopBeats,
      reverb,
      parts: Object.fromEntries(
        (midi?.tracks ?? []).map((track) => [track.index, settingOf(track.index)])
      )
    }),
    [
      activeVoicegroupSong,
      songs,
      palette,
      quantiseBeats,
      monophonic,
      tempo,
      extraTracks,
      loopBeats,
      reverb,
      midi,
      settingOf
    ]
  )
  /** Score creation freezes this recipe; its preview remains a real A/B reference. */
  const auditionRecipe = sourceRecipe ?? currentRecipe
  const auditionTracks = useMemo(
    () =>
      (midi?.tracks ?? []).filter((track) => auditionRecipe.parts[track.index]?.enabled === true),
    [midi, auditionRecipe]
  )

  /**
   * What the preview is built from.
   *
   * Every choice on this screen belongs in the key, so changing an instrument
   * or a transposition rebuilds the bundle rather than replaying the old one.
   */
  const previewKey =
    sessionId && midi?.status === 'ready' && auditionTracks.length > 0
      ? [
          sessionId,
          midi.fileName,
          fileRevision,
          auditionRecipe.voicegroupSong,
          auditionRecipe.quantiseBeats,
          auditionRecipe.monophonic,
          auditionRecipe.tempo,
          auditionRecipe.loopBeats,
          auditionRecipe.reverb,
          auditionRecipe.extraTracks,
          ...auditionTracks.map((track) => {
            const part = auditionRecipe.parts[track.index] ?? DEFAULT_PART
            return `${track.index}:${part.voice}:${part.transpose}:${part.volume}:${part.pan}`
          })
        ].join('|')
      : null

  const live = useLiveBundle(
    previewKey,
    useCallback(async () => {
      if (!sessionId || !midi) return null
      // `importPreviewRequestSchema` takes at most 16 parts. A guitar-tab export
      // splits every string into a part of its own (24 is ordinary), and sending
      // those anyway showed the person a raw validation error instead of a reason.
      if (auditionTracks.length > MAX_PREVIEW_PARTS) {
        // Asked with no parts, the bridge still reports the open ROM's voice ceiling.
        const empty = await requireStudioApi().readImportBundle({
          sessionId,
          songId: auditionRecipe.voicegroupSong,
          quantiseBeats: auditionRecipe.quantiseBeats,
          monophonic: auditionRecipe.monophonic,
          parts: []
        })
        return {
          bundle: null,
          reason: `The preview plays up to ${MAX_PREVIEW_PARTS} parts at once and ${auditionTracks.length} are switched on. Switch some off in the track list to hear it.`,
          maxDirectSoundVoices: empty.maxDirectSoundVoices
        }
      }
      const result = await requireStudioApi().readImportBundle({
        sessionId,
        songId: auditionRecipe.voicegroupSong,
        quantiseBeats: auditionRecipe.quantiseBeats,
        monophonic: auditionRecipe.monophonic,
        ...(auditionRecipe.tempo > 0 ? { beatsPerMinute: auditionRecipe.tempo } : {}),
        loopBeats: auditionRecipe.loopBeats,
        reverb: auditionRecipe.reverb,
        extraTracks: auditionRecipe.extraTracks,
        parts: auditionTracks.map((track) => {
          const part = auditionRecipe.parts[track.index] ?? DEFAULT_PART
          return {
            track: track.index,
            voice: part.voice,
            transpose: part.transpose,
            volume: part.volume,
            pan: part.pan
          }
        })
      })
      return result.status === 'ready'
        ? {
            bundle: result.bundle,
            reason: '',
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
        : {
            bundle: null,
            reason: result.reason,
            maxDirectSoundVoices: result.maxDirectSoundVoices
          }
    }, [sessionId, midi, auditionRecipe, auditionTracks])
  )

  /**
   * Lays the import out as a song and opens it in the score editor.
   *
   * The same editor the cartridge's own music uses, because that is where the
   * work actually happens: the bass arrives, and the melody gets written on the
   * track above it. The bytes live past the end of the ROM, so this is
   * playable and editable but not yet saveable.
   */
  const sendToEditor = async (): Promise<void> => {
    if (!sessionId) return
    if (overTrackLimit) {
      setError(
        `This score would need ${requestedTrackCount} tracks; the game's music player supports ten`
      )
      return
    }
    setError('')
    setOperation('creating')
    try {
      const result = await requireStudioApi().importToSong({
        sessionId,
        songId: currentRecipe.voicegroupSong,
        quantiseBeats: currentRecipe.quantiseBeats,
        monophonic: currentRecipe.monophonic,
        ...(currentRecipe.tempo > 0 ? { beatsPerMinute: currentRecipe.tempo } : {}),
        loopBeats: currentRecipe.loopBeats,
        reverb: currentRecipe.reverb,
        extraTracks: currentRecipe.extraTracks,
        parts: enabled.map((track) => {
          const part = currentRecipe.parts[track.index] ?? DEFAULT_PART
          return {
            track: track.index,
            voice: part.voice,
            transpose: part.transpose,
            volume: part.volume,
            pan: part.pan
          }
        })
      })
      if (result.status === 'ready') {
        live.pause()
        setStaged(null)
        setPreparedRevision(null)
        setAppliedWrite(null)
        setWriteInvalidatedReason('')
        setSourceRecipe(currentRecipe)
        setScratchContentRevision(0)
        setScoreRevision(0)
        setBlankSetupOpen(false)
        setScratch(result)
      } else setError(result.reason)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOperation(null)
    }
  }

  /** Creates a real MP2K scratch score with a timed looping canvas. */
  const createBlankScore = async (): Promise<void> => {
    if (!sessionId) return
    setError('')
    setOperation('creating')
    try {
      const result = await requireStudioApi().createBlankSong({
        sessionId,
        songId: activeVoicegroupSong,
        voices: Array.from({ length: blankTrackCount }, (_, track) => blankVoiceAt(track)),
        beatsPerMinute: blankTempo,
        loopBeats: blankLoopBeats,
        reverb: blankReverb,
        ...(isProject ? { name: songName } : {})
      })
      if (result.status === 'ready') openCreated(result)
      else setError(result.reason)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOperation(null)
    }
  }

  const openCreated = (result: ImportToSongResult): void => {
    live.pause()
    setStaged(null)
    setPreparedRevision(null)
    setAppliedWrite(null)
    setWriteInvalidatedReason('')
    setSourceRecipe(null)
    setScratchContentRevision(0)
    setScoreRevision(0)
    setScratch(result)
  }

  /** A project only: a chosen .mid becomes a new project song as written. */
  const importMidiToProject = async (): Promise<void> => {
    if (!sessionId) return
    setError('')
    setOperation('creating')
    try {
      const result = await requireStudioApi().importProjectMidi({
        sessionId,
        songId: activeVoicegroupSong,
        reverb: blankReverb,
        loop: importLoop,
        ...(songName.trim() ? { name: songName } : {})
      })
      if (result.status === 'ready') openCreated(result)
      // An empty reason is a cancelled picker, not a failure.
      else if (result.reason) setError(result.reason)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOperation(null)
    }
  }

  /**
   * Writes the song into the cartridge: free space, table entry and all.
   *
   * Staged, not saved — the change lands in the Changes panel for review, and
   * reaches the file only with an ordinary Save. The destination is chosen
   * separately from the instrument bank on purpose: a song can borrow one
   * theme's instruments and replace another theme entirely.
   */
  const writeToRom = async (): Promise<void> => {
    if (!sessionId || destination === null) return
    const recipe = sourceRecipe ?? currentRecipe
    setError('')
    setStaged(null)
    setPreparedRevision(null)
    setOperation('preparing')
    try {
      const preview =
        scratch && sourceRecipe === null
          ? await requireStudioApi().previewScratchSongCommit({
              sessionId,
              scratchSongId: scratch.songId,
              destinationSongId: destination
            })
          : await requireStudioApi().commitImportToRom({
              sessionId,
              songId: recipe.voicegroupSong,
              ...(scratch ? { scratchSongId: scratch.songId } : {}),
              destinationSongId: destination,
              quantiseBeats: recipe.quantiseBeats,
              monophonic: recipe.monophonic,
              ...(recipe.tempo > 0 ? { beatsPerMinute: recipe.tempo } : {}),
              loopBeats: recipe.loopBeats,
              reverb: recipe.reverb,
              extraTracks: recipe.extraTracks,
              parts: auditionTracks.map((track) => {
                const part = recipe.parts[track.index] ?? DEFAULT_PART
                return {
                  track: track.index,
                  voice: part.voice,
                  transpose: part.transpose,
                  volume: part.volume,
                  pan: part.pan
                }
              })
            })
      live.pause()
      setStaged(preview)
      setPreparedRevision(scoreRevision)
      setWriteInvalidatedReason('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOperation(null)
    }
  }

  /** Applies the verified import placement to the in-memory ROM document. */
  const applyWrite = async (): Promise<void> => {
    if (!sessionId || !staged || destination === null) return
    setError('')
    setOperation('applying')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      live.pause()
      setAppliedWrite({
        destinationSongId: destination,
        destinationLabel:
          songs?.find((song) => song.songId === destination)?.label || `Song ${destination}`,
        scoreRevision: preparedRevision ?? scoreRevision,
        changedByteCount: staged.changedByteCount
      })
      setStaged(null)
      setPreparedRevision(null)
      setWriteInvalidatedReason('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOperation(null)
    }
  }

  const invalidatePreparedWrite = (reason: string): void => {
    if (staged) setWriteInvalidatedReason(reason)
    setStaged(null)
    setPreparedRevision(null)
  }

  const syncScratchStructure = useCallback((score: SongTimelineResult) => {
    if (score.voicegroupSongId !== null) setVoicegroupSong(score.voicegroupSongId)
    setScratch((current) =>
      current && current.songId === score.songId
        ? {
            ...current,
            trackCount: score.tracks.length,
            noteCount: score.notes.length,
            shortenedNotes: 0
          }
        : current
    )
  }, [])

  const discardScratch = async (): Promise<void> => {
    if (!sessionId || !scratch) return
    if (
      !window.confirm(
        'Discard this editable score and all of its pending note, instrument, and mixer changes?'
      )
    )
      return
    const wasBlankScore = sourceRecipe === null
    await requireStudioApi().discardScratchSong(sessionId, scratch.songId)
    if (sourceRecipe) {
      setVoicegroupSong(sourceRecipe.voicegroupSong)
      setParts({ ...sourceRecipe.parts })
      setQuantiseBeats(sourceRecipe.quantiseBeats)
      setMonophonic(sourceRecipe.monophonic)
      setTempo(sourceRecipe.tempo)
      setExtraTracks(sourceRecipe.extraTracks)
      setLoopBeats(sourceRecipe.loopBeats)
      setReverb(sourceRecipe.reverb)
    }
    live.pause()
    setScratch(null)
    setSourceRecipe(null)
    setStaged(null)
    setPreparedRevision(null)
    setAppliedWrite(null)
    setWriteInvalidatedReason('')
    setBlankSetupOpen(wasBlankScore)
  }

  /**
   * A scratch score belongs to the exact bytes it was made from.
   *
   * Keeping it alive after replacing or reloading the source makes the screen
   * look like it is auditioning one file while ROM preparation silently uses
   * another. Ask before closing real score work, then retire it only after a
   * new source was actually opened (so cancelling the picker loses nothing).
   */
  const mayReplaceSource = (): boolean =>
    scratch === null ||
    window.confirm(
      'This will close the editable score and its pending note edits. Continue with another source?'
    )

  const retireScratch = async (): Promise<void> => {
    live.pause()
    setStaged(null)
    setPreparedRevision(null)
    setAppliedWrite(null)
    setWriteInvalidatedReason('')
    setSourceRecipe(null)
    if (!sessionId || !scratch) return
    if (!isProject) await requireStudioApi().discardScratchSong(sessionId, scratch.songId)
    setScratch(null)
  }

  const openFile = async (): Promise<void> => {
    if (!sessionId || !mayReplaceSource()) return
    setOpening(true)
    setError('')
    try {
      const result = await requireStudioApi().openMidiFile(sessionId)
      if (result.status === 'ready') {
        await retireScratch()
        setBlankSetupOpen(false)
        // A different file starts from scratch; its own saved choices, if any,
        // are applied by the restore effect once the name changes.
        if (result.fileName !== midi?.fileName) {
          setParts({})
          setTempo(0)
          setDestination(null)
          restoredKeyRef.current = null
        }
        setMidi(result)
        setFileRevision((revision) => revision + 1)
      } else if (result.reason) {
        setError(result.reason)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOpening(false)
    }
  }

  const openBlankScoreSetup = async (): Promise<void> => {
    if (!mayReplaceSource()) return
    await retireScratch()
    setError('')
    setDestination(null)
    setBlankSetupOpen(true)
  }

  /**
   * Picks up the file's current bytes without touching any choice made here.
   *
   * The loop this exists for: edit the MIDI in an outside tool, save, press
   * this, press play — and hear the edit through the cartridge instruments.
   */
  const reloadFile = async (): Promise<void> => {
    if (!sessionId || !mayReplaceSource()) return
    setOpening(true)
    setError('')
    try {
      const result = await requireStudioApi().reloadImportedMidi(sessionId)
      if (result.status === 'ready') {
        await retireScratch()
        setMidi(result)
        setFileRevision((revision) => revision + 1)
      } else if (result.reason) {
        setError(result.reason)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setOpening(false)
    }
  }

  if (!sessionId) {
    return (
      <div className="map-workspace">
        <div className="entity-empty-state">
          <div className="empty-glyph">♪</div>
          <p>Open a ROM to import music into it.</p>
        </div>
      </div>
    )
  }

  const bars = midi ? Math.max(1, Math.ceil(midi.lengthBeats / Math.max(1, midi.beatsPerBar))) : 0
  const blankMode = blankSetupOpen || (scratch !== null && sourceRecipe === null)
  const workflowStages = importWorkflowStages({
    hasMidi: midi?.status === 'ready',
    hasScore: scratch !== null,
    hasPreparedWrite:
      staged !== null || (appliedScoreIsCurrent && appliedWrite?.destinationSongId !== destination),
    hasAppliedWrite: appliedIsCurrent
  })
  const blankWorkflowStages = [
    {
      id: 'setup',
      number: 1,
      label: 'Set up',
      status: scratch ? ('complete' as const) : ('active' as const)
    },
    {
      id: 'edit',
      number: 2,
      label: 'Compose',
      status: !scratch
        ? ('upcoming' as const)
        : staged || appliedScoreIsCurrent
          ? ('complete' as const)
          : ('active' as const)
    },
    {
      id: 'write',
      number: 3,
      label: 'Write to ROM',
      status: appliedIsCurrent
        ? ('complete' as const)
        : scratch && staged
          ? ('active' as const)
          : ('upcoming' as const)
    }
  ]
  const sourceSettingOf = (track: number): PartSetting =>
    sourceRecipe?.parts[track] ?? settingOf(track)
  const sourceQuantiseLabel =
    QUANTISE_CHOICES.find((choice) => choice.beats === auditionRecipe.quantiseBeats)?.label ??
    `${auditionRecipe.quantiseBeats} beats`

  return (
    <div className="map-workspace music-import">
      <div className="map-workspace-head">
        <span className="crud-breadcrumb">
          Audio / {blankMode ? 'New music score' : 'Import music'}
        </span>
        <span className="song-player-detail">
          {blankMode
            ? 'Compose directly in an editable MP2K score, then place verified bytes in the ROM.'
            : 'MIDI becomes an editable MP2K score before anything can reach the ROM.'}
        </span>
      </div>

      {/* One scrolling region below the head, so the grid stays two rows
          however many notices are showing. */}
      <div className="import-body">
        <nav
          aria-label={blankMode ? 'Composition workflow' : 'Import workflow'}
          className={`import-workflow-rail ${blankMode ? 'import-workflow-rail--three' : ''}`}
        >
          {(blankMode ? blankWorkflowStages : workflowStages).map((stage) => (
            <a
              aria-current={stage.status === 'active' ? 'step' : undefined}
              className={`import-workflow-step import-workflow-step--${stage.status}`}
              href={`#${blankMode ? 'blank' : 'import'}-stage-${stage.id}`}
              key={stage.id}
            >
              <span className="import-workflow-number">
                {stage.status === 'complete' ? '✓' : stage.number}
              </span>
              <span>{stage.label}</span>
            </a>
          ))}
        </nav>
        {error ? <p className="map-note map-note--error">{error}</p> : null}

        {blankMode ? (
          <>
            {!scratch ? (
              <section
                className="import-controls import-controls--arrange import-workflow-card import-workflow-card--active blank-score-setup"
                id="blank-stage-setup"
              >
                <div className="import-stage-heading">
                  <div>
                    <span className="import-stage-kicker">1 · Set up score</span>
                    <strong>Start with the game&rsquo;s real instruments</strong>
                    <span className="song-player-detail">
                      This creates a native looping score—not an empty MIDI import. Every choice can
                      still be changed in the editor.
                    </span>
                  </div>
                  <span className="import-stage-state import-stage-state--active">
                    Current step
                  </span>
                </div>

                {isProject ? (
                  <label className="interpolation-toggle">
                    <span>Song name</span>
                    <input
                      onChange={(event) => setSongName(event.target.value)}
                      placeholder="route 140"
                      type="text"
                      value={songName}
                    />
                    <span className="song-player-detail">
                      {songName.trim()
                        ? `MUS_${songName
                            .trim()
                            .toUpperCase()
                            .replace(/[^A-Z0-9]+/g, '_')
                            .replace(/^_+|_+$/g, '')}`
                        : 'becomes MUS_…'}
                    </span>
                  </label>
                ) : null}

                <SearchableSongPicker
                  label="Instrument bank"
                  onChange={(songId) => {
                    if (songId !== null) {
                      setVoicegroupSong(songId)
                      setBlankVoices({})
                    }
                  }}
                  songs={songs}
                  value={activeVoicegroupSong}
                />

                <label className="interpolation-toggle">
                  <span>Tempo</span>
                  <input
                    max={400}
                    min={20}
                    onChange={(event) => setBlankTempo(Number(event.target.value) || 120)}
                    type="number"
                    value={blankTempo}
                  />
                  <span>BPM</span>
                </label>

                <label className="interpolation-toggle">
                  <span>Tracks</span>
                  <select
                    onChange={(event) => setBlankTrackCount(Number(event.target.value))}
                    value={blankTrackCount}
                  >
                    {Array.from({ length: 10 }, (_, index) => index + 1).map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="interpolation-toggle">
                  <span>Loop length</span>
                  <input
                    max={9999}
                    min={1}
                    onChange={(event) => setBlankLoopBeats(Number(event.target.value) || 1)}
                    type="number"
                    value={blankLoopBeats}
                  />
                  <span>beats</span>
                </label>

                <label className="interpolation-toggle">
                  <span>Reverb</span>
                  <input
                    max={127}
                    min={0}
                    onChange={(event) => setBlankReverb(Number(event.target.value) || 0)}
                    type="number"
                    value={blankReverb}
                  />
                </label>

                <div className="blank-score-tracks">
                  <strong>Starting instruments</strong>
                  <span className="song-player-detail">
                    Suggested from voices this bank already uses. Drum kits and chip voices remain
                    available deliberately.
                  </span>
                  {Array.from({ length: blankTrackCount }, (_, track) => (
                    <label key={track}>
                      <span>Track {track + 1}</span>
                      <select
                        disabled={!palette || palette.voices.length === 0}
                        onChange={(event) =>
                          setBlankVoices((current) => ({
                            ...current,
                            [track]: Number(event.target.value)
                          }))
                        }
                        value={blankVoiceAt(track)}
                      >
                        {(palette?.voices ?? []).map((voice) => (
                          <option key={voice.voice} value={voice.voice}>
                            {voice.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>

                <button
                  className="import-primary-action"
                  disabled={!palette || operation !== null || (isProject && !songName.trim())}
                  onClick={() => void createBlankScore()}
                  title={
                    isProject
                      ? 'Adds the song to the project: its .mid, midi.cfg line, MUS_ constant and song table entry. Project Undo removes it.'
                      : undefined
                  }
                  type="button"
                >
                  {operation === 'creating'
                    ? 'Creating score…'
                    : isProject
                      ? 'Create song in project →'
                      : 'Create blank score →'}
                </button>
                {isProject ? (
                  <div className="blank-score-tracks">
                    <strong>Or start from a MIDI file</strong>
                    <span className="song-player-detail">
                      Its notes, programs, volume and pan go into the project as written; programs
                      pick from the instrument bank above. The song name defaults to the file name.
                    </span>
                    <label>
                      <input
                        checked={importLoop}
                        onChange={(event) => setImportLoop(event.target.checked)}
                        type="checkbox"
                      />
                      <span>Loop the whole song if the file has no loop markers</span>
                    </label>
                    <button
                      disabled={!palette || operation !== null}
                      onClick={() => void importMidiToProject()}
                      type="button"
                    >
                      Import a MIDI as a new song…
                    </button>
                  </div>
                ) : (
                  <button
                    disabled={opening || operation !== null}
                    onClick={() => void openFile()}
                    type="button"
                  >
                    Import a MIDI instead…
                  </button>
                )}
              </section>
            ) : (
              <>
                <section
                  className="import-workflow-card import-workflow-card--source import-workflow-card--complete"
                  id="blank-stage-setup"
                >
                  <div className="import-stage-heading">
                    <div>
                      <span className="import-stage-kicker">1 · Score ready</span>
                      <strong>
                        {isProject ? 'Project MIDI source song' : 'Native MP2K composition'}
                      </strong>
                      <span className="song-player-detail">
                        {isProject
                          ? `${scratch.trackCount} parts · ${scratch.noteCount} notes. The editor below edits its .mid.`
                          : `Started with ${scratch.trackCount} tracks · ${blankTempo} BPM · ${blankLoopBeats}-beat loop · reverb ${blankReverb}. The editor below is now authoritative.`}
                      </span>
                    </div>
                    <span className="import-stage-state import-stage-state--complete">Ready</span>
                  </div>
                </section>

                {isProject ? (
                  <section
                    className="import-workflow-card import-workflow-card--complete"
                    id="blank-stage-write"
                  >
                    <div className="import-stage-heading">
                      <div>
                        <span className="import-stage-kicker">3 · In the project</span>
                        <strong>Song {scratch.songId} is part of the project</strong>
                        <span className="song-player-detail">
                          {scratch.reason} Write or record below; Save writes its .mid. Build to
                          hear it in the game. Project Undo removes the song.
                        </span>
                      </div>
                      <span className="import-stage-state import-stage-state--complete">
                        Created
                      </span>
                    </div>
                  </section>
                ) : (
                  <section
                    className={`import-controls import-controls--commit import-workflow-card ${
                      staged || appliedScoreIsCurrent ? 'import-workflow-card--active' : ''
                    }`}
                    id="blank-stage-write"
                  >
                    <div className="import-stage-heading">
                      <div>
                        <span className="import-stage-kicker">3 · Write to ROM</span>
                        <strong>Place the score you are hearing</strong>
                        <span className="song-player-detail">
                          Choose a slot, prepare verified bytes, then apply them to the open
                          document. Save remains a separate final action.
                        </span>
                      </div>
                      <span
                        className={`import-stage-state import-stage-state--${
                          appliedIsCurrent ? 'complete' : staged ? 'active' : 'upcoming'
                        }`}
                      >
                        {appliedIsCurrent
                          ? 'Applied'
                          : staged
                            ? 'Review write'
                            : 'Ready when you are'}
                      </span>
                    </div>
                    <SearchableSongPicker
                      allowEmpty
                      emptyLabel="Choose a slot…"
                      label="Replace song"
                      disabled={operation !== null}
                      onChange={(songId) => {
                        invalidatePreparedWrite(
                          'Destination changed; prepare a new verified write.'
                        )
                        setDestination(songId)
                      }}
                      songs={songs}
                      value={destination}
                    />
                    <button
                      className={!staged ? 'import-primary-action' : ''}
                      disabled={destination === null || operation !== null}
                      onClick={() => void writeToRom()}
                      type="button"
                    >
                      {operation === 'preparing' ? 'Preparing…' : 'Prepare verified write'}
                    </button>
                    {writeInvalidatedReason ? (
                      <span className="import-status-note import-status-note--warning">
                        {writeInvalidatedReason}
                      </span>
                    ) : null}
                    {staged ? (
                      <>
                        <span className="import-status-note import-status-note--ready">
                          Ready to apply · {staged.changedByteCount} B verified
                          {staged.blockedReason ? ` · ${staged.blockedReason}` : ''}
                        </span>
                        <button
                          className="import-primary-action"
                          disabled={!staged.canApply || operation !== null}
                          onClick={() => void applyWrite()}
                          type="button"
                        >
                          {operation === 'applying' ? 'Applying…' : 'Apply to open ROM →'}
                        </button>
                      </>
                    ) : null}
                    {appliedWrite ? (
                      <span
                        className={`import-status-note ${
                          appliedIsCurrent
                            ? 'import-status-note--success'
                            : 'import-status-note--warning'
                        }`}
                      >
                        {appliedIsCurrent
                          ? `Applied ${appliedWrite.changedByteCount} B to song ${appliedWrite.destinationSongId} · ${appliedWrite.destinationLabel}. Use Save to write the ROM file.`
                          : `Song ${appliedWrite.destinationSongId} contains an earlier version. Prepare again to place the current score.`}
                      </span>
                    ) : null}
                  </section>
                )}

                <section
                  className={`import-scratch import-workflow-card ${
                    staged || appliedScoreIsCurrent
                      ? 'import-workflow-card--complete'
                      : 'import-workflow-card--active'
                  }`}
                  id="blank-stage-edit"
                >
                  <div className="import-scratch-head">
                    <div className="import-stage-heading">
                      <div>
                        <span className="import-stage-kicker">2 · Compose</span>
                        <strong>Write and audition the authoritative score</strong>
                        <span className="song-player-detail">
                          Notes, instruments, volume, pan, automation, tempo, loop and reverb here
                          are exactly what the write step prepares.
                        </span>
                      </div>
                      <span className="import-stage-state import-stage-state--active">
                        Authoritative score
                      </span>
                    </div>
                    <span className="song-player-detail">
                      {scratch.trackCount} tracks · {scratch.noteCount} notes · {scratch.bytes} B
                    </span>
                    {isProject ? null : (
                      <button
                        disabled={operation !== null}
                        onClick={() => void discardScratch()}
                        type="button"
                      >
                        Discard score &amp; return to setup
                      </button>
                    )}
                  </div>
                  <SongTimeline
                    autoLoad
                    key={scratch.songId}
                    sourceDraft={isProject}
                    onDraftStateChange={isProject ? setProjectDraftDirty : undefined}
                    onContentChange={() => {
                      invalidatePreparedWrite('Score changed; prepare a new verified write.')
                      setScoreRevision((revision) => revision + 1)
                      setScratchContentRevision((revision) => revision + 1)
                    }}
                    onTimelineChange={syncScratchStructure}
                    pauseSignal={scorePauseSignal}
                    sessionId={sessionId}
                    songId={scratch.songId}
                  />
                  <VoicePalette
                    key={`${scratch.songId}:${scratchContentRevision}`}
                    sessionId={sessionId}
                    songId={scratch.songId}
                  />
                </section>
              </>
            )}
          </>
        ) : midi?.status === 'ready' ? (
          <>
            <section
              className="import-workflow-card import-workflow-card--source import-workflow-card--complete"
              id="import-stage-source"
            >
              <div className="import-stage-heading">
                <div>
                  <span className="import-stage-kicker">1 · Source MIDI</span>
                  <strong>{midi.fileName}</strong>
                </div>
                <span className="import-stage-state import-stage-state--complete">Ready</span>
              </div>
              <div className="import-summary">
                <span className="song-player-detail">
                  {midi.beatsPerMinute.toFixed(1)} BPM · {midi.beatsPerBar}/4 · {bars} bars ·{' '}
                  {midi.ticksPerBeat} ticks per beat · {midi.tracks.length} tracks
                </span>
              </div>
              <div className="import-stage-actions">
                <button
                  className={live.status === 'playing' ? 'timeline-mode--on' : ''}
                  disabled={auditionTracks.length === 0 || live.status === 'loading'}
                  onClick={() => {
                    if (live.status === 'playing') live.pause()
                    else {
                      setScorePauseSignal((signal) => signal + 1)
                      void live.play()
                    }
                  }}
                  type="button"
                >
                  {live.status === 'loading'
                    ? 'Loading source preview…'
                    : live.status === 'playing'
                      ? '⏸ Pause source preview'
                      : '▶ Play interpreted MIDI'}
                </button>
                {midi.filePath ? (
                  <button
                    disabled={opening || operation !== null}
                    onClick={() => void reloadFile()}
                    title={`Re-read ${midi.filePath} from disk`}
                    type="button"
                  >
                    Reload same file
                  </button>
                ) : null}
                <button
                  disabled={opening || operation !== null}
                  onClick={() => void openFile()}
                  type="button"
                >
                  {opening ? 'Opening…' : 'Choose another MIDI…'}
                </button>
                <button
                  disabled={opening || operation !== null}
                  onClick={() => void openBlankScoreSetup()}
                  type="button"
                >
                  New blank score…
                </button>
              </div>
              <div className="import-audition-truth">
                <strong>Hearing:</strong> interpreted MIDI through the open ROM&rsquo;s engine
                {scratch ? (
                  <span>
                    {' '}
                    · frozen reference for A/B; the player in Stage 3 is the editable score
                  </span>
                ) : (
                  <span> · every Stage 2 choice updates the next play</span>
                )}
              </div>
              {live.error ? <span className="map-note map-note--error">{live.error}</span> : null}
              {live.maxDirectSoundVoices !== null ? (
                <span className="song-player-detail">
                  {live.maxDirectSoundVoices}-voice ceiling from the open ROM
                </span>
              ) : null}
            </section>

            {midi.warnings.map((warning) => (
              <p className="map-note map-note--error" key={warning}>
                {warning}
              </p>
            ))}

            {!scratch ? (
              <section
                className="import-controls import-controls--arrange import-workflow-card import-workflow-card--active"
                id="import-stage-interpret"
              >
                <div className="import-stage-heading">
                  <div>
                    <span className="import-stage-kicker">2 · Interpret MIDI</span>
                    <strong>Fit the source to the game</strong>
                    <span className="song-player-detail">
                      Choose the bank, timing, mix, and song shape before creating the editable
                      score.
                    </span>
                  </div>
                  <span className="import-stage-state import-stage-state--active">
                    Current step
                  </span>
                </div>
                <SearchableSongPicker
                  label="Instruments from"
                  onChange={(songId) => {
                    if (songId !== null) setVoicegroupSong(songId)
                  }}
                  songs={songs}
                  value={activeVoicegroupSong}
                />

                <label className="interpolation-toggle">
                  <span>Quantise</span>
                  <select
                    onChange={(event) => setQuantiseBeats(Number(event.target.value))}
                    value={quantiseBeats}
                  >
                    {QUANTISE_CHOICES.map((choice) => (
                      <option key={choice.label} value={choice.beats}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="interpolation-toggle">
                  <input
                    checked={monophonic}
                    onChange={(event) => setMonophonic(event.target.checked)}
                    type="checkbox"
                  />
                  {/* The chip channels cannot play a chord at all, so this is a real
                  choice rather than a tidying-up option. */}
                  <span>One note at a time per part</span>
                </label>

                <label className="interpolation-toggle">
                  <span>Tempo</span>
                  <input
                    max={400}
                    min={0}
                    onChange={(event) => setTempo(Number(event.target.value) || 0)}
                    placeholder={midi.beatsPerMinute.toFixed(0)}
                    style={{ width: '4.5em' }}
                    type="number"
                    value={tempo > 0 ? tempo : ''}
                  />
                  <span className="song-player-detail">
                    {tempo > 0 ? 'BPM' : `as written (${midi.beatsPerMinute.toFixed(0)})`}
                  </span>
                </label>

                <label className="interpolation-toggle">
                  <span>Spare parts</span>
                  {/* Empty tracks laid out alongside the import, so a melody has
                    somewhere to go the moment the bass is in. */}
                  <select
                    onChange={(pick) => setExtraTracks(Number(pick.target.value))}
                    value={extraTracks}
                  >
                    {[0, 1, 2, 3, 4, 6, 8].map((count) => (
                      <option key={count} value={count}>
                        {count}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="interpolation-toggle">
                  <span>Loop after</span>
                  <input
                    max={9999}
                    min={0}
                    onChange={(event) => setLoopBeats(Number(event.target.value) || 0)}
                    style={{ width: '5em' }}
                    type="number"
                    value={loopBeats}
                  />
                  <span>beats{loopBeats > 0 ? '' : ' (play once)'}</span>
                </label>

                <label className="interpolation-toggle">
                  <span>Reverb</span>
                  <input
                    max={127}
                    min={0}
                    onChange={(event) => setReverb(Number(event.target.value) || 0)}
                    style={{ width: '4em' }}
                    type="number"
                    value={reverb}
                  />
                </label>

                <button
                  className="import-primary-action"
                  disabled={enabled.length === 0 || overTrackLimit || operation !== null}
                  onClick={() => void sendToEditor()}
                  title="Lay this out as a song and edit it in the score view"
                  type="button"
                >
                  {operation === 'creating' ? 'Creating score…' : 'Create editable score →'}
                </button>
                {overTrackLimit ? (
                  <span className="map-note map-note--error">
                    {requestedTrackCount} tracks requested · the game can play 10. Disable parts or
                    reduce spare parts before creating the score.
                  </span>
                ) : null}
              </section>
            ) : null}

            {scratch ? (
              <section
                className={`import-controls import-controls--commit import-workflow-card ${
                  staged || appliedScoreIsCurrent ? 'import-workflow-card--active' : ''
                }`}
                id="import-stage-write"
              >
                <div className="import-stage-heading">
                  <div>
                    <span className="import-stage-kicker">4 · Write to ROM</span>
                    <strong>Place the edited score</strong>
                    <span className="song-player-detail">
                      Choose the slot, prepare verified bytes, then apply them to the open ROM
                      document. Saving the file remains a separate final action.
                    </span>
                  </div>
                  <span
                    className={`import-stage-state import-stage-state--${
                      appliedIsCurrent
                        ? 'complete'
                        : staged || appliedScoreIsCurrent
                          ? 'active'
                          : 'upcoming'
                    }`}
                  >
                    {appliedIsCurrent
                      ? 'Applied'
                      : staged
                        ? 'Review write'
                        : appliedScoreIsCurrent
                          ? 'New destination'
                          : 'Ready when you are'}
                  </span>
                </div>
                <SearchableSongPicker
                  allowEmpty
                  emptyLabel="Choose a slot…"
                  label="Replace song"
                  disabled={operation !== null}
                  onChange={(songId) => {
                    invalidatePreparedWrite('Destination changed; prepare a new verified write.')
                    setDestination(songId)
                  }}
                  songs={songs}
                  value={destination}
                />

                <button
                  className={!staged ? 'import-primary-action' : ''}
                  disabled={destination === null || operation !== null}
                  onClick={() => void writeToRom()}
                  title="Prepare the current song for ROM placement and review"
                  type="button"
                >
                  {operation === 'preparing' ? 'Preparing…' : 'Prepare verified write'}
                </button>
                {writeInvalidatedReason ? (
                  <span className="import-status-note import-status-note--warning">
                    {writeInvalidatedReason}
                  </span>
                ) : null}
                {staged ? (
                  <>
                    <span className="import-status-note import-status-note--ready">
                      Ready to apply · {staged.changedByteCount} B verified
                      {staged.blockedReason ? ` · ${staged.blockedReason}` : ''}
                    </span>
                    <button
                      className="import-primary-action"
                      disabled={!staged.canApply || operation !== null}
                      onClick={() => void applyWrite()}
                      type="button"
                    >
                      {operation === 'applying' ? 'Applying…' : 'Apply to open ROM →'}
                    </button>
                  </>
                ) : null}
                {appliedWrite ? (
                  <span
                    className={`import-status-note ${
                      appliedIsCurrent
                        ? 'import-status-note--success'
                        : 'import-status-note--warning'
                    }`}
                  >
                    {appliedIsCurrent
                      ? `Applied ${appliedWrite.changedByteCount} B to song ${appliedWrite.destinationSongId} · ${appliedWrite.destinationLabel}. Use Save to write the ROM file.`
                      : appliedScoreIsCurrent
                        ? `The current score is applied to song ${appliedWrite.destinationSongId}; prepare a new write to place it in the newly selected destination.`
                        : `Song ${appliedWrite.destinationSongId} contains an earlier applied version. The editable score has changed; prepare again to update it.`}
                  </span>
                ) : null}
              </section>
            ) : null}

            {scratch ? (
              <section
                className={`import-scratch import-workflow-card ${
                  staged || appliedScoreIsCurrent
                    ? 'import-workflow-card--complete'
                    : 'import-workflow-card--active'
                }`}
                id="import-stage-edit"
              >
                <div className="import-scratch-head">
                  <div className="import-stage-heading">
                    <div>
                      <span className="import-stage-kicker">3 · Edit score</span>
                      <strong>Edit and audition the authoritative score</strong>
                      <span className="song-player-detail">
                        Notes, instrument bank, voices, volume, pan, automation, loops and reverb
                        here are exactly what Stage 4 prepares.
                      </span>
                    </div>
                    <span
                      className={`import-stage-state import-stage-state--${
                        staged || appliedScoreIsCurrent ? 'complete' : 'active'
                      }`}
                    >
                      {staged || appliedScoreIsCurrent ? 'Prepared' : 'Authoritative score'}
                    </span>
                  </div>
                  <span className="song-player-detail">
                    {scratch.trackCount} parts · {scratch.noteCount} notes · {scratch.bytes} B
                    {scratch.shortenedNotes > 0
                      ? ` · ${scratch.shortenedNotes} notes shortened to fit one command`
                      : ''}
                  </span>
                  <span className="import-audition-truth">
                    <strong>Hearing here:</strong> editable score · use Stage 1&rsquo;s player for
                    the frozen source interpretation
                  </span>
                  <button
                    disabled={operation !== null}
                    onClick={() => void discardScratch()}
                    type="button"
                  >
                    Discard score &amp; return to setup
                  </button>
                </div>
                <SongTimeline
                  autoLoad
                  key={scratch.songId}
                  onContentChange={() => {
                    invalidatePreparedWrite('Score changed; prepare a new verified write.')
                    setScoreRevision((revision) => revision + 1)
                    setScratchContentRevision((revision) => revision + 1)
                  }}
                  onTimelineChange={syncScratchStructure}
                  onPlaybackStart={() => live.pause()}
                  pauseSignal={scorePauseSignal}
                  sessionId={sessionId}
                  songId={scratch.songId}
                />
                <VoicePalette
                  key={`${scratch.songId}:${scratchContentRevision}`}
                  sessionId={sessionId}
                  songId={scratch.songId}
                />
              </section>
            ) : null}

            <details
              className={`import-source-details ${scratch ? 'import-workflow-card--complete' : ''}`}
              id={scratch ? 'import-stage-interpret' : undefined}
              open={!scratch}
            >
              <summary>
                {scratch
                  ? '✓ 2 · Interpretation used to create this score'
                  : 'Track interpretation'}
                {' · '}
                {midi.tracks.length} source tracks
              </summary>
              {scratch ? (
                <>
                  <p className="song-player-detail">
                    Frozen source evidence—not live score controls. It remains available for
                    program, channel, timing and CC diagnosis; edit the result in Stage 3.
                  </p>
                  <div className="import-recipe-summary">
                    <span>
                      <strong>Bank</strong>
                      {auditionRecipe.voicegroupSong} · {auditionRecipe.voicegroupLabel}
                    </span>
                    <span>
                      <strong>Timing</strong>
                      {sourceQuantiseLabel} quantise ·{' '}
                      {auditionRecipe.monophonic ? 'monophonic' : 'polyphonic'}
                    </span>
                    <span>
                      <strong>Tempo</strong>
                      {auditionRecipe.tempo > 0
                        ? `${auditionRecipe.tempo} BPM override`
                        : `${midi.beatsPerMinute.toFixed(1)} BPM from MIDI`}
                    </span>
                    <span>
                      <strong>Shape</strong>
                      {auditionRecipe.loopBeats > 0
                        ? `loop at ${auditionRecipe.loopBeats} beats`
                        : 'play once'}{' '}
                      · reverb {auditionRecipe.reverb} · {auditionRecipe.extraTracks} spare tracks
                    </span>
                  </div>
                </>
              ) : null}
              <table className="import-tracks">
                <thead>
                  <tr>
                    <th>Use</th>
                    <th>Part</th>
                    <th>Notes</th>
                    <th>Range</th>
                    <th>Fits the clock</th>
                    <th>Instrument</th>
                    <th>Octave</th>
                    <th>Volume</th>
                    <th>Pan</th>
                  </tr>
                </thead>
                <tbody>
                  {midi.tracks.map((track) => {
                    const part = sourceSettingOf(track.index)
                    const drums = track.channels.includes(DRUM_CHANNEL)
                    const chosen = sourceRecipe
                      ? (auditionRecipe.voices[part.voice] ?? null)
                      : (palette?.voices.find((voice) => voice.voice === part.voice) ?? null)
                    return (
                      <tr className={part.enabled ? '' : 'import-track--off'} key={track.index}>
                        <td>
                          <input
                            checked={part.enabled}
                            disabled={scratch !== null}
                            onChange={(event) =>
                              update(track.index, { enabled: event.target.checked })
                            }
                            type="checkbox"
                          />
                        </td>
                        <td>
                          {track.name || `Track ${track.index}`}
                          {drums ? <span className="song-player-detail"> · drums</span> : null}
                          {track.overlapping > 0 ? (
                            <span className="song-player-detail">
                              {' '}
                              · {track.overlapping} overlapping
                            </span>
                          ) : null}
                        </td>
                        <td>{track.noteCount}</td>
                        <td>
                          {noteName(track.lowKey)}–{noteName(track.highKey)}
                        </td>
                        <td>
                          {/* The question that decides whether a file is usable at
                          all: MP2K has 24 ticks to a beat and no more. */}
                          {track.timingExact ? (
                            <span className="import-fit import-fit--exact">exact</span>
                          ) : (
                            <span className="import-fit import-fit--drift">
                              drifts {track.worstDriftTicks.toFixed(2)} ticks
                            </span>
                          )}
                          {track.tooShort > 0 ? ` · ${track.tooShort} too short` : ''}
                        </td>
                        <td>
                          {scratch ? (
                            <span className="import-readonly-value">
                              {auditionRecipe.voices[part.voice]?.label || `Voice ${part.voice}`}
                            </span>
                          ) : (
                            <select
                              onChange={(event) =>
                                update(track.index, { voice: Number(event.target.value) })
                              }
                              value={part.voice}
                            >
                              {palette ? (
                                palette.voices.map((voice) => (
                                  <option key={voice.voice} value={voice.voice}>
                                    {voice.label}
                                  </option>
                                ))
                              ) : (
                                <option value={part.voice}>Loading…</option>
                              )}
                            </select>
                          )}
                          {/* The mistake this screen used to invite: a melodic
                            part sent to a drum kit, where the key picks the
                            drum rather than the pitch. */}
                          {chosen && !chosen.pitched ? (
                            <div className="import-fit--drift">
                              {chosen.flags.includes('percussion')
                                ? 'A drum kit — the key picks the drum, not the pitch'
                                : 'Fixed pitch, so the melody will not be heard'}
                            </div>
                          ) : null}
                          {track.initialProgram === null && !drums ? (
                            <div className="import-fit--drift">No initial program in the MIDI</div>
                          ) : track.programChanges > 1 ? (
                            <div className="import-fit--drift">
                              {track.programChanges} program changes · import starts with{' '}
                              {track.initialProgram ?? 'the bank default'}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          {scratch ? (
                            <span className="import-readonly-value">
                              {part.transpose === 0
                                ? '—'
                                : `${part.transpose > 0 ? '+' : ''}${part.transpose / 12}`}
                            </span>
                          ) : (
                            <select
                              onChange={(event) =>
                                update(track.index, { transpose: Number(event.target.value) })
                              }
                              value={part.transpose}
                            >
                              {[-24, -12, 0, 12, 24].map((semitones) => (
                                <option key={semitones} value={semitones}>
                                  {semitones === 0
                                    ? '—'
                                    : `${semitones > 0 ? '+' : ''}${semitones / 12}`}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td>
                          {scratch ? (
                            <span className="import-readonly-value">
                              {part.volume} · {part.volumeOverride ? 'override' : 'MIDI'}
                              {track.volumeChanges > 0 ? ` · ${track.volumeChanges} changes` : ''}
                            </span>
                          ) : (
                            <>
                              <input
                                aria-label={`Track ${track.index} initial volume`}
                                max={127}
                                min={0}
                                onChange={(event) =>
                                  update(track.index, {
                                    volume: Number(event.target.value),
                                    volumeOverride: true
                                  })
                                }
                                title="Initial track volume; source MIDI automation remains after it"
                                type="number"
                                value={part.volume}
                              />
                              {part.volumeOverride ? (
                                <button
                                  onClick={() =>
                                    update(track.index, {
                                      volume: track.initialVolume,
                                      volumeOverride: false
                                    })
                                  }
                                  title="Use the MIDI file's initial volume"
                                  type="button"
                                >
                                  MIDI
                                </button>
                              ) : track.sourceVolume ? (
                                <div className="song-player-detail">
                                  MIDI
                                  {track.volumeChanges > 0
                                    ? ` · ${track.volumeChanges} changes`
                                    : ''}
                                </div>
                              ) : null}
                            </>
                          )}
                        </td>
                        <td>
                          {scratch ? (
                            <span className="import-readonly-value">
                              {part.pan} · {part.panOverride ? 'override' : 'MIDI'}
                              {track.panChanges > 0 ? ` · ${track.panChanges} changes` : ''}
                            </span>
                          ) : (
                            <>
                              <input
                                aria-label={`Track ${track.index} initial pan`}
                                max={63}
                                min={-64}
                                onChange={(event) =>
                                  update(track.index, {
                                    pan: Number(event.target.value) || 0,
                                    panOverride: true
                                  })
                                }
                                title="Initial stereo position; source MIDI automation remains after it"
                                type="number"
                                value={part.pan}
                              />
                              {part.panOverride ? (
                                <button
                                  onClick={() =>
                                    update(track.index, {
                                      pan: track.initialPan,
                                      panOverride: false
                                    })
                                  }
                                  title="Use the MIDI file's initial pan"
                                  type="button"
                                >
                                  MIDI
                                </button>
                              ) : track.sourcePan ? (
                                <div className="song-player-detail">
                                  MIDI{track.panChanges > 0 ? ` · ${track.panChanges} changes` : ''}
                                </div>
                              ) : null}
                            </>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </details>

            {!scratch ? (
              <p className="song-player-detail import-voicegroup-note">
                Instrument numbers index the selected voicegroup. MIDI values and deliberate
                overrides remain visible after conversion; the editable score becomes authoritative.
              </p>
            ) : null}
          </>
        ) : (
          <section
            className="import-workflow-card import-workflow-card--active import-empty-source"
            id="import-stage-source"
          >
            <div className="empty-glyph">♪</div>
            <div>
              <span className="import-stage-kicker">1 · Choose source</span>
              <strong>Import music or start composing</strong>
              <p className="song-player-detail">
                Inspect a MIDI before conversion, or begin with a native blank MP2K score. Neither
                path writes anything to the ROM until you review a verified write.
              </p>
            </div>
            <div className="import-empty-actions">
              <button
                className="import-primary-action"
                disabled={opening}
                onClick={() => void openBlankScoreSetup()}
                type="button"
              >
                New blank score
              </button>
              <button disabled={opening} onClick={() => void openFile()} type="button">
                {opening ? 'Opening…' : 'Choose MIDI…'}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  )
}
