import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { type SongBundle } from './bundle'
import { Mp2kSynth } from './synth'
import { encodeWavFromInt16 } from './wav'

const inputPath = process.env['GEN3_DAW_RENDER_INPUT']
it.skipIf(!inputPath)(
  'renders the actual native DAW bundle through two musical loops',
  () => {
    const input = JSON.parse(readFileSync(inputPath!, 'utf8')) as {
      bundle: SongBundle
      sampleRate: number
      maxDirectSoundVoices: number
    }
    const bundle: SongBundle = {
      ...input.bundle,
      samples: input.bundle.samples.map((s) => ({ ...s, data: Int8Array.from(s.data) })),
      waveTables: input.bundle.waveTables.map((w) => Uint8Array.from(w))
    }
    expect(bundle.notes).toHaveLength(162)
    expect(bundle.notes.every((n) => n.voiceRef >= 0 && n.voiceRef < bundle.voices.length)).toBe(
      true
    )
    expect(bundle.samples.every((s) => s.data.length > 0)).toBe(true)
    const sampleRate = input.sampleRate
    const seconds = 66
    const synth = new Mp2kSynth(bundle, {
      sampleRate,
      loop: true,
      maxDirectSoundVoices: input.maxDirectSoundVoices
    })
    const frames = Math.ceil(sampleRate * seconds),
      pcm = new Int16Array(frames * 2)
    const chunk = new Float32Array(256)
    let peak = 0,
      sumSquares = 0,
      clipped = 0,
      silence = 0,
      longestSilence = 0,
      loops = 0,
      previousTick = 0
    const sections = Array.from({ length: 4 }, (_, index) => ({
      name: ['Intro', 'Verse', 'Chorus', 'Ending'][index],
      peak: 0,
      sumSquares: 0,
      samples: 0,
      stolenVoices: 0
    }))
    for (let at = 0; at < frames; at += 128) {
      const wanted = Math.min(128, frames - at)
      const tick = synth.positionTicks
      if (tick < previousTick) loops++
      previousTick = tick
      const section = sections[Math.min(3, Math.floor(tick / 384))]
      const beforeStolen = synth.stolenVoices
      expect(synth.pull(chunk, wanted)).toBe(wanted)
      section.stolenVoices += synth.stolenVoices - beforeStolen
      for (let i = 0; i < wanted * 2; i++) {
        const value = chunk[i]
        if (!Number.isFinite(value)) throw new Error('Non-finite audio sample')
        peak = Math.max(peak, Math.abs(value))
        sumSquares += value * value
        section.peak = Math.max(section.peak, Math.abs(value))
        section.sumSquares += value * value
        section.samples++
        if (Math.abs(value) >= 1) clipped++
        pcm[at * 2 + i] = Math.max(-32768, Math.min(32767, Math.round(value * 32767)))
      }
      for (let i = 0; i < wanted; i++) {
        if (Math.abs(chunk[i * 2]) + Math.abs(chunk[i * 2 + 1]) < 1e-7) silence++
        else {
          longestSilence = Math.max(longestSilence, silence)
          silence = 0
        }
      }
    }
    longestSilence = Math.max(longestSilence, silence)
    const result = {
      seconds,
      sampleRate,
      noteCount: bundle.notes.length,
      maxDirectSoundVoices: input.maxDirectSoundVoices,
      loops,
      peak,
      rms: Math.sqrt(sumSquares / pcm.length),
      clippedSamples: clipped,
      stolenVoices: synth.stolenVoices,
      voiceReplacements: synth.voiceReplacements,
      longestSilenceSeconds: longestSilence / sampleRate,
      sections: sections.map(({ sumSquares, samples, ...s }) => ({
        ...s,
        rms: Math.sqrt(sumSquares / samples)
      }))
    }
    const output = process.env['GEN3_DAW_AUDIO_OUT'] ?? '/tmp/daw-composition-audio'
    writeFileSync(`${output}.json`, JSON.stringify(result, null, 2))
    writeFileSync(`${output}.wav`, encodeWavFromInt16(pcm, { sampleRate, channels: 2 }))
    expect(synth.voiceReplacements).toHaveLength(Math.min(256, synth.stolenVoices))
    for (const event of synth.voiceReplacements) {
      expect(bundle.notes.some((n) => n.eventId === event.eventId && n.track === event.track)).toBe(
        true
      )
      expect(
        bundle.notes.some(
          (n) => n.eventId === event.incomingEventId && n.track === event.incomingTrack
        )
      ).toBe(true)
      expect(event.tick).toBeGreaterThanOrEqual(0)
      expect(event.tick).toBeLessThan(bundle.loopTicks)
      expect(event.audition).toBe(false)
    }
    expect(loops).toBeGreaterThanOrEqual(2)
    expect(peak).toBeGreaterThan(0.01)
    expect(clipped).toBe(0)
    expect(result.sections.every((s) => s.rms > 0)).toBe(true)
    console.log(JSON.stringify(result))
  },
  30_000
)
