import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { readMapEvents } from './events'
import { isWarpRemovalSafe, warpRemovalImpact, warpsInto } from './warp-references'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The warp-renumbering hazard, measured rather than assumed.
 *
 * The claim these tests exist to prove: removing a warp cannot be offered
 * without first reading the whole game, because a warp's destination is a bare
 * index into the destination map's array and nothing records the reverse.
 */
describe.skipIf(!romPath)('what removing a warp would break', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('finds the warps that arrive at a busy map', () => {
    // Littleroot has houses and a lab, so several warps arrive at it.
    const inbound = warpsInto(rom, EMERALD_US_MAP_PROFILE, { group: 0, number: 9 })

    expect(inbound.length).toBeGreaterThan(0)
    for (const warp of inbound) {
      expect(warp.arrivesAt).toBeGreaterThanOrEqual(0)
      expect(warp.warpIndex).toBeGreaterThanOrEqual(0)
    }
  })

  it('reports both the warps that break and the ones that silently move', () => {
    const map = { group: 0, number: 9 }
    const impact = warpRemovalImpact(rom, EMERALD_US_MAP_PROFILE, map, 0)

    // The two lists are disjoint by construction, and neither may contain a
    // warp that arrives before the one being removed — those are unaffected.
    const both = [...impact.broken, ...impact.renumbered]
    expect(new Set(both).size).toBe(both.length)
    for (const warp of impact.broken) expect(warp.arrivesAt).toBe(0)
    for (const warp of impact.renumbered) expect(warp.arrivesAt).toBeGreaterThan(0)
  })

  it('proves the hazard exists somewhere in the real game', () => {
    // If no map anywhere had a warp arriving past its first, the renumbering
    // problem would be theoretical and this whole module unnecessary. It is
    // not: find a real case where removing warp 0 would silently redirect
    // something that still "works" afterwards.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const withLaterArrivals = index.maps.find((descriptor) => {
      const events = readMapEvents(rom, descriptor.header)
      return events.warps.some((warp) => warp.destinationWarpId > 0)
    })

    expect(withLaterArrivals).toBeDefined()

    const target = readMapEvents(rom, withLaterArrivals!.header).warps.find(
      (warp) => warp.destinationWarpId > 0
    )!
    const impact = warpRemovalImpact(
      rom,
      EMERALD_US_MAP_PROFILE,
      target.destination,
      target.destinationWarpId - 1
    )

    // Removing the warp *before* the one this arrives at renumbers it.
    expect(impact.renumbered.length).toBeGreaterThan(0)
    expect(isWarpRemovalSafe(impact)).toBe(false)
  })

  it('calls a removal safe when nothing arrives at or past it', () => {
    // A map nothing warps into at all: every removal in it is safe.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const unvisited = index.maps.find((descriptor) => {
      const events = readMapEvents(rom, descriptor.header)
      return (
        events.warps.length > 0 &&
        warpsInto(rom, EMERALD_US_MAP_PROFILE, descriptor.key).length === 0
      )
    })

    if (!unvisited) return

    expect(
      isWarpRemovalSafe(warpRemovalImpact(rom, EMERALD_US_MAP_PROFILE, unvisited.key, 0))
    ).toBe(true)
  })
})
