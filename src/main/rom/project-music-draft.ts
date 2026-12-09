import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  existsSync,
  realpathSync
} from 'node:fs'
import { join, relative } from 'node:path'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { readSongInventory, readMidiConfig, planEmit } from '@gen3/expansion'
import { projectWrites } from '../project-build/coordination'
import {
  readMidiSource,
  editMidiSource,
  type MidiSourceNoteEdit,
  type MidiSourceEvent,
  type MidiSourceNote
} from '@gen3/rom-audio'
import { readSongTimeline } from '@gen3/rom-tables'
import {
  songEditPlanSchema,
  songTimelineSchema,
  type SongEditRequest,
  type SongEditPlanResult,
  type SongTimelineResult
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { projectMusicBuild } from './project-music-build'
import {
  compileProjectSong,
  materializeProjectSong,
  midiDeclaredParts,
  sourceTempo
} from './project-music-compile'

/**
 * The draft's changes as MIDI. A removed part is recorded as a `part:` marker
 * (its events are removed by their own changes); the marker is the draft's
 * bookkeeping, not an event, so it never reaches the file.
 */
function encode(source: ReturnType<typeof readMidiSource>, changes: Changes): Uint8Array {
  return editMidiSource(
    source,
    [...changes.values()].filter((change) => !change.id.startsWith('part:'))
  )
}
/** mid2agb writes `PAN, c_v+(cc-64)`: the studio's -64..63 is the controller minus 64, exactly. */
function panController(pan: number): number {
  if (!Number.isInteger(pan) || pan < -64 || pan > 63) throw new Error('Pan runs from -64 to 63.')
  return pan + 64
}
/** The loop end marker's tick, or the last event's: how long a source song is. */
function sourceLength(source: ReturnType<typeof readMidiSource>): number {
  const events = source.tracks.flatMap((track) => track.events)
  const end = events.find(
    (event) =>
      event.message[0] === 0xff &&
      event.message[1] >= 1 &&
      event.message[1] <= 7 &&
      event.message.at(-1) === 0x5d &&
      event.message.length === 4
  )
  return end?.tick ?? Math.max(0, ...events.map((event) => event.tick))
}
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const noteFields = {
  track: z.number().int().nonnegative(),
  channel: z.number().int().min(0).max(15),
  key: z.number().int().min(0).max(127),
  velocity: z.number().int().min(1).max(127),
  tick: z.number().int().nonnegative(),
  duration: z.number().int().nonnegative()
}
const recoverySchema = z.object({
  version: z.literal(1),
  revision: z.string(),
  original: z.string(),
  edited: z.string(),
  dependencies: z.array(z.tuple([z.string(), z.string()])),
  cursor: z.number().int().nonnegative(),
  nextId: z.number().int().positive(),
  nextNote: z.number().int().nonnegative(),
  /** Hash of the .mid on disk when written; absent means it was `original`. */
  saved: z.string().optional(),
  history: z
    .array(
      z.object({
        id: z.number().int().nonnegative(),
        group: z.string().optional(),
        changes: z.array(
          z.object({
            id: z.string(),
            insert: z.object(noteFields).optional(),
            remove: z.boolean().optional(),
            key: noteFields.key.optional(),
            velocity: noteFields.velocity.optional(),
            tick: noteFields.tick.optional(),
            duration: noteFields.duration.optional(),
            data: z.array(z.number().int().min(0).max(255)).optional(),
            event: z
              .object({
                track: z.number().int().nonnegative(),
                tick: z.number().int().nonnegative(),
                message: z.array(z.number().int().min(0).max(255))
              })
              .optional(),
            appendTrack: z
              .object({
                track: z.number().int().nonnegative(),
                channel: z.number().int().min(0).max(15),
                program: z.number().int().min(0).max(127)
              })
              .optional()
          })
        )
      })
    )
    .min(1)
})
let recoveryRoot: string | undefined
export function configureMusicDraftRecovery(directory: string): void {
  recoveryRoot = directory
}

type Changes = ReadonlyMap<string, MidiSourceNoteEdit>

export class ProjectMusicDraft {
  readonly build: ReturnType<typeof projectMusicBuild>
  readonly source: ReturnType<typeof readMidiSource>
  readonly path: string
  readonly symbol: string
  readonly options: string
  /** The source the edit history is relative to: the file as it was opened. */
  readonly revision: string
  /** The project's .mid as Studio last read or wrote it. Dirty means "differs from this". */
  private saved: string
  private readonly dependencies: ReadonlyMap<string, string>
  private history: { changes: Changes; id: number; group?: string }[]
  private compiled: ReturnType<typeof compileProjectSong>
  private readonly recoveryPath?: string
  /** The parts the opened source declares; added parts follow them, so indices never move. */
  private readonly baseParts: ReturnType<typeof midiDeclaredParts>
  private readonly baselineLoop: number
  private nextNote = 0
  private cursor = 0
  private nextId = 1

  constructor(
    readonly session: ExpansionDocumentSession,
    readonly songId: number,
    storageRoot?: string
  ) {
    this.build = projectMusicBuild(session.rootPath)
    const song = readSongInventory(session.rootPath).songs.find((song) => song.id === songId)
    if (!song?.midiPath)
      throw new Error('This song has no MIDI source; assembly editing is not enabled')
    this.path = song.midiPath
    this.symbol = song.symbol
    this.options = readMidiConfig(session.rootPath).get(song.symbol)?.options ?? ''
    const disk = new Uint8Array(readFileSync(this.path))
    this.saved = hash(disk)
    this.dependencies = new Map(
      ['sound/songs/midi/midi.cfg', 'sound/MPlayDef.s', 'tools/mid2agb/mid2agb'].map((path) => {
        const full = join(session.rootPath, path)
        return [full, hash(readFileSync(full))]
      })
    )
    if (storageRoot)
      this.recoveryPath = join(
        storageRoot,
        hash(
          Buffer.from(`${realpathSync(session.rootPath)}:${this.path}:${this.symbol}:${songId}`)
        ) + '.json'
      )
    let saved: z.infer<typeof recoverySchema> | undefined
    try {
      if (this.recoveryPath && existsSync(this.recoveryPath)) {
        saved = recoverySchema.parse(JSON.parse(readFileSync(this.recoveryPath, 'utf8')))
        // A record names the bytes that were on disk when it was written:
        // the source it started from, or the last Save. If what it holds is
        // what was or is on disk, there is nothing to lose when the project
        // has moved on since (a project Undo, a checkout): read the file.
        const onDisk = saved.saved ?? saved.revision
        const stale =
          onDisk !== this.saved ||
          JSON.stringify(saved.dependencies) !== JSON.stringify([...this.dependencies])
        const edited = hash(Buffer.from(saved.edited, 'base64'))
        if (stale && (edited === onDisk || edited === this.saved)) saved = undefined
        else if (stale) throw new Error('Source or compiler inputs changed')
      }
    } catch (error) {
      throw this.retained(error)
    }
    // After a Save the edit history is still relative to the source the draft
    // was opened on, so that source, not the saved file, is the baseline.
    this.source = readMidiSource(saved ? Buffer.from(saved.original, 'base64') : disk)
    this.revision = hash(this.source.bytes)
    this.baseParts = midiDeclaredParts(this.source.bytes)
    this.nextNote = Math.max(...this.source.tracks.map((track) => track.events.length), 0)
    this.compiled = this.compile(this.source.bytes, new Map())
    // A new song has no part sounding, so no compiled loop: its source loop
    // marker, or its last event, is the length a person writes inside.
    this.baselineLoop =
      readSongTimeline(this.image, this.details, songId)?.loopTicks ||
      Math.floor((sourceLength(this.source) * 24) / this.source.division)
    this.history = [{ changes: new Map(), id: 0 }]
    if (!saved) return
    try {
      if (saved.cursor >= saved.history.length) throw new Error('Invalid recovery cursor')
      const history = saved.history.map((entry) => ({
        id: entry.id,
        group: entry.group,
        changes: new Map(entry.changes.map((change) => [change.id, change]))
      }))
      const bytes = encode(this.source, history[saved.cursor].changes)
      if (Buffer.from(bytes).toString('base64') !== saved.edited)
        throw new Error('Recovery bytes do not match their edit history')
      const compiled = this.compile(bytes, history[saved.cursor].changes)
      this.history = history
      this.cursor = saved.cursor
      this.nextId = saved.nextId
      this.nextNote = saved.nextNote
      this.compiled = compiled
    } catch (error) {
      throw this.retained(error)
    }
  }
  private retained(error: unknown): Error {
    return new Error(
      `MIDI recovery retained at ${this.recoveryPath}; cannot restore automatically: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  private persist(
    history = this.history,
    cursor = this.cursor,
    nextId = this.nextId,
    nextNote = this.nextNote
  ): void {
    if (!this.recoveryPath) return
    mkdirSync(join(this.recoveryPath, '..'), { recursive: true })
    const temporary = `${this.recoveryPath}.tmp`
    writeFileSync(
      temporary,
      JSON.stringify({
        version: 1,
        revision: this.revision,
        saved: this.saved,
        original: Buffer.from(this.source.bytes).toString('base64'),
        edited: Buffer.from(encode(this.source, history[cursor].changes)).toString('base64'),
        dependencies: [...this.dependencies],
        history: history.map((entry) => ({
          id: entry.id,
          group: entry.group,
          changes: [...entry.changes.values()]
        })),
        cursor,
        nextId,
        nextNote
      }),
      { flush: true }
    )
    renameSync(temporary, this.recoveryPath)
  }
  private compile(bytes: Uint8Array, changes: Changes): ReturnType<typeof compileProjectSong> {
    return compileProjectSong(
      this.build,
      this.session.rootPath,
      this.symbol,
      this.options,
      bytes,
      this.parts(changes)
    )
  }
  /** The opened parts, then any added ones in the order they were added. */
  private parts(changes = this.history[this.cursor].changes): ReturnType<typeof midiDeclaredParts> {
    return [
      ...this.baseParts.filter((part) => !changes.has(`part:${part.track}:${part.channel}`)),
      ...[...changes.values()]
        .flatMap((change) => (change.appendTrack ? [change.appendTrack] : []))
        .sort((a, b) => a.track - b.track)
        .map(({ track, channel, program }) => ({ track, channel, voice: program }))
    ]
  }
  get image(): typeof this.build.image {
    return materializeProjectSong(this.build, this.songId, this.compiled)
  }
  get details(): typeof this.build.details {
    return this.build.details
  }
  get bytes(): Uint8Array {
    return encode(this.source, this.history[this.cursor].changes)
  }
  private notes(changes = this.history[this.cursor].changes): MidiSourceNote[] {
    return [
      ...this.source.notes,
      ...[...changes.values()]
        .filter((change) => change.insert)
        .map((change) => ({ ...change.insert!, id: change.id, endId: `${change.id}:off` }))
    ]
      .filter((note) => !changes.get(note.id)?.remove)
      .map((note) => ({ ...note, ...changes.get(note.id) }))
  }
  timeline(): SongTimelineResult {
    const timeline = readSongTimeline(this.image, this.details, this.songId)
    if (!timeline) throw new Error('The source MIDI produces no playable score')
    const channels = this.compiled.channels
    const lookup = new Map<string, MidiSourceNote[]>()
    for (const note of this.notes()) {
      const key = `${note.track}:${note.channel}:${Math.floor((note.tick * 24) / this.source.division)}:${note.key}`
      lookup.set(key, [...(lookup.get(key) ?? []), note])
    }
    const events = this.source.tracks.map((track) => track.events)
    const parts = this.parts()
    // The MIDI controller behind a compiled VOL or PAN: same part, same game tick.
    const controller = (
      part: (typeof parts)[number] | undefined,
      number: 7 | 10,
      tick?: number
    ): { blockOffset: number; eventIndex: number } | null => {
      if (!part || part.track >= events.length) return null
      const found = events[part.track].filter(
        (event) =>
          event.message[0] === (0xb0 | part.channel) &&
          event.message[1] === number &&
          (tick === undefined || Math.floor((event.tick * 24) / this.source.division) === tick)
      )
      const event = tick === undefined ? found[0] : found.length === 1 ? found[0] : undefined
      return event ? { blockOffset: part.track, eventIndex: Number(event.id.split(':')[1]) } : null
    }
    return songTimelineSchema.parse({
      ...timeline,
      trackCapacity: 10,
      // A song with nothing sounding yet has no compiled tempo to report.
      tempoChanges:
        timeline.tempoChanges.length > 0
          ? timeline.tempoChanges
          : [{ tick: 0, beatsPerMinute: Math.round(sourceTempo(this.bytes) ?? 150) }],
      // The instrument picker edits the part's first program change, the
      // event mid2agb turns into the VOICE the compiled score reports.
      tracks: timeline.tracks.map((track) => {
        const part = parts[track.track]
        // An added part's program change is the first event of its own track.
        const program = !part
          ? undefined
          : part.track >= events.length
            ? '0'
            : events[part.track]
                .find((event) => event.message[0] === (0xc0 | part.channel))
                ?.id.split(':')[1]
        return {
          ...track,
          voiceSource:
            program === undefined
              ? null
              : { blockOffset: part!.track, eventIndex: Number(program) },
          // The part's first CC7 and CC10, which mid2agb turns into its VOL and PAN.
          volumeSource: controller(part, 7),
          panSource: controller(part, 10)
        }
      }),
      controls: timeline.controls.map((control) => ({
        ...control,
        source:
          control.kind === 'volume' || control.kind === 'pan'
            ? controller(parts[control.track], control.kind === 'volume' ? 7 : 10, control.tick)
            : null
      })),
      loopTicks: Math.max(timeline.loopTicks, this.length()),
      status: 'ready',
      reason: 'MIDI source draft · draft recovery is automatic; Save writes the project .mid.',
      voicegroupSongId: this.songId,
      arrangementKey: `project-midi:${this.session.rootPath}:${this.symbol}:${this.revision}`,
      // Markers belong to the song, not to one revision of its file: a Save keeps them.
      sectionKey: `project-midi:${this.session.rootPath}:${this.symbol}`,
      notes: timeline.notes.map((note) => {
        const matches =
          lookup.get(
            `${parts[note.track]?.track}:${channels[note.track]}:${note.tick}:${note.key}`
          ) ?? []
        if (matches.length !== 1)
          return {
            ...note,
            // Plays, but no single source note owns it: edits on it refuse.
            eventId: `compiled:${note.eventId}`
          }
        const source = matches[0]
        return {
          ...note,
          velocity: source.velocity,
          eventId: `midi:${source.id}`,
          source: { blockOffset: source.track, eventIndex: Number(source.id.split(':')[1]) }
        }
      })
    })
  }
  plan(reason = ''): SongEditPlanResult {
    return songEditPlanSchema.parse({
      status: 'ready',
      reason,
      songId: this.songId,
      hasChanges: hash(this.bytes) !== this.saved,
      headerChanged: false,
      canUndo: this.cursor > 0,
      canRedo: this.cursor < this.history.length - 1,
      undoEntryIds: this.history.slice(1, this.cursor + 1).map((entry) => entry.id),
      redoEntryIds: this.history.slice(this.cursor + 1).map((entry) => entry.id),
      source: null,
      eventId: null,
      eventIds: [],
      refusals: [],
      editedBlocks: new Set(
        [...this.history[this.cursor].changes.keys()].map((id) => id.split(':')[0])
      ).size,
      relocations: 0,
      bytesToReserve: 0,
      pointersToRewrite: 0,
      blocks: []
    })
  }
  private assertFresh(): void {
    for (const [path, revision] of this.dependencies)
      if (hash(readFileSync(path)) !== revision)
        throw new Error(
          'Music compiler settings changed outside Studio. Reopen the project before continuing this draft.'
        )
    if (hash(readFileSync(this.path)) !== this.saved)
      throw new Error(
        'The MIDI source changed outside Studio. Your draft is retained; reopen the project before editing the new version.'
      )
  }
  /** The exact bytes a Save would write, checked against the file and compiler inputs. */
  sourcePreview(): {
    path: string
    before: Uint8Array
    after: Uint8Array
    beforeRevision: string
    afterRevision: string
  } {
    this.assertFresh()
    const after = this.bytes
    return {
      path: this.path,
      before: new Uint8Array(readFileSync(this.path)),
      after,
      beforeRevision: this.saved,
      afterRevision: hash(after)
    }
  }
  /**
   * Writes the draft into the project's `.mid`, as one undoable project change.
   *
   * Under the shared write lease, so a build cannot read a half-written file
   * and the stale check cannot race another writer. The history is kept: an
   * Undo after Save makes the draft dirty again rather than vanishing, and the
   * project's own Undo puts the old file back (the draft then re-reads it).
   */
  save(): SongEditPlanResult {
    return projectWrites.writeSync(this.session.rootPath, 'Save song', () => {
      const preview = this.sourcePreview()
      if (preview.beforeRevision === preview.afterRevision) return this.plan()
      const file = relative(this.session.rootPath, this.path)
      this.session.apply(
        planEmit(this.session.rootPath, `Save ${file}`, [
          { path: file, contents: preview.after, mode: 'rewrite' }
        ])
      )
      this.saved = preview.afterRevision
      this.persist()
      return this.plan(`Saved ${file}. Build to hear it in the game.`)
    })
  }
  /** Nothing unsaved, but the file or compiler inputs moved: nothing to lose, so re-read. */
  get outdated(): boolean {
    if (hash(this.bytes) !== this.saved) return false
    try {
      this.assertFresh()
      return false
    } catch {
      return true
    }
  }
  /** The conductor's loop markers, `[` and `]`, as mid2agb reads them. */
  private markers(): { start?: MidiSourceEvent; end?: MidiSourceEvent; both?: MidiSourceEvent } {
    const text = (event: MidiSourceEvent): string =>
      event.message[0] === 0xff && event.message[1] >= 1 && event.message[1] <= 7
        ? Buffer.from(event.message.subarray(3)).toString('latin1')
        : ''
    const events = this.source.tracks[0]?.events ?? []
    return {
      start: events.find((event) => text(event) === '['),
      end: events.find((event) => text(event) === ']'),
      both: events.find((event) => text(event) === '][')
    }
  }
  /** How far a person may write: the opened length, or further if the loop end moved out. */
  private length(changes = this.history[this.cursor].changes): number {
    const end = this.markers().end
    const tick = end ? (changes.get(end.id)?.tick ?? end.tick) : 0
    const inserted = changes.get('0:loop-end')?.event?.tick ?? 0
    return Math.max(
      this.baselineLoop,
      Math.floor((Math.max(tick, inserted) * 24) / this.source.division)
    )
  }
  /**
   * The tempo meta event that mid2agb compiles to exactly this BPM. It writes
   * `TEMPO, round(60000000 / µs per beat) * tbs / 2`, so the game keeps whole
   * BPM halved: an odd BPM cannot be stored, and is refused, not rounded.
   */
  private tempoChanges(bpm: number): MidiSourceNoteEdit[] {
    if (/(?:^|\s)-X\b/.test(this.options))
      throw new Error('This song doubles its clock (-X); edit its tempo in the MIDI.')
    if (!Number.isInteger(bpm) || bpm < 2 || bpm > 510 || bpm % 2 !== 0)
      throw new Error(
        `MP2K stores tempo as BPM / 2, so ${bpm} cannot be written exactly. Nearest: ${Math.max(2, bpm - (bpm % 2 || 1))} or ${Math.min(510, bpm + (bpm % 2 ? 1 : 2))}.`
      )
    const micro = Math.round(60_000_000 / bpm)
    const compiled = Math.floor(Math.round(Math.fround(60_000_000 / Math.fround(micro))) / 2) * 2
    if (compiled !== bpm) throw new Error(`${bpm} BPM does not survive mid2agb's rounding.`)
    const data = [0x51, 3, (micro >> 16) & 255, (micro >> 8) & 255, micro & 255]
    const tempo = this.source.tracks[0]?.events.find(
      (event) => event.message[0] === 0xff && event.message[1] === 0x51
    )
    return [
      tempo
        ? { id: tempo.id, data }
        : { id: '0:tempo', event: { track: 0, tick: 0, message: [0xff, ...data] } }
    ]
  }
  /** The studio's loop as the conductor's `[` and `]` markers: moved, added, or removed. */
  private loopChanges(loop: {
    startTick: number
    endTick: number
    enabled: boolean
  }): MidiSourceNoteEdit[] {
    const { start, end, both } = this.markers()
    if (both)
      throw new Error('This song chains loops with "][" markers; edit its loop in the MIDI.')
    if (!loop.enabled)
      return [start, end].flatMap((event) => (event ? [{ id: event.id, remove: true }] : []))
    if (loop.endTick <= loop.startTick) throw new Error('The loop must end after it starts.')
    const marker = (
      event: MidiSourceEvent | undefined,
      id: string,
      tick: number,
      byte: number
    ): MidiSourceNoteEdit =>
      event
        ? { id: event.id, tick }
        : { id, event: { track: 0, tick, message: [0xff, 0x06, 1, byte] } }
    return [
      marker(start, '0:loop-start', this.sourceTicks(loop.startTick), 0x5b),
      marker(end, '0:loop-end', this.sourceTicks(loop.endTick), 0x5d)
    ]
  }
  /**
   * The CC7 that mid2agb compiles to exactly this VOL. It writes
   * `VOL, cc*<song>_mvl/mxv`: the song's `-V` times the controller over 127,
   * rounded down by the assembler. Below `-V127` several controllers give one
   * volume (the current one is kept if it does); above it some volumes have
   * none, and a near value is refused rather than written.
   */
  private volumeController(volume: number, current: number): number {
    const scale = Number(/(?:^|\s)-V(\d+)/.exec(this.options)?.[1] ?? 127)
    const compiled = (cc: number): number => Math.floor((cc * scale) / 127)
    if (compiled(current) === volume) return current
    const exact = Array.from({ length: 128 }, (_, cc) => cc).find((cc) => compiled(cc) === volume)
    if (exact !== undefined) return exact
    const reachable = Array.from({ length: 128 }, (_, cc) => compiled(cc))
    const near = [
      Math.max(...reachable.filter((value) => value < volume)),
      Math.min(...reachable.filter((value) => value > volume))
    ].filter(Number.isFinite)
    throw new Error(
      `This song compiles volume as CC7 × ${scale} / 127 (its -V${scale}), so ${volume} cannot be written exactly. Nearest: ${near.join(' or ')}.`
    )
  }
  /**
   * One channel cannot hold two sounding notes of one key: MIDI would not know
   * which note-off ends which. A take recorded over a pass that already has the
   * same notes would otherwise be refused whole. New notes win, as in a DAW's
   * replace recording: a note they start on is replaced, a note sounding when
   * they start is cut there, and a new note is cut where the next one begins.
   */
  private settleOverlaps(changes: Map<string, MidiSourceNoteEdit>, inserted: Set<string>): void {
    const notes = this.notes(changes).map(
      (note): { -readonly [K in keyof MidiSourceNote]: MidiSourceNote[K] } => ({ ...note })
    )
    for (const added of notes.filter((note) => inserted.has(note.id))) {
      for (const other of notes) {
        if (
          other.id === added.id ||
          other.track !== added.track ||
          other.channel !== added.channel ||
          other.key !== added.key ||
          changes.get(other.id)?.remove ||
          other.tick >= added.tick + added.duration ||
          other.tick + other.duration <= added.tick
        )
          continue
        const change = changes.get(other.id)
        if (other.tick === added.tick && !inserted.has(other.id)) {
          if (change?.insert) changes.delete(other.id)
          else changes.set(other.id, { ...change, id: other.id, remove: true })
        } else if (other.tick < added.tick)
          changes.set(other.id, { ...change, id: other.id, duration: added.tick - other.tick })
        else {
          const own = changes.get(added.id)!
          changes.set(added.id, {
            ...own,
            insert: { ...own.insert!, duration: other.tick - added.tick }
          })
          added.duration = other.tick - added.tick
        }
      }
    }
  }
  private sourceTicks(ticks: number): number {
    const value = (ticks * this.source.division) / 24
    if (!Number.isInteger(value))
      throw new Error('This MIDI timing resolution cannot represent that exact game-tick edit.')
    return value
  }
  edit(request: SongEditRequest): SongEditPlanResult {
    try {
      this.assertFresh()
      if (request.operation === 'undo' || request.operation === 'redo') {
        const next =
          request.operation === 'undo'
            ? Math.max(0, this.cursor - 1)
            : Math.min(this.history.length - 1, this.cursor + 1)
        const compiled = this.compile(
          encode(this.source, this.history[next].changes),
          this.history[next].changes
        )
        this.persist(this.history, next)
        this.compiled = compiled
        this.cursor = next
        return this.plan()
      }
      const changes = new Map(this.history[this.cursor].changes)
      const eventIds: string[] = []
      let nextNote = this.nextNote
      if (request.operation === 'revert') changes.clear()
      else {
        const edits = request.operation === 'batch' ? request.edits : [request]
        for (const edit of edits) {
          if (edit.operation === 'insert' || edit.operation === 'reassign') {
            if (edit.localTick >= this.length(changes))
              throw new Error(
                'Write inside the existing song length. Source loop editing is not enabled yet.'
              )
            if (edit.operation === 'reassign') {
              const oldId = `${edit.source.blockOffset}:${edit.source.eventIndex}`
              if (!this.notes(changes).some((note) => note.id === oldId))
                throw new Error('The source note is missing')
              changes.set(oldId, { ...changes.get(oldId), id: oldId, remove: true })
            }
            const part = this.parts(changes)[edit.track]
            if (!part) throw new Error('The destination MIDI part is missing')
            const id = `${part.track}:${nextNote++}`
            changes.set(id, {
              id,
              insert: {
                ...part,
                tick: this.sourceTicks(edit.localTick),
                duration: this.sourceTicks(edit.gateTicks),
                key: edit.key,
                velocity: edit.velocity
              }
            })
            eventIds.push(`midi:${id}`)
            continue
          }
          if (edit.operation === 'voice') {
            // A part's instrument is its program change; the score points at it.
            const added = changes.get(`${edit.source.blockOffset}:track`)?.appendTrack
            if (added) {
              const id = `${added.track}:track`
              changes.set(id, { id, appendTrack: { ...added, program: edit.voice } })
              continue
            }
            const id = `${edit.source.blockOffset}:${edit.source.eventIndex}`
            changes.set(id, { ...changes.get(id), id, data: [edit.voice] })
            continue
          }
          if (edit.operation === 'tempo') {
            for (const change of this.tempoChanges(edit.value)) changes.set(change.id, change)
            continue
          }
          if (edit.operation === 'loop') {
            // Markers this draft added are dropped and re-made, never removed as events.
            changes.delete('0:loop-start')
            changes.delete('0:loop-end')
            for (const change of this.loopChanges(edit)) changes.set(change.id, change)
            continue
          }
          if (edit.operation === 'control') {
            const id = `${edit.source.blockOffset}:${edit.source.eventIndex}`
            const event = this.source.tracks[edit.source.blockOffset]?.events.find(
              (candidate) => candidate.id === id
            )
            const number = event && event.message[0] >> 4 === 0xb ? event.message[1] : -1
            if (number !== 7 && number !== 10)
              throw new Error('This point has no single MIDI volume or pan controller behind it.')
            changes.set(id, {
              ...changes.get(id),
              id,
              data: [
                number,
                number === 7
                  ? this.volumeController(edit.value, event!.message[2])
                  : panController(edit.value)
              ]
            })
            continue
          }
          if (edit.operation === 'removeTrack') {
            const part = this.parts(changes)[edit.track]
            if (!part) throw new Error('The MIDI part is missing')
            const added = changes.get(`${part.track}:track`)
            if (added) {
              // An added part goes the way it came, if nothing was added after it.
              if (changes.has(`${part.track + 1}:track`))
                throw new Error('Remove the parts added after this one first.')
              for (const [id, change] of [...changes])
                if (id === added.id || change.insert?.track === part.track) changes.delete(id)
              continue
            }
            // A part of the opened file: every event on its channel in its track
            // goes, notes by their pairs. The track stays, so no index moves.
            for (const event of this.source.tracks[part.track].events) {
              const status = event.message[0]
              if (status < 0x80 || status >= 0xf0 || (status & 15) !== part.channel) continue
              changes.set(event.id, { ...changes.get(event.id), id: event.id, remove: true })
            }
            for (const [id, change] of [...changes])
              if (change.insert?.track === part.track && change.insert.channel === part.channel)
                changes.delete(id)
            changes.set(`part:${part.track}:${part.channel}`, {
              id: `part:${part.track}:${part.channel}`
            })
            continue
          }
          if (edit.operation === 'addTrack') {
            const parts = this.parts(changes)
            if (parts.length >= 10) throw new Error('The music player sounds at most ten parts.')
            // A channel nothing in the file uses, so the new part cannot merge with another.
            const used = new Set([
              ...parts.map((part) => part.channel),
              ...this.source.tracks.flatMap((track) =>
                track.events
                  .filter((event) => event.message[0] >= 0x80 && event.message[0] < 0xf0)
                  .map((event) => event.message[0] & 15)
              )
            ])
            const channel = Array.from({ length: 16 }, (_, index) => index).find(
              (index) => !used.has(index)
            )
            if (channel === undefined) throw new Error('Every MIDI channel in this song is in use.')
            const track =
              Math.max(this.source.tracks.length - 1, ...parts.map((part) => part.track)) + 1
            const id = `${track}:track`
            changes.set(id, {
              id,
              appendTrack: { track, channel, program: parts.at(-1)?.voice ?? 0 }
            })
            continue
          }
          if (edit.operation === 'transposeTrack') {
            const part = this.parts(changes)[edit.track]
            if (!part) throw new Error('The MIDI part is missing')
            for (const note of this.notes(changes))
              if (note.track === part.track && note.channel === part.channel)
                changes.set(note.id, {
                  ...changes.get(note.id),
                  id: note.id,
                  key: note.key + edit.semitones
                })
            continue
          }
          if (!['edit', 'move', 'length', 'delete'].includes(edit.operation) || !('source' in edit))
            throw new Error(
              'This source MIDI operation is not connected yet. Notes, adding a part, a part’s instrument and its octave are supported.'
            )
          const id = `${edit.source.blockOffset}:${edit.source.eventIndex}`
          const note = this.notes(changes).find((note) => note.id === id)
          if (!note)
            throw new Error(
              'This compiled note has no unique MIDI source identity and cannot be edited safely.'
            )
          const change: MidiSourceNoteEdit = { ...changes.get(id), id }
          if (edit.operation === 'delete') Object.assign(change, { remove: true })
          else if (edit.operation === 'edit')
            Object.assign(change, {
              ...(edit.key === undefined ? {} : { key: edit.key }),
              ...(edit.velocity === undefined ? {} : { velocity: edit.velocity })
            })
          else if (edit.operation === 'move')
            Object.assign(change, {
              tick: note.tick + this.sourceTicks(edit.deltaTicks)
            })
          else if (edit.operation === 'length')
            Object.assign(change, {
              duration: this.sourceTicks(edit.ticks)
            })
          if (
            change.tick !== undefined &&
            Math.floor((change.tick * 24) / this.source.division) >= this.length(changes)
          )
            throw new Error(
              'Move notes inside the existing song length. Source loop editing is not enabled yet.'
            )
          changes.set(id, change)
        }
      }
      this.settleOverlaps(changes, new Set(eventIds.map((id) => id.slice('midi:'.length))))
      const bytes = encode(this.source, changes)
      if (hash(bytes) === hash(this.bytes)) return this.plan()
      const compiled = this.compile(bytes, changes)
      const score = readSongTimeline(
        materializeProjectSong(this.build, this.songId, compiled),
        this.details,
        this.songId
      )
      for (const note of this.notes(changes).filter((note) => changes.has(note.id))) {
        const track = this.parts(changes).findIndex(
          (part) => part.track === note.track && part.channel === note.channel
        )
        if (
          !score?.notes.some(
            (candidate) =>
              candidate.track === track &&
              candidate.key === note.key &&
              candidate.tick === Math.floor((note.tick * 24) / this.source.division)
          )
        )
          throw new Error(
            'This note is not reachable in the compiled score. Keep it inside the part’s source loop.'
          )
      }
      const group = request.operation === 'batch' ? request.historyGroup : undefined
      const merge =
        group !== undefined &&
        this.cursor > 0 &&
        this.cursor === this.history.length - 1 &&
        this.history[this.cursor].group === group
      const nextCursor = merge ? this.cursor : this.cursor + 1
      const history = [
        ...this.history.slice(0, nextCursor),
        { changes, id: merge ? this.history[this.cursor].id : this.nextId, group }
      ]
      this.persist(history, nextCursor, this.nextId + (merge ? 0 : 1), nextNote)
      this.nextNote = nextNote
      if (!merge) this.nextId++
      this.history = history
      this.cursor = nextCursor
      this.compiled = compiled
      return { ...this.plan(), eventIds, eventId: eventIds.at(-1) ?? null }
    } catch (error) {
      return {
        ...this.plan(),
        status: 'rejected',
        reason: error instanceof Error ? error.message : String(error)
      }
    }
  }
}
const drafts = new WeakMap<ExpansionDocumentSession, Map<number, ProjectMusicDraft>>()
export function projectMusicDraft(
  session: ExpansionDocumentSession,
  songId: number
): ProjectMusicDraft {
  let songs = drafts.get(session)
  if (!songs) {
    songs = new Map()
    drafts.set(session, songs)
  }
  let draft = songs.get(songId)
  if (!draft || draft.outdated) {
    draft = new ProjectMusicDraft(session, songId, recoveryRoot)
    songs.set(songId, draft)
  }
  return draft
}
