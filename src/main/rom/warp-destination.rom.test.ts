import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  readMapEvents,
  readMapIndex,
  WARP_DESTINATION_NONE
} from '@gen3/rom-maps'
import { isDynamicDestination, warpDestinationProblem } from './warp-destination'
import { romIsCleanEmerald, whyNotClean } from './vanilla-fixture'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Where a warp says it goes, against a real ROM.
 *
 * The stakes are set by `SetupWarp`, which reads the destination map's warp
 * array as the player steps on the tile, without a bounds check on either the
 * map lookup or the index into it.
 */
describe.skipIf(!romPath)('a warp destination', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  function problem(group: number, number: number, warpId: number): string | null {
    return (
      warpDestinationProblem(rom, EMERALD_US_MAP_PROFILE, { group, number }, warpId)?.detail ?? null
    )
  }

  it('accepts a warp that names a real map and a warp it has', () => {
    expect(problem(0, 9, 0)).toBeNull()
  })

  it('refuses a map this ROM does not have', () => {
    // Not "the player arrives somewhere odd": the game reads whatever follows
    // the map group arrays and treats it as a map header.
    expect(problem(90, 90, 0)).toMatch(/not in this ROM/u)
    expect(problem(90, 90, 0)).toMatch(/without checking/u)
  })

  it('refuses an index past the end of the destination’s warp list', () => {
    const littleroot = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get({ group: 0, number: 9 })!
    const count = readMapEvents(rom, littleroot.header).warps.length
    expect(problem(0, 9, count)).toMatch(new RegExp(`has ${count} warps`, 'u'))
    expect(problem(0, 9, count - 1)).toBeNull()
  })

  describe('the dynamic sentinel', () => {
    it('is the destination map number, and the group has nothing to do with it', () => {
      // `SetupWarp` tests `warpEvent->mapNum == MAP_NUM(MAP_DYNAMIC)` alone.
      // Whatever the group says, number 0x7F means "use the saved dynamic
      // warp", and the warp id is ignored — which is how stepping off an
      // elevator returns you where you got on.
      expect(isDynamicDestination({ group: 0, number: WARP_DESTINATION_NONE })).toBe(true)
      expect(isDynamicDestination({ group: WARP_DESTINATION_NONE, number: 3 })).toBe(false)
      expect(problem(0, WARP_DESTINATION_NONE, 200)).toBeNull()
      expect(problem(WARP_DESTINATION_NONE, WARP_DESTINATION_NONE, 200)).toBeNull()
    })

    it('refuses the half-written form rather than guessing what was meant', () => {
      const said = problem(WARP_DESTINATION_NONE, 3, 0)
      expect(said).toMatch(/number\*?, not its group|number.*not its group/u)
      expect(said).toMatch(/map group 127/u)
    })
  })

  it.skipIf(!romIsCleanEmerald())('is a rule a stock Emerald already keeps', () => {
    // The justification for enforcing it: 1,313 warps, and not one of them
    // names a missing map or an index past its destination's end. If this
    // number moves, the rule is wrong, not the ROM.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let checked = 0
    let dynamic = 0
    const broken: string[] = []

    for (const descriptor of index.maps) {
      for (const warp of readMapEvents(rom, descriptor.header).warps) {
        checked += 1
        if (isDynamicDestination(warp.destination)) {
          dynamic += 1
          continue
        }
        const said = warpDestinationProblem(
          rom,
          EMERALD_US_MAP_PROFILE,
          warp.destination,
          warp.destinationWarpId
        )
        if (said) {
          broken.push(
            `${descriptor.key.group}.${descriptor.key.number} → ` +
              `${warp.destination.group}.${warp.destination.number}`
          )
        }
      }
    }

    expect(checked, whyNotClean()).toBe(1313)
    expect(dynamic, whyNotClean()).toBe(45)
    expect(broken).toEqual([])
  })
})
