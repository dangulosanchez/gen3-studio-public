import type { RomImage } from '@gen3/rom-core'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  WARP_DESTINATION_NONE,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'

/**
 * Where a warp says it goes.
 *
 * The connection writer has refused a destination that is not in the ROM since
 * it was written. The warp writer never did, and warps are the more dangerous
 * of the two — `SetupWarp` in `field_control_avatar.c` reads the destination
 * map's warp array **the moment the player steps on the tile**:
 *
 * ```c
 * SetWarpDestinationToMapWarp(warpEvent->mapGroup, warpEvent->mapNum, warpEvent->warpId);
 * mapHeader = Overworld_GetMapHeaderByGroupAndId(warpEvent->mapGroup, warpEvent->mapNum);
 * if (mapHeader->events->warps[warpEvent->warpId].mapNum == MAP_NUM(MAP_DYNAMIC))
 * ```
 *
 * Both lines are unguarded. `Overworld_GetMapHeaderByGroupAndId` is a bare
 * double index with no bounds check, and `warps[warpId]` is dereferenced
 * without comparing it to `warpCount`. A destination that does not exist is
 * therefore not "the player arrives somewhere odd" — it is a read of whatever
 * happens to follow the map group arrays, on the step.
 *
 * Measured: a stock Emerald has **1,313 warps and not one** of them names a
 * missing map or an index past its destination's end. The rule this enforces is
 * the rule the cartridge already keeps.
 */

/**
 * The dynamic sentinel is `mapNum == 0x7F`, and the group is not part of it.
 *
 * `SetupWarp` tests `warpEvent->mapNum == MAP_NUM(MAP_DYNAMIC)` alone, so a
 * warp with number 0x7F is dynamic whatever its group says, and its warp id is
 * ignored — the destination comes from `gSaveBlock1Ptr->dynamicWarp`, which is
 * how stepping off an elevator returns you where you got on. 45 vanilla warps
 * are like this.
 */
export function isDynamicDestination(destination: MapKey): boolean {
  return destination.number === WARP_DESTINATION_NONE
}

export interface WarpDestinationProblem {
  readonly detail: string
  /** True when the game would read memory that is not a map. */
  readonly dangerous: boolean
}

/** Why this destination cannot be used, or null. */
export function warpDestinationProblem(
  rom: RomImage,
  profile: MapProfileDefinition,
  destination: MapKey,
  warpId: number
): WarpDestinationProblem | null {
  if (isDynamicDestination(destination)) return null

  // Group 0x7F on its own is not the sentinel and never was. Writing it means
  // the game looks up map group 127, which does not exist — the arrays end at
  // 33 — so it is worth naming rather than letting it read as "dynamic-ish".
  if (destination.group === WARP_DESTINATION_NONE) {
    return {
      detail:
        'A dynamic warp is marked by its destination map *number* being 0x7F, not its group — ' +
        '`SetupWarp` tests the number alone. Group 0x7F with a real number sends the player to ' +
        'map group 127, which this ROM does not have.',
      dangerous: true
    }
  }

  const descriptor = readMapIndex(rom, profile).get(destination)
  if (!descriptor) {
    return {
      detail:
        `Map ${mapKeyToString(destination)} is not in this ROM. The game looks a destination up ` +
        'without checking, so stepping on this warp would read whatever follows the map group ' +
        'arrays and treat it as a map header.',
      dangerous: true
    }
  }

  const warps = readMapEvents(rom, descriptor.header).warps
  if (!Number.isInteger(warpId) || warpId < 0) {
    return { detail: `Warp ${warpId} is not a warp number.`, dangerous: true }
  }
  if (warpId >= warps.length) {
    return {
      detail:
        `Map ${mapKeyToString(destination)} has ${warps.length} warp` +
        `${warps.length === 1 ? '' : 's'}, so warp ${warpId} is past the end of its list. ` +
        'The game reads that entry as the player steps on the tile, before it checks anything.',
      dangerous: true
    }
  }

  return null
}
