import { describe, expect, it } from 'vitest'
import {
  createWardrobeCatalog,
  currentWardrobeEntry,
  filterWardrobe,
  wardrobeCompatibility,
  wardrobeComponentLayers,
  wardrobeMatchReason,
  wardrobePreviewPixels,
  type WardrobeDonor
} from './wardrobe'

function donor(
  graphicsId: number,
  label: string,
  paletteTag: number,
  left = 5,
  right = 10
): WardrobeDonor {
  return {
    graphicsId,
    label,
    paletteTag,
    frames: Array.from({ length: 9 }, (_, frameIndex) =>
      Array.from({ length: 16 * 32 }, (_, offset) => {
        const x = offset % 16
        const y = Math.floor(offset / 16)
        return x >= left && x <= right && y >= 4 + (frameIndex % 2) ? 5 : 0
      })
    )
  }
}

describe('overworld wardrobe catalogue', () => {
  it('turns each standard donor into three pose-complete reusable entries', () => {
    const catalog = createWardrobeCatalog([
      donor(6, 'Twin', 0x1104),
      donor(40, 'Hex Maniac', 0x1106)
    ])

    expect(catalog).toHaveLength(6)
    expect(
      catalog.filter((entry) => entry.donorGraphicsId === 6).map((entry) => entry.category)
    ).toEqual(expect.arrayContaining(['head', 'top', 'bottom']))
    expect(catalog.find((entry) => entry.id === 'head.40')).toMatchObject({
      label: 'Hex Maniac · Head & hair',
      featured: true,
      paletteTag: 0x1106
    })
  })

  it('searches labels, ids and derived style tags without changing source order', () => {
    const catalog = createWardrobeCatalog([
      donor(114, 'Aqua Member M', 0x1103),
      donor(46, 'Scientist 1', 0x1104),
      donor(7, 'Boy 1', 0x1105)
    ])

    expect(
      filterWardrobe(catalog, { category: 'top', search: 'villain uniform' }).map(
        (entry) => entry.donorGraphicsId
      )
    ).toEqual([114])
    expect(
      filterWardrobe(catalog, { category: 'top', search: '46' }).map(
        (entry) => entry.donorGraphicsId
      )
    ).toEqual([46])
  })

  it('searches the full compatible cast even while shelf filters are enabled', () => {
    const catalog = createWardrobeCatalog([
      donor(134, 'Steven', 0x1106),
      donor(135, 'Wally', 0x1103)
    ])

    const matches = filterWardrobe(catalog, {
      category: 'head',
      search: 'Wally',
      featuredOnly: true,
      bodyClass: 'compact'
    })
    expect(matches.map((entry) => entry.donorGraphicsId)).toEqual([135])
    expect(wardrobeMatchReason(matches[0], 'Wally')).toBe('Name matches “Wally”')
  })

  it('previews only the selected semantic band while retaining palette indices', () => {
    const entry = createWardrobeCatalog([donor(6, 'Twin', 0x1104)]).find(
      (candidate) => candidate.category === 'head'
    )!
    const preview = wardrobePreviewPixels(entry, 0)

    expect(preview).toHaveLength(16 * 32)
    expect(preview.slice(0, 22 * 16).some((value) => value === 5)).toBe(true)
    expect(preview.slice(22 * 16).every((value) => value === 0)).toBe(true)

    const layers = wardrobeComponentLayers(entry)
    expect(layers).toHaveLength(9)
    expect(layers[0].slice(0, 22 * 16).some((value) => value === 0)).toBe(true)
    expect(layers[0].slice(22 * 16).every((value) => value === -1)).toBe(true)
  })

  it('reports build, center and palette mismatches before applying a donor', () => {
    const catalog = createWardrobeCatalog([
      donor(6, 'Twin', 0x1104, 6, 9),
      donor(17, 'Fat Man', 0x1106, 2, 13)
    ])
    const selected = currentWardrobeEntry(catalog, 'head', 17)!
    const target = currentWardrobeEntry(catalog, 'head', 6)!
    const notes = wardrobeCompatibility(selected, target, 0x1104)

    expect(notes.some((note) => note.message.includes('band width differs'))).toBe(true)
    expect(notes.some((note) => note.message.includes('palette'))).toBe(true)
  })

  it('rejects malformed donors instead of inventing missing poses', () => {
    const malformed = { ...donor(6, 'Twin', 0x1104), frames: [] }
    expect(() => createWardrobeCatalog([malformed])).toThrow(/expected 9/u)
  })
})
