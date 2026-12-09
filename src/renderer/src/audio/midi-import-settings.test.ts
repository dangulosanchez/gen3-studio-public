import { describe, expect, it } from 'vitest'
import { programVoiceInBank } from './midi-import-settings'

describe('source MIDI program assignment', () => {
  it('honors a fixed-pitch or noise slot instead of substituting a melody voice', () => {
    expect(programVoiceInBank(127, [{ voice: 0 }, { voice: 33 }, { voice: 127 }])).toBe(127)
  })

  it('falls back when the file omitted a program or the selected bank lacks the slot', () => {
    expect(programVoiceInBank(null, [{ voice: 33 }])).toBeNull()
    expect(programVoiceInBank(87, [{ voice: 33 }])).toBeNull()
  })
})
