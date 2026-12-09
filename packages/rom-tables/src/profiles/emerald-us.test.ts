import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { RomTableReader } from '../index'
import { EMERALD_US_TABLE_PROFILE } from './emerald-us'

describe('Emerald US table profile', () => {
  it('declares symbol-derived source spans that exactly contain their entries', () => {
    const definition = EMERALD_US_TABLE_PROFILE.tables.species

    for (const source of definition.sources) {
      expect(source.entryStride * source.entryCount).toBe(source.byteLength)
    }
  })

  it('resolves real species fields from profile-defined sources rather than editor offsets', () => {
    const definition = EMERALD_US_TABLE_PROFILE.tables.species
    const romSize = Math.max(
      ...definition.sources.map((source) => source.romOffset + source.byteLength)
    )
    const bytes = new Uint8Array(romSize)
    const names = definition.sources.find((source) => source.id === 'names')!
    const info = definition.sources.find((source) => source.id === 'info')!
    bytes.fill(0xff, names.romOffset, names.romOffset + names.byteLength)

    writeSpeciesName(bytes, names.romOffset + names.entryStride, 'BULBASAUR')
    writeSpeciesName(bytes, names.romOffset + names.entryStride * 25, 'PIKACHU')
    bytes.set([45, 49, 49, 45, 65, 65], info.romOffset + info.entryStride)

    const reader = new RomTableReader(RomImage.from(bytes), definition)
    expect(reader.runProbes().every((probe) => probe.passed)).toBe(true)
    expect(reader.readEntity(1).values).toMatchObject({
      name: 'BULBASAUR',
      hp: 45,
      attack: 49,
      defense: 49,
      speed: 45,
      specialAttack: 65,
      specialDefense: 65
    })
  })
})

function writeSpeciesName(destination: Uint8Array, offset: number, value: string): void {
  const encoded = [...value].map((character) => 0xbb + character.charCodeAt(0) - 0x41)
  destination.set([...encoded, 0xff], offset)
}
