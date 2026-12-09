import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { renderSong } from './mixer'
import { readSong } from './song'
import { sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/** One-off: dump song 548's actual note sequence per track, to check against an outside reference. */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0

describe.skipIf(!romPath)('song 548 dump', () => {
  it('prints note sequences', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    expect(summary.headerOffset).not.toBeNull()
    const song = sequenceSong(rom, summary.headerOffset!)

    console.log(`canonicalTicks=${song.canonicalTicks} lengthTicks=${song.lengthTicks} horizonTicks=${song.horizonTicks}`)
  })

  it.skipIf(!process.env['GEN3_SONG548_TRANSCRIPT'])('writes one loop pass as a clean transcript', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    const song = sequenceSong(rom, summary.headerOffset!)
    const loopTicks = song.canonicalTicks ?? song.lengthTicks

    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
    const pitchName = (key: number): string => `${names[key % 12]}${Math.floor(key / 12) - 1}`

    const byTrack = new Map<number, Array<(typeof song.notes)[number]>>()
    for (const note of song.notes) {
      if (note.startTick >= loopTicks) continue
      const list = byTrack.get(note.track) ?? []
      list.push(note)
      byTrack.set(note.track, list)
    }

    let out = `# Song 548 (Azalea Town) — one loop pass, ${loopTicks} ticks = ${(loopTicks / 24).toFixed(1)} beats\n\n`
    for (const [track, notes] of [...byTrack].sort((a, b) => a[0] - b[0])) {
      notes.sort((a, b) => a.startTick - b.startTick)
      out += `## Track ${track} (${notes.length} notes)\n\n`
      out += notes
        .map((n) => `${(n.startTick / 24).toFixed(2)}b ${pitchName(n.key)} d${n.gateTicks} v${n.velocity}`)
        .join('  \n')
      out += '\n\n'
    }
    writeFileSync(process.env['GEN3_SONG548_TRANSCRIPT']!, out)
    console.log(`wrote ${process.env['GEN3_SONG548_TRANSCRIPT']}`)
  })

  it.skipIf(!process.env['GEN3_SONG548_OUT'])('renders it', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, 548)
    const song = sequenceSong(rom, summary.headerOffset!)
    const rendered = renderSong(rom, song, {
      maximumSeconds: 60,
      interpolation: 'linear',
      loop: true
    })
    const target = process.env['GEN3_SONG548_OUT']!
    writeFileSync(
      target,
      encodeWavFromInt16(rendered.samples, {
        sampleRate: rendered.sampleRate,
        channels: rendered.channels
      })
    )
    console.log(`wrote ${target}`)
  })
})
