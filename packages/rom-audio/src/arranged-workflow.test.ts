import { expect, it } from 'vitest'
import { readMidi } from './midi'
import { exampleMidi } from './midi-test-fixture'

it('preserves notes and volume changes on all parts of an exported arrangement', () => {
  const midi = readMidi(exampleMidi())
  const parts = midi.tracks.filter((track) => track.notes.length)
  expect(parts).toHaveLength(4)
  for (const [index, track] of parts.entries()) {
    expect(track.programs).toContain(index * 8)
    expect(track.notes.map(({ beat, key }) => [beat, key])).toEqual([
      [0, [60, 48, 67, 36][index]],
      [2, [60, 48, 67, 36][index] + 2]
    ])
    expect(track.mixChanges).toContainEqual(
      expect.objectContaining({ beat: 2, kind: 'volume', value: 76 })
    )
  }
})
