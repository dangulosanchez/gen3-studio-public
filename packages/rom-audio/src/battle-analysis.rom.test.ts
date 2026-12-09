import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { voicegroupEntryName } from '@gen3/rom-tables/profiles/emerald-us-voicegroups'
import { readSong } from './song'
import { sequenceSong } from './sequencer'

/**
 * Structural measurement of Emerald's battle themes, by the same method as
 * docs/research/hoenn-composition-analysis.md: every figure from one canonical
 * traversal. Prints a report; changes nothing.
 */
const romPath = process.env['GEN3_EMERALD_ROM']
const SONG_TABLE_OFFSET = 0x006b_49f0

const DEFAULT_SONGS: readonly { readonly id: number; readonly name: string }[] = [
  { id: 474, name: 'vs_wild' },
  { id: 476, name: 'vs_trainer' },
  { id: 481, name: 'vs_rival' },
  { id: 477, name: 'vs_gym_leader' },
  { id: 482, name: 'vs_elite_four' },
  { id: 478, name: 'vs_champion' },
  { id: 471, name: 'vs_frontier_brain' },
  { id: 483, name: 'vs_aqua_magma_leader' }
]

/** Override the corpus: GEN3_BATTLE_SONGS="475:vs_aqua_magma,430:hideout". */
const SONGS: readonly { readonly id: number; readonly name: string }[] = process.env[
  'GEN3_BATTLE_SONGS'
]
  ? process.env['GEN3_BATTLE_SONGS'].split(',').map((pair) => {
      const [id, name] = pair.split(':')
      return { id: Number(id), name: name ?? `song${id}` }
    })
  : DEFAULT_SONGS

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const pitchName = (key: number): string => `${NOTE_NAMES[key % 12]}${Math.floor(key / 12) - 1}`

describe.skipIf(!romPath || !process.env['GEN3_BATTLE_ANALYZE'])('battle theme analysis', () => {
  it('measures the battle corpus', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))

    for (const { id, name } of SONGS) {
      const summary = readSong(rom, SONG_TABLE_OFFSET, id)
      if (!summary.headerOffset || !summary.header) {
        console.log(`${name}: unreadable`)
        continue
      }
      const song = sequenceSong(rom, summary.headerOffset)
      const loopTicks = song.canonicalTicks ?? song.lengthTicks
      const beats = loopTicks / 24
      const notes = song.notes.filter((note) => note.startTick < loopTicks)

      const bpms = [...new Set(song.tempoChanges.map((change) => change.beatsPerMinute))]
      const loopBack =
        song.trackLoops.length > 0 ? Math.min(...song.trackLoops.map((l) => l.toTick ?? 0)) : 0

      console.log(
        `\n=== ${name} (song ${id}) — ${song.trackCount} tracks · ` +
          `${bpms.map((b) => b.toFixed(0)).join('/')} BPM · loop ${beats.toFixed(1)} beats · ` +
          `loops back to beat ${(loopBack / 24).toFixed(1)} · reverb ${summary.header.reverb & 0x7f} · ` +
          `${notes.length} notes/traversal (${(notes.length / beats).toFixed(1)}/beat)`
      )

      // per-track table
      const byTrack = new Map<number, typeof notes>()
      for (const note of notes) {
        const list = byTrack.get(note.track) ?? []
        list.push(note)
        byTrack.set(note.track, list)
      }
      const pans = new Map<number, number>()
      for (const change of song.controlChanges) {
        if (change.kind === 'pan' && !pans.has(change.track)) pans.set(change.track, change.value)
      }
      for (const [track, list] of [...byTrack].sort((a, b) => b[1].length - a[1].length)) {
        const voices = [...new Set(list.map((note) => note.voice))]
        const names = voices
          .map((voice) => voicegroupEntryName(summary.header!.voicegroup, voice) ?? `v${voice}`)
          .join(' + ')
        const keys = list.map((note) => note.key)
        const low = Math.min(...keys)
        const high = Math.max(...keys)
        const mean = keys.reduce((a, b) => a + b, 0) / keys.length
        const starts = new Map<number, number>()
        for (const note of list) starts.set(note.startTick, (starts.get(note.startTick) ?? 0) + 1)
        const stacked = list.length - starts.size
        const gates = list.map((n) => n.gateTicks).sort((a, b) => a - b)
        const medianGate = gates[Math.floor(gates.length / 2)]
        const pan = pans.get(track) ?? 0
        console.log(
          `  t${track}: ${String(list.length).padStart(4)}n ${(list.length / beats).toFixed(2)}/beat · ` +
            `${pitchName(low)}-${pitchName(high)} mean ${pitchName(Math.round(mean))} · gate~${medianGate} · ` +
            `pan ${pan >= 0 ? '+' : ''}${pan}${stacked > 0 ? ` · ${stacked} stacked` : ''} · ${names}`
        )
      }

      // rhythm grid and pitch classes
      let onBeat = 0
      let offEighth = 0
      let finer = 0
      const classes = new Array(12).fill(0)
      for (const note of notes) {
        const r = note.startTick % 24
        if (r === 0) onBeat += 1
        else if (r === 12) offEighth += 1
        else finer += 1
        classes[note.key % 12] += 1
      }
      const total = notes.length
      const top = classes
        .map((count, pc) => ({ pc, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 7)
        .map(({ pc, count }) => `${NOTE_NAMES[pc]} ${((count / total) * 100).toFixed(0)}%`)
        .join(' ')
      console.log(
        `  grid: beat ${((onBeat / total) * 100).toFixed(0)}% / 8th ${((offEighth / total) * 100).toFixed(0)}% / ` +
          `finer ${((finer / total) * 100).toFixed(0)}% · classes: ${top}`
      )

      // ghost-note pairs: same track+pitch, within 6 ticks, second much quieter
      let ghosts = 0
      const sorted = [...notes].sort((a, b) => a.track - b.track || a.startTick - b.startTick)
      for (let i = 1; i < sorted.length; i += 1) {
        const a = sorted[i - 1]
        const b = sorted[i]
        if (
          a.track === b.track &&
          a.key === b.key &&
          b.startTick - a.startTick > 0 &&
          b.startTick - a.startTick <= 6 &&
          b.velocity <= a.velocity / 2
        ) {
          ghosts += 1
        }
      }
      if (ghosts > 0) console.log(`  ghost-note pairs: ${ghosts}`)
      expect(notes.length).toBeGreaterThan(0)
    }
  })
})
