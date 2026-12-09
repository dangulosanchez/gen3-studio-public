import { describe, expect, it } from 'vitest'
import { declaredReferencesFor } from './declared-references'
import { remedyFor } from './owned-payload'

const PROFILE_SITES = [0xb4d48, 0xb5438, 0xb54d8]

describe('who holds a table’s address', () => {
  it('is the profile’s sites when a project declares nothing', () => {
    const owners = declaredReferencesFor('gWildMonHeaders', PROFILE_SITES, { extraReferences: [] })
    expect(owners.map((owner) => owner.offset)).toEqual(PROFILE_SITES)
    expect(owners[0]?.describedBy).toBe('gWildMonHeaders reference 1 of 3')
  })

  it('adds the ones this ROM’s own code holds', () => {
    // The case this exists for: a hack that hooked the encounter routines keeps
    // its own copy of the address, and the profile cannot know about it.
    const owners = declaredReferencesFor('gWildMonHeaders', PROFILE_SITES, {
      extraReferences: [
        { symbol: 'gWildMonHeaders', offset: 0x148cdb4, why: 'custom encounter patch' }
      ]
    })
    expect(owners.map((owner) => owner.offset)).toEqual([...PROFILE_SITES, 0x148cdb4])
    expect(owners[3]?.describedBy).toMatch(/declared by this project — custom encounter patch/u)
  })

  it('ignores declarations meant for a different table', () => {
    const owners = declaredReferencesFor('gWildMonHeaders', PROFILE_SITES, {
      extraReferences: [{ symbol: 'gMapLayouts', offset: 0x123456, why: 'somewhere else' }]
    })
    expect(owners).toHaveLength(PROFILE_SITES.length)
  })

  it('never names one address twice', () => {
    // A project may declare a site the profile already knows. Rewriting the
    // same address twice in one change set is an overlapping patch, which the
    // builder refuses — so the duplicate is dropped here instead.
    const owners = declaredReferencesFor('gWildMonHeaders', PROFILE_SITES, {
      extraReferences: [{ symbol: 'gWildMonHeaders', offset: 0xb5438, why: 'already known' }]
    })
    expect(owners).toHaveLength(PROFILE_SITES.length)
    expect(new Set(owners.map((owner) => owner.offset)).size).toBe(owners.length)
  })

  it('describes a declaration that gives no reason', () => {
    const owners = declaredReferencesFor('gWildMonHeaders', [], {
      extraReferences: [{ symbol: 'gWildMonHeaders', offset: 0x10, why: '' }]
    })
    expect(owners[0]?.describedBy).toBe('gWildMonHeaders reference declared by this project')
  })
})

/**
 * The refusal has to say what to do about it.
 *
 * The diagnostic already names the exact addresses, which is everything needed
 * to act — and then said nothing about acting, leaving a reader to infer that a
 * project can declare its own patches, and where.
 */
describe('what a blocked move tells you', () => {
  it('names the addresses, the file, and the line to write', () => {
    const said = remedyFor('gWildMonHeaders', {
      clear: false,
      scriptOperands: [],
      unexplained: [{ match: { offset: 0x148cdb4 }, intoSpan: 0, verdict: 'unexplained' }],
      dismissed: []
    } as never)

    expect(said).toContain('0x148CDB4')
    expect(said).toContain('extraReferences')
    expect(said).toContain('"symbol": "gWildMonHeaders"')
    expect(said).toContain(`"offset": ${0x148cdb4}`)
  })

  it('offers a snippet that is valid JSON', () => {
    // The sidecar is parsed with JSON.parse. A `//` note pasted along with the
    // line would cost the project its whole file, so the hex lives in the prose
    // and the snippet stays machine-readable.
    const said = remedyFor('gWildMonHeaders', {
      clear: false,
      scriptOperands: [],
      unexplained: [
        { match: { offset: 0x10 }, intoSpan: 0, verdict: 'unexplained' },
        { match: { offset: 0x20 }, intoSpan: 0, verdict: 'unexplained' }
      ],
      dismissed: []
    } as never)

    const snippet = said
      .split('\n')
      .filter((line) => line.trim().startsWith('{'))
      .join('\n')
    expect(() => JSON.parse(`[${snippet}]`)).not.toThrow()
    expect(JSON.parse(`[${snippet}]`)).toHaveLength(2)
  })

  it('says nothing when nothing is unaccounted for', () => {
    expect(
      remedyFor('gWildMonHeaders', {
        clear: true,
        scriptOperands: [],
        unexplained: [],
        dismissed: []
      } as never)
    ).toBe('')
  })
})
