import { writeMidi } from './midi-write'

export function exampleMidi(): Uint8Array {
  return writeMidi({
    beatsPerMinute: 108,
    tracks: [60, 48, 67, 36].map((key, channel) => ({
      name: `Example part ${channel + 1}`,
      channel,
      program: channel * 8,
      volume: 90,
      notes: [
        { key, beat: 0, beats: 0.5, velocity: 80 },
        { key: key + 2, beat: 2, beats: 0.75, velocity: 96 }
      ],
      mixChanges: [{ beat: 2, kind: 'volume', value: 76 }]
    }))
  })
}
