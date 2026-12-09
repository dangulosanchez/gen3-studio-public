import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  computeGbaHeaderChecksum,
  GBA_HEADER_FIXED_VALUE,
  GBA_HEADER_OFFSETS,
  inspectGbaHeader,
  inspectGbaHeaderIntegrity,
  matchRomProfile
} from './gba-header'

describe('GBA header profile detection', () => {
  it('recognizes Emerald as a candidate but does not authorize editing from its header alone', () => {
    const bytes = new Uint8Array(0xc0)
    writeAscii(bytes, 0xa0, 'POKEMON EMER')
    writeAscii(bytes, 0xac, 'BPEE')
    writeAscii(bytes, 0xb0, '01')
    bytes[0xbc] = 0

    const header = inspectGbaHeader(RomImage.from(bytes))
    const profile = matchRomProfile(header)

    expect(header).toEqual({
      gameTitle: 'POKEMON EMER',
      gameCode: 'BPEE',
      makerCode: '01',
      revision: 0
    })
    expect(profile.id).toBe('emerald-us-1.0')
    expect(profile.confidence).toBe('header-only')
    expect(profile.editable).toBe(false)
  })

  it('validates the fixed byte and computed header complement without mutating the ROM', () => {
    const bytes = new Uint8Array(0xc0)
    writeAscii(bytes, GBA_HEADER_OFFSETS.title, 'POKEMON EMER')
    writeAscii(bytes, GBA_HEADER_OFFSETS.gameCode, 'BPEE')
    writeAscii(bytes, GBA_HEADER_OFFSETS.makerCode, '01')
    bytes[GBA_HEADER_OFFSETS.fixedValue] = GBA_HEADER_FIXED_VALUE

    const beforeChecksum = RomImage.from(bytes)
    bytes[GBA_HEADER_OFFSETS.checksum] = computeGbaHeaderChecksum(beforeChecksum)
    const rom = RomImage.from(bytes)

    expect(inspectGbaHeaderIntegrity(rom)).toMatchObject({
      checksum: { valid: true },
      fixedValue: { valid: true }
    })
    expect([...rom.exportBytes()]).toEqual([...bytes])
  })

  it('reports a stale header checksum and the expected replacement byte', () => {
    const bytes = new Uint8Array(0xc0)
    bytes[GBA_HEADER_OFFSETS.fixedValue] = GBA_HEADER_FIXED_VALUE
    bytes[GBA_HEADER_OFFSETS.checksum] = 0xff
    const integrity = inspectGbaHeaderIntegrity(RomImage.from(bytes))

    expect(integrity.checksum.valid).toBe(false)
    expect(integrity.checksum.stored).toBe(0xff)
    expect(integrity.checksum.computed).toBe(0x51)
  })
})

function writeAscii(destination: Uint8Array, offset: number, value: string): void {
  destination.set(new TextEncoder().encode(value), offset)
}
