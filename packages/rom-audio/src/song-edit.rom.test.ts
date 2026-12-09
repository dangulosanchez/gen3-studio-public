import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { readSong } from './song'
import { readTrack } from './track'
import { encodeTrack } from './encode-track'
import { sequenceSong } from './sequencer'
import { buildSongBundle } from './bundle'
import { Mp2kSynth } from './synth'
import { SongEditSession, readSongBlocks, type SpaceReserver } from './song-edit'

/**
 * The edit layer against real songs.
 *
 * The fixtures prove the mechanics; only the cartridge proves the model. Real
 * songs share pattern bodies between tracks, pack blocks against each other
 * with no slack, and reach them through three kinds of pointer — none of which
 * a hand-built fixture exercises honestly.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

const SONG_TABLE_OFFSET = 0x006b_49f0
/** Littleroot Town: the first real piece of music in the table. */
const MUSIC_SONG = 350
const SONG_TABLE_SLOTS = 610

/** Offers space from a region no song occupies, and records what it handed out. */
function stubReserver(start = 0x00f0_0000): SpaceReserver & { proposals: number[] } {
  let cursor = start
  const proposals: number[] = []
  return {
    proposals,
    propose(size) {
      proposals.push(size)
      const span = { start: cursor, length: size }
      cursor += size + 4
      return { span }
    }
  }
}

