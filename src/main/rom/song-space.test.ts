import { describe, expect, it } from 'vitest'
import { AllocationSession, type FreeSpaceReport } from '@gen3/rom-alloc'
import { allocatorReserver } from './song-space'

/** A survey standing in for one the real scan would produce. */
function surveyOf(offered: { start: number; length: number }[]): FreeSpaceReport {
  return {
    offered,
    rejected: [],
    totalOffered: offered.reduce((sum, span) => sum + span.length, 0)
  } as unknown as FreeSpaceReport
}

describe('reserving song space from the allocator', () => {
  it('hands back a span the session can place a block in', () => {
    const allocation = new AllocationSession(surveyOf([{ start: 0x8000, length: 0x400 }]))
    const reserver = allocatorReserver(allocation)

    const proposal = reserver.propose(120, 4, 'a track block')

    expect(proposal).not.toBeNull()
    expect(proposal!.span.length).toBe(120)
    expect(proposal!.span.start % 4).toBe(0)
  })

  it('never offers the same bytes twice', () => {
    const allocation = new AllocationSession(surveyOf([{ start: 0x8000, length: 0x100 }]))
    const reserver = allocatorReserver(allocation)

    const first = reserver.propose(0x80, 4, 'one')!
    const second = reserver.propose(0x80, 4, 'two')!

    expect(first.span.start).not.toBe(second.span.start)
    expect(allocation.overlappingAllocations()).toEqual([])
  })

  it('reports a refusal as null rather than throwing', () => {
    const allocation = new AllocationSession(surveyOf([{ start: 0x8000, length: 8 }]))

    // A block that cannot be placed is a normal thing to have to tell someone.
    expect(allocatorReserver(allocation).propose(4096, 4, 'too big')).toBeNull()
  })
})
