import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE } from '@gen3/rom-core'
import { RomPointerScan } from './pointer-scan'
import { SyntheticRom } from './synthetic-rom.fixture'

const TARGET = 0x2000

describe('RomPointerScan', () => {
  it('finds a pointer stored on a four-byte boundary', () => {
    const rom = new SyntheticRom(0x4000).pointerTo(0x100, TARGET).image()

    const { matches } = RomPointerScan.of(rom).referrersTo(GBA_ROM_BASE + TARGET)

    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ offset: 0x100, targetOffset: TARGET, aligned: true })
  })

  it('finds a pointer stored off a four-byte boundary', () => {
    // The property the whole design rests on. Script operands are byte-packed,
    // so three quarters of the pointers in a real ROM look like this one.
    const rom = new SyntheticRom(0x4000).pointerTo(0x101, TARGET).image()

    const { matches } = RomPointerScan.of(rom).referrersTo(GBA_ROM_BASE + TARGET)

    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ offset: 0x101, aligned: false })
  })

  it('loses the unaligned pointer the moment the scan steps four bytes', () => {
    // Not a curiosity: this is the measured behaviour of a four-aligned scan on
    // 74.4% of the script pointers in Emerald. The test exists so narrowing the
    // stride can never be mistaken for an optimisation.
    const rom = new SyntheticRom(0x4000).pointerTo(0x101, TARGET).image()
    const scan = RomPointerScan.of(rom)

    expect(scan.referrersTo(GBA_ROM_BASE + TARGET, { stride: 4 }).matches).toHaveLength(0)
    expect(scan.referrersTo(GBA_ROM_BASE + TARGET, { stride: 1 }).matches).toHaveLength(1)
  })

  it('separates an exact address from one that merely lands in the span', () => {
    const rom = new SyntheticRom(0x4000)
      .pointerTo(0x100, TARGET)
      .pointerTo(0x110, TARGET + 7)
      .image()
    const scan = RomPointerScan.of(rom)

    expect(scan.referrersTo(GBA_ROM_BASE + TARGET).matches).toHaveLength(1)
    expect(scan.referrersInto({ start: TARGET, length: 0x10 }).matches).toHaveLength(2)
  })

  it('ignores words that address something other than this ROM', () => {
    // 0x02000000 is EWRAM and 0x0A000000 is a cartridge mirror. Both are
    // pointer-shaped; neither is a reference into these bytes.
    const rom = new SyntheticRom(0x4000)
      .write(0x100, [0x00, 0x00, 0x00, 0x02])
      .write(0x108, [0x00, 0x20, 0x00, 0x0a])
      .write(0x110, [0x00, 0x20, 0x00, 0x09])
      .image()

    expect(RomPointerScan.of(rom).targets().stats.pointerShapedWords).toBe(0)
  })

  it('marks every addressed offset in one pass', () => {
    const rom = new SyntheticRom(0x4000).pointerTo(0x100, 0x2000).pointerTo(0x104, 0x2345).image()

    const targets = RomPointerScan.of(rom).targets()

    expect(targets.has(0x2000)).toBe(true)
    expect(targets.has(0x2345)).toBe(true)
    expect(targets.has(0x2001)).toBe(false)
    expect(targets.countIn({ start: 0x2000, length: 0x1000 })).toBe(2)
    expect(targets.firstMarked(0x1000, 0x4000)).toBe(0x2000)
    expect(targets.firstMarked(0x2001, 0x2345)).toBe(-1)
  })

  it('refuses a stride that would examine nothing', () => {
    const rom = new SyntheticRom(0x100).image()

    expect(() => RomPointerScan.of(rom).targets({ stride: 0 })).toThrow(RangeError)
  })
})
