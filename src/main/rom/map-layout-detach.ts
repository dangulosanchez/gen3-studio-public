import { ChangeSetBuilder, applyChangeSet, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  decodeMapHeader,
  decodeMapLayout,
  layoutForMap,
  locateRoot,
  mapGridByteLength,
  measureLayoutTableExtent,
  mapKeyToString,
  readMapIndex,
  readMapLayoutTable,
  MAP_LAYOUT_SIZE,
  type MapKey,
  type MapLayoutTable,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import {
  AllocationSession,
  isRefusal,
  surveyFreeSpace,
  type ClaimedSpan,
  type DeclaredReference
} from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type Consumer,
  type MetadataPatch,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason
} from './owned-payload'

/**
 * Giving one map its own copy of a layout that several maps share.
 *
 * The third impact policy `owned-payload.ts` names and refuses:
 *
 * > `detach-not-implemented`: giving one consumer its own copy is the safe
 * > answer for a shared payload and is not implemented yet.
 *
 * Measured against a real Emerald: 143 of 518 maps share a layout with at least
 * one other, and the largest group is 17. Painting one already stops and makes
 * the caller acknowledge that all 17 change. Until now, acknowledging was the
 * only available answer.
 *
 * ## Why this is four writes and not one
 *
 * The obvious implementation — copy the grid, make a new `MapLayout`, repoint
 * the map header's `mapLayout` field — **does not work**, and fails silently in
 * the worst possible way: correct in the editor, unchanged in the game.
 *
 * `MapHeader` carries *two* references to its layout:
 *
 * ```
 * +0x00  const struct MapLayout *mapLayout
 * +0x12  u16 mapLayoutId
 * ```
 *
 * and `LoadCurrentMapData` in `src/overworld.c` throws the pointer away:
 *
 * ```c
 * gMapHeader = *Overworld_GetMapHeaderByGroupAndId(...);
 * gSaveBlock1Ptr->mapLayoutId = gMapHeader.mapLayoutId;
 * gMapHeader.mapLayout = GetMapLayout();   // gMapLayouts[mapLayoutId - 1]
 * ```
 *
 * So for the map the player is standing on, **the id is authoritative and the
 * pointer is ignored**. But the pointer is *not* dead: a neighbouring map reads
 * it directly through `GetMapHeaderFromConnection` to work out connection
 * geometry (`mapHeader->mapLayout->width`). Both fields matter, for different
 * readers, and they have to agree — vanilla has zero disagreements across all
 * 518 maps, which is the invariant this operation preserves.
 *
 * ## Why the layout table has to grow
 *
 * `mapLayoutId` indexes `gMapLayouts`, and all **441** of its slots are full.
 * 35 slot ids are referenced by no map header, but they are not free: script
 * commands call `SetCurrentMapLayout(id)` and the game compares ids against
 * constants such as `LAYOUT_BATTLE_FRONTIER_BATTLE_PYRAMID_FLOOR`, so an id no
 * *map* claims may still be claimed by *code*. Quietly reusing one would work
 * almost everywhere and break the Battle Pyramid.
 *
 * So the table grows by one slot. That is cheap here — 1,764 bytes and **two**
 * reference sites, against the encounter table's 2,500 bytes and thirteen — and
 * it is the same operation map creation will need, which is the other reason to
 * build it now.
 */

/** `const struct MapLayout *mapLayout`, the first field of a map header. */
const HEADER_LAYOUT_POINTER_OFFSET = 0x00

/** `u16 mapLayoutId`, which is what the running game actually resolves. */
const HEADER_LAYOUT_ID_OFFSET = 0x12

/** Where the grid pointer sits inside a `MapLayout`: width, height, border, map. */
const LAYOUT_MAP_POINTER_OFFSET = 12

export interface MapLayoutDetachRequest {
  readonly key: MapKey
}

