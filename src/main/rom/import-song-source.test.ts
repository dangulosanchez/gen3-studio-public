import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { sequenceSong, writeSongInto } from '@gen3/rom-audio'
import { RomDocumentSession } from './document-sessions'
import { requireScratchImportSource, scoreWriteOptions } from './import-song-source'

const TABLE_OFFSET = 0x100
const SCRATCH_SONG = 2

function writePointer(bytes: Uint8Array, at: number, offset: number): void {
  const pointer = (offset + GBA_ROM_BASE) >>> 0
  bytes[at] = pointer & 0xff
  bytes[at + 1] = (pointer >>> 8) & 0xff
  bytes[at + 2] = (pointer >>> 16) & 0xff
  bytes[at + 3] = (pointer >>> 24) & 0xff
}

describe('the authoritative imported score', () => {
  it('is resolved by scratch identity even after its instrument bank changes', () => {
    const base = new Uint8Array(0x4000)
    const session = new RomDocumentSession('fixture.gba', base)
    const scratch = new Uint8Array(0x6000)
    const layout = writeSongInto(
      scratch,
      0x4800,
      [
        {
          voice: 5,
          volume: 80,
          pan: -12,
          notes: [{ key: 60, beat: 0, beats: 1, velocity: 90 }]
        }
      ],
      {
        voicegroup: (GBA_ROM_BASE + 0x900) >>> 0,
        beatsPerMinute: 166,
        loopTicks: 96,
        loopStartTicks: 24,
        reverb: 0x80 | 40,
        priority: 7
      }
    )
    writePointer(scratch, TABLE_OFFSET + SCRATCH_SONG * 8, layout.headerOffset)
    session.setSongBase(SCRATCH_SONG, RomImage.from(scratch), {
      start: layout.headerOffset + layout.length,
      length: 0x800
    })

    const before = sequenceSong(session.imageForSong(SCRATCH_SONG), layout.headerOffset)
    const edits = session.songEdits(SCRATCH_SONG, layout.headerOffset)
    edits.transaction('Rewrite score', () => {
      edits.editNote(before.notes[0]!.source, { key: 67 })
      edits.setVoicegroup((GBA_ROM_BASE + 0xa00) >>> 0)
      edits.setReverb(72)
    })
    session.invalidateSongCandidate(SCRATCH_SONG)

    const source = requireScratchImportSource(session, TABLE_OFFSET, SCRATCH_SONG)
    expect(source.sequence.notes[0]?.key).toBe(67)
    expect(source.song.header!.voicegroup).toBe((GBA_ROM_BASE + 0xa00) >>> 0)
    expect(source.song.header!.reverb).toBe(0x80 | 72)
    expect(source.parts[0]).toMatchObject({ voice: 5, volume: 80, pan: -12 })
    expect(source.options).toEqual({
      voicegroup: (GBA_ROM_BASE + 0xa00) >>> 0,
      beatsPerMinute: 166,
      priority: 7,
      reverb: 0x80 | 72,
      loopTicks: 96,
      loopStartTicks: 24
    })
  })

  it('keeps one-shot scores one-shot instead of resurrecting a hidden loop value', () => {
    const header = {
      trackCount: 1,
      blockCount: 0,
      priority: 3,
      reverb: 12,
      voicegroup: (GBA_ROM_BASE + 0x900) >>> 0,
      tracks: [(GBA_ROM_BASE + 0x500) >>> 0]
    }
    const options = scoreWriteOptions(header, {
      header,
      notes: [],
      tempoChanges: [{ tick: 0, beatsPerMinute: 140 }],
      controlChanges: [],
      lengthTicks: 48,
      trackCount: 1,
      loops: false,
      loopStartTick: null,
      trackLoops: [],
      canonicalTicks: null,
      horizonTicks: 48
    })

    expect(options).toEqual({
      voicegroup: (GBA_ROM_BASE + 0x900) >>> 0,
      beatsPerMinute: 140,
      priority: 3,
      reverb: 12
    })
  })

  it('refuses instead of rebuilding from stale MIDI state when the score is gone', () => {
    const session = new RomDocumentSession('fixture.gba', new Uint8Array(0x4000))
    expect(() => requireScratchImportSource(session, TABLE_OFFSET, SCRATCH_SONG)).toThrow(
      'editable score is no longer available'
    )
  })
})
