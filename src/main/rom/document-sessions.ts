import { createHash, randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { applyChangeSet, invertChangeSet, type ChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { SongEditSession, type MidiFile, type SpaceReserver } from '@gen3/rom-audio'
import {
  EMPTY_PROJECT_SIDECAR,
  type HeightAnswer,
  type MapPrefab,
  type ProjectSidecar
} from './project-sidecar'

/**
 * How many applied changes can be taken back.
 *
 * Each entry holds the bytes it would restore, so the cost is bounded by what
 * was written rather than by the ROM size. A large paint stroke is a few tens
 * of kilobytes and this depth keeps the whole history well under a megabyte.
 */
const UNDO_DEPTH = 50

export interface ChangeSetAuthorization {
  readonly canApply: boolean
  readonly blockedReason: string | null
}

interface StagedChangeSet {
  readonly changeSet: ChangeSet
  readonly authorization: ChangeSetAuthorization
}

/** What a history entry does besides bytes, both ways. */
export interface HistoryEffect {
  readonly redo: () => void
  readonly undo: () => void
}

export class RomDocumentSession {
  readonly id: string
  readonly #arrangementIdentity: string
  readonly #songArrangementKeys = new Map<number, string>()
  readonly #songSectionKeys = new Map<number, string>()
  readonly filePath: string
  #image: RomImage
  readonly #pendingChangeSets = new Map<string, StagedChangeSet>()
  /** Inverses of applied changes, most recent last. */
  readonly #undo: ChangeSet[] = []
  /** Changes taken back and re-appliable, most recent last. */
  readonly #redo: ChangeSet[] = []
  /**
   * What a history entry does besides bytes, kept beside the stacks entry for
   * entry (null for an ordinary change). A Heights answer lives in the
   * sidecar, not the image, yet ⌘Z takes it back like anything else.
   */
  readonly #undoEffects: (HistoryEffect | null)[] = []
  readonly #redoEffects: (HistoryEffect | null)[] = []
  #savedSinceLastChange = true
  /** The user-chosen working copy. The immutable source path is never used here. */
  #savePath: string | null = null
  /**
   * What each file this session reads or writes looked like at the time.
   *
   * A session holds the whole ROM from the moment it opens, so a save puts back
   * every byte of it — including the parts nobody in this window touched. If
   * something else has written the file in between, that save silently undoes
   * the other edit, and nothing here can tell: the image is exactly what this
   * session believes it should be.
   *
   * These fingerprints are what makes that detectable. `saveRomSessionTo`
   * compares the file on disk with the entry for its path and refuses when they
   * disagree. Keyed by resolved path because Save As means a session can have a
   * legitimate history with more than one file.
   */
  readonly #fileFingerprints = new Map<string, string>()
  /**
   * Names for this hack's own flags, variables, and specials.
   *
   * Loaded once from disk after construction (`loadProjectSidecar`) — the
   * constructor stays synchronous, and a read failure never blocks opening
   * the ROM. Mutated in place by `setProjectName`; persisting the result to
   * disk is the caller's job, the same division `applyChangeSet` draws
   * between changing the image and saving it to a file.
   */
  #projectSidecar: ProjectSidecar = EMPTY_PROJECT_SIDECAR
  /**
   * Songs with unwritten note edits, keyed by song id.
   *
   * These sit alongside the change sets rather than inside them because they
   * are not yet a write: a song is edited, heard, and edited again long before
   * anyone decides to commit it. Turning one into a `ChangeSet` is a separate,
   * explicit step.
   */
  readonly #songEdits = new Map<number, SongEditSession>()
  /** The last candidate built per song, so a redraw is not a 16 MB copy. */
  readonly #songCandidates = new Map<number, RomImage>()
  /**
   * A MIDI file opened for import, and the name it came from.
   *
   * Held on the session rather than shipped to the renderer because the parsed
   * form is what every preview is built from, and re-parsing a file on each
   * change of instrument would be work for nothing.
   */
  #importedMidi: {
    readonly fileName: string
    readonly filePath: string
    readonly file: MidiFile
    /** SHA-256 of the file's bytes: what makes two opens of it the same music. */
    readonly contentHash: string
  } | null = null
  /**
   * Songs whose bytes are not in the cartridge.
   *
   * Imported music is laid out in an image extended past the ROM's own end, and
   * the song table entry is repointed there. Everything downstream — the
   * sequencer, the piano roll, the edit session — then treats it as an ordinary
   * song, because as far as they can tell it is one.
   *
   * That space does not exist on a cartridge, which is precisely why a scratch
   * song can be heard and edited but not yet saved. Placing it for real is the
   * allocator's job.
   */
  readonly #songBases = new Map<number, RomImage>()
  /**
   * Room left over after a scratch song, for its blocks to grow into.
   *
   * Editing all but always makes a block bigger — a note added is a note's
   * worth of bytes — and a block with nowhere to go is simply dropped, which
   * looks exactly like the editor ignoring you. A song laid out beyond the
   * cartridge can be given slack; one inside it has to wait for the allocator.
   */
  readonly #songFreeSpace = new Map<number, { start: number; length: number }>()
  /** Fresh allocator adapters for ROM-backed songs, installed by main. */
  readonly #songSpaceFactories = new Map<number, () => SpaceReserver>()

  constructor(filePath: string, bytes: Uint8Array) {
    this.#arrangementIdentity = createHash('sha256')
      .update(resolve(filePath))
      .update(bytes)
      .digest('hex')
    this.id = randomUUID()
    this.filePath = filePath
    this.#image = RomImage.from(bytes)
  }

  get image(): RomImage {
    return this.#image
  }

  get projectSidecar(): ProjectSidecar {
    return this.#projectSidecar
  }

  /** Adopts a sidecar read from disk. Called once, right after construction. */
  loadProjectSidecar(sidecar: ProjectSidecar): void {
    this.#projectSidecar = sidecar
  }

  /** Sets or, with `name: null`, clears one project name. */
  /**
   * Saves a prefab, or removes one when `prefab` is null.
   *
   * Newest first, and a repeated name replaces rather than duplicating: people
   * refine a prefab and save it again under the same name far more often than
   * they want two of them.
   */
  /**
   * Where allocations may start, or null for anywhere.
   *
   * Lives with the project rather than the session because it is a decision
   * about the hack, not about this sitting: a hacker who reserved the low half
   * of an expanded ROM means it tomorrow as well.
   */
  setAllocationFloor(floor: number | null): void {
    this.#projectSidecar = { ...this.#projectSidecar, allocationFloor: floor }
  }

  /**
   * Remembers bytes an edit abandoned, so the room can be used again.
   *
   * Additive and deduplicated by start, because the same structure being moved
   * twice releases two spans and only the second one is news.
   */
  releaseSpan(start: number, length: number, why: string): void {
    if (!Number.isSafeInteger(start) || start < 0 || length <= 0) return
    const current = this.#projectSidecar
    const rest = current.releasedSpans.filter((span) => span.start !== start)
    this.#projectSidecar = { ...current, releasedSpans: [...rest, { start, length, why }] }
  }

  /** Records a layout's Heights answers (an empty list forgets them). */
  setHeightAnswers(layoutKey: string, answers: readonly HeightAnswer[]): void {
    const heights = new Map(this.#projectSidecar.heights ?? [])
    if (answers.length) heights.set(layoutKey, answers)
    else heights.delete(layoutKey)
    this.#projectSidecar = { ...this.#projectSidecar, heights }
  }

  setPrefab(name: string, prefab: MapPrefab | null): void {
    const current = this.#projectSidecar
    const rest = current.prefabs.filter((entry) => entry.name !== name)
    this.#projectSidecar = { ...current, prefabs: prefab ? [prefab, ...rest] : rest }
  }

  setProjectName(
    kind: 'flag' | 'variable' | 'special' | 'script',
    id: number,
    name: string | null
  ): void {
    const current = this.#projectSidecar
    const table = new Map(
      kind === 'flag'
        ? current.flags
        : kind === 'variable'
          ? current.variables
          : kind === 'special'
            ? current.specials
            : current.scripts
    )
    if (name === null || name.length === 0) table.delete(id)
    else table.set(id, name)

    this.#projectSidecar =
      kind === 'flag'
        ? { ...current, flags: table }
        : kind === 'variable'
          ? { ...current, variables: table }
          : kind === 'special'
            ? { ...current, specials: table }
            : { ...current, scripts: table }
  }

  /** The edit session for a song, created on first use. */
  /** The image a song is read from: its scratch layout, or the ROM. */
  arrangementKeyForSong(songId: number): string {
    return this.#songArrangementKeys.get(songId) ?? `rom:${this.#arrangementIdentity}:${songId}`
  }

  /**
   * Where a song's named section markers are kept.
   *
   * Separate from the arrangement key on purpose. That one names this score's
   * edit history, which starts again with every new layout, so it has to be
   * new each time. Markers belong to the music: a score made again from the
   * same MIDI file, or one that gained a track, should find them where it left them.
   */
  sectionKeyForSong(songId: number): string {
    return this.#songSectionKeys.get(songId) ?? this.arrangementKeyForSong(songId)
  }

  baseImageForSong(songId: number): RomImage {
    return this.#songBases.get(songId) ?? this.#image
  }

  /** Adopts a laid-out song that lives outside the cartridge. */
  setSongBase(
    songId: number,
    image: RomImage,
    free?: { start: number; length: number },
    sectionKey?: string
  ): void {
    const arrangementKey = `draft:${randomUUID()}`
    this.#songArrangementKeys.set(songId, arrangementKey)
    this.#songSectionKeys.set(songId, sectionKey ?? arrangementKey)
    this.#songBases.set(songId, image)
    if (free) this.#songFreeSpace.set(songId, free)
    else this.#songFreeSpace.delete(songId)
    // Edits were made against whatever stood here before, so they cannot carry.
    this.#songEdits.delete(songId)
    this.#songCandidates.delete(songId)
  }

  clearSongBase(songId: number): void {
    this.#songBases.delete(songId)
    this.#songFreeSpace.delete(songId)
    this.#songEdits.delete(songId)
    this.#songCandidates.delete(songId)
  }

  hasSongBase(songId: number): boolean {
    return this.#songBases.has(songId)
  }

  /** Installs a repeatable surveyed-space view for a ROM-backed song. */
  setSongSpaceFactory(songId: number, factory: () => SpaceReserver): void {
    this.#songSpaceFactories.set(songId, factory)
    this.#songCandidates.delete(songId)
  }

  songEdits(songId: number, headerOffset: number): SongEditSession {
    const existing = this.#songEdits.get(songId)
    if (existing) return existing
    // Scratch layouts reserve a ten-pointer header so track structure can be
    // edited inside the ordinary score history. Cartridge songs have only the
    // header space they shipped with, so adding there remains an explicit
    // allocation/write problem rather than overwriting the first track.
    const created = new SongEditSession(
      this.baseImageForSong(songId),
      headerOffset,
      this.#songBases.has(songId) ? 10 : undefined
    )
    this.#songEdits.set(songId, created)
    return created
  }

  peekSongEdits(songId: number): SongEditSession | undefined {
    return this.#songEdits.get(songId)
  }

  /**
   * The image a song should be read through, pending edits included.
   *
   * Every audio reader goes through this, so a timeline, a bundle and a level
   * meter all show the edited song without any of them knowing that editing
   * exists. The candidate is cached because it is a whole-ROM copy, and thrown
   * away whenever the edits change.
   */
  imageForSong(songId: number): RomImage {
    const edits = this.#songEdits.get(songId)
    if (!edits?.hasChanges) return this.baseImageForSong(songId)

    const cached = this.#songCandidates.get(songId)
    if (cached) return cached

    const { image } = edits.candidate(this.#reserverFor(songId))
    this.#songCandidates.set(songId, image)
    return image
  }

  /** Why a song's pending edits could not all be placed, if any could not. */
  songPlacementRefusals(songId: number): readonly string[] {
    const edits = this.#songEdits.get(songId)
    if (!edits?.hasChanges) return []
    return edits.place(this.#reserverFor(songId)).refusals
  }

  /**
   * Somewhere a growing block can go, for songs that have anywhere.
   *
   * A plain bump allocator over the slack behind a scratch song. Songs in the
   * cartridge get nothing, because deciding what space is free there is the
   * allocator's whole job and guessing would be worse than refusing.
   */
  #reserverFor(songId: number): SpaceReserver | undefined {
    const free = this.#songFreeSpace.get(songId)
    if (!free) return this.#songSpaceFactories.get(songId)?.()

    let cursor = free.start
    const end = free.start + free.length
    return {
      propose(size, alignment) {
        const start = Math.ceil(cursor / alignment) * alignment
        if (start + size > end) return null
        cursor = start + size
        return { span: { start, length: size } }
      }
    }
  }

  /** Called after any change to a song's edits, so the candidate is rebuilt. */
  invalidateSongCandidate(songId: number): void {
    this.#songCandidates.delete(songId)
  }

  get importedMidi(): {
    readonly fileName: string
    readonly filePath: string
    readonly file: MidiFile
    readonly contentHash: string
  } | null {
    return this.#importedMidi
  }

  setImportedMidi(fileName: string, filePath: string, file: MidiFile, bytes: Uint8Array): void {
    const contentHash = createHash('sha256').update(bytes).digest('hex')
    this.#importedMidi = { fileName, filePath, file, contentHash }
  }

  discardSongEdits(songId: number): void {
    this.#songEdits.delete(songId)
    this.#songCandidates.delete(songId)
  }

  stageChangeSet(changeSet: ChangeSet, authorization: ChangeSetAuthorization): void {
    this.#pendingChangeSets.set(changeSet.id, { changeSet, authorization })
  }

  getChangeSet(id: string): ChangeSet | undefined {
    return this.#pendingChangeSets.get(id)?.changeSet
  }

  applyChangeSet(id: string): void {
    const staged = this.#pendingChangeSets.get(id)
    if (!staged) {
      throw new Error('These changes are no longer available. Review them again.')
    }
    if (!staged.authorization.canApply) {
      throw new Error(staged.authorization.blockedReason ?? 'These changes cannot be applied')
    }

    this.#image = applyChangeSet(this.#image, staged.changeSet)
    this.#dropSongEdits()
    this.#record(invertChangeSet(staged.changeSet, staged.changeSet.title))
    // A new change abandons the branch that was taken back, which is what makes
    // the redo stack meaningful rather than a trap.
    this.#redo.length = 0
    this.#redoEffects.length = 0
    this.#pendingChangeSets.clear()
  }

  /**
   * A change with no bytes: done now through `effect`, and put in the history
   * so undo and redo take it back and forth like any other. For what lives
   * beside the ROM rather than in it — a Heights answer in the sidecar.
   */
  recordEffect(title: string, effect: HistoryEffect): void {
    effect.redo()
    this.#record({ id: randomUUID(), title, patches: [], changedByteCount: 0 }, effect)
    this.#redo.length = 0
    this.#redoEffects.length = 0
    this.#pendingChangeSets.clear()
  }

  get undoDepth(): number {
    return this.#undo.length
  }

  get redoDepth(): number {
    return this.#redo.length
  }

  /** What the next undo takes back. An inverse keeps its change's title. */
  get undoTitle(): string | null {
    return this.#undo.at(-1)?.title ?? null
  }

  get redoTitle(): string | null {
    return this.#redo.at(-1)?.title ?? null
  }

  /**
   * What has been applied this session, oldest first.
   *
   * The undo stack already holds an inverse per applied change, and an inverse
   * carries the same byte spans as the change it reverses — so the history a
   * user wants to review is the one already kept for undo, read back the other
   * way round rather than recorded twice.
   */
  get appliedHistory(): readonly ChangeSet[] {
    return this.#undo.map((inverse) => invertChangeSet(inverse, inverse.title))
  }

  /** Whether an applied change has yet to reach a file. */
  get hasUnsavedChanges(): boolean {
    return !this.#savedSinceLastChange
  }

  /** The current working-copy destination, once Save or Save As has chosen one. */
  get savePath(): string | null {
    return this.#savePath
  }

  /**
   * The fingerprint this session last saw for a path, or null if it has none.
   *
   * Null is not "unchanged" — it is "no basis to judge", which is why the save
   * guard treats it as permission to proceed rather than as a conflict. A
   * session opened before fingerprints were recorded, or a Save As to a path
   * this session has never read, both land here honestly.
   */
  knownFileFingerprint(filePath: string): string | null {
    return this.#fileFingerprints.get(resolve(filePath)) ?? null
  }

  /** Records what a path held, after reading it or after writing it. */
  rememberFileFingerprint(filePath: string, fingerprint: string | null): void {
    if (fingerprint === null) this.#fileFingerprints.delete(resolve(filePath))
    else this.#fileFingerprints.set(resolve(filePath), fingerprint)
  }

  markSaved(filePath?: string, options: { readonly allowSourceOverwrite?: boolean } = {}): void {
    if (filePath !== undefined) {
      // Refused unless the caller has already confirmed it with the user; see
      // `saveRomSessionTo`.
      if (resolve(filePath) === resolve(this.filePath) && options.allowSourceOverwrite !== true) {
        throw new Error('The source ROM cannot become the working-copy destination')
      }
      this.#savePath = filePath
    }
    this.#savedSinceLastChange = true
  }

  /**
   * Takes back the most recent applied change.
   *
   * Goes through `applyChangeSet`, so the precondition check still runs: if the
   * bytes an undo would restore have since been changed by something else, it
   * throws rather than clobbering them. Staged-but-unapplied changes are
   * dropped, because they were built against the image this just replaced.
   */
  undo(): string | null {
    return this.#step(this.#undo, this.#redo, this.#undoEffects, this.#redoEffects, 'undo')
  }

  /** Re-applies the most recently undone change. */
  redo(): string | null {
    return this.#step(this.#redo, this.#undo, this.#redoEffects, this.#undoEffects, 'redo')
  }

  /**
   * Moves one change from one history stack to the other.
   *
   * Undo and redo are the same operation in opposite directions: apply the
   * change on top of `from`, then push its inverse onto `to` so the move can be
   * reversed again. Writing it once means they cannot drift apart.
   */
  #step(
    from: ChangeSet[],
    to: ChangeSet[],
    fromEffects: (HistoryEffect | null)[],
    toEffects: (HistoryEffect | null)[],
    direction: 'undo' | 'redo'
  ): string | null {
    const change = from.pop()
    if (!change) return null
    const effect = fromEffects.pop() ?? null
    if (effect) {
      if (direction === 'undo') effect.undo()
      else effect.redo()
    }
    toEffects.push(effect)

    if (change.patches.length) this.#image = applyChangeSet(this.#image, change)
    this.#dropSongEdits()
    to.push(invertChangeSet(change, change.title))
    this.#savedSinceLastChange = false
    this.#pendingChangeSets.clear()
    return change.title
  }

  /**
   * Forgets every song's pending edits.
   *
   * They were parsed from the image that just went away, and their block
   * offsets mean nothing against the new one. Silently keeping them would let
   * an edit be written at an address that now holds something else.
   */
  #dropSongEdits(): void {
    this.#songEdits.clear()
    this.#songCandidates.clear()
    // Scratch songs were laid out over a copy of the image that just went away.
    this.#songBases.clear()
    this.#songFreeSpace.clear()
    this.#songSpaceFactories.clear()
  }

  #record(inverse: ChangeSet, effect: HistoryEffect | null = null): void {
    this.#undo.push(inverse)
    this.#undoEffects.push(effect)
    if (this.#undo.length > UNDO_DEPTH) {
      this.#undo.shift()
      this.#undoEffects.shift()
    }
    this.#savedSinceLastChange = false
  }
}

const sessions = new Map<string, RomDocumentSession>()

export function createDocumentSession(filePath: string, bytes: Uint8Array): RomDocumentSession {
  const session = new RomDocumentSession(filePath, bytes)
  // What the file held when this session read it. Every later save compares
  // against this, so a write by anything else between open and save is caught
  // instead of being quietly replaced by the image held here.
  session.rememberFileFingerprint(filePath, createHash('sha256').update(bytes).digest('hex'))
  sessions.set(session.id, session)
  return session
}

export function getDocumentSession(id: string): RomDocumentSession | undefined {
  return sessions.get(id)
}

/** Releases a session that the renderer has replaced with another open ROM. */
export function releaseDocumentSession(id: string): boolean {
  return sessions.delete(id)
}
