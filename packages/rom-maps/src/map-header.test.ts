import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  decodeMapHeader,
  encodeMapHeader,
  MAP_HEADER_SIZE,
  MUS_NONE,
  MUS_SPLIT_BY_POSITION,
  SPLIT_MUSIC_SONG_IDS,
  isPlayableMapMusic
} from './map-header'

function headerBytes(overrides: Partial<Record<number, number>> = {}): Uint8Array {
  const bytes = new Uint8Array(MAP_HEADER_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0x00, 0x083ea284, true) // layout
  view.setUint32(0x04, 0x08527840, true) // events
  view.setUint32(0x08, 0x081e7dcb, true) // scripts
  view.setUint32(0x0c, 0x0848660c, true) // connections
  view.setUint16(0x10, 405, true) // music
  view.setUint16(0x12, 10, true) // layoutId
  bytes[0x14] = 0 // regionMapSectionId
  bytes[0x15] = 0 // cave
  bytes[0x16] = 2 // weather
  bytes[0x17] = 1 // mapType
  bytes[0x1a] = 0x0d // flags
  bytes[0x1b] = 0 // battleType
  for (const [offset, value] of Object.entries(overrides)) bytes[Number(offset)] = value as number
  return bytes
}

describe('MapHeader codec', () => {
  it('decodes the 28-byte header into named fields', () => {
    const header = decodeMapHeader(RomImage.from(headerBytes()), 0)

    expect(header).toMatchObject({
      layout: 0x083ea284,
      events: 0x08527840,
      scripts: 0x081e7dcb,
      connections: 0x0848660c,
      music: 405,
      layoutId: 10,
      regionMapSectionId: 0,
      weather: 2,
      mapType: 1,
      battleType: 0
    })
  })

  it('maps each flag bit to its own field', () => {
    // 0x0D is cycling + running + showMapName, with escaping clear.
    const header = decodeMapHeader(RomImage.from(headerBytes()), 0)

    expect(header.allowCycling).toBe(true)
    expect(header.allowEscaping).toBe(false)
    expect(header.allowRunning).toBe(true)
    expect(header.showMapName).toBe(true)
  })

  it('round-trips byte for byte', () => {
    const bytes = headerBytes()
    const header = decodeMapHeader(RomImage.from(bytes), 0)

    expect([...encodeMapHeader(header)]).toEqual([...bytes])
  })

  it('preserves unused flag bits and filler rather than zeroing them', () => {
    // No vanilla header sets bits 4-7 or a non-zero filler, but an expanded
    // base might, and an unrelated edit must not silently discard them.
    const bytes = headerBytes({ 0x1a: 0xa5, 0x18: 0x11, 0x19: 0x22 })
    const header = decodeMapHeader(RomImage.from(bytes), 0)

    expect(header.flagsRaw).toBe(0xa5)
    expect([...header.filler]).toEqual([0x11, 0x22])
    expect([...encodeMapHeader(header)]).toEqual([...bytes])
  })

  it('rebuilds the flag byte from the named fields when they change', () => {
    // 0xA5 is 1010_0101: unused bits 1010, then showMapName 0, running 1,
    // escaping 0, cycling 1.
    const header = decodeMapHeader(RomImage.from(headerBytes({ 0x1a: 0xa5 })), 0)
    expect(header.showMapName).toBe(false)

    const encoded = encodeMapHeader({ ...header, allowEscaping: true, allowCycling: false })

    // Unused 1010 survives; low nibble becomes showMapName 0, running 1,
    // escaping 1, cycling 0.
    expect(encoded[0x1a]).toBe(0b1010_0110)
  })

  it('reads a header at a non-zero offset', () => {
    const padded = new Uint8Array(MAP_HEADER_SIZE + 0x10)
    padded.set(headerBytes(), 0x10)

    expect(decodeMapHeader(RomImage.from(padded), 0x10).music).toBe(405)
  })
})

describe('map music sentinels', () => {
  it('separates the values that are not song ids', () => {
    // 22 Emerald maps carry MUS_NONE and one carries the Route 118 sentinel;
    // both would render as garbage if treated as song ids.
    expect(isPlayableMapMusic(MUS_NONE)).toBe(false)
    expect(isPlayableMapMusic(MUS_SPLIT_BY_POSITION)).toBe(false)
    expect(isPlayableMapMusic(365)).toBe(true)
    expect(isPlayableMapMusic(0)).toBe(true)
  })

  it('knows which songs the split sentinel resolves to', () => {
    expect(SPLIT_MUSIC_SONG_IDS).toEqual([360, 402])
  })
})
