import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  decodeMapHeader,
  mapKeyToString,
  mapScriptTypeLabel,
  readMapIndex,
  readMapScripts,
  removeScriptEntry,
  scriptTableLength,
  type MapKey,
  type MapProfileDefinition,
  type MapScriptTable
} from '@gen3/rom-maps'
import type { DeclaredReference } from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason,
  type SemanticImpact
} from './owned-payload'
import { mapsSharingScripts } from './map-script-add'

/**
 * Taking a level script off a map.
 *
 * The mirror of `map-script-add.ts`, and the easiest removal in the domain for
 * the same reason the add was the easiest growth: **there is no count**. A zero
 * type byte ends the table, so a shorter table is complete on its own and the
 * only other write is the map header's `scripts` pointer.
 *
 * Nothing addresses an entry by its position — `MapHeaderGetScriptTable` walks
 * the table looking for a matching *type* — so closing the gap changes nothing
 * about when the survivors run.
 *
 * The script the entry pointed at is left where it is, and reported. It may well
 * be reached from somewhere else, and deleting bytes on a guess is how a tool
 * breaks a ROM quietly.
 */

/** The map header's third pointer, after `layout` and `events`. */
const HEADER_SCRIPTS_POINTER_OFFSET = 8

export interface MapScriptRemoveRequest {
  readonly key: MapKey
  readonly index: number
  readonly policy: SemanticImpact['policy']
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapScriptTable> {
  return { refusal: { reason, detail, consumers: [] } }
}

export function planMapScriptRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapScriptRemoveRequest,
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

  const before = readMapScripts(rom, descriptor.header)
  const removing = before.entries[request.index]
  if (!removing) {
    return refuse(
      'out-of-bounds',
      `This map has ${before.entries.length} level scripts, so there is no ${request.index} to remove.`
    )
  }

  let existingLength: number
  let shrunk: ReturnType<typeof removeScriptEntry>
  try {
    existingLength = scriptTableLength((at) => rom.readU8(at), tableOffset)
    shrunk = removeScriptEntry(rom.readBytes(tableOffset, existingLength), request.index)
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
      payload: shrunk.bytes,
      owners,
      impact: { consumers, requestedConsumer, policy: request.policy },
      // The header's own pointer is what moves, so the decode re-reads it from
      // the candidate rather than following the snapshot's stale address.
      decode: (image) => readMapScripts(image, decodeMapHeader(image, headerOffset)),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        if (observed.entries.length !== intended.entries.length - 1) {
          problems.push(
            `the map reads back ${observed.entries.length} level scripts, not ` +
              `${intended.entries.length - 1}`
          )
        }
        // Everything except the removed entry must survive in order: this table
        // is executed in the order it is written.
        const survivors = intended.entries.filter((_, at) => at !== request.index)
        survivors.forEach((entry, at) => {
          const now = observed.entries[at]
          if (!now) return
          if (now.type !== entry.type || now.script !== entry.script) {
            problems.push(
              `level script ${at} changed from ${mapScriptTypeLabel(entry.type)} to ` +
                `${mapScriptTypeLabel(now.type)}`
            )
          }
        })
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `map ${mapKeyToString(request.key)} level scripts`
    },
    { ...options, alignment: options.alignment ?? 1 }
  )
}
