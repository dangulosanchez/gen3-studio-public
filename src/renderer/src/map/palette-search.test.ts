import { describe, expect, it } from 'vitest'
import { paletteQuery } from './palette-search'

describe('paletteQuery', () => {
  const matches = (query: string, id: number, behavior = ''): boolean =>
    paletteQuery(query)?.(id, behavior) ?? false

  it('is no filter at all when empty', () => {
    expect(paletteQuery('  ')).toBeNull()
  })

  it('finds one block by its id however it is written', () => {
    for (const query of ['0x1A3', '0x1a3', '1a3', '1A3', '419']) {
      expect(matches(query, 0x1a3)).toBe(true)
      expect(matches(query, 0x1a4)).toBe(false)
    }
  })

  it('reads bare digits as decimal and as hex', () => {
    expect(matches('10', 10)).toBe(true)
    expect(matches('10', 0x10)).toBe(true)
    expect(matches('0x1', 1)).toBe(true)
    expect(matches('0x1', 0x10)).toBe(false)
  })

  it('finds blocks by behavior name, prefix and underscores optional', () => {
    expect(matches('grass', 7, 'MB_TALL_GRASS')).toBe(true)
    expect(matches('MB_TALL_GRASS', 7, 'MB_TALL_GRASS')).toBe(true)
    expect(matches('tall grass', 7, 'MB_TALL_GRASS')).toBe(true)
    expect(matches('door', 7, 'MB_ANIMATED_DOOR')).toBe(true)
    expect(matches('door', 7, 'MB_TALL_GRASS')).toBe(false)
    expect(matches('door', 7, '')).toBe(false)
  })
})
