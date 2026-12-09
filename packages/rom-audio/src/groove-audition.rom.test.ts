import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { SongBundle } from './bundle'
import { Mp2kSynth } from './synth'
import { encodeWavFromInt16 } from './wav'
const path = process.env['GEN3_DAW_RENDER_INPUT']
it.skipIf(!path)('compares straight and swung transition drums using the actual ROM voices', () => {
  const input = JSON.parse(readFileSync(path!, 'utf8')) as {
    bundle: SongBundle
    sampleRate: number
    maxDirectSoundVoices: number
  }
  const bundle: SongBundle = {
    ...input.bundle,
    samples: input.bundle.samples.map((s) => ({ ...s, data: Int8Array.from(s.data) })),
    waveTables: input.bundle.waveTables.map((w) => Uint8Array.from(w))
  }
  const snare = bundle.notes.find((n) => n.track === 3 && n.tick === 753)
  expect(snare).toBeDefined()
  const roll = bundle.notes.filter(
    (n) => n.track === 3 && n.voiceRef === snare!.voiceRef && n.tick >= 744 && n.tick < 768
  )
  expect(roll).toHaveLength(4)
  expect(roll.every((n) => !!n.eventId)).toBe(true)
  const straight = roll.map((n) => ({
    eventId: n.eventId!,
    deltaTicks: 744 + Math.floor((n.tick - 744) / 6) * 6 - n.tick
  }))
  const frames = input.sampleRate * 4
  const render = (original: boolean): Float32Array => {
    const synth = new Mp2kSynth(bundle, {
      sampleRate: input.sampleRate,
      maxDirectSoundVoices: input.maxDirectSoundVoices
    })
    synth.setLoopRange({ start: 672, end: 768 })
    synth.setEventPatches(original ? straight : [])
    synth.seekToTick(672)
    const output = new Float32Array(frames * 2)
    expect(synth.pull(output, frames)).toBe(frames)
    return output
  }
  const original = render(true),
    candidate = render(false)
  let difference = 0,
    peak = 0,
    clipped = 0
  const pcm = new Int16Array(original.length + candidate.length)
  for (let i = 0; i < original.length; i++) difference += Math.abs(original[i] - candidate[i])
  for (const [part, buffer] of [original, candidate].entries()) {
    for (let i = 0; i < buffer.length; i++) {
      if (!Number.isFinite(buffer[i])) throw new Error('Non-finite audition sample')
      peak = Math.max(peak, Math.abs(buffer[i]))
      if (Math.abs(buffer[i]) >= 1) clipped++
      pcm[part * buffer.length + i] = Math.max(
        -32768,
        Math.min(32767, Math.round(buffer[i] * 32767))
      )
    }
  }
  expect(difference / original.length).toBeGreaterThan(0.001)
  const output = process.env['GEN3_DAW_AUDIO_OUT'] ?? '/tmp/daw-groove-audition'
  const report = {
    seconds: 8,
    order: ['Straight: 0–4 seconds', 'Swung: 4–8 seconds'],
    peak,
    clippedSamples: clipped,
    meanAbsoluteDifference: difference / original.length,
    drumOnsets: roll.map((n) => n.tick)
  }
  writeFileSync(`${output}-ab.json`, JSON.stringify(report, null, 2))
  writeFileSync(
    `${output}-ab.wav`,
    encodeWavFromInt16(pcm, { sampleRate: input.sampleRate, channels: 2 })
  )
  expect(clipped).toBe(0)
})
