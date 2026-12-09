import { describe, expect, it } from 'vitest'
import {
  blankSongRequestSchema,
  scratchSongCommitRequestSchema,
  songEditRequestSchema
} from './index'

describe('native music-score contracts', () => {
  it('accepts a timed blank score with one instrument per track', () => {
    expect(
      blankSongRequestSchema.parse({
        sessionId: 'session',
        songId: 350,
        voices: [5, 35, 73],
        beatsPerMinute: 120,
        loopBeats: 64,
        reverb: 50
      }).voices
    ).toEqual([5, 35, 73])
  })

  it('refuses scores beyond the engine track ceiling or without a duration', () => {
    const base = {
      sessionId: 'session',
      songId: 350,
      beatsPerMinute: 120,
      reverb: 50
    }
    expect(
      blankSongRequestSchema.safeParse({ ...base, voices: Array(11).fill(5), loopBeats: 64 })
        .success
    ).toBe(false)
    expect(blankSongRequestSchema.safeParse({ ...base, voices: [5], loopBeats: 0 }).success).toBe(
      false
    )
  })

  it('accepts a whole-song expression transaction while bounding its size', () => {
    const edit = { operation: 'edit', source: { blockOffset: 0, eventIndex: 0 }, velocity: 80 }
    const request = {
      sessionId: 'session',
      songId: 350,
      operation: 'batch',
      label: 'Shape expression'
    }
    expect(
      songEditRequestSchema.safeParse({ ...request, edits: Array(3174).fill(edit) }).success
    ).toBe(true)
    expect(
      songEditRequestSchema.safeParse({ ...request, edits: Array(4097).fill(edit) }).success
    ).toBe(false)
  })

  it('keeps scratch identity separate from the destination slot', () => {
    expect(
      scratchSongCommitRequestSchema.parse({
        sessionId: 'session',
        scratchSongId: 350,
        destinationSongId: 548
      })
    ).toMatchObject({ scratchSongId: 350, destinationSongId: 548 })
  })
})
