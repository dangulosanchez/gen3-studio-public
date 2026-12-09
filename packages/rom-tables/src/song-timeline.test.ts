import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { writeSongInto } from '@gen3/rom-audio'
import { readSongTimeline } from './song-timeline'

const TABLE_OFFSET = 0x100
const SONG_ID = 1

function writePointer(bytes: Uint8Array, at: number, offset: number): void {
  const pointer = (offset + GBA_ROM_BASE) >>> 0
  bytes[at] = pointer & 0xff
  bytes[at + 1] = (pointer >>> 8) & 0xff
  bytes[at + 2] = (pointer >>> 16) & 0xff
  bytes[at + 3] = (pointer >>> 24) & 0xff
}

describe('song timeline', () => {
  it('keeps a completely empty score editable and reports its score loop semantics', () => {
    const bytes = new Uint8Array(0x4000)
    const layout = writeSongInto(bytes, 0x800, [{ voice: 24, notes: [], volume: 91, pan: -8 }], {
      voicegroup: (GBA_ROM_BASE + 0x300) >>> 0,
      beatsPerMinute: 128,
      loopTicks: 96,
      loopStartTicks: 24
    })
    writePointer(bytes, TABLE_OFFSET + SONG_ID * 8, layout.headerOffset)

    const timeline = readSongTimeline(
      RomImage.from(bytes),
      { tableOffset: TABLE_OFFSET, slotCount: 2, symbols: [] },
      SONG_ID
    )

    expect(timeline).not.toBeNull()
    expect(timeline).toMatchObject({
      loops: true,
      loopTicks: 96,
      loopLandingTick: 24,
      notes: [],
      lowKey: 48,
      highKey: 72
    })
    expect(timeline?.tracks[0]).toMatchObject({
      voice: 24,
      volume: 91,
      pan: -8,
      noteCount: 0,
      kind: 'empty'
    })
  })
})
