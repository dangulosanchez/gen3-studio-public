import { describe, expect, it } from 'vitest'
import {
  DuplicateRomIdentityError,
  EMERALD_US_IDENTITY,
  ROM_IDENTITY_REGISTRY,
  RomIdentityRegistry,
  UnknownRomIdentityError,
  type RomIdentity
} from './rom-identity'

function identity(overrides: Partial<RomIdentity> & { id: string }): RomIdentity {
  return {
    name: 'Fixture',
    gameCode: 'BPEE',
    revision: 0,
    sha1: null,
    expectedRomSize: null,
    provenance: null,
    ...overrides
  }
}

describe('RomIdentityRegistry', () => {
  it('records the Emerald hash and symbol provenance in exactly one place', () => {
    expect(ROM_IDENTITY_REGISTRY.require('emerald-us-1.0')).toBe(EMERALD_US_IDENTITY)
    expect(EMERALD_US_IDENTITY.sha1).toBe('f3ae088181bf583e55daf962a92bb46f4f1d07b7')
    expect(EMERALD_US_IDENTITY.provenance?.commit).toMatch(/^[0-9a-f]{40}$/u)
  })

  it('rejects two identities claiming the same id', () => {
    expect(
      () => new RomIdentityRegistry([identity({ id: 'dup' }), identity({ id: 'dup' })])
    ).toThrow(DuplicateRomIdentityError)
  })

  it('throws a named error rather than returning undefined for an unknown id', () => {
    expect(() => ROM_IDENTITY_REGISTRY.require('nope')).toThrow(UnknownRomIdentityError)
    expect(ROM_IDENTITY_REGISTRY.get('nope')).toBeUndefined()
  })

  it('returns every identity a header could refer to, including relocated hacks', () => {
    // A hack keeps the game code of the base it was built from, so a header can
    // legitimately match more than one identity.
    const registry = new RomIdentityRegistry([
      identity({ id: 'emerald-us-1.0' }),
      identity({ id: 'emerald-us-relocated-hack' })
    ])

    expect(registry.candidatesFor('BPEE', 0).map((match) => match.id)).toEqual([
      'emerald-us-1.0',
      'emerald-us-relocated-hack'
    ])
    expect(registry.candidatesFor('BPRE', 0)).toEqual([])
  })
})
