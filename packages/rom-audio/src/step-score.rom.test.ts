import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { renderSong } from './mixer'
import { readSong } from './song'
import { importedSong } from './song-import'
import { parseStepScore } from './step-score'
import { encodeWavFromInt16 } from './wav'

/**
 * Renders a step score to a WAV, using the cartridge's own instruments.
 *
 * This is the loop the part gets written in: edit the text, run it again, hear
 * the difference. It needs a ROM only because the instruments live there —
 * nothing is written back.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const scorePath = process.env['GEN3_SCORE'] ?? 'songs/main-bass.txt'

const SONG_TABLE_OFFSET = 0x006b_49f0

/** The basses worth reaching for, by the name a score can ask for. */
const VOICES: Readonly<Record<string, { song: number; voice: number }>> = {
  fretless: { song: 399, voice: 38 },
  tuba: { song: 401, voice: 58 },
  synth: { song: 401, voice: 47 },
  pizzicato: { song: 408, voice: 48 }
}

describe.skipIf(!romPath)(`rendering ${scorePath}`, () => {
  it('plays the score through the cartridge instruments', () => {
    const score = parseStepScore(readFileSync(scorePath, 'utf8'))
    const chosen = VOICES[score.voice] ?? VOICES.fretless

    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const summary = readSong(rom, SONG_TABLE_OFFSET, chosen.song)
    expect(summary.header).not.toBeNull()

    const song = importedSong(score.notes, {
      voicegroup: summary.header!.voicegroup,
      voice: chosen.voice,
      beatsPerMinute: score.beatsPerMinute
    })

    const lastNote = score.notes[score.notes.length - 1]
    const seconds = (lastNote.beat + lastNote.beats) * (60 / score.beatsPerMinute) + 2
    const rendered = renderSong(rom, song, { maximumSeconds: seconds, interpolation: 'linear' })

    console.log(
      `${scorePath}: ${score.notes.length} notes, ${score.beatsPerMinute} BPM, ` +
        `gate ${score.gate}%, swing ${score.swing}%, voice ${score.voice || 'fretless'}`
    )
    console.log(
      `${'section'.padEnd(22)}${'bar'.padStart(5)}${'steps'.padStart(7)}${'x'.padStart(4)}`
    )
    for (const section of score.sections) {
      console.log(
        section.name.padEnd(22) +
          String(section.startStep / (score.grid * 4) + 1).padStart(5) +
          String(section.loop).padStart(7) +
          String(section.repeat).padStart(4)
      )
    }
    console.log(
      `rendered ${rendered.durationSeconds.toFixed(1)}s, ` +
        `dropped ${rendered.notesDropped}, stolen ${rendered.notesStolen}`
    )

    // A dropped note means a key the voicegroup could not resolve — a real
    // problem with the score, not a rendering detail, so fail on it.
    expect(rendered.notesDropped).toBe(0)
    expect(rendered.durationSeconds).toBeGreaterThan(1)

    const target = scorePath.replace(/\.txt$/, '') + '.wav'
    writeFileSync(
      target,
      encodeWavFromInt16(rendered.samples, {
        sampleRate: rendered.sampleRate,
        channels: rendered.channels
      })
    )
    console.log(`wrote ${target}`)
  })
})
