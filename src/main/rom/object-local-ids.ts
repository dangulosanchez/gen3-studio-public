import type { MapEvents } from '@gen3/rom-maps'

/**
 * Which number a new person on a map answers to.
 *
 * A local id is an object's **identity**, not its position: every
 * `applymovement`, `removeobjectat`, `hideobjectat` and `turnobject` in the game
 * names an object by it. Two objects sharing one does not corrupt anything a
 * reader would notice — it silently sends half those commands to the wrong
 * person, which is the kind of bug that costs an evening.
 *
 * The renderer used to choose it as `existing count + 1`. Delete object 2 from
 * `[1, 2, 3]` and the next one is offered `3`, which is already taken. Counting
 * is not identity, and the count changes when something is removed while the
 * ids do not.
 *
 * Choosing it belongs to the domain for the same reason: the renderer knows how
 * many rows it drew, and the ROM knows which numbers are spoken for.
 */

/**
 * A local id is a `u8`, and zero is not one — the field's own minimum is 1.
 *
 * The top of the range is not 255, which is where this started. The engine
 * reserves ids for objects that have no template on the map, and
 * `event_object_movement.c` says so in a compile-time guard:
 *
 * ```c
 * #define SPECIAL_LOCALIDS_START (min(LOCALID_CAMERA, \
 *                                 min(LOCALID_PLAYER, \
 *                                     LOCALID_BERRY_BLENDER_PLAYER_END - MAX_RFU_PLAYERS + 1)))
 * // The object event templates on a map cannot use the special IDs listed
 * // above or they can behave unexpectedly.
 * #if OBJECT_EVENT_TEMPLATES_COUNT >= SPECIAL_LOCALIDS_START
 * #error "OBJECT_EVENT_TEMPLATES_COUNT is too large..."
 * #endif
 * ```
 *
 * `LOCALID_CAMERA` is 127, so that minimum is 127 and a map's own objects stop
 * at 126. `LOCALID_PLAYER` is 255 and the Berry Blender takes 236–240.
 *
 * Measured: the busiest map in a stock Emerald has 46 objects and its highest
 * local id is 46, so this ceiling is nowhere near anything real — but the
 * *typed* id was never bounded by the count, and 255 was one keystroke away.
 */
export const FIRST_LOCAL_ID = 1
export const LAST_LOCAL_ID = 126

/** What the engine keeps for itself, for the sentence that refuses one. */
const RESERVED_LOCAL_IDS: Readonly<Record<number, string>> = {
  127: 'the camera object',
  236: 'a Berry Blender player',
  237: 'a Berry Blender player',
  238: 'a Berry Blender player',
  239: 'a Berry Blender player',
  240: 'a Berry Blender player',
  255: 'the player'
}

/** Local ids already spoken for on a map, optionally ignoring one object. */
export function localIdsInUse(events: MapEvents, exceptIndex?: number): ReadonlySet<number> {
  const used = new Set<number>()
  events.objects.forEach((object, index) => {
    // An object does not collide with itself when its own id is being edited.
    if (index === exceptIndex) return
    used.add(object.localId)
  })
  return used
}

/**
 * The smallest id nothing is using.
 *
 * Smallest rather than `max + 1` so that removing an object and adding another
 * reuses the gap instead of drifting toward the 255 ceiling — and so the answer
 * is stable: the same map always offers the same next id.
 *
 * Null when every id up to the ceiling is taken, which is a real limit and
 * gets a real refusal rather than a silently wrapped byte.
 */
export function nextFreeLocalId(events: MapEvents): number | null {
  const used = localIdsInUse(events)
  for (let candidate = FIRST_LOCAL_ID; candidate <= LAST_LOCAL_ID; candidate += 1) {
    if (!used.has(candidate)) return candidate
  }
  return null
}

/**
 * Why a chosen local id cannot be used, or null.
 *
 * Separate from choosing one, because an author may type an id deliberately and
 * is owed a reason rather than a silent correction.
 */
export function localIdProblem(
  events: MapEvents,
  localId: number,
  exceptIndex?: number
): string | null {
  if (!Number.isInteger(localId) || localId < FIRST_LOCAL_ID || localId > LAST_LOCAL_ID) {
    const reserved = RESERVED_LOCAL_IDS[localId]
    if (reserved) {
      return (
        `Local ID ${localId} is ${reserved}, which the engine addresses without a template on ` +
        'the map. An object using it can behave unexpectedly, so a map’s own objects stop at ' +
        `${LAST_LOCAL_ID}.`
      )
    }
    return (
      `A local ID is a whole number from ${FIRST_LOCAL_ID} to ${LAST_LOCAL_ID}; got ${localId}. ` +
      'The byte holds more, but 127 upward is where the engine keeps ids for objects with no ' +
      'template — the camera, the Berry Blender players, and the player.'
    )
  }

  const clash = events.objects.findIndex(
    (object, index) => index !== exceptIndex && object.localId === localId
  )
  if (clash !== -1) {
    return (
      `Local ID ${localId} already belongs to person ${clash} on this map. Scripts address an ` +
      'object by its local ID, so two objects sharing one would send half the commands meant ' +
      'for either to the wrong person.'
    )
  }

  return null
}
