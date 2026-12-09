import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { buildSongBundle, Mp2kSynth, readMidi, readSong, sequenceSong } from '@gen3/rom-audio'

const directory = process.env.GEN3_DAW_PERSISTENCE_DIR
it.skipIf(!directory)('reopens both real MIDI exports and renders the saved binary song', () => {
  const evidence = JSON.parse(readFileSync(join(directory!, 'evidence.json'), 'utf8'))
  const expected = evidence.expected as {
    notes: { track: number; tick: number; ticks: number; key: number; velocity: number }[]
    loopTicks: number
  }
  const parts = [...new Set(expected.notes.map((n) => n.track))].sort((a, b) => a - b)
  const normalize = (values: number[][]): number[][] =>
    values.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const wanted = normalize(
    expected.notes.map((n) => [parts.indexOf(n.track), n.tick, n.ticks, n.key, n.velocity])
  )
  for (const path of evidence.midiPaths) {
    const midi = readMidi(new Uint8Array(readFileSync(path)))
    const actual = normalize(
      midi.tracks
        .filter((t) => t.notes.length)
        .flatMap((t, index) =>
          t.notes.map((n) => [
            index,
            Math.round(n.beat * 24),
            Math.round(n.beats * 24),
            n.key,
            n.velocity
          ])
        )
    )
    expect(actual).toEqual(wanted)
    expect(midi.warnings).toEqual([])
  }
  const rom = RomImage.from(new Uint8Array(readFileSync(evidence.savedPath)))
  const song = readSong(rom, 0x6b49f0, 476)
  const sequence = sequenceSong(rom, song.headerOffset!)
  const bundle = buildSongBundle(rom, sequence, 476)
  expect(bundle.notes.length).toBe(expected.notes.length)
  expect(bundle.loopTicks).toBe(expected.loopTicks)
  const synth = new Mp2kSynth(bundle, { sampleRate: 8000, maxDirectSoundVoices: 5, loop: true })
  const output = new Float32Array(8000 * 2 * 34)
  synth.pull(output, output.length / 2)
  expect(output.every(Number.isFinite)).toBe(true)
  let peak = 0,
    energy = 0
  for (const sample of output) {
    peak = Math.max(peak, Math.abs(sample))
    energy += sample * sample
  }
  expect(peak).toBeGreaterThan(0.01)
  const report = {
    notes: bundle.notes.length,
    loopTicks: bundle.loopTicks,
    midiExports: evidence.midiPaths.length,
    sourceUnchanged: evidence.originalUnchanged,
    renderSeconds: 34,
    peak,
    rms: Math.sqrt(energy / output.length),
    voiceReplacements: synth.stolenVoices
  }
  writeFileSync(join(directory!, 'verified.json'), JSON.stringify(report, null, 2))
  console.log('PERSISTENCE_AUDIO', JSON.stringify(report))
})
