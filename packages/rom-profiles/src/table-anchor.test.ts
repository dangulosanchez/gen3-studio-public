import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { resolveTableAnchor, type TableAnchor } from './table-anchor'

const BASELINE = 0x08001000

function romWith(values: Record<number, number>, size = 0x4000): RomImage {
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  for (const [offset, value] of Object.entries(values)) {
    view.setUint32(Number(offset), value, true)
  }
  return RomImage.from(bytes)
}

const anchor: TableAnchor = {
  symbol: 'gExampleTable',
  baselineAddress: BASELINE,
  referenceSites: [0x100, 0x200, 0x300]
}

describe('resolveTableAnchor', () => {
  it('reads the current address out of the ROM rather than trusting the profile', () => {
    const relocated = 0x09001234
    const rom = romWith({ 0x100: relocated, 0x200: relocated, 0x300: relocated }, 0x0200_0000)

    const { resolved, issues, warnings } = resolveTableAnchor(rom, anchor)

    expect(issues).toEqual([])
    expect(warnings).toEqual([])
    expect(resolved).toMatchObject({
      address: relocated,
      offset: 0x001234 + 0x0100_0000,
      relocated: true,
      agreeingSites: 3,
      totalSites: 3
    })
  })

  it('reports a table as not relocated when the ROM still matches the reference build', () => {
    const rom = romWith({ 0x100: BASELINE, 0x200: BASELINE, 0x300: BASELINE })

    expect(resolveTableAnchor(rom, anchor).resolved).toMatchObject({
      address: BASELINE,
      relocated: false
    })
  })

  it('warns when a repoint looks partially applied but still takes the majority', () => {
    // A tool that rewrote two of three sites leaves the ROM in a state worth
    // flagging, even though the intended address is obvious.
    const rom = romWith({ 0x100: 0x08002000, 0x200: 0x08002000, 0x300: BASELINE })

    const { resolved, issues, warnings } = resolveTableAnchor(rom, anchor)

    expect(issues).toEqual([])
    expect(resolved).toMatchObject({ address: 0x08002000, agreeingSites: 2, totalSites: 3 })
    expect(warnings[0].detail).toMatch(/disagree/u)
  })

  it('refuses to guess when no address holds a majority', () => {
    const rom = romWith({ 0x100: 0x08002000, 0x200: 0x08003000 }, 0x4000)
    const split: TableAnchor = { ...anchor, referenceSites: [0x100, 0x200] }

    const { resolved, issues } = resolveTableAnchor(rom, split)

    expect(resolved).toBeNull()
    expect(issues[0].detail).toMatch(/majority/u)
  })

  it('rejects an address that does not point into this ROM', () => {
    const rom = romWith({ 0x100: 0x0f000000, 0x200: 0x0f000000, 0x300: 0x0f000000 })

    const { resolved, issues } = resolveTableAnchor(rom, anchor)

    expect(resolved).toBeNull()
    expect(issues[0].detail).toMatch(/not inside this ROM/u)
  })

  it('skips a reference site that a smaller ROM does not contain', () => {
    // A trimmed or differently sized ROM may not reach every recorded site.
    // Those are skipped with a note; the remaining sites still decide.
    const rom = romWith({ 0x100: BASELINE, 0x200: BASELINE })
    const beyond: TableAnchor = { ...anchor, referenceSites: [0x100, 0x200, 0x9000] }

    const { resolved, warnings } = resolveTableAnchor(rom, beyond)

    expect(resolved).toMatchObject({ address: BASELINE, agreeingSites: 2, totalSites: 2 })
    expect(warnings[0].detail).toMatch(/outside this ROM/u)
  })

  it('reports rather than throws when a table has no recorded sites', () => {
    const rom = romWith({})
    const empty: TableAnchor = { ...anchor, referenceSites: [] }

    expect(resolveTableAnchor(rom, empty).issues[0].detail).toMatch(/No reference sites/u)
  })
})