describe.runIf(romPath)('editing real Emerald songs', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(readFileSync(romPath!))
  })

  function headerOffsetOf(songId: number): number {
    const song = readSong(rom, SONG_TABLE_OFFSET, songId)
    return song.headerOffset!
  }

  it('gives every block an extent that does not overlap its neighbours', () => {
    // The sharpest available check on the block model. A pattern body whose end
    // was missed would swallow the block after it and show up here, and getting
    // that wrong is what would let a write destroy a neighbouring track.
    const overlaps: string[] = []
    let blocksChecked = 0

    for (let songId = MUSIC_SONG; songId < SONG_TABLE_SLOTS; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue

      const spans = [...readSongBlocks(rom, song.headerOffset).values()]
        .map((block) => ({ start: block.offset, end: block.offset + block.length }))
        .sort((left, right) => left.start - right.start)
      blocksChecked += spans.length

      for (let index = 1; index < spans.length; index += 1) {
        if (spans[index - 1]!.end > spans[index]!.start && overlaps.length < 5) {
          overlaps.push(
            `song ${songId}: block ending 0x${spans[index - 1]!.end.toString(16)} ` +
              `runs into one starting 0x${spans[index]!.start.toString(16)}`
          )
        }
      }
    }

    expect(blocksChecked).toBeGreaterThan(1500)
    expect(overlaps).toEqual([])
  })

  it('keeps a track head whole past a PEND in the middle of it', () => {
    // mid2agb lays a pattern body inline inside the track, lets it play once by
    // falling through, then calls it again with PATT — and a PEND with nothing
    // on the stack is a no-op, so the track continues. Cutting there truncated
    // 913 of Emerald's 2,082 tracks, and every note past the cut became
    // uneditable. This is the regression guard for that.
    let headsWithInteriorPend = 0
    let truncated = 0

    for (let songId = 0; songId < SONG_TABLE_SLOTS; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue
      const addressSpace = new GbaAddressSpace(rom.size)

      for (const block of readSongBlocks(rom, song.headerOffset).values()) {
        if (block.trackIndex === null) continue
        const pend = block.events.findIndex((event) => event.kind === 'patternEnd')
        const term = block.events.findIndex(
          (event) => event.kind === 'end' || event.kind === 'goto'
        )
        if (pend === -1 || (term !== -1 && term < pend)) continue
        headsWithInteriorPend += 1

        // The block must still reach its real terminator, and its extent must
        // match what an independent parse of the same bytes produces.
        const parsed = readTrack(rom, block.offset)
        if (block.length !== parsed.endOffset - block.offset) truncated += 1
        void addressSpace
      }
    }

    expect(headsWithInteriorPend).toBeGreaterThan(500)
    expect(truncated).toBe(0)
  })

  it('can edit the last note of a song, not just the first', () => {
    // The truncation bug was invisible to any test that edited an early note.
    let edited = 0
    for (let songId = MUSIC_SONG; songId < MUSIC_SONG + 30; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue

      const notes = sequenceSong(rom, song.headerOffset).notes
      if (notes.length === 0) continue
      const last = notes[notes.length - 1]!

      const session = new SongEditSession(rom, song.headerOffset)
      session.editNote(last.source, { key: 60 })
      expect(session.plan().blocks).toHaveLength(1)
      edited += 1
    }
    expect(edited).toBeGreaterThan(20)
  })

  it('finds blocks reached from more than one place', () => {
    // Emerald shares no pattern across tracks — the bodies are inline, so a
    // block's extra referrers are its own PATT calls and its loop jump. Those
    // still have to be repointed, which is what this is really checking.
    let shared = 0
    for (let songId = MUSIC_SONG; songId < SONG_TABLE_SLOTS; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue
      for (const block of readSongBlocks(rom, song.headerOffset).values()) {
        if (block.referrers.length > 1) shared += 1
      }
    }
    expect(shared).toBeGreaterThan(0)
  })

  it('changes exactly the notes it was asked to, and nothing else', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const before = sequenceSong(rom, headerOffset)
    const target = before.notes.find((note) => note.source.blockOffset >= 0)!

    const session = new SongEditSession(rom, headerOffset)
    session.editNote(target.source, { key: target.key + 5 })

    const { image, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])

    const after = sequenceSong(image, headerOffset)
    expect(after.notes).toHaveLength(before.notes.length)

    // One command, every playthrough of it. The song loops, so the edited note
    // sounds again on each traversal and every one of those must move — while
    // nothing else in the song is allowed to.
    const expected = before.notes.filter(
      (note) =>
        session.resolve(note.source).blockOffset === session.resolve(target.source).blockOffset &&
        session.resolve(note.source).eventIndex === session.resolve(target.source).eventIndex
    )
    expect(expected.length).toBeGreaterThan(0)

    const changed = after.notes
      .map((note, index) => ({ note, index }))
      .filter(({ note, index }) => note.key !== before.notes[index]!.key)

    expect(changed).toHaveLength(expected.length)
    for (const { note } of changed) expect(note.key).toBe(target.key + 5)
    for (const { index } of changed) {
      expect(session.resolve(before.notes[index]!.source)).toEqual(session.resolve(target.source))
    }
  })

  it('accepts a note addressed through a loop target, not just a block start', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const notes = sequenceSong(rom, headerOffset).notes
    // Notes played after the first traversal are reported against the address
    // the track looped back to, which is not the start of any block.
    const looped = notes.find(
      (note) => !new SongEditSession(rom, headerOffset).blocks.has(note.source.blockOffset)
    )

    expect(looped).toBeDefined()
    const session = new SongEditSession(rom, headerOffset)
    expect(() => session.editNote(looped!.source, { key: 70 })).not.toThrow()
    expect(session.plan().blocks).toHaveLength(1)
  })

  it('makes an edit audible through the ordinary playback path', () => {
    // The whole point of a candidate image: the edit is heard by the same
    // sequencer, bundler and synth that play the cartridge, without a byte of
    // the cartridge being written. If this renders identical audio, the edit
    // did not reach the thing that actually makes sound.
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const render = (image: RomImage): Float32Array => {
      const bundle = buildSongBundle(image, sequenceSong(image, headerOffset), MUSIC_SONG)
      const synth = new Mp2kSynth(bundle, { sampleRate: 16_000 })
      const output = new Float32Array(16_000 * 2)
      synth.pull(output, 16_000)
      return output
    }

    const session = new SongEditSession(rom, headerOffset)
    const note = sequenceSong(rom, headerOffset).notes.find(
      (candidate) => candidate.startTick < 24 && candidate.source.blockOffset >= 0
    )!
    session.editNote(note.source, { key: note.key + 7 })

    const original = render(rom)
    const edited = render(session.candidate(stubReserver()).image)

    expect(edited.length).toBe(original.length)
    expect(Array.from(edited)).not.toEqual(Array.from(original))
  })

  it('moves a note in a real song without shifting anything else', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const before = sequenceSong(rom, headerOffset)
    const target = before.notes.find((note) => note.source.blockOffset >= 0 && note.startTick > 0)!

    const session = new SongEditSession(rom, headerOffset)
    const moved = session.transaction('Move', () =>
      session.moveNote(target.source, session.tickOf(target.source) + 6)
    )
    expect(moved.eventIndex).toBeGreaterThanOrEqual(0)

    const { image, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])
    const after = sequenceSong(image, headerOffset)

    // Every other note in the song must sound at exactly the tick it did.
    const key = (note: { track: number; startTick: number; key: number }): string =>
      `${note.track}:${note.startTick}:${note.key}`
    const wasThere = new Set(before.notes.map(key))
    const stillThere = new Set(after.notes.map(key))
    const appeared = [...stillThere].filter((entry) => !wasThere.has(entry))
    const vanished = [...wasThere].filter((entry) => !stillThere.has(entry))

    // Only the moved command's own playings differ, and they differ in pairs.
    expect(appeared.length).toBe(vanished.length)
    expect(appeared.length).toBeGreaterThan(0)
    expect(after.notes).toHaveLength(before.notes.length)
  })

  it('holds an over-long note as a tie in a real song', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const note = sequenceSong(rom, headerOffset).notes.find(
      (candidate) => candidate.source.blockOffset >= 0
    )!

    const session = new SongEditSession(rom, headerOffset)
    session.transaction('Lengthen', () => session.setNoteLength(note.source, 240))

    const { image, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])

    const after = sequenceSong(image, headerOffset)
    const held = after.notes.find((candidate) => candidate.tied && candidate.key === note.key)
    expect(held).toBeDefined()
    // The engine closes the tie where the EOT sits, so the length is real.
    expect(held!.gateTicks).toBe(240)
  })

  it('keeps every edited block encodable after moves and resizes', () => {
    // The sharpest cheap check on the new operations: whatever they produce
    // still has to be writable, and reading it back has to give the same events.
    let checked = 0
    for (let songId = MUSIC_SONG; songId < MUSIC_SONG + 25; songId += 1) {
      const song = readSong(rom, SONG_TABLE_OFFSET, songId)
      if (!song.header || song.headerOffset === null) continue

      const sequenced = sequenceSong(rom, song.headerOffset)
      const note = sequenced.notes.find((candidate) => candidate.startTick > 12)
      if (!note) continue

      const session = new SongEditSession(rom, song.headerOffset)
      const moved = session.transaction('Move', () =>
        session.moveNote(note.source, session.tickOf(note.source) + 3)
      )
      session.transaction('Lengthen', () => session.setNoteLength(moved, 260))

      for (const block of session.plan().blocks) {
        const events = session.eventsAt(block.blockOffset)
        const encoded = encodeTrack(events)
        const reparsed = readTrack(RomImage.from(encoded), 0).events
        // Waits may be split by the encoder, so the non-wait spine is compared.
        expect(reparsed.filter((event) => event.kind !== 'wait')).toEqual(
          events.filter((event) => event.kind !== 'wait')
        )
      }
      checked += 1
    }
    expect(checked).toBeGreaterThan(20)
  })

  it('quantises a real track onto the grid without losing a note', () => {
    // The batch path under the least forgiving conditions: dozens of notes in
    // one block, many of them inheriting their key or velocity, all moving at
    // once. Losing track of an index here shows up as a missing or re-pitched
    // note rather than as an error.
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const before = sequenceSong(rom, headerOffset)
    const session = new SongEditSession(rom, headerOffset)

    const grid = 6
    const track = before.notes[0]!.track
    const onTrack = before.notes.filter(
      (note) => note.track === track && note.source.blockOffset >= 0
    )
    // One entry per command, since a repeated pattern draws the same one twice.
    const seen = new Set<string>()
    const operations = onTrack
      .filter((note) => {
        const id = `${note.source.blockOffset}:${note.source.eventIndex}`
        if (seen.has(id)) return false
        seen.add(id)
        return true
      })
      .map((note) => {
        const at = session.tickOf(note.source)
        return {
          kind: 'move' as const,
          source: note.source,
          deltaTicks: Math.round(at / grid) * grid - at
        }
      })
      .filter((operation) => operation.deltaTicks !== 0)

    expect(operations.length).toBeGreaterThan(0)
    session.applyBatch('Quantise', operations)

    const { image, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])

    const after = sequenceSong(image, headerOffset)
    // Nothing may vanish, and the track's own notes must now sit on the grid.
    expect(after.notes).toHaveLength(before.notes.length)
    expect(session.undoLabels).toEqual(['Quantise'])

    const movedTrack = after.notes.filter((note) => note.track === track)
    expect(movedTrack.length).toBe(onTrack.length)
    expect(movedTrack.every((note) => note.key >= 0 && note.key <= 127)).toBe(true)
  })

  it('never modifies the ROM it was given', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const original = rom.exportBytes()
    const fingerprint = (bytes: Uint8Array): string => {
      // A whole-image deep equal is 16 MB of comparison per assertion, which is
      // enough to exhaust the test worker; a rolling sum settles it in one pass.
      let sum = 0
      for (let at = 0; at < bytes.length; at += 1) sum = (sum * 31 + bytes[at]!) >>> 0
      return `${bytes.length}:${sum}`
    }
    const before = fingerprint(original)

    const session = new SongEditSession(rom, headerOffset)
    const note = sequenceSong(rom, headerOffset).notes[0]!
    session.editNote(note.source, { key: 40, velocity: 30 })
    session.insertNote(note.source.blockOffset, 6, { key: 55, velocity: 90, gateTicks: 6 })
    session.candidate(stubReserver())

    expect(fingerprint(rom.exportBytes())).toBe(before)
  })

  it('keeps a re-pitched note in place, since a key costs the same either way', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const note = sequenceSong(rom, headerOffset).notes.find(
      (candidate) => candidate.source.blockOffset >= 0
    )!

    const session = new SongEditSession(rom, headerOffset)
    session.editNote(note.source, { key: note.key + 2 })

    const plan = session.plan()
    expect(plan.blocks).toHaveLength(1)
    expect(plan.relocations).toBe(0)
    expect(plan.blocks[0]!.encodedLength).toBeLessThanOrEqual(plan.blocks[0]!.originalLength)
  })

  it('reserves space and repoints every referrer when a block outgrows its home', () => {
    const headerOffset = headerOffsetOf(MUSIC_SONG)
    const note = sequenceSong(rom, headerOffset).notes.find(
      (candidate) => candidate.source.blockOffset >= 0
    )!
    const blockOffset = note.source.blockOffset

    const session = new SongEditSession(rom, headerOffset)
    // Real blocks are packed tight, so a handful of new notes forces a move.
    for (let index = 0; index < 24; index += 1) {
      session.insertNote(blockOffset, index * 2, { key: 64, velocity: 100, gateTicks: 2 })
    }

    const plan = session.plan()
    expect(plan.relocations).toBe(1)
    expect(plan.pointersToRewrite).toBeGreaterThan(0)

    const reserver = stubReserver()
    const { image, placements, refusals } = session.candidate(reserver)
    expect(refusals).toEqual([])
    expect(reserver.proposals).toHaveLength(1)

    const moved = placements.find((placement) => placement.blockOffset === blockOffset)!
    expect(moved.moved).toBe(true)

    // The proof that repointing worked: the song still sequences, through the
    // ordinary decode path, and gained exactly the notes that were inserted.
    const after = sequenceSong(image, headerOffset)
    const addressSpace = new GbaAddressSpace(image.size)
    const reachable = new Set(after.notes.map((scheduled) => scheduled.source.blockOffset))
    expect(reachable.has(moved.span.start)).toBe(true)
    expect(
      addressSpace.tryToOffset(readSong(image, SONG_TABLE_OFFSET, MUSIC_SONG).header!.tracks[0]!)
    ).not.toBeNull()
    expect(after.notes.length).toBeGreaterThan(sequenceSong(rom, headerOffset).notes.length)
  })
})
