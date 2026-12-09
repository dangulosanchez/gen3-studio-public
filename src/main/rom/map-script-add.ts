import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  appendScriptEntry,
  decodeMapHeader,
  mapKeyToString,
  mapScriptTypeLabel,
  readMapIndex,
  readMapScripts,
  scriptEntryExpectsConditions,
  scriptTableLength,
  type MapKey,
  type MapProfileDefinition,
  type MapScriptTable
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type Consumer,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'

/**
 * Adding a level script to a map.
 *
 * A level script is what makes something happen because the player *arrived*
 * rather than because they pressed A — the cutscene on entering a room, the
 * rival waiting at a route's edge, the state machine a story runs on.
 *
 * The simplest growth in the map domain, for two reasons. The table has **no
 * count anywhere** — a zero type byte ends it — so there is no metadata to keep
 * in agreement, only the payload and the one pointer in the map header. And
 * **all 518 maps have a table**, unlike a connection list, so there is never a
 * case where one has to be created from nothing.
 *
 * What it will not do is invent a script for the entry to point at. It wires a
 * new trigger to logic that already exists, which is a real and useful thing on
 * its own; authoring new logic belongs to the script editor.
 */

/** The map header's third pointer, after `layout` and `events`. */
const HEADER_SCRIPTS_POINTER_OFFSET = 8

export interface MapScriptAddRequest {
  readonly key: MapKey
  /** Which moment the script runs at. Zero is the terminator and is refused. */
  readonly type: number
  /** The script — or, for the two table types, the condition table. */
  readonly pointer: number
  readonly policy: SemanticImpact['policy']
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapScriptTable> {
  return { refusal: { reason, detail, consumers: [] } }
}

/** Maps whose header points at the same script table. */
export function mapsSharingScripts(
  maps: readonly { readonly key: MapKey; readonly header: { readonly scripts: number } }[],
  scriptsPointer: number
): Consumer[] {
  return maps
    .filter((descriptor) => descriptor.header.scripts === scriptsPointer)
    .map((descriptor) => ({
      id: mapKeyToString(descriptor.key),
      describedBy: `map ${mapKeyToString(descriptor.key)}`
    }))
}

export function planMapScriptAdd(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapScriptAddRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<MapScriptTable> {
  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return refuse('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const headerOffset = space.tryToOffset(descriptor.headerAddress)
  const tableOffset = space.tryToOffset(descriptor.header.scripts)
  if (headerOffset === null || tableOffset === null) {
    return refuse(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} has no readable script table.`
    )
  }

  // The two table types want the address of a condition list, not of a script.
  // Writing one without the other is a trigger that runs bytes which are not a
  // condition table, so it is refused rather than half-built.
  if (scriptEntryExpectsConditions(request.type)) {
    return refuse(
      'out-of-bounds',
      `${mapScriptTypeLabel(request.type)} entries point at a table of variable conditions ` +
        'rather than at a script, and building one of those is a separate operation. Use one of ' +
        'the unconditional types, which run their script the moment their type names.'
    )
  }

  // `MapHeaderGetScriptTable` in the decomp walks the table and returns on the
  // **first** entry whose type matches, so a second entry of a type already
  // present never runs. Adding one produces dead bytes that look like a working
  // trigger, which is worse than a refusal.
  const before = readMapScripts(rom, descriptor.header)
  const duplicate = before.entries.find((entry) => entry.type === request.type)
  if (duplicate) {
    return refuse(
      'out-of-bounds',
      `This map already has a ${mapScriptTypeLabel(request.type)} entry, and the game runs only ` +
        'the first one it finds of each type — a second would never run. Change the existing ' +
        `entry's script instead, or use a different type.`
    )
  }

  let existingLength: number
  let grown: ReturnType<typeof appendScriptEntry>
  try {
    existingLength = scriptTableLength((at) => rom.readU8(at), tableOffset)
    grown = appendScriptEntry(
      rom.readBytes(tableOffset, existingLength),
      request.type,
      request.pointer
    )
  } catch (error) {
    return refuse('out-of-bounds', (error as Error).message)
  }

  const consumers = mapsSharingScripts(index.maps, descriptor.header.scripts)
  const requestedConsumer = consumers.find(
    (consumer) => consumer.id === mapKeyToString(request.key)
  ) ?? { id: mapKeyToString(request.key), describedBy: `map ${mapKeyToString(request.key)}` }

  const owners: DeclaredReference[] = [
    {
      offset: headerOffset + HEADER_SCRIPTS_POINTER_OFFSET,
      describedBy: `map ${mapKeyToString(request.key)} script table pointer`
    }
  ]

  return planOwnedPayload<MapScriptTable>(
    rom,
    {
      source: { start: tableOffset, length: existingLength },
      payload: grown.bytes,
      owners,
      // No metadata: the terminator is the length, so nothing else has to agree.
      impact: { consumers, requestedConsumer, policy: request.policy },
      // The map header itself is what gets repointed here, so the decode has to
      // re-read it from the candidate. Following the snapshot taken before the
      // change would follow the *old* pointer and cheerfully verify against the
      // table this operation just replaced.
      decode: (image) => readMapScripts(image, decodeMapHeader(image, headerOffset)),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.entries.length !== intended.entries.length + 1) {
          problems.push(
            `the map reads back ${observed.entries.length} level scripts, not ` +
              `${intended.entries.length + 1}`
          )
        }
        // Every entry that was there must still be there, in order: this table
        // is executed in the order it is written.
        intended.entries.forEach((entry, at) => {
          const now = observed.entries[at]
          if (!now) return
          if (now.type !== entry.type || now.script !== entry.script) {
            problems.push(
              `level script ${at} changed from ${mapScriptTypeLabel(entry.type)} to ` +
                `${mapScriptTypeLabel(now.type)}`
            )
          }
        })
        const added = observed.entries[observed.entries.length - 1]
        if (added && (added.type !== request.type || added.script !== request.pointer)) {
          problems.push('the new entry did not read back as it was written')
        }
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} level scripts`
    },
    { ...options, alignment: options.alignment ?? 1 }
  )
}
