import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { readSong } from '@gen3/rom-audio'
import { voicegroupEntryName, voicegroupName } from './profiles/emerald-us-voicegroups'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('punk bank', () => {
  it('names the guitar, bass and lead slots of the candidates', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    for (const song of [511, 461, 471, 483]) {
      const vg = readSong(rom, 0x006b_49f0, song).header!.voicegroup
      const wanted = [0, 17, 24, 25, 26, 27, 28, 29, 30, 31, 33, 34, 35, 36, 38, 39, 48, 53, 56, 60, 61, 62, 73, 80, 81, 82, 87, 126, 127]
      const named = wanted
        .map((slot) => [slot, voicegroupEntryName(vg, slot)] as const)
        .filter(([, name]) => name && !name.includes('filler'))
        .map(([slot, name]) => `${slot}:${name}`)
      console.log(`\nsong ${song} (${voicegroupName(vg) ?? '?'}):`)
      console.log('   ' + named.join('  '))
    }
    expect(true).toBe(true)
  })
})
