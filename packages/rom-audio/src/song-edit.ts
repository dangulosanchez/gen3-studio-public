import { GBA_ROM_BASE, GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { MAXIMUM_GATE, encodeTrack } from './encode-track'
import { SONG_HEADER_SIZE, readSongHeader, type SongHeader } from './song'
import { MP2K_COMMAND, readTrack, type TrackEvent } from './track'
import { MP2K_TICKS_PER_BEAT, type NoteSource } from './sequencer'

/**
 * Editing a song without touching the cartridge.
 *
 * Every change lives here as events, not bytes. Nothing is written until a
 * caller asks for a candidate image, and even that is a copy — the session
 * holds the original `RomImage` and never mutates it. What the session does
 * commit to is the *shape* of the eventual write: how many bytes each block
 * needs, whether it still fits where it lives, and what has to be repointed if
 * it does not. That plan is answerable long before anybody decides to save.
 *
 * The unit of editing is a block: one linear run of commands at a ROM offset,
 * ending at `FINE` or `GOTO`. A track head is a block and so is every pattern
 * body, which is what makes them independently movable.
 */

/** A contiguous range of ROM. Mirrors the allocator's own `Span`. */
export interface Span {
  readonly start: number
  readonly length: number
}

/**
 * Somewhere free space can be reserved.
 *
 * Structural, so this package keeps depending on `rom-core` alone: the real
 * allocator satisfies it, and a test can supply a stub without dragging a
 * survey along.
 */
export interface SpaceReserver {
  propose(size: number, alignment: number, reason: string): { readonly span: Span } | null
}

/** Something holding a pointer to a block, which a rewrite has to update. */
export type Referrer =
  /** A track pointer in the song header. */
  | { readonly kind: 'header'; readonly trackIndex: number; readonly at: number }
  /** A `PATT`, `REPT` or `GOTO` inside some block. */
  | {
      readonly kind: 'command'
      readonly blockOffset: number
      readonly eventIndex: number
    }

/**
 * A pointer into a block, named by the event it lands on.
 *
 * Storing the destination as an event rather than an address is what lets a
 * block be rewritten at all. A track's `GOTO` usually loops back into the
 * middle of its own block, and if that pointer were kept as a byte offset then
 * re-encoding the block — which this encoder does more compactly than the
 * original assembler — would leave the loop landing mid-command. Named by
 * event, the pointer simply follows whatever the new layout turns out to be.
 */
export interface BlockReference {
  /** Where the pointer bytes live. */
  readonly from: Referrer
  /** Which event of the target block the pointer resolves to. */
  readonly targetEventIndex: number
}

export interface SongBlock {
  readonly offset: number
  /** Bytes the block occupies as it stands, including its terminator. */
  readonly length: number
  readonly events: readonly TrackEvent[]
  /** Where each event's bytes begin, for patching one command in place. */
  readonly eventOffsets: readonly number[]
  /** Track heads know which track they are; pattern bodies do not. */
  readonly trackIndex: number | null
  /** Everything pointing into this block, its own loop jump included. */
  readonly referrers: readonly BlockReference[]
}

/** Bytes a terminating command occupies, so a block's extent is exact. */
const TERMINATOR_BYTES: Readonly<Record<string, number>> = { end: 1, patternEnd: 1, goto: 5 }

/**
 * One block, ending where it actually ends.
 *
 * A track head runs to `FINE` or `GOTO`, which is what `readTrack` already
 * finds. `PEND` does *not* end it: with nothing on the pattern stack the engine
 * simply carries on, and mid2agb relies on that — it lays a pattern body inline
 * inside the track, lets it play once by falling through, and then calls it
 * again with `PATT`. 913 of Emerald's 2,082 track heads contain a `PEND` before
 * their real terminator, so cutting there would truncate nearly half of them.
 *
 * A standalone body — one placed outside every track's own span — is the other
 * case, and that one does end at its `PEND`.
 */
function readBlock(
  rom: RomImage,
  offset: number,
  endsAtPatternEnd: boolean
): { events: readonly TrackEvent[]; eventOffsets: readonly number[]; length: number } {
  const parse = readTrack(rom, offset)
  const at = endsAtPatternEnd
    ? parse.events.findIndex((event) => event.kind in TERMINATOR_BYTES)
    : -1
  if (at === -1) {
    return {
      events: parse.events,
      eventOffsets: parse.eventOffsets,
      length: parse.endOffset - offset
    }
  }

  const terminator = parse.events[at]!
  const start = parse.eventOffsets[at] ?? parse.endOffset
  return {
    events: parse.events.slice(0, at + 1),
    eventOffsets: parse.eventOffsets.slice(0, at + 1),
    length: start - offset + (TERMINATOR_BYTES[terminator.kind] ?? 1)
  }
}

/**
 * Every block one song reaches, and what points into each.
 *
 * Blocks are the track heads, plus any pattern body that lives outside them.
 * Everything else a pointer names — a `GOTO` looping back, a `PATT` calling a
 * body laid inline — lands *inside* a block that already exists, and is
 * recorded as a reference to an event within it rather than as a block of its
 * own. That is what keeps extents from overlapping, and what lets a block be
 * re-encoded without every pointer into it going stale.
 */
export function readSongBlocks(rom: RomImage, headerOffset: number): Map<number, SongBlock> {
  const header = readSongHeader(rom, headerOffset)
  const addressSpace = new GbaAddressSpace(rom.size)
  const blocks = new Map<number, SongBlock>()
  const pending: { from: Referrer; target: number }[] = []

  const scan = (offset: number, trackIndex: number | null, endsAtPatternEnd: boolean): void => {
    if (blocks.has(offset)) return
    const { events, length, eventOffsets } = readBlock(rom, offset, endsAtPatternEnd)
    blocks.set(offset, { offset, length, events, eventOffsets, trackIndex, referrers: [] })

    events.forEach((event, eventIndex) => {
      if (event.kind !== 'patternCall' && event.kind !== 'repeat' && event.kind !== 'goto') return
      const target = addressSpace.tryToOffset(event.target)
      if (target === null) return
      pending.push({ from: { kind: 'command', blockOffset: offset, eventIndex }, target })
    })
  }

  header.tracks.forEach((pointer, trackIndex) => {
    const offset = addressSpace.tryToOffset(pointer)
    if (offset === null) return
    pending.push({
      from: { kind: 'header', trackIndex, at: headerOffset + SONG_HEADER_SIZE + trackIndex * 4 },
      target: offset
    })
    scan(offset, trackIndex, false)
  })

  // Anything still not covered is a body placed on its own, which does end at
  // its `PEND`. Repeated because such a body may call further bodies.
  for (let pass = 0; pass < MAXIMUM_BODY_PASSES; pass += 1) {
    const starts = [...blocks.keys()].sort((left, right) => left - right)
    const uncovered = pending
      .map((entry) => entry.target)
      .filter((target) => containingBlock(blocks, starts, target) === null)
    if (uncovered.length === 0) break
    for (const target of new Set(uncovered)) scan(target, null, true)
  }

  // With every block known, each pointer is attached to the block containing
  // its target and to the event inside it that the address names.
  const referrers = new Map<number, BlockReference[]>()
  const starts = [...blocks.keys()].sort((left, right) => left - right)

  for (const { from, target } of pending) {
    const containing = containingBlock(blocks, starts, target)
    if (containing === null) continue
    const block = blocks.get(containing)!
    const targetEventIndex = block.eventOffsets.indexOf(target)
    // A pointer into the middle of a command cannot be followed by anything,
    // so it is left alone rather than being silently snapped to a neighbour.
    if (targetEventIndex === -1) continue

    const existing = referrers.get(containing)
    if (existing) existing.push({ from, targetEventIndex })
    else referrers.set(containing, [{ from, targetEventIndex }])
  }

  for (const [offset, block] of blocks) {
    blocks.set(offset, { ...block, referrers: referrers.get(offset) ?? [] })
  }
  return blocks
}

/** Bodies calling bodies is rare and shallow; this stops a malformed cycle. */
const MAXIMUM_BODY_PASSES = 4

/** The block whose extent covers an offset, by binary search over starts. */
function containingBlock(
  blocks: ReadonlyMap<number, SongBlock>,
  starts: readonly number[],
  offset: number
): number | null {
  let low = 0
  let high = starts.length - 1
  let found: number | null = null
  while (low <= high) {
    const middle = (low + high) >> 1
    const start = starts[middle]!
    if (start <= offset) {
      found = start
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  if (found === null) return null
  const block = blocks.get(found)!
  return offset < block.offset + block.length ? found : null
}

/** One edit inside a batch, addressed by where the note is now. */
export type BatchOperation =
  | { readonly kind: 'deleteControl'; readonly source: NoteSource }
  | {
      readonly kind: 'insertControl'
      readonly track: number
      readonly localTick: number
      readonly controller: 'volume' | 'pan' | 'modulation' | 'bend'
      readonly value: number
    }
  | {
      readonly kind: 'edit'
      readonly source: NoteSource
      readonly key?: number
      readonly velocity?: number
    }
  | { readonly kind: 'move'; readonly source: NoteSource; readonly deltaTicks: number }
  | {
      readonly kind: 'reassign'
      readonly source: NoteSource
      readonly track: number
      readonly localTick: number
      readonly key: number
      readonly velocity: number
      readonly gateTicks: number
    }
  | { readonly kind: 'length'; readonly source: NoteSource; readonly ticks: number }
  | { readonly kind: 'delete'; readonly source: NoteSource }
  | {
      readonly kind: 'insert'
      readonly track: number
      readonly localTick: number
      readonly key: number
      readonly velocity: number
      readonly gateTicks: number
    }

export interface NoteChange {
  readonly key?: number
  readonly velocity?: number
  readonly gateTicks?: number
}

export interface BlockPlan {
  readonly blockOffset: number
  readonly originalLength: number
  readonly encodedLength: number
  /** True when the rewritten block still fits where it already lives. */
  readonly fitsInPlace: boolean
  readonly referrers: readonly BlockReference[]
}

export interface EditPlan {
  readonly blocks: readonly BlockPlan[]
  /** Blocks that outgrew their span and need somewhere else to live. */
  readonly relocations: number
  readonly bytesToReserve: number
  /** Pointers a relocation would have to rewrite. */
  readonly pointersToRewrite: number
}

export class SongEditError extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'SongEditError'
  }
}

const NOTE_KINDS = new Set(['note', 'tie'])

/** How many steps back the session remembers. */
const MAXIMUM_UNDO = 100

interface EditSnapshot {
  readonly historyId: number
  readonly label: string
  readonly edited: Map<number, TrackEvent[]>
  readonly indexMaps: Map<number, number[]>
  readonly eventIds: Map<number, string[]>
  readonly reverb: number
  readonly voicegroup: number
  readonly trackOrder: number[]
  readonly customPointers: Map<string, CustomPointer>
}

interface CustomPointer {
  readonly fromBlock: number
  readonly fromEventId: string
  readonly targetBlock: number
  readonly targetEventId: string
}

/** The two events that start a sounding note. */
type NoteEvent = Extract<TrackEvent, { kind: 'note' } | { kind: 'tie' }>

/**
 * A song's pending changes, held as events.
 *
 * Edits are addressed by `NoteSource`, the same `(block, event)` pair the
 * sequencer stamps onto every note it schedules — so a note clicked in a piano
 * roll leads straight back to the command that produced it, and changing that
 * command changes every repetition of the pattern it sits in. That is the
 * format's own meaning rather than a limitation worth hiding.
 */
export class SongEditSession {
  readonly #rom: RomImage
  readonly #headerOffset: number
  readonly #header: SongHeader
  readonly #blocks: Map<number, SongBlock>
  /** Only blocks that have actually been changed, so a plan stays small. */
  readonly #edited = new Map<number, TrackEvent[]>()
  /**
   * Where each of a block's original events has ended up, or -1 if deleted.
   *
   * Inserting a note renumbers everything after it, and a track's loop target
   * is stored as an event index — so without this, adding a note near the top
   * of a block would quietly move the point the song loops back to.
   */
  readonly #indexMaps = new Map<number, number[]>()
  /**
   * A stable identity for every event in each block's current event array.
   *
   * `NoteSource.eventIndex` is an address, not an identity: inserting or moving
   * an event renumbers everything after it. These IDs move with their events,
   * which lets a timeline keep a selection attached to the same musical object
   * while its byte-level address changes.
   */
  readonly #eventIds = new Map<number, string[]>()
  #nextEventId = 1
  /** Block starts in order, for locating an offset that lands inside one. */
  readonly #starts: number[]
  /**
   * Whole-state snapshots, newest last, for undo.
   *
   * Snapshots rather than inverse operations. An edit here is already small —
   * a few hundred events in one block — and the operations that need undoing
   * are exactly the ones with awkward inverses: a move rebalances waits, a
   * length change can turn a note into a tie and back. Recording what the
   * session looked like sidesteps having to invert any of that correctly.
   */
  #historyGroup: string | null = null
  #nextHistoryId = 1
  readonly #undo: EditSnapshot[] = []
  readonly #redo: EditSnapshot[] = []
  /** Current raw MP2K reverb byte, including its enable bit. */
  #reverb: number
  /** Current instrument-bank pointer from the song header. */
  #voicegroup: number
  /** Track heads in the order the MP2K header exposes them. */
  #trackOrder: number[]
  readonly #originalTrackOrder: readonly number[]
  readonly #trackCapacity: number
  #nextSyntheticBlock = -1
  /** Pointers created by structural edits, addressed by stable event identity. */
  readonly #customPointers = new Map<string, CustomPointer>()
  #inTransaction = false
  /**
   * Where each block ended up the last time a candidate was built.
   *
   * Anything reading the song reads the candidate, so the addresses it hands
   * back are the placed ones — and a block that moved is no longer at the
   * address this session knows it by. Without this mapping the next edit aimed
   * at that block is refused, or worse, lands inside whatever else happens to
   * sit at the old address.
   */
  readonly #placedAt = new Map<number, number>()
  /** Candidate addresses repeat heavily across timeline and bundle reads. */
  readonly #candidateSources = new Map<string, NoteSource | null>()
  readonly #candidateEncodings = new Map<number, Uint8Array>()
  readonly #candidateModelOffsets = new Map<number, ReadonlyMap<number, number>>()

  constructor(rom: RomImage, headerOffset: number, trackCapacity?: number) {
    this.#rom = rom
    this.#headerOffset = headerOffset
    this.#header = readSongHeader(rom, headerOffset)
    this.#reverb = this.#header.reverb
    this.#voicegroup = this.#header.voicegroup
    this.#blocks = readSongBlocks(rom, headerOffset)
    this.#starts = [...this.#blocks.keys()].sort((left, right) => left - right)
    this.#trackOrder = [...this.#blocks.values()]
      .filter((block) => block.trackIndex !== null)
      .sort((left, right) => left.trackIndex! - right.trackIndex!)
      .map((block) => block.offset)
    this.#originalTrackOrder = [...this.#trackOrder]
    this.#trackCapacity = Math.max(
      this.#trackOrder.length,
      Math.min(10, trackCapacity ?? this.#trackOrder.length)
    )
  }

  /**
   * Turns any address the sequencer reported into one this session can edit.
   *
   * A track's `GOTO` loops back into the middle of its own block, and the
   * sequencer re-reads from there — so every note played after the first
   * traversal is reported against the loop address rather than the block's. Both
   * name the same commands, and an editor that only accepted the latter would
   * refuse to edit any note the user happened to click on the second time round.
   */
  resolve(source: NoteSource): NoteSource {
    if (this.#blocks.has(source.blockOffset)) return source

    const placed = this.#resolveCandidate(source)
    if (placed) return placed

    const containing = containingBlock(this.#blocks, this.#starts, source.blockOffset)
    if (containing === null) {
      throw new SongEditError(`0x${source.blockOffset.toString(16)} is not part of this song`)
    }
    const block = this.#blocks.get(containing)!
    const base = block.eventOffsets.indexOf(source.blockOffset)
    if (base === -1) {
      throw new SongEditError(`0x${source.blockOffset.toString(16)} is not the start of a command`)
    }
    return { blockOffset: containing, eventIndex: base + source.eventIndex }
  }

  /**
   * Canonicalises a source read from the candidate image and gives it identity.
   *
   * Encoding can expand one long model wait into several MP2K commands. The
   * sequencer quite correctly counts those commands, but the edit session must
   * translate that decoded index back to the model event that follows them.
   */
  identify(source: NoteSource): { readonly source: NoteSource; readonly eventId: string } {
    const canonical = this.#resolveCandidate(source) ?? this.resolve(source)
    return { source: canonical, eventId: this.#eventIdAt(canonical) }
  }

  get headerOffset(): number {
    return this.#headerOffset
  }

  get header(): SongHeader {
    return this.#header
  }

  get blocks(): ReadonlyMap<number, SongBlock> {
    return this.#blocks
  }

  get hasChanges(): boolean {
    return (
      this.#edited.size > 0 ||
      this.#reverb !== this.#header.reverb ||
      this.#voicegroup !== this.#header.voicegroup ||
      !sameNumbers(this.#trackOrder, this.#originalTrackOrder)
    )
  }

  /** Whether the song header itself, rather than one of its track blocks, changed. */
  get headerChanged(): boolean {
    return (
      this.#reverb !== this.#header.reverb ||
      this.#voicegroup !== this.#header.voicegroup ||
      !sameNumbers(this.#trackOrder, this.#originalTrackOrder)
    )
  }

  get trackCount(): number {
    return this.#trackOrder.length
  }

  get trackCapacity(): number {
    return this.#trackCapacity
  }

  /** Reverb depth as a musician-facing 0–127 value. */
  get reverb(): number {
    return (this.#reverb & 0x80) !== 0 ? this.#reverb & 0x7f : 0
  }

  get voicegroup(): number {
    return this.#voicegroup
  }

  get canUndo(): boolean {
    return this.#undo.length > 0
  }

  get canRedo(): boolean {
    return this.#redo.length > 0
  }

  /** Stable identities survive Undo/Redo, including grouped recording edits. */
  get undoEntryIds(): readonly number[] {
    return this.#undo.map((entry) => entry.historyId)
  }
  get redoEntryIds(): readonly number[] {
    return this.#redo.map((entry) => entry.historyId)
  }

  /** Labels of the steps that could be taken back, oldest first. */
  get undoLabels(): readonly string[] {
    return this.#undo.map((entry) => entry.label)
  }

  /**
   * Runs one edit as a single undoable step.
   *
   * Operations compose — a move is a delete and an insert, a length change can
   * be a rewrite plus an insertion — and none of that should show up as two
   * entries in the history. Nesting is therefore collapsed: only the outermost
   * call records anything. A history group merges only consecutive successful
   * batches; ordinary edits and Undo/Redo close the group. Every batch retains
   * its own rollback snapshot so a rejected continuation cannot erase a take.
   */
  transaction<T>(label: string, run: () => T, historyGroup?: string): T {
    if (this.#inTransaction) return run()

    const snapshot = this.#snapshot(label)
    this.#inTransaction = true
    try {
      const result = run()
      if (!historyGroup || historyGroup !== this.#historyGroup) this.#undo.push(snapshot)
      this.#historyGroup = historyGroup ?? null
      if (this.#undo.length > MAXIMUM_UNDO) this.#undo.shift()
      // A fresh edit abandons the branch that was taken back, which is what
      // makes redo mean "the thing I just undid" rather than something older.
      this.#redo.length = 0
      return result
    } catch (cause) {
      // Compound structural edits may touch several tracks before validation
      // fails. Rejection must be atomic, just like undo.
      this.#restore(snapshot)
      throw cause
    } finally {
      this.#inTransaction = false
    }
  }

  undo(): string | null {
    this.#historyGroup = null
    const entry = this.#undo.pop()
    if (!entry) return null
    this.#redo.push(this.#snapshot(entry.label, entry.historyId))
    this.#restore(entry)
    return entry.label
  }

  redo(): string | null {
    this.#historyGroup = null
    const entry = this.#redo.pop()
    if (!entry) return null
    this.#undo.push(this.#snapshot(entry.label, entry.historyId))
    this.#restore(entry)
    return entry.label
  }

  #snapshot(label: string, historyId = this.#nextHistoryId++): EditSnapshot {
    return {
      historyId,
      label,
      // The event arrays are copied; the events themselves are immutable, so
      // sharing them costs nothing and keeps a snapshot cheap.
      edited: new Map([...this.#edited].map(([offset, events]) => [offset, [...events]])),
      indexMaps: new Map([...this.#indexMaps].map(([offset, map]) => [offset, [...map]])),
      eventIds: new Map([...this.#eventIds].map(([offset, ids]) => [offset, [...ids]])),
      reverb: this.#reverb,
      voicegroup: this.#voicegroup,
      trackOrder: [...this.#trackOrder],
      customPointers: new Map(this.#customPointers)
    }
  }

  #restore(entry: EditSnapshot): void {
    this.#edited.clear()
    for (const [offset, events] of entry.edited) this.#edited.set(offset, [...events])
    this.#indexMaps.clear()
    for (const [offset, map] of entry.indexMaps) this.#indexMaps.set(offset, [...map])
    this.#eventIds.clear()
    for (const [offset, ids] of entry.eventIds) this.#eventIds.set(offset, [...ids])
    this.#reverb = entry.reverb
    this.#voicegroup = entry.voicegroup
    this.#trackOrder = [...entry.trackOrder]
    this.#customPointers.clear()
    for (const [id, pointer] of entry.customPointers) this.#customPointers.set(id, pointer)
  }

  /**
   * Every track that can reach a block.
   *
   * A pattern body is shared as often as it is useful, so editing one command
   * can change several tracks at once — which is the single most surprising
   * thing about editing this format. Answering it needs the whole graph rather
   * than the block's own referrers, because a body called by a body is reached
   * by whatever reached the caller.
   */
  tracksReaching(blockOffset: number): readonly number[] {
    const target = this.resolve({ blockOffset, eventIndex: 0 }).blockOffset
    const reached: number[] = []

    for (const [trackIndex, headOffset] of this.#trackOrder.entries()) {
      const head = this.#blocks.get(headOffset)
      if (!head) continue

      const seen = new Set<number>([head.offset])
      const queue = [head.offset]
      while (queue.length > 0) {
        const offset = queue.shift()!
        if (offset === target) {
          reached.push(trackIndex)
          break
        }
        for (const next of this.#targetsOf(offset)) {
          if (!seen.has(next)) {
            seen.add(next)
            queue.push(next)
          }
        }
      }
    }
    return reached.sort((left, right) => left - right)
  }

  /**
   * An address from the last candidate, mapped back to the block it belongs to.
   *
   * A relocated block is read at its new home, so every note and every command
   * in it is reported there. Landing exactly on the new start is the common
   * case; an interior address is found by encoding prefixes until the byte
   * count matches, which is cheap because a block is small.
   */
  #resolveCandidate(source: NoteSource): NoteSource | null {
    const cacheKey = `${source.blockOffset}:${source.eventIndex}`
    if (this.#candidateSources.has(cacheKey)) return this.#candidateSources.get(cacheKey) ?? null

    for (const [placedStart, blockOffset] of this.#placedAt) {
      const events = this.#edited.get(blockOffset)
      if (!events) continue
      let encoded = this.#candidateEncodings.get(blockOffset)
      if (!encoded) {
        encoded = encodeTrack(events)
        this.#candidateEncodings.set(blockOffset, encoded)
      }
      const within = source.blockOffset - placedStart
      if (within < 0 || within >= encoded.length) continue

      let modelAtOffset = this.#candidateModelOffsets.get(blockOffset)
      if (!modelAtOffset) {
        const offsets = new Map<number, number>()
        for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
          offsets.set(encodeTrack(events.slice(0, eventIndex)).length, eventIndex)
        }
        modelAtOffset = offsets
        this.#candidateModelOffsets.set(blockOffset, modelAtOffset)
      }

      // One sequencer pass reports many events against the same parse start.
      // Resolve all of them now, so the remaining notes are constant-time hits.
      const parsed = readTrack(RomImage.from(encoded), within)
      for (let decodedIndex = 0; decodedIndex < parsed.eventOffsets.length; decodedIndex += 1) {
        const decodedOffset = parsed.eventOffsets[decodedIndex]
        const modelIndex =
          decodedOffset === undefined ? undefined : modelAtOffset.get(decodedOffset)
        this.#candidateSources.set(
          `${source.blockOffset}:${decodedIndex}`,
          modelIndex === undefined ? null : { blockOffset, eventIndex: modelIndex }
        )
      }
      return this.#candidateSources.get(cacheKey) ?? null
    }
    this.#candidateSources.set(cacheKey, null)
    return null
  }

  /** The block a track's commands start in, whatever it has been moved to. */
  blockForTrack(trackIndex: number): number | null {
    return this.#trackOrder[trackIndex] ?? null
  }

  /** Adds a writable part without replacing this session or its undo history. */
  addTrack(voice = 0): number {
    if (this.#trackOrder.length >= this.#trackCapacity) {
      throw new SongEditError(
        this.#trackCapacity >= 10
          ? "the game's music player supports at most ten tracks"
          : 'this ROM song has no reserved header room for another track'
      )
    }

    const blockOffset = this.#nextSyntheticBlock
    this.#nextSyntheticBlock -= 1
    const events: TrackEvent[] = [
      { kind: 'keyShift', semitones: 0 },
      { kind: 'voice', voice: clamp7(voice) },
      { kind: 'volume', value: 110 },
      { kind: 'end' }
    ]
    this.#blocks.set(blockOffset, {
      offset: blockOffset,
      length: 0,
      events,
      eventOffsets: [],
      trackIndex: null,
      referrers: []
    })
    this.#edited.set(blockOffset, [...events])
    this.#indexMaps.set(blockOffset, [])
    this.#eventIds.set(
      blockOffset,
      events.map(() => this.#newEventId())
    )
    this.#trackOrder.push(blockOffset)
    return this.#trackOrder.length - 1
  }

  /** Removes a part from the header while retaining it inside undo snapshots. */
  removeTrack(trackIndex: number): void {
    if (this.#trackOrder.length <= 1) throw new SongEditError('a song needs at least one track')
    if (trackIndex < 0 || trackIndex >= this.#trackOrder.length) {
      throw new SongEditError(`this song has no part ${trackIndex}`)
    }
    this.#trackOrder.splice(trackIndex, 1)
  }

  /** Adds a ROM-native controller command at an exact musical tick. */
  insertControl(
    trackIndex: number,
    localTick: number,
    kind: 'volume' | 'pan' | 'modulation' | 'bend',
    value: number
  ): NoteSource {
    const blockOffset = this.blockForTrack(trackIndex)
    if (blockOffset === null) throw new SongEditError(`this song has no part ${trackIndex}`)
    const events = this.#mutable(blockOffset)
    const rounded = Math.round(value)
    const event: TrackEvent =
      kind === 'volume'
        ? { kind: 'volume', value: clamp7(rounded) }
        : kind === 'pan'
          ? { kind: 'pan', value: Math.max(-64, Math.min(63, rounded)) }
          : {
              kind: 'parameter',
              command: kind === 'modulation' ? MP2K_COMMAND.modulation : MP2K_COMMAND.bend,
              value: clamp7(rounded)
            }
    const eventIndex = this.#insertAtTick(blockOffset, events, localTick, event)
    return { blockOffset, eventIndex }
  }

  /** Deletes one controller point without moving anything else in time. */
  deleteControl(request: NoteSource): void {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = events[source.eventIndex]
    if (
      !event ||
      (event.kind !== 'volume' &&
        event.kind !== 'pan' &&
        event.kind !== 'parameter' &&
        event.kind !== 'extended')
    ) {
      throw new SongEditError('that command is not an automation point')
    }
    events.splice(source.eventIndex, 1)
    this.#recordDelete(source.blockOffset, source.eventIndex)
  }

  /**
   * Restates the score's loop range on every active track.
   *
   * Events beyond a shortened loop remain in the session after the inserted
   * terminator, so moving the marker back out—or undoing—does not erase music.
   */
  setLoop(startTick: number, endTick: number, enabled: boolean): void {
    const start = Math.max(0, Math.round(startTick))
    const end = Math.max(1, Math.round(endTick))
    if (start >= end) throw new SongEditError('loop start must come before loop end')

    for (const blockOffset of this.#trackOrder) {
      const events = this.eventsAt(blockOffset)
      if (events.some((event) => event.kind === 'patternCall' || event.kind === 'repeat')) {
        throw new SongEditError(
          'direct loop editing is not safe on a pattern-based ROM track; import it as an editable score first'
        )
      }
    }

    for (const blockOffset of this.#trackOrder) {
      const events = this.#mutable(blockOffset)
      const oldTerminator = events.findIndex(isTerminator)
      if (oldTerminator >= 0) {
        const oldId = this.#ensureEventIds(blockOffset)[oldTerminator]
        if (oldId) this.#customPointers.delete(oldId)
        events.splice(oldTerminator, 1)
        this.#recordDelete(blockOffset, oldTerminator)
      }

      // Materialise the end first. That guarantees there is a real command at
      // every valid start before it, even on a completely empty track.
      this.#indexForTick(events, blockOffset, end)
      const targetIndex = this.#indexForTick(events, blockOffset, start)
      const targetId = this.#ensureEventIds(blockOffset)[targetIndex]
      if (enabled && !targetId) throw new SongEditError('the loop start is not on a command')

      const terminatorId = this.#newEventId()
      this.#insertAtTick(
        blockOffset,
        events,
        end,
        enabled ? { kind: 'goto', target: GBA_ROM_BASE } : { kind: 'end' },
        terminatorId
      )
      if (enabled) {
        this.#customPointers.set(terminatorId, {
          fromBlock: blockOffset,
          fromEventId: terminatorId,
          targetBlock: blockOffset,
          targetEventId: targetId!
        })
      }
    }
  }

  /** Blocks a given block jumps or calls into, following pending edits. */
  #targetsOf(blockOffset: number): number[] {
    const block = this.#blocks.get(blockOffset)
    if (!block) return []
    const targets: number[] = []
    for (const reference of this.#blocks.values()) {
      for (const referrer of reference.referrers) {
        if (referrer.from.kind === 'command' && referrer.from.blockOffset === blockOffset) {
          targets.push(reference.offset)
        }
      }
    }
    return targets
  }

  /** The events of a block as they currently stand, edits included. */
  eventsAt(blockOffset: number): readonly TrackEvent[] {
    const edited = this.#edited.get(blockOffset)
    if (edited) return edited
    const block = this.#blocks.get(blockOffset)
    if (!block) throw new SongEditError(`no block at 0x${blockOffset.toString(16)}`)
    return block.events
  }

  /** The stable identity of the event currently addressed by `source`. */
  eventIdOf(request: NoteSource): string {
    const source = this.resolve(request)
    return this.#eventIdAt(source)
  }

  #eventIdAt(source: NoteSource): string {
    const ids = this.#ensureEventIds(source.blockOffset)
    const eventId = ids[source.eventIndex]
    if (!eventId) {
      throw new SongEditError(
        `block 0x${source.blockOffset.toString(16)} has no event ${source.eventIndex}`
      )
    }
    return eventId
  }

  /** Creates the identity array lazily, so merely opening a song changes nothing. */
  #ensureEventIds(blockOffset: number): string[] {
    const existing = this.#eventIds.get(blockOffset)
    if (existing) return existing
    const block = this.#blocks.get(blockOffset)
    if (!block) throw new SongEditError(`no block at 0x${blockOffset.toString(16)}`)
    const ids = block.eventOffsets.map((offset) => `rom:${offset.toString(16)}`)
    this.#eventIds.set(blockOffset, ids)
    return ids
  }

  #newEventId(): string {
    const id = `edit:${this.#headerOffset.toString(16)}:${this.#nextEventId}`
    this.#nextEventId += 1
    return id
  }

  /** A mutable copy, created on first write so untouched blocks stay untouched. */
  #mutable(blockOffset: number): TrackEvent[] {
    const existing = this.#edited.get(blockOffset)
    if (existing) return existing
    const block = this.#blocks.get(blockOffset)
    if (!block) throw new SongEditError(`no block at 0x${blockOffset.toString(16)}`)
    const copy = [...block.events]
    this.#ensureEventIds(blockOffset)
    this.#edited.set(blockOffset, copy)
    this.#indexMaps.set(
      blockOffset,
      block.events.map((_, index) => index)
    )
    return copy
  }

  /** Records that `count` events appeared at `at`, renumbering what followed. */
  #recordInsert(
    blockOffset: number,
    at: number,
    count: number,
    insertedIds: readonly string[] = []
  ): void {
    const map = this.#indexMaps.get(blockOffset)
    if (map) {
      for (let original = 0; original < map.length; original += 1) {
        if (map[original]! >= at) map[original]! += count
      }
    }
    const ids = this.#ensureEventIds(blockOffset)
    const additions = Array.from(
      { length: count },
      (_, index) => insertedIds[index] ?? this.#newEventId()
    )
    ids.splice(at, 0, ...additions)
  }

  /** Records that the event at `at` was removed. */
  #recordDelete(blockOffset: number, at: number): void {
    const map = this.#indexMaps.get(blockOffset)
    if (map) {
      for (let original = 0; original < map.length; original += 1) {
        const current = map[original]!
        if (current === at) map[original] = -1
        else if (current > at) map[original] = current - 1
      }
    }
    this.#ensureEventIds(blockOffset).splice(at, 1)
  }

  /**
   * Which original index currently sits at `currentIndex`, or -1.
   *
   * The inverse of `currentIndexOf`, used when code that owns a current event
   * needs to relate it back to the original block layout.
   */
  originalIndexOf(blockOffset: number, currentIndex: number): number {
    const map = this.#indexMaps.get(blockOffset)
    if (!map) return currentIndex
    return map.indexOf(currentIndex)
  }

  /**
   * Applies several edits as one undoable step.
   *
   * The ordering problem is the whole of it. A move is a removal and an
   * insertion, so the moment one note in a selection shifts, every index after
   * it means something else — and quantising a phrase would start editing the
   * wrong notes half way through. Each target is therefore pinned to its event
   * identity and looked up again immediately before it is used.
   */
  applyBatch(
    label: string,
    operations: readonly BatchOperation[],
    historyGroup?: string
  ): readonly string[] {
    // Validate structural destinations before opening the transaction. A
    // missing late track must not leave earlier clipboard notes inserted with
    // no undo entry when the batch is rejected.
    for (const operation of operations) {
      if (
        (operation.kind === 'insert' ||
          operation.kind === 'insertControl' ||
          operation.kind === 'reassign') &&
        this.blockForTrack(operation.track) === null
      ) {
        throw new SongEditError(`this song has no part ${operation.track}`)
      }
    }

    return this.transaction(
      label,
      () => {
        const targets: (
          | {
              readonly kind: 'insert'
              readonly operation: Extract<
                BatchOperation,
                { readonly kind: 'insert' | 'insertControl' }
              >
            }
          | {
              readonly kind: 'existing'
              readonly operation: Exclude<
                BatchOperation,
                { readonly kind: 'insert' | 'insertControl' }
              >
              readonly blockOffset: number
              readonly eventId: string
            }
        )[] = operations.map((operation) => {
          if (operation.kind === 'insert' || operation.kind === 'insertControl')
            return { kind: 'insert', operation }
          const source = this.resolve(operation.source)
          // Touching the block first makes both its address and identity maps
          // available before any operation in the batch can renumber it.
          this.#mutable(source.blockOffset)
          return {
            kind: 'existing',
            operation,
            blockOffset: source.blockOffset,
            eventId: this.eventIdOf(source)
          }
        })
        const insertedEventIds: string[] = []

        for (const target of targets) {
          if (target.kind === 'insert') {
            if (target.operation.kind === 'insertControl') {
              this.insertControl(
                target.operation.track,
                target.operation.localTick,
                target.operation.controller,
                target.operation.value
              )
              continue
            }
            const block = this.blockForTrack(target.operation.track)!
            const source = this.insertNote(block, target.operation.localTick, {
              key: target.operation.key,
              velocity: target.operation.velocity,
              gateTicks: target.operation.gateTicks
            })
            insertedEventIds.push(this.eventIdOf(source))
            continue
          }
          const eventIndex = this.#ensureEventIds(target.blockOffset).indexOf(target.eventId)
          // Already removed by an earlier edit in this same batch.
          if (eventIndex < 0) continue
          const source: NoteSource = { blockOffset: target.blockOffset, eventIndex }

          switch (target.operation.kind) {
            case 'deleteControl':
              this.deleteControl(source)
              break
            case 'edit':
              this.editNote(source, {
                key: target.operation.key,
                velocity: target.operation.velocity
              })
              break
            case 'move':
              this.moveNote(source, Math.max(0, this.tickOf(source) + target.operation.deltaTicks))
              break
            case 'reassign':
              this.reassignNote(source, target.operation.track, {
                localTick: target.operation.localTick,
                key: target.operation.key,
                velocity: target.operation.velocity,
                gateTicks: target.operation.gateTicks
              })
              break
            case 'length':
              this.setNoteLength(source, target.operation.ticks)
              break
            case 'delete':
              this.deleteNote(source)
              break
          }
        }
        return insertedEventIds
      },
      historyGroup
    )
  }

  /** Transposes a complete part without sending an arbitrarily large note list over IPC. */
  transposeTrack(trackIndex: number, semitones: number): void {
    const amount = Math.max(-127, Math.min(127, Math.round(semitones)))
    if (amount === 0) return

    const operations: BatchOperation[] = []
    for (const [blockOffset, block] of this.#blocks) {
      if (!this.tracksReaching(blockOffset).includes(trackIndex)) continue
      const events = this.#edited.get(blockOffset) ?? block.events
      events.forEach((event, eventIndex) => {
        if (event.kind !== 'note' && event.kind !== 'tie') return
        const sounding = this.#effectiveAt(events, eventIndex + 1)
        const key = clamp7(sounding.key + amount)
        if (key !== sounding.key) {
          operations.push({ kind: 'edit', source: { blockOffset, eventIndex }, key })
        }
      })
    }

    if (operations.length > 0) {
      this.applyBatch(`Part ${trackIndex} octave ${amount > 0 ? 'up' : 'down'}`, operations)
    }
  }

  /**
   * Where an original event index has moved to, or -1 if it is gone.
   *
   * Anything holding a `NoteSource` across an edit — a selection in a piano
   * roll, most obviously — needs this to keep pointing at the same note.
   */
  currentIndexOf(blockOffset: number, originalIndex: number): number {
    const map = this.#indexMaps.get(blockOffset)
    if (!map) return originalIndex
    return map[originalIndex] ?? -1
  }

  #noteAt(events: readonly TrackEvent[], source: NoteSource): NoteEvent {
    const event = events[source.eventIndex]
    if (!event || !NOTE_KINDS.has(event.kind)) {
      throw new SongEditError(
        `event ${source.eventIndex} of block 0x${source.blockOffset.toString(16)} is not a note`
      )
    }
    return event as NoteEvent
  }

  /**
   * Changes one note.
   *
   * The subtlety is inheritance. A note that omits its key sounds whatever the
   * previous one did, so giving this note a key of its own silently re-pitches
   * every note after it that was relying on the old value. Before changing
   * anything, the next note that inherits the field is therefore pinned to the
   * value it has today — after which the edit is genuinely local, which is what
   * anyone dragging a note in a piano roll is entitled to assume.
   */
  editNote(request: NoteSource, change: NoteChange): void {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = this.#noteAt(events, source)
    if (event.kind !== 'note' && event.kind !== 'tie') return

    // What this note is currently inheriting, for filling in an omitted key.
    const inherited = this.#effectiveAt(events, source.eventIndex)
    // What the notes *after* it inherit, which is this note's own value when it
    // states one. Pinning to the state before the note would re-pitch them.
    const sounding = this.#effectiveAt(events, source.eventIndex + 1)

    if (change.key !== undefined) this.#pinFollowing(events, source.eventIndex, 'key', sounding.key)
    if (change.velocity !== undefined) {
      this.#pinFollowing(events, source.eventIndex, 'velocity', sounding.velocity)
    }

    const key = change.key === undefined ? event.key : clamp7(change.key)
    // A velocity has nowhere to sit without a key in front of it, so asking for
    // one materialises the key this note was inheriting.
    const velocity = change.velocity === undefined ? event.velocity : clamp7(change.velocity)
    const resolvedKey = velocity !== null && key === null ? inherited.key : key

    if (event.kind === 'tie') {
      events[source.eventIndex] = { kind: 'tie', key: resolvedKey, velocity }
      return
    }
    events[source.eventIndex] = {
      kind: 'note',
      key: resolvedKey,
      velocity,
      gateTime:
        change.gateTicks === undefined ? event.gateTime : Math.max(1, Math.round(change.gateTicks))
    }
  }

  /**
   * Removes a note, leaving the track's timing alone.
   *
   * A note command carries no duration of its own — waits do — so deleting one
   * silences it without shifting anything after it. Its key and velocity may
   * still be inherited by later notes, which is why those are pinned first.
   */
  deleteNote(request: NoteSource): void {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    this.#noteAt(events, source)
    // The value in force *after* this note, which is what the notes relying on
    // it actually sound; taking the state before it would pin them too early.
    const { key, velocity } = this.#effectiveAt(events, source.eventIndex + 1)
    this.#pinFollowing(events, source.eventIndex, 'key', key)
    this.#pinFollowing(events, source.eventIndex, 'velocity', velocity)
    events.splice(source.eventIndex, 1)
    this.#recordDelete(source.blockOffset, source.eventIndex)
  }

  /**
   * The tick a given event sits at, measured from its block's start.
   *
   * Waits carry all of a track's time, so a command's position is the sum of
   * every wait before it. Needed by anything that reasons about *when* rather
   * than *where*, which is most of editing.
   */
  tickOf(request: NoteSource): number {
    const source = this.resolve(request)
    const events = this.eventsAt(source.blockOffset)
    let tick = 0
    for (let at = 0; at < source.eventIndex && at < events.length; at += 1) {
      const event = events[at]!
      if (event.kind === 'wait') tick += event.ticks
    }
    return tick
  }

  /**
   * Where to put an event so that it sounds at `localTick`, splitting a wait.
   *
   * The one piece of machinery that every edit touching time needs. A command
   * sounds wherever the waits before it put it, so landing on an arbitrary tick
   * means cutting the wait that spans it into the part before and the part
   * after. That is free — a wait of 24 plus a wait of 12 costs the same two
   * bytes as the wait of 36 they replace — which is why time can be rewritten
   * without the block growing.
   */
  #indexForTick(events: TrackEvent[], blockOffset: number, localTick: number): number {
    const target = Math.max(0, Math.round(localTick))
    let tick = 0

    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!
      if (isTerminator(event)) break
      if (event.kind !== 'wait') continue

      if (tick + event.ticks > target) {
        const before = target - tick
        // Landing exactly on this wait's start needs no cut at all.
        if (before === 0) return index

        events.splice(
          index,
          1,
          { kind: 'wait', ticks: before },
          {
            kind: 'wait',
            ticks: event.ticks - before
          }
        )
        this.#recordInsert(blockOffset, index + 1, 1)
        return index + 1
      }

      tick += event.ticks
      if (tick === target) return index + 1
    }

    // Past everything the track says: pad out to the requested tick, but stay
    // in front of the terminator so the track still ends where it did.
    const end = terminatorIndex(events)
    if (target > tick) {
      events.splice(end, 0, { kind: 'wait', ticks: target - tick })
      this.#recordInsert(blockOffset, end, 1)
      return end + 1
    }
    return end
  }

  /** Puts an event at a tick and keeps the index map honest. */
  #insertAtTick(
    blockOffset: number,
    events: TrackEvent[],
    localTick: number,
    event: TrackEvent,
    eventId?: string
  ): number {
    const index = this.#indexForTick(events, blockOffset, localTick)
    events.splice(index, 0, event)
    this.#recordInsert(blockOffset, index, 1, eventId ? [eventId] : [])
    return index
  }

  /**
   * Adds a note at a tick measured from the block's own start.
   *
   * The note states its key and velocity outright rather than inheriting them,
   * because where it landed decides what it would otherwise inherit — and a
   * note that changes pitch depending on where it was dropped is not something
   * anyone would ask for.
   */
  insertNote(
    requestedBlock: number,
    localTick: number,
    note: { key: number; velocity: number; gateTicks: number },
    eventId?: string
  ): NoteSource {
    const blockOffset = this.resolve({ blockOffset: requestedBlock, eventIndex: 0 }).blockOffset
    const events = this.#mutable(blockOffset)

    const index = this.#insertAtTick(
      blockOffset,
      events,
      localTick,
      {
        kind: 'note',
        key: clamp7(note.key),
        velocity: clamp7(note.velocity),
        gateTime: clampGate(note.gateTicks)
      },
      eventId
    )

    // The note now supplies key and velocity to whatever followed it, so the
    // next inheriting note is pinned to what it sounded before this one existed.
    const previous = this.#effectiveAt(events, index)
    this.#pinFollowing(events, index, 'key', previous.key)
    this.#pinFollowing(events, index, 'velocity', previous.velocity)

    return { blockOffset, eventIndex: index }
  }

  /**
   * Moves a note to a new tick, leaving every other note where it was.
   *
   * A move is a removal and an insertion, and it has to be: notes carry no time
   * of their own, so the only way to change when one sounds is to change which
   * waits it sits between. Doing it in that order means the note's key and
   * velocity are resolved first — a note that inherited them would otherwise
   * arrive at its new home inheriting something else entirely.
   */
  moveNote(request: NoteSource, localTick: number): NoteSource {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = this.#noteAt(events, source)
    if (event.kind !== 'note' && event.kind !== 'tie') return source

    const eventId = this.eventIdOf(source)
    const sounding = this.#effectiveAt(events, source.eventIndex + 1)
    const gateTime = event.kind === 'note' ? event.gateTime : MP2K_TICKS_PER_BEAT

    this.deleteNote(source)
    return this.insertNote(
      source.blockOffset,
      localTick,
      {
        key: sounding.key,
        velocity: sounding.velocity,
        gateTicks: gateTime
      },
      eventId
    )
  }

  /**
   * Moves a direct track note onto another part without changing its identity.
   *
   * A command inside a pattern can be reached by several tracks and repeated at
   * several absolute ticks. There is no single honest destination for that
   * command, so reassignment refuses it instead of silently flattening or
   * changing every performance. A future pattern editor can expose that choice.
   */
  reassignNote(
    request: NoteSource,
    trackIndex: number,
    note: { localTick: number; key: number; velocity: number; gateTicks: number }
  ): NoteSource {
    const source = this.resolve(request)
    const sourceTrack = this.#trackOrder.indexOf(source.blockOffset)
    if (sourceTrack < 0 || this.tracksReaching(source.blockOffset).length !== 1) {
      throw new SongEditError(
        'this note belongs to a shared pattern; reassign the pattern or flatten it first'
      )
    }
    const targetBlock = this.blockForTrack(trackIndex)
    if (targetBlock === null) throw new SongEditError(`this song has no part ${trackIndex}`)
    const events = this.#mutable(source.blockOffset)
    this.#noteAt(events, source)
    if (sourceTrack === trackIndex) return source

    const eventId = this.eventIdOf(source)
    this.deleteNote(source)
    const inserted = this.insertNote(
      targetBlock,
      note.localTick,
      { key: note.key, velocity: note.velocity, gateTicks: note.gateTicks },
      eventId
    )
    if (note.gateTicks > MAXIMUM_GATE) return this.setNoteLength(inserted, note.gateTicks)
    return inserted
  }

  /**
   * Sets how long a note sounds, reaching for a tie when it has to.
   *
   * One note command can express 223 ticks at the outside — the length table's
   * largest entry plus its one-byte extension. Past that the format's own answer
   * is a `TIE` held open until an `EOT` names the key again, so that is what a
   * long note becomes, and what a shortened one is turned back from. Silently
   * clamping instead would quietly rewrite the music.
   */
  setNoteLength(request: NoteSource, ticks: number): NoteSource {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = this.#noteAt(events, source)
    const wanted = Math.max(1, Math.round(ticks))
    const sounding = this.#effectiveAt(events, source.eventIndex + 1)
    const startTick = this.tickOf(source)

    if (event.kind === 'tie') {
      // Already held open. A length that fits in one command can go back to
      // being an ordinary note, which is cheaper and easier to read.
      this.#removeMatchingEndOfTie(source.blockOffset, events, source.eventIndex, sounding.key)
      if (wanted > MAXIMUM_GATE) {
        this.#insertAtTick(source.blockOffset, events, startTick + wanted, {
          kind: 'endOfTie',
          key: sounding.key
        })
        return source
      }
      events[source.eventIndex] = {
        kind: 'note',
        key: event.key,
        velocity: event.velocity,
        gateTime: wanted
      }
      return source
    }

    if (wanted <= MAXIMUM_GATE) {
      events[source.eventIndex] = { ...event, gateTime: wanted }
      return source
    }

    // Too long for one command, so it becomes a tie plus the note that closes
    // it. The key has to be stated on both, since the `EOT` names what it ends.
    events[source.eventIndex] = {
      kind: 'tie',
      key: event.key ?? sounding.key,
      velocity: event.velocity
    }
    this.#insertAtTick(source.blockOffset, events, startTick + wanted, {
      kind: 'endOfTie',
      key: sounding.key
    })
    return source
  }

  /**
   * Drops the `EOT` that closes a tie, so its length can be restated.
   *
   * Only an `EOT` naming this exact key is taken. One with no key at all ends
   * every tie on the track, so removing it would silently extend the others.
   */
  #removeMatchingEndOfTie(
    blockOffset: number,
    events: TrackEvent[],
    from: number,
    key: number
  ): void {
    for (let at = from + 1; at < events.length; at += 1) {
      const event = events[at]!
      if (event.kind === 'tie' && (event.key ?? key) === key) return
      if (event.kind !== 'endOfTie') continue
      if (event.key !== key) continue
      events.splice(at, 1)
      this.#recordDelete(blockOffset, at)
      return
    }
  }

  /**
   * Points a track at a different instrument from the moment of this command.
   *
   * The voicegroup itself is untouched — this only changes which of its entries
   * the track selects, which is an ordinary event edit. Creating a new
   * instrument is a different matter, and needs somewhere to put it.
   */
  setVoice(request: NoteSource, voice: number): void {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = events[source.eventIndex]
    if (event?.kind !== 'voice') {
      throw new SongEditError(
        `event ${source.eventIndex} of block 0x${source.blockOffset.toString(16)} is not a voice change`
      )
    }
    events[source.eventIndex] = {
      kind: 'voice',
      voice: Math.max(0, Math.min(127, Math.round(voice)))
    }
  }

  /**
   * Changes the value a controller or tempo command carries.
   *
   * Deliberately narrow: it retunes a point that already exists rather than
   * drawing new ones, because an automation curve is a shape and wants a
   * gesture of its own.
   */
  setControlValue(request: NoteSource, value: number): void {
    const source = this.resolve(request)
    const events = this.#mutable(source.blockOffset)
    const event = events[source.eventIndex]
    if (!event)
      throw new SongEditError(`block 0x${source.blockOffset.toString(16)} has no such event`)

    const rounded = Math.round(value)
    if (event.kind === 'tempo') {
      // Stored halved, so only even values survive a round trip; saying so here
      // keeps the number the user sees equal to the number that plays.
      events[source.eventIndex] = {
        kind: 'tempo',
        beatsPerMinute: Math.max(2, Math.min(510, rounded - (rounded % 2)))
      }
      return
    }
    if (event.kind === 'volume') {
      events[source.eventIndex] = { kind: 'volume', value: clamp7(rounded) }
      return
    }
    if (event.kind === 'pan') {
      events[source.eventIndex] = { kind: 'pan', value: Math.max(-64, Math.min(63, rounded)) }
      return
    }
    if (event.kind === 'parameter') {
      events[source.eventIndex] = {
        kind: 'parameter',
        command: event.command,
        value: clamp7(rounded)
      }
      return
    }
    throw new SongEditError(`a ${event.kind} event carries no value to change`)
  }

  /** Changes the first tempo command that establishes the song's clock. */
  setTempo(value: number): void {
    const blocks = [...this.#blocks.values()].sort((left, right) => {
      const leftTrack = left.trackIndex ?? Number.MAX_SAFE_INTEGER
      const rightTrack = right.trackIndex ?? Number.MAX_SAFE_INTEGER
      return leftTrack - rightTrack || left.offset - right.offset
    })
    for (const block of blocks) {
      const events = this.#edited.get(block.offset) ?? block.events
      const eventIndex = events.findIndex((event) => event.kind === 'tempo')
      if (eventIndex < 0) continue
      this.setControlValue({ blockOffset: block.offset, eventIndex }, value)
      return
    }
    throw new SongEditError('this song has no tempo command to change')
  }

  /** Sets the song header's hardware reverb depth; zero disables it. */
  setReverb(value: number): void {
    const amount = Math.max(0, Math.min(127, Math.round(value)))
    this.#reverb = amount === 0 ? 0 : 0x80 | amount
  }

  /** Points the song header at another ROM-native instrument bank. */
  setVoicegroup(pointer: number): void {
    this.#voicegroup = pointer >>> 0
  }

  /** Throws away every pending change, or just one block's. */
  revert(blockOffset?: number): void {
    this.transaction(blockOffset === undefined ? 'Revert all changes' : 'Revert block', () => {
      if (blockOffset === undefined) {
        this.#edited.clear()
        this.#indexMaps.clear()
        this.#eventIds.clear()
        this.#reverb = this.#header.reverb
        this.#voicegroup = this.#header.voicegroup
        this.#trackOrder = [...this.#originalTrackOrder]
        this.#customPointers.clear()
        return
      }
      this.#edited.delete(blockOffset)
      this.#indexMaps.delete(blockOffset)
      this.#eventIds.delete(blockOffset)
    })
  }

  /**
   * The key and velocity in force just *before* a given event.
   *
   * Only the block's own history is walked. A pattern entered from elsewhere
   * inherits its caller's state, which this cannot see, so the engine's own
   * initial values stand in — the same assumption the sequencer starts from.
   */
  #effectiveAt(
    events: readonly TrackEvent[],
    index: number
  ): { readonly key: number; readonly velocity: number } {
    let key = INITIAL_KEY
    let velocity = INITIAL_VELOCITY
    for (let at = 0; at < index && at < events.length; at += 1) {
      const event = events[at]!
      if (event.kind !== 'note' && event.kind !== 'tie') continue
      key = event.key ?? key
      velocity = event.velocity ?? velocity
    }
    return { key, velocity }
  }

  /**
   * Keeps a later note sounding as it does now, once its source changes.
   *
   * Finds the first note after `index` that inherits the given field and writes
   * today's value into it. Everything past that point already inherits from
   * there, so pinning one note is enough to contain the whole edit.
   */
  #pinFollowing(
    events: TrackEvent[],
    index: number,
    field: 'key' | 'velocity',
    value: number
  ): void {
    for (let at = index + 1; at < events.length; at += 1) {
      const event = events[at]!
      if (event.kind !== 'note' && event.kind !== 'tie') continue
      if (event[field] !== null) return // Already states its own; nothing inherits past it.

      // Writing a velocity requires the key in front of it to be written too.
      const key = event.key ?? (field === 'key' ? value : this.#effectiveAt(events, at).key)
      const velocity =
        field === 'velocity' ? value : event.velocity === null ? null : event.velocity

      events[at] =
        event.kind === 'tie'
          ? { kind: 'tie', key, velocity }
          : { kind: 'note', key, velocity, gateTime: event.gateTime }
      return
    }
  }

  /**
   * What writing these changes would cost, without writing them.
   *
   * This is the question the user actually has before saving: does it still
   * fit, and if not, how much room is needed and how many pointers move. Every
   * number here comes from encoding the edited events for real, so it is a
   * measurement rather than an estimate.
   */
  plan(): EditPlan {
    const blocks: BlockPlan[] = []
    let relocations = 0
    let bytesToReserve = 0
    let pointersToRewrite = 0

    const reachable = this.#reachableBlocks()
    for (const [blockOffset, events] of this.#edited) {
      if (!reachable.has(blockOffset)) continue
      const original = this.#blocks.get(blockOffset)!
      const encodedLength = encodeTrack(events).length
      const fitsInPlace = original.length > 0 && encodedLength <= original.length
      if (!fitsInPlace) {
        relocations += 1
        bytesToReserve += encodedLength
        pointersToRewrite += original.referrers.length
      }
      blocks.push({
        blockOffset,
        originalLength: original.length,
        encodedLength,
        fitsInPlace,
        referrers: original.referrers
      })
    }

    return {
      blocks: blocks.sort((left, right) => left.blockOffset - right.blockOffset),
      relocations,
      bytesToReserve,
      pointersToRewrite
    }
  }

  /**
   * Where every edited block would end up, reserving space for the ones that
   * outgrew their homes. Reserving is not writing: the allocator hands back a
   * span and the ROM is untouched.
   */
  place(reserver?: SpaceReserver): PlacementResult {
    const placements: Placement[] = []
    const refusals: string[] = []
    this.#placedAt.clear()
    this.#candidateSources.clear()
    this.#candidateEncodings.clear()
    this.#candidateModelOffsets.clear()

    for (const block of this.plan().blocks) {
      if (block.fitsInPlace) {
        this.#placedAt.set(block.blockOffset, block.blockOffset)
        placements.push({
          blockOffset: block.blockOffset,
          span: { start: block.blockOffset, length: block.encodedLength },
          moved: false,
          // Carried even though nothing moved: a block that was re-encoded has
          // shifted its own interior, so a `GOTO` looping back into it points
          // at the wrong command until it is recomputed.
          referrers: block.referrers
        })
        continue
      }

      const proposal = reserver?.propose(
        block.encodedLength,
        BLOCK_ALIGNMENT,
        `song track block 0x${block.blockOffset.toString(16)}`
      )
      if (!proposal) {
        refusals.push(
          `block 0x${block.blockOffset.toString(16)} needs ${block.encodedLength} B ` +
            `but only has ${block.originalLength} B, and no space was reserved`
        )
        continue
      }
      this.#placedAt.set(proposal.span.start, block.blockOffset)
      placements.push({
        blockOffset: block.blockOffset,
        span: proposal.span,
        moved: true,
        referrers: block.referrers
      })
    }

    return { placements, refusals }
  }

  /**
   * A copy of the ROM with the pending changes applied.
   *
   * Deliberately a candidate and not a save: it exists so the edits can be
   * sequenced, bundled and *heard* through exactly the code that plays the
   * cartridge, which is the only honest way to know what a change did. The
   * session's own image is never modified, and turning this into a real write
   * is a separate decision made somewhere else entirely.
   */
  candidate(reserver?: SpaceReserver): CandidateImage {
    const { placements, refusals } = this.place(reserver)
    const problems = [...refusals]
    const bytes = this.#rom.exportBytes()
    bytes[this.#headerOffset] = this.#trackOrder.length
    bytes[this.#headerOffset + 3] = this.#reverb
    writeU32LE(bytes, this.#headerOffset + 4, this.#voicegroup)
    const byBlock = new Map(placements.map((placement) => [placement.blockOffset, placement]))

    // Bytes first, pointers second: a referrer that is itself being rewritten
    // must be in its final layout before anything patches a pointer inside it.
    for (const placement of placements) {
      const events = this.#edited.get(placement.blockOffset)
      if (events) bytes.set(encodeTrack(events), placement.span.start)
    }

    // Structural track edits rewrite the compact active pointer list. Scratch
    // layouts reserve ten slots; ROM-backed songs expose no extra capacity and
    // therefore cannot add, but removing a pointer is safe in place.
    for (const [trackIndex, blockOffset] of this.#trackOrder.entries()) {
      const placement = byBlock.get(blockOffset)
      const target = placement?.span.start ?? blockOffset
      if (target < 0) {
        problems.push(`part ${trackIndex} could not be placed`)
        continue
      }
      writeU32LE(
        bytes,
        this.#headerOffset + SONG_HEADER_SIZE + trackIndex * 4,
        (target + GBA_ROM_BASE) >>> 0
      )
    }

    for (const placement of placements) {
      for (const reference of placement.referrers) {
        // Recomputed from the block's new layout rather than carried over: both
        // the block's address and the position of the command inside it may
        // have changed, and a stale pointer is silently wrong music.
        const target = this.#targetAddress(placement, reference.targetEventIndex)
        const at = this.#pointerOffset(reference.from, byBlock)
        // A deleted pointer command needs no rewrite; it no longer exists in
        // the candidate. Any surviving half of the pair is a real refusal.
        if (at === null && reference.from.kind === 'command') continue
        if (at === null || target === null) {
          problems.push(`could not repoint a reference: ${JSON.stringify(reference.from)}`)
          continue
        }
        writeU32LE(bytes, at, target)
      }
    }

    // Loop markers introduced by the editor did not exist in the original
    // graph, so their pointers are resolved from stable identities here.
    for (const pointer of this.#customPointers.values()) {
      const fromEvents = this.#edited.get(pointer.fromBlock)
      const targetEvents = this.#edited.get(pointer.targetBlock)
      if (!fromEvents || !targetEvents) continue
      const fromIndex = this.#ensureEventIds(pointer.fromBlock).indexOf(pointer.fromEventId)
      const targetIndex = this.#ensureEventIds(pointer.targetBlock).indexOf(pointer.targetEventId)
      const fromPlacement = byBlock.get(pointer.fromBlock)
      const targetPlacement = byBlock.get(pointer.targetBlock)
      if (fromIndex < 0 || targetIndex < 0 || !fromPlacement || !targetPlacement) {
        problems.push('an edited loop marker could not be placed')
        continue
      }
      const from = fromPlacement.span.start + encodeTrack(fromEvents.slice(0, fromIndex)).length + 1
      const target =
        targetPlacement.span.start + encodeTrack(targetEvents.slice(0, targetIndex)).length
      writeU32LE(bytes, from, (target + GBA_ROM_BASE) >>> 0)
    }

    return { image: RomImage.from(bytes), placements, refusals: problems }
  }

  /**
   * Where a referrer's pointer bytes sit in the candidate image.
   *
   * An edited block is written from its events, so its layout is the encoder's
   * and the position has to be recomputed. An untouched block keeps its
   * original bytes, whose positions were recorded while parsing — and those two
   * are not interchangeable, because this encoder drops redundant command bytes
   * the original assembler wrote.
   */
  /** The address a pointer into a placed block should now carry. */
  #targetAddress(placement: Placement, targetEventIndex: number): number | null {
    const events = this.#edited.get(placement.blockOffset)
    if (!events) {
      // Unedited and unmoved blocks keep the address they already had.
      const block = this.#blocks.get(placement.blockOffset)
      const at = block?.eventOffsets[targetEventIndex]
      if (at === undefined) return null
      return (at - block!.offset + placement.span.start + GBA_ROM_BASE) >>> 0
    }
    const moved = this.currentIndexOf(placement.blockOffset, targetEventIndex)
    if (moved < 0 || moved > events.length) return null
    const within = encodeTrack(events.slice(0, moved)).length
    return (placement.span.start + within + GBA_ROM_BASE) >>> 0
  }

  #pointerOffset(referrer: Referrer, placements: ReadonlyMap<number, Placement>): number | null {
    if (referrer.kind === 'header') return referrer.at

    const block = this.#blocks.get(referrer.blockOffset)
    if (!block) return null
    const edited = this.#edited.get(referrer.blockOffset)

    // The referrer names an index from before the block was edited. Inserting a
    // note ahead of a `GOTO` moves that jump along, and writing the loop
    // pointer at the old index puts it straight through the new note — which
    // decodes as whatever those bytes happen to spell.
    const eventIndex = edited
      ? this.currentIndexOf(referrer.blockOffset, referrer.eventIndex)
      : referrer.eventIndex
    if (eventIndex < 0) return null

    const event = (edited ?? block.events)[eventIndex]
    if (!event) return null

    const within = edited
      ? encodeTrack(edited.slice(0, eventIndex)).length
      : (block.eventOffsets[eventIndex] ?? NaN) - block.offset
    if (!Number.isFinite(within)) return null

    const base = placements.get(referrer.blockOffset)?.span.start ?? referrer.blockOffset
    // `REPT` puts a repeat count between the command byte and the pointer.
    return base + within + (event.kind === 'repeat' ? 2 : 1)
  }

  /** Every block still reachable from an active track head. */
  #reachableBlocks(): ReadonlySet<number> {
    const reached = new Set<number>()
    const pending = [...this.#trackOrder]
    while (pending.length > 0) {
      const blockOffset = pending.pop()!
      if (reached.has(blockOffset)) continue
      reached.add(blockOffset)
      for (const target of this.#targetsOf(blockOffset)) pending.push(target)
    }
    return reached
  }
}

export interface Placement {
  readonly blockOffset: number
  readonly span: Span
  readonly moved: boolean
  readonly referrers: readonly BlockReference[]
}

export interface PlacementResult {
  readonly placements: readonly Placement[]
  readonly refusals: readonly string[]
}

export interface CandidateImage {
  readonly image: RomImage
  readonly placements: readonly Placement[]
  readonly refusals: readonly string[]
}

/** Blocks are byte-addressed; the engine asks nothing more of them. */
const BLOCK_ALIGNMENT = 4
const INITIAL_KEY = 60
const INITIAL_VELOCITY = 127

function clamp7(value: number): number {
  return Math.max(0, Math.min(127, Math.round(value)))
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** The longest a single note command can sound; past this it becomes a tie. */
function clampGate(ticks: number): number {
  return Math.max(1, Math.min(MAXIMUM_GATE, Math.round(ticks)))
}

function isTerminator(event: TrackEvent): boolean {
  return event.kind === 'end' || event.kind === 'goto'
}

function terminatorIndex(events: readonly TrackEvent[]): number {
  const at = events.findIndex(isTerminator)
  return at === -1 ? events.length : at
}

function writeU32LE(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = value & 0xff
  bytes[at + 1] = (value >>> 8) & 0xff
  bytes[at + 2] = (value >>> 16) & 0xff
  bytes[at + 3] = (value >>> 24) & 0xff
}
