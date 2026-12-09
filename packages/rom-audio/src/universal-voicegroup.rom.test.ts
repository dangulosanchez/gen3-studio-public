import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { renderSong } from './mixer'
import { MP2K_TICKS_PER_BEAT, type SequencedSong } from './sequencer'
import { readSong, SONG_ENTRY_SIZE } from './song'
import { emptyPart, songLayoutLength, writeSongInto } from './song-write'
import { resolveVoice } from './voicegroup'
import { TONE_DATA_SIZE } from './tone-data'
import { encodeWavFromInt16 } from './wav'

const SONG_TABLE_OFFSET = 0x006b_49f0
const GBA_ROM_BASE = 0x0800_0000

/**
 * Builds a 128-slot voicegroup where slot N is General MIDI program N,
 * assembled entirely from tone-data entries already present elsewhere in this
 * specific ROM — no new sample bytes, just 1536 bytes of table copied into
 * free space. Verifies every written slot resolves before writing the file.
 *
 * GEN3_UVG_ROM: the ROM to build against (this project's own ROM, not the
 * pristine reference — the source tone entries must exist in the same file
 * they'll be read from). GEN3_UVG_MAPPING: path to the GM-slot mapping JSON.
 * GEN3_UVG_AT: free-space offset to write the table at.
 * GEN3_UVG_OUT: output ROM path.
 */
const romPath = process.env['GEN3_UVG_ROM']
const mappingPath = process.env['GEN3_UVG_MAPPING']

interface MappingSlot {
  readonly gm: number
  readonly name: string
  readonly sourceVoicegroup: number
  readonly sourceSlot: number
  readonly kind: string
}

