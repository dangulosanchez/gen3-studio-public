import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { buildSongBundle } from './bundle'
import { sequenceSong } from './sequencer'
import { Mp2kSynth } from './synth'
import { MP2K_COMMAND } from './track'

const GBA = 0x0800_0000

/**
 * A one-track song whose voice 0 is a drum kit, and the kit's key-60 entry a
 * square drum with the given `pan_sweep` byte.
 */
function drumSong(panSweep: number, kitType = 0x01): RomImage {
  const voicegroup = 32
  const kit = 48
  const bytes = new Uint8Array(kit + 61 * 12)
  const u32 = (at: number, value: number): void => {
    bytes[at] = value & 0xff
    bytes[at + 1] = (value >> 8) & 0xff
    bytes[at + 2] = (value >> 16) & 0xff
    bytes[at + 3] = (value >>> 24) & 0xff
  }
  bytes.set([1, 0, 0, 0])
  u32(4, GBA + voicegroup)
  u32(8, GBA + 12)
  bytes.set(
    [
      MP2K_COMMAND.voice,
      0,
      MP2K_COMMAND.tie,
      60,
      100,
      0x98,
      MP2K_COMMAND.endOfTie,
      60,
      MP2K_COMMAND.fine
    ],
    12
  )
  bytes[voicegroup] = 0x80
  u32(voicegroup + 4, GBA + kit)
  const entry = kit + 60 * 12
  bytes.set([kitType, 60, 0, panSweep], entry)
  u32(entry + 4, 2)
  bytes.set([0, 0, 15, 0], entry + 8)
  return RomImage.from(bytes)
}

describe('a drum kit entry', () => {
  it('carries its own pan, (pan_sweep - 0xC0) * 2, when bit 7 is set', () => {
    const left = buildSongBundle(drumSong(0x80), sequenceSong(drumSong(0x80), 0))
    expect(left.voices[0].rhythmPan).toBe(-128)
    const centre = buildSongBundle(drumSong(0xc0), sequenceSong(drumSong(0xc0), 0))
    expect(centre.voices[0].rhythmPan).toBeUndefined()
    // Without bit 7 the byte is a square's sweep, not a pan.
    const sweep = buildSongBundle(drumSong(0x23), sequenceSong(drumSong(0x23), 0))
    expect(sweep.voices[0].rhythmPan).toBeUndefined()
  })

  it('is heard where the kit puts it', () => {
    const rom = drumSong(0x80)
    const synth = new Mp2kSynth(buildSongBundle(rom, sequenceSong(rom, 0)))
    const output = new Float32Array(2048 * 2)
    synth.pull(output, 2048)
    const side = (offset: number): number =>
      Math.max(...output.filter((_, index) => index % 2 === offset).map(Math.abs))
    expect(side(0)).toBeGreaterThan(0)
    expect(side(1)).toBe(0)
  })
})
