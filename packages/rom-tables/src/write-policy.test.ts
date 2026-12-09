import { describe, expect, it } from 'vitest'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { inPlaceWritePoliciesFor, tableFieldForWritePolicy } from './write-policy'

describe('in-place table write inventory', () => {
  it('maps semantic species ID fields back to their encoded fields', () => {
    const definition = EMERALD_US_TABLE_PROFILE.tables.species
    const policies = inPlaceWritePoliciesFor(definition)
    const primaryType = policies.find((policy) => policy.fieldKey === 'type1Id')

    expect(primaryType).toMatchObject({ fieldKey: 'type1Id', tableFieldKey: 'type1' })
    expect(tableFieldForWritePolicy(definition, primaryType!)).toMatchObject({
      key: 'type1',
      sourceId: 'info',
      offset: 6
    })
  })

  it('keeps pointers and layout-changing trainer fields outside the safe inventory', () => {
    const fields = inPlaceWritePoliciesFor(EMERALD_US_TABLE_PROFILE.tables.trainers).map(
      (policy) => policy.fieldKey
    )

    expect(fields).toContain('name')
    expect(fields).toContain('doubleBattle')
    expect(fields).not.toContain('partyPointer')
    expect(fields).not.toContain('partySize')
    expect(fields).not.toContain('partyFlags')
  })

  it('does not expose a policy for species-backed surfaces without a domain encoder', () => {
    expect(inPlaceWritePoliciesFor(EMERALD_US_TABLE_PROFILE.tables.evolutions)).toEqual([])
    expect(inPlaceWritePoliciesFor(EMERALD_US_TABLE_PROFILE.tables.learnsets)).toEqual([])
  })
})
