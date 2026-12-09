import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { resolveAnchoredOffsets, type OffsetAnchorMap } from './anchors'

const BASELINE = 0x30_0000
const MOVED_TO = 0x90_0000
const SITES = [0x100, 0x104]

function rom(target: number): RomImage {
  const bytes = new Uint8Array(0x100_0000)
  const view = new DataView(bytes.buffer)
  for (const site of SITES) view.setUint32(site, (GBA_ROM_BASE + target) >>> 0, true)
  return RomImage.from(bytes)
}

const anchors: OffsetAnchorMap = { [BASELINE]: SITES }

describe('resolveAnchoredOffsets', () => {
  it('rewrites an anchored offset wherever it appears in a definition tree', () => {
    // Definitions name addresses in many ways, so the pass keys on the value
    // rather than on any particular field name.
    const definition = {
      tables: { species: { romOffset: BASELINE, entryStride: 11 } },
      sprites: { frontTableOffset: BASELINE, width: 64 },
      nested: [{ iconTableOffset: BASELINE }]
    }

    const { value, relocations } = resolveAnchoredOffsets(rom(MOVED_TO), definition, anchors)

    expect(value.tables.species.romOffset).toBe(MOVED_TO)
    expect(value.sprites.frontTableOffset).toBe(MOVED_TO)
    expect(value.nested[0].iconTableOffset).toBe(MOVED_TO)
    expect(relocations.get(BASELINE)).toBe(MOVED_TO)
  })

  it('leaves counts, strides, and sizes alone', () => {
    const definition = { romOffset: BASELINE, entryStride: 11, entryCount: 412, width: 64 }

    const { value } = resolveAnchoredOffsets(rom(MOVED_TO), definition, anchors)

    expect(value).toMatchObject({ entryStride: 11, entryCount: 412, width: 64 })
  })

  it('reports no relocation when the ROM matches the reference build', () => {
    const { value, relocations } = resolveAnchoredOffsets(
      rom(BASELINE),
      { romOffset: BASELINE },
      anchors
    )

    expect(value.romOffset).toBe(BASELINE)
    expect(relocations.size).toBe(0)
  })

  it('leaves an offset untouched when no anchor is recorded for it', () => {
    const { value } = resolveAnchoredOffsets(rom(MOVED_TO), { romOffset: 0x40_0000 }, {})

    expect(value.romOffset).toBe(0x40_0000)
  })

  it('keeps the reference offset when the sites cannot be read', () => {
    // A ROM too small to contain the literal pool must not resolve to garbage.
    const tiny = RomImage.from(new Uint8Array(0x80))

    const { value } = resolveAnchoredOffsets(tiny, { romOffset: BASELINE }, anchors)

    expect(value.romOffset).toBe(BASELINE)
  })

  it('does not mutate the definition it was given', () => {
    const definition = { romOffset: BASELINE }

    resolveAnchoredOffsets(rom(MOVED_TO), definition, anchors)

    expect(definition.romOffset).toBe(BASELINE)
  })
})
