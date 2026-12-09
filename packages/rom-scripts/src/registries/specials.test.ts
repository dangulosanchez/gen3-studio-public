import { describe, expect, it } from 'vitest'
import { SPECIAL_NAME_MAP, SPECIAL_NAMES, specialName, specialWaitstates } from './specials'

/**
 * `gSpecials` names, generated from `data/specials.inc` by
 * `scripts/derive-special-names.mjs`.
 *
 * Order is the whole risk here — a dropped or reordered line desyncs every
 * index after it — so these pin exact positions rather than just membership.
 * Regenerate with the script rather than editing a name or a count by hand.
 */
describe('SPECIAL_NAMES', () => {
  it("has exactly the reference build's count of def_special entries", () => {
    expect(SPECIAL_NAMES).toHaveLength(527)
  })

  it('starts and ends where the source does', () => {
    expect(SPECIAL_NAMES[0]).toBe('HealPlayerParty')
    expect(SPECIAL_NAMES[526]).toBe('TrySetBattleTowerLinkType')
  })

  it('pins a couple of interior indices', () => {
    expect(SPECIAL_NAMES[5]).toBe('ExitLinkRoom')
    expect(SPECIAL_NAMES[100]).toBe('Script_GetCurrentMauvilleMan')
  })

  it('names by index, and reports unknown indices as null', () => {
    expect(specialName(0)).toBe('HealPlayerParty')
    expect(specialName(526)).toBe('TrySetBattleTowerLinkType')
    expect(specialName(527)).toBeNull()
    expect(specialName(-1)).toBeNull()
  })

  it('records which specials wait for their native function to return', () => {
    // DoCableClubWarp is index 2, declared with waitstate=1 in the source.
    expect(specialWaitstates(2)).toBe(true)
    expect(specialWaitstates(0)).toBe(false)
  })
})

describe('SPECIAL_NAME_MAP', () => {
  it('agrees with SPECIAL_NAMES at every populated index', () => {
    expect(SPECIAL_NAME_MAP.size).toBe(SPECIAL_NAMES.length)
    for (const [index, name] of SPECIAL_NAME_MAP) expect(SPECIAL_NAMES[index]).toBe(name)
  })

  it('is a lookup keyed by index, not by name — a duplicated name stays distinct', () => {
    // 'ShowGlassWorkshopMenu' and 'Script_DoRayquazaScene' each appear twice
    // in SPECIAL_NAMES; the map must keep both indices, not collapse them.
    const indices = SPECIAL_NAMES.flatMap((name, index) =>
      name === 'ShowGlassWorkshopMenu' ? [index] : []
    )
    expect(indices.length).toBeGreaterThan(1)
    for (const index of indices) expect(SPECIAL_NAME_MAP.get(index)).toBe('ShowGlassWorkshopMenu')
  })
})
