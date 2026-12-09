import type { RomImage } from '@gen3/rom-core'
import {
  encountersForMap,
  locateRoot,
  mapKeyToString,
  readMapIndex,
  readWildEncounters,
  WILD_HEADER_SENTINEL,
  WILD_HEADER_SIZE,
  type MapKey,
  type MapProfileDefinition,
  type WildEncounterTable
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import { declaredReferencesFor } from './declared-references'
import type { ProjectSidecar } from './project-sidecar'
import {
  planOwnedPayload,
  type Consumer,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'

/**
 * Giving a map its first wild Pokémon.
 *
 * Encounters are not part of a map header. They live in one global table keyed
 * by map group and number, walked to a `0xFF` sentinel, and a map with no row
 * in it simply has no wild Pokémon — which is 394 of 518.
 *
 * So this is the one map-domain operation that moves a **shared table** rather
 * than something a single map owns, and it is correspondingly the largest:
 * 2,500 bytes relocated and **thirteen literal-pool references** rewritten,
 * because that is how many places in the game's code hold the table's address.
 *
 * Those thirteen are exactly the sites the profile already records and votes on
 * to *find* the table. Using the same list to move it is the point of recording
 * them: a tool that located the table one way and repointed it another would be
 * trusting two different claims about the same fact.
 *
 * The new row is added **before the sentinel**, with all four area pointers
 * null. That is a complete and valid row — it is what a map with a row but no
 * areas looks like — and the areas are then added by
 * `map-encounter-area-add.ts`, which needs a row to exist before it can point
 * one of its fields at anything.
 */

export interface EncounterEntryAddRequest {
  readonly key: MapKey
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<WildEncounterTable> {
  return { refusal: { reason, detail, consumers: [] } }
}

/**
 * The table's bytes, measured by walking to its sentinel.
 *
 * Not `byteLength` from the profile: that describes the reference build, and a
 * hack that has already lengthened the table would have the wrong figure
 * written back over whatever follows it.
 */
export function encounterTableLength(rom: RomImage, from: number): number {
  for (let index = 0; ; index += 1) {
    const entry = from + index * WILD_HEADER_SIZE
    if (entry + WILD_HEADER_SIZE > rom.size) {
      throw new Error('The encounter table has no sentinel before the end of the ROM.')
    }
    if (rom.readU8(entry) === WILD_HEADER_SENTINEL) {
      return (index + 1) * WILD_HEADER_SIZE
    }
  }
}

export function planEncounterEntryAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: EncounterEntryAddRequest,
  options: OwnedPayloadOptions,
  /**
   * The addresses this project has declared, beyond the profile's.
   *
   * Defaulted so callers with nothing to declare — tests against a clean image,
   * chiefly — behave exactly as before.
   */
  sidecar: Pick<ProjectSidecar, 'extraReferences'> = { extraReferences: [] }
): PayloadOutcome<WildEncounterTable> {
  const index = readMapIndex(rom, profile)
  if (!index.get(request.key)) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const before = readWildEncounters(rom, profile)
  if (encountersForMap(before, request.key)) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} already has a row in the encounter table. Add the ` +
        'areas it is missing rather than a second row — the game finds a map by scanning, and ' +
        'would only ever reach the first.'
    )
  }

  const root = profile.roots.wildEncounters
  const located = locateRoot(rom, root)
  if (located.offset === null) {
    return refuse(
      'out-of-bounds',
      `The encounter table could not be located: ${located.issues.map((i) => i.detail).join('; ')}`
    )
  }

  let length: number
  try {
    length = encounterTableLength(rom, located.offset)
  } catch (error) {
    return refuse('out-of-bounds', (error as Error).message)
  }

  if (root.referenceSites.length === 0) {
    return refuse(
      'out-of-bounds',
      'No reference sites are recorded for the encounter table, so nothing could be repointed.'
    )
  }

  // The new row goes where the sentinel was, and the sentinel moves along. A
  // row of all-null area pointers is complete and valid: it is precisely what a
  // map with encounters declared but none filled in looks like.
  const payload = new Uint8Array(length + WILD_HEADER_SIZE)
  payload.set(rom.readBytes(located.offset, length - WILD_HEADER_SIZE))
  const at = length - WILD_HEADER_SIZE
  payload[at] = request.key.group
  payload[at + 1] = request.key.number
  payload.set(
    rom.readBytes(located.offset + length - WILD_HEADER_SIZE, WILD_HEADER_SIZE),
    at + WILD_HEADER_SIZE
  )

  // Every site the profile votes on to find the table has to follow it, plus
  // any this project has declared: a hack that hooked the encounter code keeps
  // its own copy of the address, and rewriting all but that one would leave the
  // patch reading whatever lands at the old home.
  const owners: DeclaredReference[] = declaredReferencesFor(
    root.symbol,
    root.referenceSites,
    sidecar
  )

  // One table, and every map in the game reads it — but only through this one
  // address, so moving it changes nothing any of them observes.
  const consumer: Consumer = { id: 'wild-encounters', describedBy: 'the wild encounter table' }

  return planOwnedPayload<WildEncounterTable>(
    rom,
    {
      source: { start: located.offset, length },
      payload,
      owners,
      impact: {
        consumers: [consumer],
        requestedConsumer: consumer,
        // Thirteen pointers, but **one consumer reached thirteen ways** — the
        // game's code holding one table's address in thirteen literal pools.
        // `exclusive` means "exactly one pointer moves", which would leave the
        // other twelve reading the old copy, so it is not a choice a caller
        // could sensibly make here and is not offered as one.
        policy: 'accepted-shared' satisfies SemanticImpact['policy']
      },
      decode: (image) => readWildEncounters(image, profile),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.sets.length !== intended.sets.length + 1) {
          problems.push(
            `the table reads back with ${observed.sets.length} rows, not ${intended.sets.length + 1}`
          )
        }
        // Every row that was there must still be there, in order and unchanged:
        // the game finds a map by scanning this table, so a shifted row is a
        // route that quietly acquires someone else's Pokemon.
        intended.sets.forEach((set, position) => {
          const now = observed.sets[position]
          if (!now) return
          if (now.map.group !== set.map.group || now.map.number !== set.map.number) {
            problems.push(
              `row ${position} became map ${now.map.group}.${now.map.number}, was ` +
                `${set.map.group}.${set.map.number}`
            )
          }
          for (const kind of ['land', 'water', 'rockSmash', 'fishing'] as const) {
            if ((now[kind] === null) !== (set[kind] === null)) {
              problems.push(`row ${position} lost or gained its ${kind} encounters`)
            }
          }
        })
        if (!encountersForMap(observed, request.key)) {
          problems.push(`map ${mapKeyToString(request.key)} still has no row`)
        }
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: 'the wild encounter table',
      symbol: root.symbol
    },
    { ...options, alignment: options.alignment ?? 4 }
  )
}
