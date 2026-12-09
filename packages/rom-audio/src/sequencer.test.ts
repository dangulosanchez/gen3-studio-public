import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_COMMAND } from './track'
import { sequenceSong } from './sequencer'

const GBA = 0x0800_0000

/**
 * Builds a one-track song in a synthetic ROM.
 *
 * The header sits first so its track pointer can be computed, then the track
 * bytes follow it directly.
 */
function songWithTrack(...trackBytes: number[]): RomImage {
  const headerSize = 12
  const trackAddress = GBA + headerSize
  const bytes = [
    1, // trackCount
    0, // blockCount
    0, // priority
    0, // reverb
    0x00,
    0x10,
    0x00,
    0x08, // voicegroup pointer, unused here
    trackAddress & 0xff,
    (trackAddress >> 8) & 0xff,
    (trackAddress >> 16) & 0xff,
    (trackAddress >>> 24) & 0xff,
    ...trackBytes
  ]
  return RomImage.from(Uint8Array.from(bytes))
}

describe('sequencing', () => {
  it('holds a tie until its end-of-tie names the same key', () => {
    // TIE key 60, wait 24 ticks, then EOT for key 60.
    const rom = songWithTrack(
      MP2K_COMMAND.tie,
      60,
      100,
      0x98, // wait: 0x80 + index 24, and the length table's 24th entry is 24 ticks
      MP2K_COMMAND.endOfTie,
      60,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.notes).toHaveLength(1)
    expect(song.notes[0].tied).toBe(true)
    expect(song.notes[0].gateTicks).toBe(24)
  })

  it('ends every open tie when end-of-tie names no key', () => {
    const rom = songWithTrack(
      MP2K_COMMAND.tie,
      60,
      100,
      MP2K_COMMAND.tie,
      64,
      100,
      0x98,
      MP2K_COMMAND.endOfTie,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.notes).toHaveLength(2)
    expect(song.notes.every((note) => note.gateTicks === 24)).toBe(true)
  })

  it('gives a tie the track never closes a bounded length', () => {
    const rom = songWithTrack(MP2K_COMMAND.tie, 60, 100, 0x98, MP2K_COMMAND.fine)

    const song = sequenceSong(rom, 0)

    expect(song.notes[0].gateTicks).toBe(24)
  })

  it('records volume and pan as timed changes, not just note state', () => {
    const rom = songWithTrack(
      MP2K_COMMAND.volume,
      0x40,
      0x98, // 24 ticks
      MP2K_COMMAND.volume,
      0x20,
      MP2K_COMMAND.pan,
      0x60,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.controlChanges).toEqual([
      {
        track: 0,
        tick: 0,
        kind: 'volume',
        value: 0x40,
        source: { blockOffset: 12, eventIndex: 0 }
      },
      {
        track: 0,
        tick: 24,
        kind: 'volume',
        value: 0x20,
        source: { blockOffset: 12, eventIndex: 2 }
      },
      {
        track: 0,
        tick: 24,
        kind: 'pan',
        value: 0x20,
        source: { blockOffset: 12, eventIndex: 3 }
      }
    ])
  })

  it('turns the modulation commands into timed controller changes', () => {
    const rom = songWithTrack(
      MP2K_COMMAND.bendRange,
      12,
      MP2K_COMMAND.bend,
      0x50,
      MP2K_COMMAND.modulation,
      20,
      MP2K_COMMAND.lfoSpeed,
      44,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.controlChanges).toEqual([
      {
        track: 0,
        tick: 0,
        kind: 'bendRange',
        value: 12,
        source: { blockOffset: 12, eventIndex: 0 }
      },
      { track: 0, tick: 0, kind: 'bend', value: 0x50, source: { blockOffset: 12, eventIndex: 1 } },
      {
        track: 0,
        tick: 0,
        kind: 'modulation',
        value: 20,
        source: { blockOffset: 12, eventIndex: 2 }
      },
      { track: 0, tick: 0, kind: 'lfoSpeed', value: 44, source: { blockOffset: 12, eventIndex: 3 } }
    ])
  })

  it('carries a track’s PRIO, which decides who keeps a channel', () => {
    const rom = songWithTrack(MP2K_COMMAND.priority, 20, MP2K_COMMAND.fine)
    expect(sequenceSong(rom, 0).controlChanges).toEqual([
      { track: 0, tick: 0, kind: 'priority', value: 20, source: { blockOffset: 12, eventIndex: 0 } }
    ])
  })

  it('stops a jump that returns to the same place at the same tick', () => {
    // A goto straight back to the track start advances no time, so following it
    // would spin forever. It must terminate rather than hang.
    const trackAddress = GBA + 12
    const rom = songWithTrack(
      MP2K_COMMAND.goto,
      trackAddress & 0xff,
      (trackAddress >> 8) & 0xff,
      (trackAddress >> 16) & 0xff,
      (trackAddress >>> 24) & 0xff
    )

    const song = sequenceSong(rom, 0)

    expect(song.loops).toBe(true)
    expect(song.lengthTicks).toBe(0)
  })

  it('surfaces the pseudo-echo pair and ignores the rest of XCMD', () => {
    const rom = songWithTrack(
      MP2K_COMMAND.extended,
      8, // xiecv
      40,
      MP2K_COMMAND.extended,
      9, // xiecl
      12,
      MP2K_COMMAND.extended,
      6, // xsust, already read from the voice
      99,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.controlChanges).toEqual([
      {
        track: 0,
        tick: 0,
        kind: 'echoVolume',
        value: 40,
        source: { blockOffset: 12, eventIndex: 0 }
      },
      {
        track: 0,
        tick: 0,
        kind: 'echoLength',
        value: 12,
        source: { blockOffset: 12, eventIndex: 1 }
      }
    ])
  })

  it('collects tempo changes with the tick they happen on', () => {
    const rom = songWithTrack(
      MP2K_COMMAND.tempo,
      75,
      0x98,
      MP2K_COMMAND.tempo,
      60,
      MP2K_COMMAND.fine
    )

    const song = sequenceSong(rom, 0)

    expect(song.tempoChanges).toEqual([
      { tick: 0, beatsPerMinute: 150 },
      { tick: 24, beatsPerMinute: 120 }
    ])
  })
})
