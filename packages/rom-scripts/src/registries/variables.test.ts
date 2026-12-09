import { describe, expect, it } from 'vitest'
import { variableId, variableName, VARIABLE_NAMES } from './variables'

/**
 * Variable names, generated from `include/constants/vars.h` by
 * `scripts/derive-variable-names.mjs`.
 */
describe('VARIABLE_NAMES', () => {
  it("matches the reference build's measured count", () => {
    expect(VARIABLE_NAMES.size).toBe(278)
  })

  it('names the temp var block, and prefers the canonical name over an alias', () => {
    expect(variableName(0x4000)).toBe('VAR_TEMP_0')
    expect(variableName(0x400f)).toBe('VAR_TEMP_F')
    // VAR_TEMP_MIXED_RECORDS/VAR_TEMP_CHALLENGE_STATUS are later aliases for
    // the same id — excluded, not merely losing a tie-break.
    expect(variableId('VAR_TEMP_MIXED_RECORDS')).toBeNull()
  })

  it('names a general story var', () => {
    // 0=Treecko, 1=Torchic, 2=Mudkip.
    expect(variableName(0x4023)).toBe('VAR_STARTER_MON')
  })

  it('names the special-vars block, disjoint from the main range', () => {
    expect(variableName(0x800d)).toBe('VAR_RESULT')
    expect(variableName(0x800c)).toBe('VAR_FACING')
  })

  it('does not treat the gap between the two ranges as named', () => {
    expect(variableName(0x4100)).toBeNull()
    expect(variableName(0x7fff)).toBeNull()
  })

  it('round-trips every named id through variableId', () => {
    for (const [id, name] of VARIABLE_NAMES) {
      expect(variableId(name), name).toBe(id)
    }
  })
})
