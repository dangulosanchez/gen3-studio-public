import { describe, expect, it } from 'vitest'
import type { ActiveVoice } from '@gen3/rom-audio'
import type { SongTimelineResult, VoicePaletteResult } from '@gen3/contracts'
import { sameActiveVoices, soundingLabeler, soundingTargets } from './sounding-notes'

const voice = (overrides: Partial<ActiveVoice> = {}): ActiveVoice => ({
  eventId: 'e1',
  key: 60,
  tick: 24,
  track: 0,
  releasing: false,
  ...overrides
})
const escape = (value: string): string => value.replace(/"/g, '\\"')

describe('sounding voice telemetry', () => {
  it('treats a fresh report of the same voices as no change', () => {
    expect(sameActiveVoices([voice(), voice({ key: 64 })], [voice(), voice({ key: 64 })])).toBe(
      true
    )
    expect(sameActiveVoices([], [])).toBe(true)
  })

  it('notices any difference a highlight would show', () => {
    expect(sameActiveVoices([voice()], [voice({ releasing: true })])).toBe(false)
    expect(sameActiveVoices([voice()], [voice({ tick: 48 })])).toBe(false)
    expect(sameActiveVoices([voice()], [voice({ track: 1 })])).toBe(false)
    expect(sameActiveVoices([voice()], [voice(), voice()])).toBe(false)
  })
})

describe('sounding highlight targets', () => {
  it('asks for nothing when nothing sounds', () => {
    expect(soundingTargets([], 0, (v) => v.key, escape).selector).toBe('')
  })

  it('asks only for the commands sounding and the input part’s keys', () => {
    const targets = soundingTargets(
      [
        voice({ eventId: 'a', track: 0, key: 60 }),
        voice({ eventId: 'b', track: 1, key: 40 }),
        voice({ eventId: undefined, track: 0, key: 67, tick: undefined })
      ],
      0,
      (v) => v.key,
      escape
    )
    expect(targets.selector.split(', ')).toEqual([
      '.song-timeline [data-note-event="a"]',
      '.song-timeline [data-note-event="b"]',
      '.song-timeline [data-piano-key="60"]',
      '.song-timeline [data-helper-pitch="60"]',
      '.song-timeline [data-piano-key="67"]',
      '.song-timeline [data-helper-pitch="67"]'
    ])
  })

  it('lights one occurrence of a repeated command, not every repetition', () => {
    const targets = soundingTargets([voice({ tick: 96 })], 0, (v) => v.key, escape)
    expect(targets.classFor({ noteEvent: 'e1', noteTick: '96', pitch: null })).toBe('is-sounding')
    expect(targets.classFor({ noteEvent: 'e1', noteTick: '24', pitch: null })).toBeNull()
  })

  it('shows a release tail only when every voice on it is releasing', () => {
    const tail = soundingTargets([voice({ releasing: true })], 0, (v) => v.key, escape)
    expect(tail.classFor({ noteEvent: null, noteTick: null, pitch: '60' })).toBe('is-releasing')
    const both = soundingTargets(
      [voice({ releasing: true }), voice({ eventId: 'e2' })],
      0,
      (v) => v.key,
      escape
    )
    expect(both.classFor({ noteEvent: null, noteTick: null, pitch: '60' })).toBe('is-sounding')
  })

  it('leaves the keys alone for parts other than the input part', () => {
    const targets = soundingTargets([voice({ track: 3 })], 0, (v) => v.key, escape)
    expect(targets.classFor({ noteEvent: null, noteTick: null, pitch: '60' })).toBeNull()
    expect(targets.selector).not.toContain('data-piano-key')
  })
})

describe('what a part row says it is sounding', () => {
  const timeline = {
    status: 'ready',
    tracks: [
      { track: 0, voice: 3 },
      { track: 1, voice: 9 }
    ],
    notes: [{ eventId: 'rom:1', key: 64, voice: 3 }]
  } as unknown as SongTimelineResult
  const palette = {
    voices: [
      { voice: 3, label: 'Piano' },
      { voice: 9, label: 'Kit', drums: [{ key: 38, label: 'Snare' }] }
    ]
  } as unknown as VoicePaletteResult
  const label = soundingLabeler(timeline, palette)

  it('names a score note by its pitch, and a fading one as a tail', () => {
    expect(label({ track: 0, eventId: 'rom:1' } as ActiveVoice)).toBe('E4')
    expect(label({ track: 0, eventId: 'rom:1', releasing: true } as ActiveVoice)).toBe('E4 (tail)')
  })

  it('names a kit hit by its drum, and a played key by its pitch', () => {
    expect(label({ track: 1, key: 38 } as ActiveVoice)).toBe('Snare')
    expect(label({ track: 0, key: 61 } as ActiveVoice)).toBe('C♯4')
  })
})
