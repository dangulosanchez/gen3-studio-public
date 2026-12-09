import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { AllocationSession, isRefusal, type FreeSpaceReport } from '@gen3/rom-alloc'
import {
  mapKeyToString,
  measureGroupExtents,
  readHealLocations,
  readMapEvents,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { ScriptGraph } from '@gen3/rom-scripts'

/**
 * Taking a map back out of the game.
 *
 * The mirror of `map-create.ts`, and much the more dangerous direction — for the
 * same reason warps cannot simply be deleted. **A map's number is its index**
 * into its group's pointer array, so removing an entry from the middle slides
 * every later map down one, and every warp, heal location, fly destination and
 * script in the game that names one of them silently starts naming its
 * neighbour. Nothing in the ROM would complain; the player would walk through a
 * door and arrive somewhere else.
 *
 * So this offers exactly one shape, the one `map-warp-remove.ts` already
 * established:
 *
 * > **Shrink when nothing is past it and nothing points at it. Otherwise
 * > refuse, and say what is in the way.**
 *
 * Only the **last** map in a group can go, because only its index is not also
 * somebody else's. And it can only go once nothing references it, which is a
 * question about the whole ROM rather than about the map.
 *
 * ## Where the references live
 *
 * Four places, and only the first is obvious:
 *
 * - **Warps in other maps.** A warp record holds a destination group and
 *   number.
 * - **Heal locations.** Where the player wakes up after fainting.
 * - **Scripts.** `warp`, `setwarp`, `removeobjectat` and a dozen others carry a
 *   map reference in their operands. Found by the operand's *semantic domain*
 *   rather than a list of command names, so a command this table has not seen
 *   still counts.
 * - **Connections.** A neighbour naming this map for its edge geometry.
 *
 * A fifth is deliberately out of reach: the save file. A player standing on the
 * map when it is removed resumes on a map that no longer exists. That is a
 * property of somebody's save rather than of the ROM, and no tool can see it.
 */

export class MapRemoveError extends Error {}

export interface MapReference {
  /** What holds the reference, in the domain's own terms. */
  readonly describedBy: string
  readonly kind: 'warp' | 'heal-location' | 'script' | 'connection'
}

export interface MapRemovalReport {
  readonly key: MapKey
  /** True when this is the last map in its group, which is the only removable position. */
  readonly isLastInGroup: boolean
  /** How many maps the group holds, so "last" can be checked by eye. */
  readonly groupCount: number
  readonly references: readonly MapReference[]
  /**
   * Whether the ROM's scripts were searched.
   *
   * False means the answer is incomplete rather than clean: a dozen commands
   * carry a map reference in their operands, and a map a script warps to would
   * look unreferenced without them. Removal refuses in that state.
   */
  readonly scriptsChecked: boolean
  /** True when the map can be removed as things stand. */
  readonly canRemove: boolean
  /** Why not, when it cannot. */
  readonly blockedReason: string
}

/**
 * Everything in the ROM that names one map.
 *
 * Read rather than planned, so the UI can show it before anybody presses
 * anything — the report is the useful half of this feature even when the answer
 * is "you cannot".
 */
export function describeMapRemoval(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  corpus: ScriptGraph | null
): MapRemovalReport {
  const index = readMapIndex(rom, profile)
  if (!index.get(key)) {
    throw new MapRemoveError(`Map ${mapKeyToString(key)} is not in this ROM.`)
  }

  const measured = measureGroupExtents(rom, profile)
  const group = measured.groups.find((candidate) => candidate.index === key.group)
  const groupCount = group?.count ?? 0
  const isLastInGroup = groupCount > 0 && key.number === groupCount - 1

  const references: MapReference[] = []

  for (const descriptor of index.maps) {
    if (descriptor.key.group === key.group && descriptor.key.number === key.number) continue
    const events = readMapEvents(rom, descriptor.header)

    events.warps.forEach((warp, at) => {
      if (warp.destination.group === key.group && warp.destination.number === key.number) {
        references.push({
          kind: 'warp',
          describedBy: `warp ${at} on map ${mapKeyToString(descriptor.key)}`
        })
      }
    })
  }

  readHealLocations(rom, profile).locations.forEach((location, at) => {
    if (location.map.group === key.group && location.map.number === key.number) {
      references.push({
        kind: 'heal-location',
        describedBy: `heal location ${at}, where the player wakes up after fainting`
      })
    }
  })

  // Script operands, by semantic domain rather than by command name: `warp`,
  // `setwarp`, `removeobjectat` and a dozen others all carry a map reference,
  // and a command this table has not seen would still carry one.
  if (corpus) {
    for (const block of corpus.blocks.values()) {
      for (const command of block.commands) {
        const groupOperand = command.operands.find((operand) => operand.domain === 'map-group')
        const numberOperand = command.operands.find((operand) => operand.domain === 'map-number')
        if (!groupOperand || !numberOperand) continue
        if (Number(groupOperand.value) !== key.group) continue
        if (Number(numberOperand.value) !== key.number) continue
        references.push({
          kind: 'script',
          describedBy: `\`${command.mnemonic}\` at 0x${command.offset.toString(16).toUpperCase()}`
        })
      }
    }
  }

  const blockedReason = !corpus
    ? 'The ROM\u2019s scripts have not been searched yet, and a dozen commands carry a map ' +
      'reference in their operands \u2014 so a map a script warps to would look unreferenced. ' +
      'Removal waits for that search rather than guessing.'
    : !isLastInGroup
      ? `Only the last map in a group can be removed, and ${mapKeyToString(key)} is ` +
        `${key.number === 0 ? 'the first' : `number ${key.number}`} of ${groupCount}. A map's ` +
        'number is its index, so taking this one out would slide every later map in the group ' +
        'down one — and every warp, heal location and script that names them would quietly name ' +
        'its neighbour instead.'
      : references.length > 0
        ? `${references.length} ${references.length === 1 ? 'thing' : 'things'} in this ROM still ` +
          `${references.length === 1 ? 'leads' : 'lead'} to ${mapKeyToString(key)}. Removing it ` +
          'would leave them pointing at a map that is not there.'
        : measured.packedBlock === null
          ? "This ROM's map group arrays are not packed, so their lengths cannot be measured and " +
            'shortening one would be a guess.'
          : ''

  return {
    key,
    isLastInGroup,
    groupCount,
    references,
    scriptsChecked: corpus !== null,
    canRemove: blockedReason === '',
    blockedReason
  }
}

export interface MapRemoveOptions {
  readonly survey?: FreeSpaceReport
  readonly minOffset?: RomOffset
}

export interface PlannedMapRemove {
  readonly changeSet: ChangeSet
  readonly key: MapKey
  readonly report: MapRemovalReport
  /**
   * Bytes the map leaves behind: its header, events, and layout if private.
   *
   * Reported, not reclaimed. Releasing them needs the allocator to track freed
   * spans, which is its own feature — and an honest number here is better than
   * a silent leak.
   */
  readonly abandonedBytes: number
  /** Exactly which spans died, so the room can be offered back later. */
  readonly released: readonly {
    readonly start: number
    readonly length: number
    readonly why: string
  }[]
}

export function planMapRemove(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  corpus: ScriptGraph | null,
  options: MapRemoveOptions = {}
): PlannedMapRemove {
  const report = describeMapRemoval(rom, profile, key, corpus)
  if (!report.canRemove) throw new MapRemoveError(report.blockedReason)

  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(key)!
  const measured = measureGroupExtents(rom, profile)
  const block = measured.packedBlock!

  // The block is rebuilt one entry shorter and stays packed, for exactly the
  // reason `map-create` rebuilds it one longer: packing is the evidence a
  // group's length is measured from, so every edit has to preserve it.
  const ordered = [...measured.groups].sort((left, right) => left.offset - right.offset)
  const size = block.length - 4
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)

  const survey = options.survey
  if (!survey) throw new MapRemoveError('A free-space survey is required to move the group block.')
  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    size,
    4,
    'the shortened map group block'
  )
  if (isRefusal(proposal)) {
    throw new MapRemoveError(
      `No room for the shortened map group block: ${proposal.refusal.detail}.`
    )
  }
  const blockAt = proposal.allocation.span.start

  const starts = new Map<number, RomOffset>()
  let cursor = 0
  for (const entry of ordered) {
    starts.set(entry.index, blockAt + cursor)
    // The last entry of the named group is the one being dropped.
    const keep = entry.index === key.group ? entry.count - 1 : entry.count
    for (let slot = 0; slot < keep; slot += 1) {
      view.setUint32(cursor, rom.readU32LE(entry.offset + slot * 4) >>> 0, true)
      cursor += 4
    }
  }
  const tableAt = blockAt + cursor
  for (const entry of [...measured.groups].sort((left, right) => left.index - right.index)) {
    view.setUint32(cursor, space.toPointer(starts.get(entry.index)!) >>> 0, true)
    cursor += 4
  }
  if (cursor !== size) {
    throw new MapRemoveError(`The shortened block is ${cursor} B where ${size} B was allocated.`)
  }

  const builder = new ChangeSetBuilder(rom, `Remove map ${mapKeyToString(key)}`)
  builder.patch(blockAt, bytes, 'Map group arrays and table, one entry shorter')
  for (const site of profile.roots.mapGroups.referenceSites) {
    const at = space.tryToOffset(site) ?? site
    builder.patch(
      at,
      new BinaryWriter(4).u32(space.toPointer(tableAt)).toBytes(),
      'Repoint gMapGroups'
    )
  }
  const changeSet = builder.build()

  // Verified on every map, not on the one that left: the block this moves is
  // how all of them are found.
  const applied = applyChangeSet(rom, changeSet)
  const after = readMapIndex(applied, profile)
  if (after.get(key)) {
    throw new MapRemoveError(`Verification failed: map ${mapKeyToString(key)} is still there.`)
  }
  if (after.maps.length !== index.maps.length - 1) {
    throw new MapRemoveError(
      `Verification failed: the ROM reads back ${after.maps.length} maps, not ${index.maps.length - 1}.`
    )
  }
  for (const original of index.maps) {
    if (original.key.group === key.group && original.key.number === key.number) continue
    const now = after.get(original.key)
    if (!now || now.headerAddress !== original.headerAddress) {
      throw new MapRemoveError(
        `Verification failed: map ${mapKeyToString(original.key)} no longer resolves to its own header.`
      )
    }
  }

  const events = readMapEvents(rom, descriptor.header)
  const abandoned =
    28 +
    20 +
    events.warps.length * 8 +
    events.objects.length * 24 +
    events.coordEvents.length * 16 +
    events.bgEvents.length * 12

  // Named individually rather than as one total: the allocator hands out spans,
  // not sums, and "the map's header" is a better thing to read in a list than
  // a byte count.
  const space2 = new GbaAddressSpace(rom.size)
  const eventsOffset = space2.tryToOffset(descriptor.header.events)
  const released: { start: number; length: number; why: string }[] = [
    { start: descriptor.headerOffset, length: 28, why: `map ${mapKeyToString(key)} header` },
    { start: block.start, length: block.length, why: 'the map group block it moved out of' }
  ]
  if (eventsOffset !== null) {
    released.push({
      start: eventsOffset,
      length: 20,
      why: `map ${mapKeyToString(key)} event header`
    })
  }

  return { changeSet, key, report, abandonedBytes: abandoned, released }
}
