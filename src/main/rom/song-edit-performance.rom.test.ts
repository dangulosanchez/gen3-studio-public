import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readSong } from '@gen3/rom-audio'
import { readSongBundle, readSongTimeline } from '@gen3/rom-tables'
import { RomDocumentSession } from './document-sessions'

const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b49f0
const DENSE_SONG = 551
const details = { tableOffset: SONG_TABLE_OFFSET, slotCount: 610, symbols: [] }

/** Guards the candidate-address path that once made one dense edit take 36 seconds. */
describe.runIf(romPath)('dense song edit refresh', () => {
  it('shares command identities between the timeline and live bundle without quadratic work', () => {
    const session = new RomDocumentSession(romPath!, readFileSync(romPath!))
    const song = readSong(session.image, details.tableOffset, DENSE_SONG)
    const edits = session.songEdits(DENSE_SONG, song.headerOffset!)
    const identify = (source: Parameters<typeof edits.identify>[0]) => edits.identify(source)
    const before = readSongTimeline(
      session.imageForSong(DENSE_SONG),
      details,
      DENSE_SONG,
      identify
    )!

    edits.transaction('Delete one note', () => edits.deleteNote(before.notes[0]!.source))
    session.invalidateSongCandidate(DENSE_SONG)

    const started = performance.now()
    const bundle = readSongBundle(session.imageForSong(DENSE_SONG), details, DENSE_SONG, identify)!
    const timeline = readSongTimeline(
      session.imageForSong(DENSE_SONG),
      details,
      DENSE_SONG,
      identify
    )!
    const elapsed = performance.now() - started

    expect(bundle.notes).toHaveLength(timeline.notes.length)
    expect(bundle.notes.every((note) => typeof note.eventId === 'string')).toBe(true)
    // Intentionally generous for slower machines, while still catching the
    // former per-note re-encode path by a wide margin.
    expect(elapsed).toBeLessThan(5_000)
  }, 15_000)
})
