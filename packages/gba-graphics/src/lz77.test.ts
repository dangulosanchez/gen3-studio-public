import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './lz77'

describe('GBA LZ77', () => {
  it('decodes literal and overlapping back-reference blocks', () => {
    const bytes = Uint8Array.from([
      0x10, 0x0a, 0x00, 0x00, 0x20, 0x41, 0x42, 0x30, 0x01, 0x43, 0x44
    ])

    expect(new TextDecoder().decode(decompressGbaLz77(RomImage.from(bytes), 0))).toBe('ABABABABCD')
  })

  it('rejects invalid headers and back-references', () => {
    expect(() => decompressGbaLz77(RomImage.from(Uint8Array.of(0, 1, 0, 0)), 0)).toThrow(
      /Expected a GBA LZ77/u
    )
    expect(() =>
      decompressGbaLz77(RomImage.from(Uint8Array.of(0x10, 3, 0, 0, 0x80, 0, 0)), 0)
    ).toThrow(/back-reference/u)
  })
})
