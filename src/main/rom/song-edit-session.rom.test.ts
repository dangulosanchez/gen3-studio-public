import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readSong, sequenceSong, type ScheduledNote } from '@gen3/rom-audio'
import { RomDocumentSession } from './document-sessions'

/**
 * Song edits held by a document session.
 *
 * The interesting behaviour is not the editing — that is tested where it lives
 * — but the join: every audio reader asks the session for an image, so the
 * timeline, the bundle and the meters all show pending edits without any of
 * them knowing that editing exists. This is where that either works or does not.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

const SONG_TABLE_OFFSET = 0x006b_49f0
const MUSIC_SONG = 350

describe.runIf(romPath)('a document session holding song edits', () => {
  function loadSession(): { session: RomDocumentSession; headerOffset: number } {
    const bytes = readFileSync(romPath!)
    const session = new RomDocumentSession(romPath!, bytes)
    const song = readSong(session.image, SONG_TABLE_OFFSET, MUSIC_SONG)
    return { session, headerOffset: song.headerOffset! }
  }

  function firstNote(session: RomDocumentSession, headerOffset: number): ScheduledNote {
    return sequenceSong(session.image, headerOffset).notes.find(
      (note) => note.source.blockOffset >= 0
    )!
  }

  it('reads through the unedited image while nothing has been changed', () => {
    const { session } = loadSession()
    // Identity, not equality: an untouched song must not cost a 16 MB copy.
    expect(session.imageForSong(MUSIC_SONG)).toBe(session.image)
  })

  it('reads through a candidate once a note has been edited', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)

    session.songEdits(MUSIC_SONG, headerOffset).editNote(note.source, { key: note.key + 4 })
    session.invalidateSongCandidate(MUSIC_SONG)

    const image = session.imageForSong(MUSIC_SONG)
    expect(image).not.toBe(session.image)

    const edited = sequenceSong(image, headerOffset).notes
    const original = sequenceSong(session.image, headerOffset).notes
    expect(edited).toHaveLength(original.length)
    expect(edited.some((candidate, index) => candidate.key !== original[index]!.key)).toBe(true)
  })

  it('leaves the document’s own image untouched', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)
    const before = session.image

    session.songEdits(MUSIC_SONG, headerOffset).editNote(note.source, { key: 30 })
    session.invalidateSongCandidate(MUSIC_SONG)
    session.imageForSong(MUSIC_SONG)

    expect(session.image).toBe(before)
    expect(sequenceSong(session.image, headerOffset).notes[0]!.key).toBe(
      sequenceSong(before, headerOffset).notes[0]!.key
    )
  })

  it('reuses the candidate until the edits change', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)
    const edits = session.songEdits(MUSIC_SONG, headerOffset)

    edits.editNote(note.source, { key: 70 })
    session.invalidateSongCandidate(MUSIC_SONG)
    const first = session.imageForSong(MUSIC_SONG)

    // Redrawing a timeline must not rebuild the whole ROM every time.
    expect(session.imageForSong(MUSIC_SONG)).toBe(first)

    edits.editNote(note.source, { key: 71 })
    session.invalidateSongCandidate(MUSIC_SONG)
    expect(session.imageForSong(MUSIC_SONG)).not.toBe(first)
  })

  it('goes back to the original image when the edits are discarded', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)

    session.songEdits(MUSIC_SONG, headerOffset).editNote(note.source, { key: 70 })
    session.invalidateSongCandidate(MUSIC_SONG)
    expect(session.imageForSong(MUSIC_SONG)).not.toBe(session.image)

    session.discardSongEdits(MUSIC_SONG)

    expect(session.imageForSong(MUSIC_SONG)).toBe(session.image)
    expect(session.peekSongEdits(MUSIC_SONG)).toBeUndefined()
  })

  it('keeps one song’s edits out of another song’s reads', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)
    session.songEdits(MUSIC_SONG, headerOffset).editNote(note.source, { key: 70 })
    session.invalidateSongCandidate(MUSIC_SONG)

    expect(session.imageForSong(MUSIC_SONG + 1)).toBe(session.image)
  })

  it('reports what the pending edits would cost to write', () => {
    const { session, headerOffset } = loadSession()
    const note = firstNote(session, headerOffset)
    const edits = session.songEdits(MUSIC_SONG, headerOffset)

    edits.editNote(note.source, { key: note.key + 1 })

    const plan = edits.plan()
    expect(plan.blocks).toHaveLength(1)
    // Swapping one key for another is a byte for a byte.
    expect(plan.relocations).toBe(0)
    expect(plan.bytesToReserve).toBe(0)
  })
})