describe.skipIf(!romPath || !mappingPath)('universal voicegroup', () => {
  it('assembles, verifies, and writes the GM-mapped voicegroup', () => {
    const original = readFileSync(romPath!)
    const bytes = new Uint8Array(original.length)
    bytes.set(original)
    const rom = RomImage.from(bytes)
    const space = new GbaAddressSpace(rom.size)

    const mapping = JSON.parse(readFileSync(mappingPath!, 'utf8')) as {
      gmNames: readonly string[]
      slots: readonly MappingSlot[]
    }

    const at = Number(process.env['GEN3_UVG_AT'])
    expect(at).toBeGreaterThan(0)

    // The tail of a 0xFF run is a real assumption worth checking, not trusting.
    for (let i = 0; i < 1536; i++) {
      expect(rom.readU8(at + i)).toBe(0xff)
    }

    const bySlot = new Map(mapping.slots.map((s) => [s.gm, s]))
    let copied = 0
    let filler = 0
    const FILLER = new Uint8Array([1, 60, 0, 0, 2, 0, 0, 0, 0, 0, 15, 0]) // silent square1, matches vanilla's own unused-slot pattern

    for (let gm = 0; gm < 128; gm++) {
      const dest = at + gm * TONE_DATA_SIZE
      const slot = bySlot.get(gm)
      if (!slot) {
        bytes.set(FILLER, dest)
        filler += 1
        continue
      }
      const vgOffset = space.tryToOffset(slot.sourceVoicegroup)
      expect(vgOffset, `${slot.name}: voicegroup 0x${slot.sourceVoicegroup.toString(16)}`).not.toBeNull()
      const src = vgOffset! + slot.sourceSlot * TONE_DATA_SIZE
      bytes.set(rom.readBytes(src, TONE_DATA_SIZE), dest)
      copied += 1
    }
    console.log(`copied ${copied} real instruments, ${filler} silent filler slots`)

    // A fresh RomImage over the mutated bytes — resolveVoice must see the
    // writes just made, not the pre-write snapshot `rom` was built from.
    const patched = RomImage.from(bytes)

    // Verify every copied slot actually resolves, through the same resolver
    // every other render in this project goes through — not a re-implementation.
    let failures: string[] = []
    for (const slot of mapping.slots) {
      const resolved = resolveVoice(patched, at, slot.gm, 60)
      if (!resolved) failures.push(`GM ${slot.gm} (${slot.name})`)
    }
    if (failures.length > 0) {
      console.log(`unresolved: ${failures.join(', ')}`)
    }
    expect(failures).toEqual([])

    // A donor song, so the new bank shows up as a real "Instruments from"
    // choice — the app only lists songs by voicegroup, not raw addresses.
    // Placed in one of the table's reserved dummy_song_header slots (270-349,
    // zero tracks, never played) so nothing that already plays is touched.
    const donorSlot = Number(process.env['GEN3_UVG_DONOR_SLOT'] ?? 0)
    let donorEntry = -1
    if (donorSlot > 0) {
      donorEntry = SONG_TABLE_OFFSET + donorSlot * SONG_ENTRY_SIZE
      const donorBefore = readSong(rom, SONG_TABLE_OFFSET, donorSlot)
      expect(donorBefore.header?.trackCount ?? 0, 'donor slot must be a true reserved dummy').toBe(0)

      // Right after the 1536-byte voicegroup table — still inside the same
      // clean 0xFF run verified at the top of this test.
      const songStart = at + 1536
      const options = { voicegroup: (at + GBA_ROM_BASE) >>> 0, beatsPerMinute: 120 }
      const parts = [emptyPart(0)]
      const length = songLayoutLength(parts, options)
      const layout = writeSongInto(bytes, songStart, parts, options)
      expect(layout.shortenedNotes).toBe(0)

      const pointer = (layout.headerOffset + GBA_ROM_BASE) >>> 0
      bytes[donorEntry] = pointer & 0xff
      bytes[donorEntry + 1] = (pointer >>> 8) & 0xff
      bytes[donorEntry + 2] = (pointer >>> 16) & 0xff
      bytes[donorEntry + 3] = (pointer >>> 24) & 0xff

      const withDonor = RomImage.from(bytes)
      const writtenDonor = readSong(withDonor, SONG_TABLE_OFFSET, donorSlot)
      expect(writtenDonor.header).not.toBeNull()
      expect(writtenDonor.header!.voicegroup).toBe((at + GBA_ROM_BASE) >>> 0)
      expect(writtenDonor.header!.trackCount).toBe(1)
      console.log(
        `donor song ${donorSlot}: ${length} bytes at 0x${songStart.toString(16)}, ` +
          `voicegroup 0x${(at + GBA_ROM_BASE).toString(16)}`
      )
    }

    // Everything outside the voicegroup table and, if written, the donor's
    // single 8-byte table entry must be byte-identical to the source file.
    for (let i = 0; i < at; i++) {
      if (donorEntry >= 0 && i >= donorEntry && i < donorEntry + SONG_ENTRY_SIZE) continue
      if (original[i] !== bytes[i]) {
        throw new Error(`byte 0x${i.toString(16)} changed outside the intended write regions`)
      }
    }

    const outPath = process.env['GEN3_UVG_OUT']
    if (outPath) {
      writeFileSync(outPath, bytes)
      console.log(`wrote ${outPath}, universal voicegroup at 0x${at.toString(16)}`)
    }

    // A roll call: one note per chosen GM program, in order, so the mapping
    // can be judged by ear rather than trusted from a passing assertion.
    const rollCallPath = process.env['GEN3_UVG_ROLLCALL']
    if (rollCallPath) {
      const programs = (process.env['GEN3_UVG_ROLLCALL_PROGRAMS'] ?? '')
        .split(',')
        .map(Number)
        .filter((n) => bySlot.has(n))
      const beatsPerNote = 1
      const notes = programs.map((gm, index) => ({
        track: 0,
        startTick: Math.round(index * beatsPerNote * MP2K_TICKS_PER_BEAT),
        gateTicks: Math.round(beatsPerNote * MP2K_TICKS_PER_BEAT * 0.85),
        key: 60,
        velocity: 100,
        voice: gm,
        trackVolume: 127,
        pan: 0,
        tied: false,
        source: { blockOffset: 0, eventIndex: index }
      }))
      const song: SequencedSong = {
        header: {
          trackCount: 1,
          blockCount: 0,
          priority: 0,
          reverb: 0x80 | 40,
          voicegroup: (0x08000000 + at) >>> 0,
          tracks: [0x08000000]
        },
        notes,
        tempoChanges: [{ tick: 0, beatsPerMinute: 100 }],
        controlChanges: [],
        lengthTicks: Math.round(programs.length * beatsPerNote * MP2K_TICKS_PER_BEAT),
        trackCount: 1,
        loops: false,
        loopStartTick: null,
        trackLoops: [],
        canonicalTicks: null,
        horizonTicks: Math.round(programs.length * beatsPerNote * MP2K_TICKS_PER_BEAT) + MP2K_TICKS_PER_BEAT
      }
      const rendered = renderSong(patched, song, {
        maximumSeconds: programs.length * beatsPerNote * 0.6 + 2,
        interpolation: 'linear'
      })
      writeFileSync(
        rollCallPath,
        encodeWavFromInt16(rendered.samples, {
          sampleRate: rendered.sampleRate,
          channels: rendered.channels
        })
      )
      console.log(
        `roll call: ${programs.map((p) => `${p}:${bySlot.get(p)!.name}`).join(' | ')}`
      )
      console.log(`wrote ${rollCallPath}`)
    }
  })
})
