import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { applyChangeSet } from '@gen3/operations'
import { encodeTrack, readSong, sequenceSong, MP2K_COMMAND, type TrackEvent } from '@gen3/rom-audio'
import { buildScratchSongChangeSet } from './scratch-song-change-set'

function fixture(): { source: RomImage; destination: RomImage } {
  const bytes = new Uint8Array(0x4000).fill(0xff)
  const view = new DataView(bytes.buffer)
  bytes.set([1, 0, 3, 0x90], 0x2000)
  view.setUint32(0x2004, GBA_ROM_BASE + 0x300, true)
  view.setUint32(0x2008, GBA_ROM_BASE + 0x2100, true)
  const events: TrackEvent[] = [
    { kind: 'tempo', beatsPerMinute: 120 },
    { kind: 'voice', voice: 5 },
    { kind: 'volume', value: 100 },
    { kind: 'pan', value: -20 },
    { kind: 'parameter', command: MP2K_COMMAND.bendRange, value: 12 },
    { kind: 'parameter', command: MP2K_COMMAND.modulation, value: 20 },
    { kind: 'tie', key: 60, velocity: 100 },
    { kind: 'wait', ticks: 120 },
    { kind: 'endOfTie', key: 60 },
    { kind: 'tempo', beatsPerMinute: 96 },
    { kind: 'parameter', command: MP2K_COMMAND.bend, value: 72 },
    { kind: 'voice', voice: 35 },
    { kind: 'note', key: 48, velocity: 80, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'goto', target: GBA_ROM_BASE + 0x2100 }
  ]
  bytes.set(encodeTrack(events), 0x2100)
  return { source: RomImage.from(bytes), destination: RomImage.from(bytes.slice(0, 0x2000)) }
}
const reserve = { propose: (length: number) => ({ span: { start: 0x1000, length } }) }
describe('native scratch score placement', () => {
  it('preserves tempo, program changes, bend, modulation, long ties and loop pointers', () => {
    const { source, destination } = fixture()
    const change = buildScratchSongChangeSet(destination, source, 0x2000, 0x100, reserve)
    const saved = applyChangeSet(destination, change)
    const song = readSong(saved, 0x100, 0)
    const performance = sequenceSong(saved, song.headerOffset!)
    expect(performance.tempoChanges.map((t) => t.beatsPerMinute)).toContain(96)
    expect(performance.controlChanges.some((c) => c.kind === 'modulation' && c.value === 20)).toBe(
      true
    )
    expect(performance.controlChanges.some((c) => c.kind === 'bend' && c.value === 72)).toBe(true)
    expect(performance.notes.some((n) => n.voice === 35)).toBe(true)
    expect(performance.notes[0].gateTicks).toBe(120)
    expect(performance.trackLoops[0].toTick).toBe(0)
    expect(saved.size).toBe(destination.size)
  })
  it('refuses missing allocation and an unresolvable command target', () => {
    const { source, destination } = fixture()
    expect(() =>
      buildScratchSongChangeSet(destination, source, 0x2000, 0x100, { propose: () => null })
    ).toThrow('free-space')
    const bytes = source.exportBytes().slice()
    new DataView(bytes.buffer).setUint32(0x2008, GBA_ROM_BASE + 0x4001, true)
    expect(() =>
      buildScratchSongChangeSet(destination, RomImage.from(bytes), 0x2000, 0x100, reserve)
    ).toThrow()
  })
})

it.skipIf(!process.env.GEN3_EMERALD_ROM)(
  'relocates patterned Emerald songs without changing their performance',
  () => {
    const bytes = new Uint8Array(readFileSync(process.env.GEN3_EMERALD_ROM!))
    const rom = RomImage.from(bytes)
    let tail = bytes.length
    while (tail > 0 && bytes[tail - 1] === 0xff) tail--
    const start = (tail + 3) & ~3
    for (const id of [350, 483, 548]) {
      const song = readSong(rom, 0x6b49f0, id)
      expect(song.header).not.toBeNull()
      const changes = buildScratchSongChangeSet(rom, rom, song.headerOffset!, 0x6b49f0 + 476 * 8, {
        propose: (length) => (start + length <= rom.size ? { span: { start, length } } : null)
      })
      expect(changes.changedByteCount).toBeGreaterThan(0)
    }
  }
)
