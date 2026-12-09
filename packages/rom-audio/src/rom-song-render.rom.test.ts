import { writeFileSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { buildSongBundle } from './bundle'
import { packSongBundle, unpackSongBundle } from './bundle-wire'
import { renderSong } from './mixer'
import { Mp2kSynth } from './synth'
import { readSong } from './song'
import { GBA_FRAME_RATE, sequenceSong } from './sequencer'
import { encodeWavFromInt16 } from './wav'

/** Renders a song straight out of a ROM slot, at a stated voice ceiling. */
const romPath = process.env['GEN3_EMERALD_ROM']
const slot = Number(process.env['GEN3_RENDER_SLOT'] ?? 350)

describe.skipIf(!romPath)('rom song render', () => {
  it('renders and reports voice pressure', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const song = readSong(rom, 0x006b_49f0, slot)
    const sequenced = sequenceSong(rom, song.headerOffset!)
    const bundle = buildSongBundle(rom, sequenced)

    const spans: Array<readonly [number, number]> = []
    let psg = 0
    for (const note of bundle.notes) {
      const voice = bundle.voices[note.voiceRef]
      if (!voice) continue
      if (voice.cgbChannel >= 0) {
        psg += 1
        continue
      }
      spans.push([note.tick, note.tick + note.gateTicks])
    }
    const edges: Array<readonly [number, number]> = []
    for (const [s, e] of spans) {
      edges.push([s, 1])
      edges.push([e, -1])
    }
    edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let live = 0
    let peak = 0
    let previous = 0
    let total = 0
    const over: Record<number, number> = {}
    for (const [tick, delta] of edges) {
      if (tick > previous) {
        const width = tick - previous
        total += width
        for (const n of [4, 5, 6, 7, 8]) if (live > n) over[n] = (over[n] ?? 0) + width
        previous = tick
      }
      live += delta
      if (live > peak) peak = live
    }
    console.log(
      `slot ${slot}: ${spans.length} sampled notes, ${psg} PSG notes, peak ${peak} sampled voices`
    )
    console.log(
      '   over: ' +
        [4, 5, 6, 7, 8]
          .map((n) => `${n}:${(((over[n] ?? 0) / total) * 100).toFixed(1)}%`)
          .join('  ')
    )

    const ceiling = Number(process.env['GEN3_MAX_VOICES'] ?? 5)
    const rendered = renderSong(rom, sequenced, {
      maximumSeconds: Number(process.env['GEN3_RENDER_SECONDS'] ?? 300),
      interpolation: 'linear',
      loop: true,
      maxDirectSoundVoices: ceiling
    })
    console.log(`   rendered at ${ceiling} voices, ${rendered.notesStolen} steals`)
    const out = process.env['GEN3_RENDER_OUT']
    if (out) {
      writeFileSync(
        out,
        encodeWavFromInt16(rendered.samples, {
          sampleRate: rendered.sampleRate,
          channels: rendered.channels
        })
      )
      console.log(`   wrote ${out}`)
    }
    expect(rendered.notesDropped).toBe(0)

    // The audio-parity harness (scripts/audio-parity) wants what the app's
    // worklet hears: the bundle after the packed wire round trip, a synth at the
    // AudioContext's rate with default gain and interpolation, and a per-frame
    // record of which voices are sounding. One engine frame per pull.
    const parityOut = process.env['GEN3_PARITY_OUT']
    if (parityOut) {
      const rate = Number(process.env['GEN3_RENDER_RATE'] ?? 48_000)
      const synth = new Mp2kSynth(unpackSongBundle(packSongBundle(bundle).bundle), {
        sampleRate: rate,
        loop: true,
        maxDirectSoundVoices: ceiling,
        mono: process.env['GEN3_RENDER_MONO'] === '1',
        hardware: process.env['GEN3_RENDER_HARDWARE'] === '1'
      })
      // One row per engine frame: the synth's own frame lengths (803 or 804
      // samples at 48 kHz), so each row is exactly one step of the engine.
      const longest = Math.ceil(rate / GBA_FRAME_RATE)
      const total = Math.ceil(Number(process.env['GEN3_RENDER_SECONDS'] ?? 300) * rate)
      const pcm = new Int16Array((total + longest) * 2)
      const scratch = new Float32Array(longest * 2)
      let carry = 0
      let stolen = 0
      const rows = ['frame,sample,tick,voices,steals']
      const channelOf = new Map(
        bundle.notes.map((note) => [
          `${note.tick}:${note.track}:${note.key}`,
          bundle.voices[note.voiceRef]?.cgbChannel ?? -1
        ])
      )
      for (let at = 0, index = 0, frame = 0; at < total; at += frame, index += 1) {
        carry += rate / GBA_FRAME_RATE
        frame = Math.floor(carry)
        carry -= frame
        const tick = synth.positionTicks
        synth.pull(scratch, frame)
        for (let i = 0; i < frame * 2; i += 1) {
          const value = scratch[i]
          pcm[at * 2 + i] = value > 1 ? 32_767 : value < -1 ? -32_768 : Math.round(value * 32_767)
        }
        // track:key:releasing:startTick:cgbChannel (-1 = DirectSound)
        const voices = synth.activeVoices
          .map((voice) => {
            const channel = channelOf.get(`${voice.tick}:${voice.track}:${voice.key}`) ?? -1
            return `${voice.track}:${voice.key ?? -1}:${voice.releasing ? 1 : 0}:${voice.tick ?? -1}:${channel}`
          })
          .join(' ')
        // Replacements made this frame: victimTrack:releasing:incomingTrack:cgbChannel
        const made = synth.stolenVoices - stolen
        stolen = synth.stolenVoices
        const steals = made
          ? synth.voiceReplacements
              .slice(-made)
              .map(
                (cut) => `${cut.track}:${cut.releasing ? 1 : 0}:${cut.incomingTrack}:${cut.channel}`
              )
              .join(' ')
          : ''
        rows.push(`${index},${at},${tick.toFixed(3)},${voices},${steals}`)
      }
      writeFileSync(
        `${parityOut}.wav`,
        encodeWavFromInt16(pcm.subarray(0, total * 2), { sampleRate: rate, channels: 2 })
      )
      writeFileSync(`${parityOut}.csv`, rows.join('\n') + '\n')
      console.log(
        `   parity render: ${parityOut}.wav/.csv at ${rate} Hz, ${synth.stolenVoices} steals`
      )
    }
  })
})
