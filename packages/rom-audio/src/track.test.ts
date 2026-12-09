import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { MP2K_COMMAND, MP2K_LENGTH_TABLE, readTrack } from './track'

const track = (...bytes: number[]): RomImage => RomImage.from(Uint8Array.from(bytes))

describe('MP2K track events', () => {
  it('reads a wait, a note, and a terminator', () => {
    const parse = readTrack(track(0x81, 0xd0, 60, 100, MP2K_COMMAND.fine), 0)

    expect(parse.events).toEqual([
      { kind: 'wait', ticks: 1 },
      { kind: 'note', key: 60, velocity: 100, gateTime: MP2K_LENGTH_TABLE[1] },
      { kind: 'end' }
    ])
    expect(parse.terminated).toBe(true)
    expect(parse.unknownBytes).toEqual([])
  })

  it('keeps running status alive across a wait', () => {
    // The pattern real songs use constantly: note, wait, then a bare key and
    // velocity that repeat the note command rather than starting a new one.
    const parse = readTrack(track(0xd0, 60, 100, 0x82, 62, 20, MP2K_COMMAND.fine), 0)

    expect(parse.events).toEqual([
      { kind: 'note', key: 60, velocity: 100, gateTime: MP2K_LENGTH_TABLE[1] },
      { kind: 'wait', ticks: 2 },
      { kind: 'note', key: 62, velocity: 20, gateTime: MP2K_LENGTH_TABLE[1] },
      { kind: 'end' }
    ])
    expect(parse.unknownBytes).toEqual([])
  })

  it('lets a controller command own running status too', () => {
    // Volume envelopes are written as one VOL then bare values after waits.
    const parse = readTrack(track(0xbe, 0x40, 0x82, 0x38, 0x83, 0x33, MP2K_COMMAND.fine), 0)

    expect(parse.events).toEqual([
      { kind: 'volume', value: 0x40 },
      { kind: 'wait', ticks: 2 },
      { kind: 'volume', value: 0x38 },
      { kind: 'wait', ticks: 3 },
      { kind: 'volume', value: 0x33 },
      { kind: 'end' }
    ])
  })

  it('does not make commands below 0xBD repeatable', () => {
    // 0xBC sets no running status, so a bare byte after it is a real desync.
    const parse = readTrack(track(MP2K_COMMAND.keyShift, 2, 5, MP2K_COMMAND.fine), 0)

    expect(parse.events[0]).toEqual({ kind: 'keyShift', semitones: 2 })
    expect(parse.unknownBytes).toEqual([5])
  })

  it('adds the optional third note argument to the gate time', () => {
    const parse = readTrack(track(0xd0, 60, 100, 7, MP2K_COMMAND.fine), 0)

    expect(parse.events[0]).toEqual({
      kind: 'note',
      key: 60,
      velocity: 100,
      gateTime: MP2K_LENGTH_TABLE[1] + 7
    })
  })

  it('doubles the stored tempo and centres the stored pan', () => {
    const parse = readTrack(
      track(MP2K_COMMAND.tempo, 75, MP2K_COMMAND.pan, 0x60, MP2K_COMMAND.fine),
      0
    )

    expect(parse.events[0]).toEqual({ kind: 'tempo', beatsPerMinute: 150 })
    expect(parse.events[1]).toEqual({ kind: 'pan', value: 0x20 })
  })

  it('reads signed key shifts', () => {
    const parse = readTrack(track(MP2K_COMMAND.keyShift, 0x7e, MP2K_COMMAND.fine), 0)

    expect(parse.events[0]).toEqual({ kind: 'keyShift', semitones: -2 })
  })

  it('reads REPT as a count plus a pointer, not a single parameter', () => {
    // Five argument bytes. Consuming one would leave the pointer to be parsed
    // as commands, desynchronising everything after it.
    const parse = readTrack(
      track(MP2K_COMMAND.repeat, 3, 0x00, 0x10, 0x00, 0x08, 0x81, MP2K_COMMAND.fine),
      0
    )

    expect(parse.events[0]).toEqual({ kind: 'repeat', count: 3, target: 0x0800_1000 })
    expect(parse.events[1]).toEqual({ kind: 'wait', ticks: 1 })
    expect(parse.unknownBytes).toEqual([])
  })

  it('decodes XCMD by subcommand, sizing its arguments accordingly', () => {
    // Subcommand 8 is xiecv, the pseudo-echo volume, and takes one byte.
    const echo = readTrack(track(MP2K_COMMAND.extended, 8, 40, 0x81, MP2K_COMMAND.fine), 0)
    expect(echo.events[0]).toEqual({ kind: 'extended', subcommand: 8, values: [40] })
    expect(echo.events[1]).toEqual({ kind: 'wait', ticks: 1 })

    // Subcommand 1 is xwave, which carries a whole pointer instead.
    const wave = readTrack(
      track(MP2K_COMMAND.extended, 1, 0x11, 0x22, 0x33, 0x44, 0x81, MP2K_COMMAND.fine),
      0
    )
    expect(wave.events[0]).toEqual({
      kind: 'extended',
      subcommand: 1,
      values: [0x11, 0x22, 0x33, 0x44]
    })
    expect(wave.events[1]).toEqual({ kind: 'wait', ticks: 1 })
    expect(wave.unknownBytes).toEqual([])
  })

  it('stops at a goto and reports its target', () => {
    const parse = readTrack(track(0x81, MP2K_COMMAND.goto, 0x00, 0x10, 0x00, 0x08, 0x81), 0)

    expect(parse.events[1]).toEqual({ kind: 'goto', target: 0x0800_1000 })
    expect(parse.terminated).toBe(true)
    // Nothing past the goto is part of this track.
    expect(parse.events).toHaveLength(2)
  })

  it('reports a track that runs out without a terminator', () => {
    const parse = readTrack(track(0x81, 0x82), 0)

    expect(parse.terminated).toBe(false)
  })

  it('refuses to start outside the ROM', () => {
    expect(() => readTrack(track(0x81), 5)).toThrow(/outside the ROM/u)
  })
})
