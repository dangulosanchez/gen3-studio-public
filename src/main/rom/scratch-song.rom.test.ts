import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  emptyPart,
  readSong,
  readTrack,
  sequenceSong,
  songLayoutLength,
  songToParts,
  writeSongInto
} from '@gen3/rom-audio'
import { RomDocumentSession } from './document-sessions'

/**
 * A song laid out past the end of the ROM.
 *
 * Imported music has to become a song before the score editor can touch it,
 * and there is nowhere in a full cartridge to put one. Extending the image is
 * how a scratch song exists at all — and the point of these is that everything
 * downstream then treats it as ordinary, because from where it stands it is.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

const SONG_TABLE_OFFSET = 0x006b_49f0
const SONG_ENTRY_SIZE = 8
const MUSIC_SONG = 350

describe.runIf(romPath)('a scratch song outside the cartridge', () => {
  const parts = [
    {
      voice: 35,
      notes: [
        { key: 46, beat: 0, beats: 0.5, velocity: 100 },
        { key: 50, beat: 0.5, beats: 0.25, velocity: 90 },
        { key: 45, beat: 0.75, beats: 0.5, velocity: 100 }
      ]
    },
    { voice: 5, notes: [{ key: 70, beat: 0, beats: 2, velocity: 80 }] }
  ]

  const PADDING = 0x2000

  function scratchSession(): { session: RomDocumentSession; headerOffset: number } {
    const original = readFileSync(romPath!)
    const session = new RomDocumentSession(romPath!, original)

    const options = {
      voicegroup: readSong(session.image, SONG_TABLE_OFFSET, MUSIC_SONG).header!.voicegroup,
      beatsPerMinute: 100,
      loopTicks: 96
    }
    const start = (original.length + 3) & ~3
    const bytes = new Uint8Array(start + songLayoutLength(parts, options) + PADDING)
    bytes.set(original, 0)
    const layout = writeSongInto(bytes, start, parts, options)

    const at = SONG_TABLE_OFFSET + MUSIC_SONG * SONG_ENTRY_SIZE
    const pointer = (layout.headerOffset + GBA_ROM_BASE) >>> 0
    bytes[at] = pointer & 0xff
    bytes[at + 1] = (pointer >>> 8) & 0xff
    bytes[at + 2] = (pointer >>> 16) & 0xff
    bytes[at + 3] = (pointer >>> 24) & 0xff

    session.setSongBase(MUSIC_SONG, RomImage.from(bytes), {
      start: start + layout.length,
      length: PADDING
    })
    return { session, headerOffset: layout.headerOffset }
  }

  it('is found through the ordinary song lookup', () => {
    const { session, headerOffset } = scratchSession()
    const image = session.imageForSong(MUSIC_SONG)

    // Nothing here knows the song is not on the cartridge.
    const song = readSong(image, SONG_TABLE_OFFSET, MUSIC_SONG)
    expect(song.headerOffset).toBe(headerOffset)
    expect(song.header!.trackCount).toBe(2)
  })

  it('sequences as the notes that went into it', () => {
    const { session, headerOffset } = scratchSession()
    const song = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)

    const first = song.notes.filter((note) => note.startTick < 24 && note.track === 0)
    expect(first.map((note) => note.key)).toEqual([46, 50, 45])
    expect(song.notes.some((note) => note.track === 1 && note.key === 70)).toBe(true)
  })

  it('borrows a real voicegroup, so it plays with real instruments', () => {
    const { session, headerOffset } = scratchSession()
    const scratch = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    const donor = readSong(session.image, SONG_TABLE_OFFSET, MUSIC_SONG)

    expect(scratch.header.voicegroup).toBe(donor.header!.voicegroup)
  })

  it('leaves the ROM the session was opened with untouched', () => {
    const { session } = scratchSession()
    const original = readFileSync(romPath!)

    expect(session.image.size).toBe(original.length)
    // The song table entry in the real image still points where it always did.
    expect(readSong(session.image, SONG_TABLE_OFFSET, MUSIC_SONG).headerOffset).not.toBe(
      readSong(session.imageForSong(MUSIC_SONG), SONG_TABLE_OFFSET, MUSIC_SONG).headerOffset
    )
  })

  it('can be edited like any other song', () => {
    const { session, headerOffset } = scratchSession()
    const edits = session.songEdits(MUSIC_SONG, headerOffset)
    const note = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset).notes[0]!

    edits.transaction('Transpose', () => edits.editNote(note.source, { key: note.key + 5 }))
    session.invalidateSongCandidate(MUSIC_SONG)

    const after = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    expect(after.notes[0]!.key).toBe(note.key + 5)
    // And it still fits, because a scratch song is given room to grow.
    expect(edits.plan().relocations).toBe(0)
  })

  it('keeps its music when laid out again with an extra track', () => {
    // Adding a track rebuilds the song, so the check that matters is that the
    // notes already in it — edits included — come through unchanged.
    const { session, headerOffset } = scratchSession()
    const edits = session.songEdits(MUSIC_SONG, headerOffset)
    const first = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset).notes[0]!
    edits.transaction('Transpose', () => edits.editNote(first.source, { key: 60 }))
    session.invalidateSongCandidate(MUSIC_SONG)

    const before = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    const played = (song: ReturnType<typeof sequenceSong>): string[] =>
      song.notes
        .filter((note) => note.startTick < (song.canonicalTicks ?? song.lengthTicks))
        .map((note) => `${note.track}:${note.startTick}:${note.key}:${note.velocity}`)

    const parts = [...songToParts(before), emptyPart()]
    const options = {
      voicegroup: before.header.voicegroup,
      beatsPerMinute: before.tempoChanges[0]!.beatsPerMinute,
      loopTicks: before.canonicalTicks ?? before.lengthTicks
    }
    const original = session.image.exportBytes()
    const start = (original.length + 3) & ~3
    const bytes = new Uint8Array(start + songLayoutLength(parts, options) + 0x100)
    bytes.set(original, 0)
    const layout = writeSongInto(bytes, start, parts, options)

    const after = sequenceSong(RomImage.from(bytes), layout.headerOffset)
    expect(after.header.trackCount).toBe(before.header.trackCount + 1)
    expect(played(after)).toEqual(played(before))
    // The new track exists and is silent, which is what makes it writable.
    expect(after.notes.some((note) => note.track === before.header.trackCount)).toBe(false)
  })

  it('lets a note be added and actually hears it', () => {
    // Inserting always makes a block bigger, so without somewhere to grow the
    // block is dropped and the note is real in the model but silent in the
    // song — which looks exactly like the editor ignoring the click.
    const { session, headerOffset } = scratchSession()
    const edits = session.songEdits(MUSIC_SONG, headerOffset)

    const before = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    const emptyTrack = before.header.trackCount - 1
    const block = new GbaAddressSpace(session.imageForSong(MUSIC_SONG).size).tryToOffset(
      before.header.tracks[emptyTrack]!
    )!

    edits.transaction('Add note', () =>
      edits.insertNote(block, 24, { key: 72, velocity: 100, gateTicks: 12 })
    )
    session.invalidateSongCandidate(MUSIC_SONG)

    expect(session.songPlacementRefusals(MUSIC_SONG)).toEqual([])

    const after = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    const written = after.notes.find((note) => note.key === 72 && note.startTick === 24)
    expect(written).toBeDefined()

    // Counted over one traversal: the song loops, so a note added once is
    // heard once per pass and the raw totals say nothing useful.
    const inOneLoop = (song: typeof after): number =>
      song.notes.filter((note) => note.startTick < (song.canonicalTicks ?? song.lengthTicks)).length
    expect(inOneLoop(after)).toBe(inOneLoop(before) + 1)

    // And the rest of the song is untouched, not re-sequenced into nonsense —
    // which is what a mis-written loop pointer looks like.
    expect(written!.track).toBe(emptyTrack)
    expect(after.notes.every((note) => note.key > 0 && note.key < 128)).toBe(true)
  })

  it('says so when a growing block has nowhere to go', () => {
    // A song inside the cartridge has no slack, so the honest answer is a
    // refusal rather than a change that quietly does nothing.
    const original = readFileSync(romPath!)
    const session = new RomDocumentSession(romPath!, original)
    const song = readSong(session.image, SONG_TABLE_OFFSET, MUSIC_SONG)
    const edits = session.songEdits(MUSIC_SONG, song.headerOffset!)
    const block = new GbaAddressSpace(session.image.size).tryToOffset(song.header!.tracks[0]!)!

    edits.transaction('Add note', () =>
      edits.insertNote(block, 12, { key: 64, velocity: 100, gateTicks: 6 })
    )
    session.invalidateSongCandidate(MUSIC_SONG)

    const refusals = session.songPlacementRefusals(MUSIC_SONG)
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toContain('no space was reserved')
  })

  it('finds its header through the per-song image, not the cartridge', () => {
    // The bug this guards: looking a scratch song's header up in the original
    // ROM finds the song it replaced, so an edit session is built on the wrong
    // music and every block of the real one is refused as belonging elsewhere.
    const { session, headerOffset } = scratchSession()
    const details = { tableOffset: SONG_TABLE_OFFSET, slotCount: 610, symbols: [] }

    const throughRom = readSong(session.image, details.tableOffset, MUSIC_SONG).headerOffset
    const throughSong = readSong(
      session.imageForSong(MUSIC_SONG),
      details.tableOffset,
      MUSIC_SONG
    ).headerOffset

    expect(throughSong).toBe(headerOffset)
    expect(throughRom).not.toBe(headerOffset)
  })

  it('accepts an edit aimed at a block only the scratch song has', () => {
    const { session, headerOffset } = scratchSession()
    const image = session.imageForSong(MUSIC_SONG)
    const song = readSong(image, SONG_TABLE_OFFSET, MUSIC_SONG)
    const block = new GbaAddressSpace(image.size).tryToOffset(song.header!.tracks[1]!)!

    // Built on the header the scratch song actually has.
    const edits = session.songEdits(MUSIC_SONG, headerOffset)
    expect(() =>
      edits.transaction('Add', () =>
        edits.insertNote(block, 12, { key: 64, velocity: 90, gateTicks: 6 })
      )
    ).not.toThrow()

    // And the same session can retune that track's instrument.
    const voiceAt = readTrack(image, block).events.findIndex((event) => event.kind === 'voice')
    expect(voiceAt).toBeGreaterThanOrEqual(0)
    expect(() =>
      edits.transaction('Voice', () =>
        edits.setVoice({ blockOffset: block, eventIndex: voiceAt }, 35)
      )
    ).not.toThrow()

    session.invalidateSongCandidate(MUSIC_SONG)
    expect(session.songPlacementRefusals(MUSIC_SONG)).toEqual([])
    const after = sequenceSong(session.imageForSong(MUSIC_SONG), headerOffset)
    expect(after.notes.some((note) => note.track === 1 && note.voice === 35)).toBe(true)
  })

  it('goes away when discarded', () => {
    const { session } = scratchSession()
    expect(session.hasSongBase(MUSIC_SONG)).toBe(true)

    session.clearSongBase(MUSIC_SONG)

    expect(session.hasSongBase(MUSIC_SONG)).toBe(false)
    expect(session.imageForSong(MUSIC_SONG)).toBe(session.image)
  })
})
