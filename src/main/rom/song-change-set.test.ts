import { describe, expect, it } from 'vitest'
import { encodeTrack, readTrack, SongEditSession, type TrackEvent } from '@gen3/rom-audio'
import { applyChangeSet } from '@gen3/operations'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { buildSongChangeSet } from './song-change-set'

const melody: TrackEvent[] = [
  { kind: 'voice', voice: 5 },
  { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
  { kind: 'wait', ticks: 24 },
  { kind: 'note', key: 64, velocity: 100, gateTime: 12 },
  { kind: 'wait', ticks: 24 },
  { kind: 'end' }
]

function oneTrackSong(): { rom: RomImage; headerOffset: number; trackOffset: number } {
  const bytes = new Uint8Array(0x1000).fill(0xff)
  const headerOffset = 0x100
  const trackOffset = 0x200
  bytes.set(encodeTrack(melody), trackOffset)

  bytes[headerOffset] = 1
  const pointer = trackOffset + GBA_ROM_BASE
  const pointerAt = headerOffset + 8
  bytes[pointerAt] = pointer & 0xff
  bytes[pointerAt + 1] = (pointer >>> 8) & 0xff
  bytes[pointerAt + 2] = (pointer >>> 16) & 0xff
  bytes[pointerAt + 3] = (pointer >>> 24) & 0xff
  return { rom: RomImage.from(bytes), headerOffset, trackOffset }
}

describe('staging song edits', () => {
  it('reconstructs the exact candidate through an ordinary ChangeSet', () => {
    const { rom, headerOffset, trackOffset } = oneTrackSong()
    const before = rom.exportBytes()
    const edits = new SongEditSession(rom, headerOffset)
    edits.editNote({ blockOffset: trackOffset, eventIndex: 1 }, { key: 67 })

    const expected = edits.candidate().image
    const changeSet = buildSongChangeSet(rom, edits, 'Write song')
    const applied = applyChangeSet(rom, changeSet)

    expect(applied.exportBytes()).toEqual(expected.exportBytes())
    expect(readTrack(applied, trackOffset).events[1]).toMatchObject({ kind: 'note', key: 67 })
    expect(rom.exportBytes()).toEqual(before)
    expect(changeSet.changedByteCount).toBeGreaterThan(0)
  })

  it('refuses a growing block until allocated space exists', () => {
    const { rom, headerOffset, trackOffset } = oneTrackSong()
    const edits = new SongEditSession(rom, headerOffset)
    edits.insertNote(trackOffset, 12, { key: 62, velocity: 90, gateTicks: 6 })

    expect(edits.plan().relocations).toBe(1)
    expect(() => buildSongChangeSet(rom, edits, 'Write song')).toThrow(/not ready to write/)
  })

  it('writes a growing block into reserved space and repoints its header', () => {
    const { rom, headerOffset, trackOffset } = oneTrackSong()
    const edits = new SongEditSession(rom, headerOffset)
    edits.insertNote(trackOffset, 12, { key: 62, velocity: 90, gateTicks: 6 })

    const changeSet = buildSongChangeSet(rom, edits, 'Write song', {
      propose: (size) => ({ span: { start: 0x800, length: size } })
    })
    const applied = applyChangeSet(rom, changeSet)

    expect(applied.readU32LE(headerOffset + 8)).toBe(0x800 + GBA_ROM_BASE)
    expect(readTrack(applied, 0x800).events.some((event) => event.kind === 'note')).toBe(true)
  })

  it('writes a header-only reverb edit without requiring a changed track block', () => {
    const { rom, headerOffset } = oneTrackSong()
    const edits = new SongEditSession(rom, headerOffset)
    edits.setReverb(64)

    expect(edits.plan().blocks).toEqual([])
    const changeSet = buildSongChangeSet(rom, edits, 'Change song reverb')
    const applied = applyChangeSet(rom, changeSet)

    expect(applied.readU8(headerOffset + 3)).toBe(0x80 | 64)
    expect(changeSet.changedByteCount).toBe(1)
  })

  it('writes a header-only instrument-bank edit without rebuilding the score', () => {
    const { rom, headerOffset } = oneTrackSong()
    const edits = new SongEditSession(rom, headerOffset)
    const voicegroup = (GBA_ROM_BASE + 0x700) >>> 0
    edits.setVoicegroup(voicegroup)

    expect(edits.plan().blocks).toEqual([])
    const changeSet = buildSongChangeSet(rom, edits, 'Change instrument bank')
    const applied = applyChangeSet(rom, changeSet)

    expect(applied.readU32LE(headerOffset + 4)).toBe(voicegroup)
    expect(changeSet.changedByteCount).toBe(4)
  })
})
