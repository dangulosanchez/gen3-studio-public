import { describe, expect, it } from 'vitest'
import { flagId, flagName, FLAG_NAMES } from './flags'

/**
 * Flag names, generated from `include/constants/flags.h` (plus `rematches.h`
 * and `opponents.h` for the arithmetic) by `scripts/derive-flag-names.mjs`.
 *
 * These pin values worked out by hand from the source rather than merely
 * round-tripping the generator's own output — the point is catching a wrong
 * *arithmetic* result, which a round-trip test cannot see.
 */
describe('FLAG_NAMES', () => {
  it('resolves the badges to the sequential ids after SYSTEM_FLAGS', () => {
    // SYSTEM_FLAGS = TRAINER_FLAGS_START (0x500) + MAX_TRAINERS_COUNT (864) = 0x860.
    // FLAG_BADGE01_GET = SYSTEM_FLAGS + 0x7.
    expect(flagName(0x867)).toBe('FLAG_BADGE01_GET')
    expect(flagName(0x86e)).toBe('FLAG_BADGE08_GET')
  })

  it("resolves a trainer-registered flag against rematches.h's positional enum", () => {
    // REMATCH_ROSE is index 0 in the enum, so FLAG_REGISTERED_ROSE is exactly
    // TRAINER_REGISTERED_FLAGS_START (0x15C).
    expect(flagName(0x15c)).toBe('FLAG_REGISTERED_ROSE')
  })

  it('picks the real flag over a boundary marker that resolves to the same id', () => {
    // FLAG_HIDDEN_ITEMS_START and the first hidden-item flag both resolve to
    // 0x1F4 — the marker is offset +0 from itself. A script only ever means
    // the item.
    expect(flagName(0x1f4)).toBe('FLAG_HIDDEN_ITEM_LAVARIDGE_TOWN_ICE_HEAL')
  })

  it('picks the canonical name over a later alias sharing its id', () => {
    // FLAG_TEMP_SKIP_GABBY_INTERVIEW is a later alias for FLAG_TEMP_1 (0x1).
    expect(flagName(0x1)).toBe('FLAG_TEMP_1')
  })

  it('round-trips every named id through flagId', () => {
    for (const [id, name] of FLAG_NAMES) {
      expect(flagId(name), name).toBe(id)
    }
  })

  it('reports null rather than guessing for an unnamed id', () => {
    expect(flagName(0xffff)).toBeNull()
    expect(flagId('FLAG_NOT_A_REAL_FLAG')).toBeNull()
  })

  it('is large enough that a missed cross-header reference would be obvious', () => {
    // Regression guard: a parser regression that dropped the trainer-registered
    // block (79 entries) or the hidden-item/item-ball blocks (~350) would show
    // up as a large, not a subtle, count change.
    expect(FLAG_NAMES.size).toBeGreaterThan(1400)
  })
})