export interface DetachedLayout {
  readonly changeSet: ChangeSet
  /** The id written into the map header, which is the new table length. */
  readonly layoutId: number
  /** The maps that keep the original, so the caller can say what stayed put. */
  readonly stillSharing: readonly MapKey[]
}

function refuse(reason: PayloadRefusalReason, detail: string): PayloadOutcome<MapLayoutTable> {
  return { refusal: { reason, detail, consumers: [] } }
}

/** Maps whose header points at the same `MapLayout` struct. */
export function mapsSharingLayout(
  maps: readonly { readonly key: MapKey; readonly header: { readonly layout: number } }[],
  layoutPointer: number
): MapKey[] {
  if (layoutPointer === 0) return []
  return maps
    .filter((descriptor) => descriptor.header.layout === layoutPointer)
    .map((descriptor) => descriptor.key)
}

export interface MapLayoutDetachOutcome {
  readonly outcome: PayloadOutcome<MapLayoutTable>
  /** Present only when the plan succeeded. */
  readonly detached: DetachedLayout | null
}

export function planMapLayoutDetach(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: MapLayoutDetachRequest,
  options: OwnedPayloadOptions
): MapLayoutDetachOutcome {
  const fail = (reason: PayloadRefusalReason, detail: string): MapLayoutDetachOutcome => ({
    outcome: refuse(reason, detail),
    detached: null
  })

  const space = new GbaAddressSpace(rom.size)
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    return fail('out-of-bounds', `Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const headerOffset = space.tryToOffset(descriptor.headerAddress)
  if (headerOffset === null) {
    return fail('out-of-bounds', `Map ${mapKeyToString(request.key)} has no readable header.`)
  }

  const sharing = mapsSharingLayout(index.maps, descriptor.header.layout)
  if (sharing.length <= 1) {
    return fail(
      'out-of-bounds',
      `Map ${mapKeyToString(request.key)} already has its layout to itself, so there is nothing ` +
        'to detach. Edit it directly.'
    )
  }

  const layouts = readMapLayoutTable(rom, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) {
    return fail('out-of-bounds', `Map ${mapKeyToString(request.key)} has no resolvable layout.`)
  }

  const layoutOffset = space.tryToOffset(descriptor.header.layout)
  const gridOffset = space.tryToOffset(layout.map)
  if (layoutOffset === null || gridOffset === null) {
    return fail('out-of-bounds', 'That layout does not address this ROM.')
  }

  const gridBytes = mapGridByteLength(layout)
  if (gridBytes <= 0 || gridOffset + gridBytes > rom.size) {
    return fail('out-of-bounds', `That layout's grid is ${gridBytes} B, which cannot be copied.`)
  }

  const root = profile.roots.mapLayouts
  const located = locateRoot(rom, root)
  if (located.offset === null) {
    return fail(
      'out-of-bounds',
      `The layout table could not be located: ${located.issues.map((i) => i.detail).join('; ')}`
    )
  }
  if (root.referenceSites.length === 0) {
    return fail(
      'out-of-bounds',
      'No reference sites are recorded for the layout table, so nothing could be repointed.'
    )
  }

  const stride = root.entryStride ?? 4
  // Measured from the ROM rather than taken from the profile, so a second
  // detach appends a second slot instead of computing the same id and
  // overwriting the first.
  const slots = measureLayoutTableExtent(rom, profile).entries
  const tableLength = slots * stride
  // Ids are one-based: GetMapLayout reads gMapLayouts[mapLayoutId - 1].
  const newLayoutId = slots + 1
  if (newLayoutId > 0xffff) {
    return fail('out-of-bounds', 'The layout table cannot grow past a u16 id.')
  }

  // The struct and its grid go in one allocation, so the struct's `map` field
  // names bytes that travel with it. Same shape as creating a connection list.
  const copy = new Uint8Array(MAP_LAYOUT_SIZE + gridBytes)
  copy.set(rom.readBytes(layoutOffset, MAP_LAYOUT_SIZE))
  copy.set(rom.readBytes(gridOffset, gridBytes), MAP_LAYOUT_SIZE)

  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })

  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    copy.length,
    4,
    `Detached layout for map ${mapKeyToString(request.key)}`
  )
  if (isRefusal(proposal)) {
    return fail(
      'no-space',
      `No room for a detached layout: ${proposal.refusal.detail}. Largest free run is ` +
        `${proposal.refusal.largestAvailable} B.`
    )
  }

  const copyAt = proposal.allocation.span.start
  // The border pointer is deliberately left shared. A border block is read-only
  // art with no per-map state, and vanilla shares them freely; copying one would
  // spend space to change nothing.
  copy.set(
    new BinaryWriter(4).u32(space.toPointer(copyAt + MAP_LAYOUT_SIZE)).toBytes(),
    LAYOUT_MAP_POINTER_OFFSET
  )

  // The table relocation must not be handed the bytes just taken. Declaring the
  // copy as a claim is how the two allocations are kept apart, because
  // `planOwnedPayload` opens its own session from the same survey.
  const claimed: ClaimedSpan[] = [
    ...(options.claimed ?? []),
    {
      span: { start: copyAt, length: copy.length },
      owner: `detached layout for map ${mapKeyToString(request.key)}`
    }
  ]

  const table = new Uint8Array(tableLength + stride)
  table.set(rom.readBytes(located.offset, tableLength))
  new BinaryWriter(4)
    .u32(space.toPointer(copyAt))
    .toBytes()
    .forEach((byte, at) => {
      table[tableLength + at] = byte
    })

  const owners: DeclaredReference[] = root.referenceSites.map((offset, position) => ({
    offset,
    describedBy: `gMapLayouts reference ${position + 1} of ${root.referenceSites.length}`
  }))

  // Both of the header's references to its layout move together. They disagree
  // nowhere in vanilla and must not start disagreeing here: the id is what the
  // player's own map resolves through, and the pointer is what a *neighbouring*
  // map reads for connection geometry.
  const metadata: MetadataPatch[] = [
    {
      offset: headerOffset + HEADER_LAYOUT_POINTER_OFFSET,
      bytes: new BinaryWriter(4).u32(space.toPointer(copyAt)).toBytes(),
      describedBy: `map ${mapKeyToString(request.key)} layout pointer`
    },
    {
      offset: headerOffset + HEADER_LAYOUT_ID_OFFSET,
      bytes: new BinaryWriter(2).u16(newLayoutId).toBytes(),
      describedBy: `map ${mapKeyToString(request.key)} layout id`
    }
  ]

  const consumer: Consumer = { id: 'map-layouts', describedBy: 'the map layout table' }

  // A word claiming to point into a table of fixed-stride entries, at an offset
  // the stride cannot produce, is not a reference to that table.
  //
  // In a real Emerald exactly one word trips this: 0x9A6914 holds 0x08481E49,
  // which is the table base plus 117 — an odd address no aligned pointer can
  // name. It is two adjacent Thumb instructions (`SUBS r1, r1, #1` and
  // `LSRS r0, r1, #1`) that read as a pointer when a 32-bit scan walks over
  // code. Without this the reference report blocks the relocation on a
  // coincidence, which is the report doing its job and the caller owing it an
  // answer — this is the answer, and it is a rule rather than an address.
  const knownNonReferenceOffsets = new Set(options.knownNonReferenceOffsets ?? [])
  if (options.pointerScan) {
    const into = options.pointerScan.referrersInto({ start: located.offset, length: tableLength })
    for (const match of into.matches) {
      if ((match.targetOffset - located.offset) % stride !== 0) {
        knownNonReferenceOffsets.add(match.offset)
      }
    }
  }

  const outcome = planOwnedPayload<MapLayoutTable>(
    rom,
    {
      source: { start: located.offset, length: tableLength },
      payload: table,
      owners,
      metadata,
      impact: {
        consumers: [consumer],
        requestedConsumer: consumer,
        // One table reached two ways, exactly as the encounter table is reached
        // thirteen ways. `exclusive` would move one pointer and leave the other
        // reading the old copy.
        policy: 'accepted-shared'
      },
      decode: (image) => readMapLayoutTable(image, profile),
      intended: layouts,
      differences: (intended, observed) => {
        const problems: string[] = []
        // Every existing slot must still resolve to the same struct: an id is an
        // index, so a shifted table renumbers the world.
        intended.layouts.forEach((entry, at) => {
          const now = observed.layouts[at]
          if (!entry || !now) return
          if (now.width !== entry.width || now.height !== entry.height || now.map !== entry.map) {
            problems.push(`layout ${at + 1} changed`)
          }
        })
        // `readMapLayoutTable` merges `locateRoot`'s warnings into its issues,
        // and relocating the table produces exactly one: "Relocated to X from
        // Y". That is this operation succeeding, not failing — it means the
        // anchor resolution followed the table to where it was put. Everything
        // else still counts.
        for (const issue of observed.issues) {
          if (issue.root === root.symbol && issue.detail.startsWith('Relocated to ')) continue
          problems.push(issue.detail)
        }
        return problems
      },
      describedBy: 'the map layout table'
    },
    {
      ...options,
      claimed,
      survey: undefined,
      knownNonReferenceOffsets,
      alignment: options.alignment ?? 4
    }
  )

  if ('refusal' in outcome) return { outcome, detached: null }

  // One ChangeSet, so the copy and the table that names it can never be applied
  // apart. The plan's own patches are re-stated rather than reconstructed.
  const builder = new ChangeSetBuilder(rom, `Detach map ${mapKeyToString(request.key)}'s layout`)
  builder.patch(copyAt, copy, `A private layout and grid for map ${mapKeyToString(request.key)}`)
  for (const patch of outcome.plan.changeSet.patches) {
    builder.patch(patch.offset, patch.after, patch.reason)
  }

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return fail('verification-failed', (error as Error).message)
  }

  // Read the whole claim back through the ordinary decoders: the map now has a
  // layout of its own, at a new id, with the same dimensions, and every map it
  // used to share with is untouched.
  const afterHeader = decodeMapHeader(candidate, headerOffset)
  if (afterHeader.layout === descriptor.header.layout) {
    return fail('verification-failed', 'The map still points at the layout it shared.')
  }
  if (candidate.readU16LE(headerOffset + HEADER_LAYOUT_ID_OFFSET) !== newLayoutId) {
    return fail('verification-failed', 'The map header kept its old layout id.')
  }

  const detachedLayout = decodeMapLayout(candidate, space.tryToOffset(afterHeader.layout) as number)
  if (detachedLayout.width !== layout.width || detachedLayout.height !== layout.height) {
    return fail(
      'verification-failed',
      `The detached layout read back as ${detachedLayout.width}x${detachedLayout.height}, not ` +
        `${layout.width}x${layout.height}.`
    )
  }

  const afterTable = readMapLayoutTable(candidate, profile)
  const resolved = afterTable.layouts[newLayoutId - 1]
  if (!resolved || resolved.map !== detachedLayout.map) {
    return fail(
      'verification-failed',
      `gMapLayouts[${newLayoutId - 1}] does not resolve to the detached layout, so the id and ` +
        'the pointer disagree.'
    )
  }

  const others = sharing.filter((key) => mapKeyToString(key) !== mapKeyToString(request.key))
  for (const key of others) {
    const stayed = readMapIndex(candidate, profile).get(key)
    if (!stayed || stayed.header.layout !== descriptor.header.layout) {
      return fail(
        'verification-failed',
        `Detaching moved map ${mapKeyToString(key)}, which should have kept the shared layout.`
      )
    }
  }

  return {
    outcome,
    detached: { changeSet, layoutId: newLayoutId, stillSharing: others }
  }
}
