import { describe, expect, it } from 'vitest'
import { MAP_PROFILE_REGISTRY } from '@gen3/rom-maps'
import { ROM_IDENTITY_REGISTRY } from '@gen3/rom-profiles'
import { TABLE_PROFILE_REGISTRY } from '@gen3/rom-tables/profiles'

/**
 * The guard that keeps the profile split from reopening.
 *
 * Capability packages describe different data about the same ROMs. If any of
 * them defines its own game code, revision, hash, or provenance, the two
 * descriptions drift and the disagreement is silent. Requiring reference
 * equality with the shared registry makes a copied identity fail here.
 */
describe('profile consistency', () => {
  const capabilityProfiles = [
    ...MAP_PROFILE_REGISTRY.all().map((profile) => ({ kind: 'map', identity: profile.identity })),
    ...TABLE_PROFILE_REGISTRY.all().map((profile) => ({
      kind: 'table',
      identity: profile.identity
    }))
  ]

  it('covers both capability tracks', () => {
    expect(MAP_PROFILE_REGISTRY.all().length).toBeGreaterThan(0)
    expect(TABLE_PROFILE_REGISTRY.all().length).toBeGreaterThan(0)
  })

  it('resolves every capability profile to the one canonical identity object', () => {
    for (const { kind, identity } of capabilityProfiles) {
      expect(
        ROM_IDENTITY_REGISTRY.require(identity.id),
        `the ${kind} profile for ${identity.id} defines its own identity instead of sharing one`
      ).toBe(identity)
    }
  })
})
