import { describe, expect, it } from 'vitest'
import {
  METATILE_BEHAVIOR_INVALID,
  METATILE_BEHAVIOR_NAMES,
  metatileBehaviorName
} from './metatile-behavior'

describe('metatile behavior names', () => {
  it('places every self-labelled unused slot at the index its name states', () => {
    // The list is positional, transcribed from a bare enum, so one dropped line
    // would shift every name after it and nothing would look wrong. Emerald
    // names its unused slots for their own hex index, which turns the table
    // into its own checksum — roughly sixty checkpoints spread end to end.
    const labelled = METATILE_BEHAVIOR_NAMES.map((name, index) => ({ name, index })).filter(
      ({ name }) => /^MB_UNUSED_[0-9A-F]{2}$/.test(name)
    )

    // A typo in the regex or a wholesale rewrite must not quietly check nothing.
    expect(labelled.length).toBeGreaterThan(50)

    for (const { name, index } of labelled) {
      expect(Number.parseInt(name.slice('MB_UNUSED_'.length), 16), name).toBe(index)
    }
  })

  it('holds the 240 behaviors Emerald defines', () => {
    // NUM_METATILE_BEHAVIORS follows MB_UNUSED_EF.
    expect(METATILE_BEHAVIOR_NAMES).toHaveLength(0xf0)
    expect(METATILE_BEHAVIOR_NAMES[0xef]).toBe('MB_UNUSED_EF')
  })

  it('names no value twice', () => {
    expect(new Set(METATILE_BEHAVIOR_NAMES).size).toBe(METATILE_BEHAVIOR_NAMES.length)
  })

  it('anchors the behaviors a mapper reaches for', () => {
    expect(metatileBehaviorName(0x00)).toBe('MB_NORMAL')
    expect(metatileBehaviorName(0x02)).toBe('MB_TALL_GRASS')
    expect(metatileBehaviorName(0x10)).toBe('MB_POND_WATER')
    expect(metatileBehaviorName(0x20)).toBe('MB_ICE')
    expect(metatileBehaviorName(0x30)).toBe('MB_IMPASSABLE_EAST')
    expect(metatileBehaviorName(0x60)).toBe('MB_NON_ANIMATED_DOOR')
    expect(metatileBehaviorName(0xd0)).toBe('MB_MUDDY_SLOPE')
  })

  it('answers with a name for MB_INVALID rather than reading past the table', () => {
    expect(metatileBehaviorName(METATILE_BEHAVIOR_INVALID)).toBe('MB_INVALID')
  })

  it('leaves an undefined behavior unnamed instead of inventing one', () => {
    // A hack is free to use 0xF0-0xFE; claiming a vanilla name for those would
    // be a lie, and the caller shows the raw value regardless.
    expect(metatileBehaviorName(0xf0)).toBe('')
    expect(metatileBehaviorName(0xfe)).toBe('')
  })
})
