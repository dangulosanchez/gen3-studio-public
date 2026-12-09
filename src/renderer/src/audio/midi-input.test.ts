import { describe, expect, it } from 'vitest'
import { MidiPerformanceInput } from './midi-input'

function keyboard(): { input: MidiPerformanceInput; log: string[] } {
  const log: string[] = []
  const input = new MidiPerformanceInput({
    press: (source, key, velocity) => log.push(`on ${source} ${key} ${velocity}`),
    release: (source) => log.push(`off ${source}`)
  })
  return { input, log }
}

describe('a MIDI keyboard', () => {
  it('plays a key with the velocity it was struck at', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0x90, 60, 97])
    input.receive('kb', [0x80, 60, 0])
    expect(log).toEqual(['on midi:kb:0:60 60 97', 'off midi:kb:0:60'])
  })

  it('treats a note-on at velocity zero as a release', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0x92, 64, 80])
    input.receive('kb', [0x92, 64, 0])
    expect(log).toEqual(['on midi:kb:2:64 64 80', 'off midi:kb:2:64'])
  })

  it('ignores a release for a key it never saw pressed', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0x80, 60, 0])
    expect(log).toEqual([])
  })

  it('holds released keys while the pedal is down, and ends them when it lifts', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0xb0, 64, 127])
    input.receive('kb', [0x90, 60, 90])
    input.receive('kb', [0x80, 60, 0])
    input.receive('kb', [0x90, 64, 90])
    expect(log).toEqual(['on midi:kb:0:60 60 90', 'on midi:kb:0:64 64 90'])
    input.receive('kb', [0xb0, 64, 0])
    // The key still down under a finger keeps sounding.
    expect(log.slice(2)).toEqual(['off midi:kb:0:60'])
  })

  it('restrikes a sustained key as a new note', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0xb0, 64, 127])
    input.receive('kb', [0x90, 60, 90])
    input.receive('kb', [0x80, 60, 0])
    input.receive('kb', [0x90, 60, 40])
    expect(log).toEqual(['on midi:kb:0:60 60 90', 'off midi:kb:0:60', 'on midi:kb:0:60 60 40'])
  })

  it('keeps each input and channel’s pedal to itself', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0xb0, 64, 127])
    input.receive('pads', [0x99, 36, 100])
    input.receive('pads', [0x89, 36, 0])
    expect(log).toEqual(['on midi:pads:9:36 36 100', 'off midi:pads:9:36'])
  })

  it('obeys all-notes-off, and lets go of an unplugged input', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0x90, 60, 90])
    input.receive('kb', [0x90, 62, 90])
    input.receive('kb', [0xb0, 123, 0])
    expect(log.slice(2).sort()).toEqual(['off midi:kb:0:60', 'off midi:kb:0:62'])

    input.receive('kb', [0xb0, 64, 127])
    input.receive('kb', [0x90, 67, 90])
    input.receive('pads', [0x99, 36, 100])
    input.releasePort('kb')
    expect(log.slice(6)).toEqual(['off midi:kb:0:67'])
    input.releaseAll()
    expect(log.slice(7)).toEqual(['off midi:pads:9:36'])
  })

  it('keeps inputs apart whatever their ids look like', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0xb0, 64, 127])
    input.receive('kb:0', [0x90, 60, 90])
    input.receive('kb:0', [0x80, 60, 0])
    expect(log).toEqual(['on midi:kb%3A0:0:60 60 90', 'off midi:kb%3A0:0:60'])
    input.releasePort('kb')
    expect(log).toHaveLength(2)
  })

  it('passes each message’s own time through, the pedal’s included', () => {
    const times: string[] = []
    const input = new MidiPerformanceInput({
      press: (_source, _key, _velocity, at) => times.push(`on ${at}`),
      release: (_source, at) => times.push(`off ${at}`)
    })
    input.receive('kb', [0xb0, 64, 127], 10)
    input.receive('kb', [0x90, 60, 90], 20)
    input.receive('kb', [0x80, 60, 0], 30)
    input.receive('kb', [0xb0, 64, 0], 40)
    expect(times).toEqual(['on 20', 'off 40'])
  })

  it('ignores clock, pitch bend and other traffic', () => {
    const { input, log } = keyboard()
    input.receive('kb', [0xf8])
    input.receive('kb', [0xe0, 0, 64])
    input.receive('kb', [0xb0, 1, 90])
    expect(log).toEqual([])
  })
})
