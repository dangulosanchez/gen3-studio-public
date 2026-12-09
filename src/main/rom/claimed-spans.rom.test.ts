import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapConnections, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * What the allocator is told is already in use.
 *
 * A missing claim is the worst kind of bug this codebase can have: the survey
 * calls the bytes free, the allocator hands them out, and something the game
 * reads gets overwritten. Nothing errors until the ROM is played.
 */
describe.skipIf(!romPath)('claimed spans', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  const claims = collectClaimedSpans(rom, {
    mapProfile: EMERALD_US_MAP_PROFILE,
    tableProfile: EMERALD_US_TABLE_PROFILE
  }).claims

  function isClaimed(start: number, length: number): boolean {
    return claims.some(
      (claim) => claim.span.start <= start && claim.span.start + claim.span.length >= start + length
    )
  }

  it('claims every connection record array', () => {
    // These were unclaimed until 2026-08-19. A connection list is a header that
    // *points at* its records, and in vanilla the records sit immediately
    // **before** the header — map 0.0's records are at 0x4866d4 and its header
    // at 0x4866ec — so claiming one span running forward from the header missed
    // the records entirely and over-claimed what followed.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const unclaimed: string[] = []

    for (const descriptor of index.maps) {
      const connections = readMapConnections(rom, descriptor.header).connections
      if (connections.length === 0) continue
      const start = connections[0].recordOffset
      const length = connections.length * 12
      if (!isClaimed(start, length)) {
        unclaimed.push(`${descriptor.key.group}.${descriptor.key.number} @0x${start.toString(16)}`)
      }
    }

    expect(unclaimed).toEqual([])
  })

  it('claims the list header separately from the records it points at', () => {
    // Map 0.0 is the worked example from the bug: its records end exactly where
    // its header begins, so a single forward span from the header covers the
    // *next* structure rather than its own.
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 0 })!
    const connections = readMapConnections(rom, descriptor.header).connections
    expect(connections.length).toBeGreaterThan(0)

    const records = connections[0].recordOffset
    const header = descriptor.header.connections - 0x08000000

    expect(records + connections.length * 12).toBe(header)
    expect(isClaimed(records, connections.length * 12)).toBe(true)
    expect(isClaimed(header, 8)).toBe(true)
  })
})
