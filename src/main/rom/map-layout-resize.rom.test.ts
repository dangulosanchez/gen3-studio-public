import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  ConnectionDirection,
  EMERALD_US_MAP_PROFILE,
  decodeMapLayout,
  healLocationsOnMap,
  layoutForMap,
  layoutPointerAt,
  mapKeyToString,
  readGridAtOffset,
  readHealLocations,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  readMapLayoutTable,
  type MapConnection,
  type MapHeader,
  type MapKey,
  type MapLayout
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { createDocumentSession } from './document-sessions'
import { isPayloadRefusal, stageOwnedPayload, type OwnedPayloadOptions } from './owned-payload'
import { mapsSharingLayout, planMapLayoutResize } from './map-layout-resize'

/**
 * Resizing a map's layout grid in a real image.
 *
 * The layout table itself is what makes this the map domain's first growth
 * case rather than a copy of the learnset one: 518 maps resolve to 406
 * distinct layouts (measured 2026-08-11, allocator-spec.md §2.3), so most
 * layouts are shared and only a minority are safe to resize as `exclusive`.
 * A uniquely-owned layout and a shared one are both found by measurement
 * below, exactly as `learnset-edit.rom.test.ts` finds its sole-owner and
 * shared-pair fixtures.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('resizing a map layout in a clean Emerald', () => {
  let rom: RomImage
  let options: OwnedPayloadOptions
  /** A map whose layout nothing else shares. */
  let soleOwner: MapKey
  /** Two maps that share one layout. */
  let sharedPair: MapKey[]

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)

    options = {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(rom, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }

    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let sole: MapKey | null = null
    let shared: MapKey[] | null = null

    for (const descriptor of index.maps) {
      const consumers = mapsSharingLayout(index.maps, descriptor.header.layout)

      // A sole owner is only useful as a fixture if a trial resize actually
      // succeeds: some grids contain 4-byte-aligned bytes that coincidentally
      // read as pointers (allocator-spec.md §3.2/§4.2), and the classifier
      // correctly refuses those rather than guess. That is real, correct
      // behaviour on that map's data — it just means picking a different one.
      if (consumers.length === 1 && sole === null) {
        const trial = planMapLayoutResize(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: descriptor.key, width: 1, height: 1, policy: 'exclusive' },
          options
        )
        if (!isPayloadRefusal(trial)) sole = descriptor.key
      }
      if (consumers.length > 1 && shared === null) {
        shared = index.maps
          .filter((other) => other.header.layout === descriptor.header.layout)
          .map((other) => other.key)
      }
      if (sole !== null && shared !== null) break
    }

    if (sole === null) throw new Error('No exclusively owned, cleanly resizable layout found')
    soleOwner = sole
    sharedPair = shared ?? []
  })

  const currentLayout = (key: MapKey): ReturnType<typeof decodeMapLayout> => {
    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!
    const space = new GbaAddressSpace(rom.size)
    const layoutOffset = space.tryToOffset(
      layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, descriptor.header.layoutId)!
    )!
    return decodeMapLayout(rom, layoutOffset)
  }

  const gridDimensions = (key: MapKey): { width: number; height: number } => {
    const layout = currentLayout(key)
    return { width: layout.width, height: layout.height }
  }

  const currentGrid = (key: MapKey): ReturnType<typeof readGridAtOffset>['grid'] => {
    const layout = currentLayout(key)
    const gridOffset = new GbaAddressSpace(rom.size).tryToOffset(layout.map)!
    return readGridAtOffset(rom, gridOffset, layout.width, layout.height, 'mapGrid').grid
  }

  it('measures both a uniquely-owned and a shared layout, as expected', () => {
    expect(sharedPair.length).toBeGreaterThan(1)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    expect(mapsSharingLayout(index.maps, index.get(soleOwner)!.header.layout)).toHaveLength(1)
  })

  it('grows a uniquely-owned layout, repoints it, and reads back the new size', () => {
    const before = gridDimensions(soleOwner)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: soleOwner, width: before.width + 2, height: before.height + 1, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    expect(outcome.plan.observed.width).toBe(before.width + 2)
    expect(outcome.plan.observed.height).toBe(before.height + 1)
    // Every original cell survives at its original coordinate.
    const original = currentGrid(soleOwner)!
    for (let y = 0; y < before.height; y += 1) {
      for (let x = 0; x < before.width; x += 1) {
        expect(outcome.plan.observed.raw(x, y)).toBe(original.raw(x, y))
      }
    }
  })

  it('shrinks a uniquely-owned layout in place when the new grid fits in the old span', () => {
    const before = gridDimensions(soleOwner)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: soleOwner,
        width: Math.max(1, before.width - 2),
        height: before.height,
        policy: 'exclusive'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return
    expect(outcome.plan.strategy).toBe('in-place')
  })

  it('refuses a shared layout planned as exclusive, and names every map', () => {
    const [target] = sharedPair
    const before = gridDimensions(target)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: target, width: before.width + 1, height: before.height, policy: 'exclusive' },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.reason).toBe('unacknowledged-consumers')
    expect(outcome.refusal.consumers.map((c) => c.id).sort()).toEqual(
      [...sharedPair].map(mapKeyToString).sort()
    )
  })

  it('proceeds on a shared layout once the caller accepts every consumer changing', () => {
    const [target] = sharedPair
    const before = gridDimensions(target)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: target,
        width: before.width + 1,
        height: before.height,
        policy: 'accepted-shared'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return
    expect(outcome.plan.impact.consumers.length).toBeGreaterThan(1)
  })

  it('changes nothing outside the payload, the pointer, and the two dimension fields', () => {
    const before = gridDimensions(soleOwner)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: soleOwner, width: before.width + 3, height: before.height, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const beforeBytes = session.image.exportBytes()
    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    const afterBytes = session.image.exportBytes()

    const allowed = new Set<number>()
    const { destination } = outcome.plan
    for (let i = 0; i < destination.length; i += 1) allowed.add(destination.start + i)

    const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(soleOwner)!
    const layoutOffset = new GbaAddressSpace(rom.size).tryToOffset(
      layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, descriptor.header.layoutId)!
    )!
    // Width(0-3), height(4-7), and the map pointer(12-15). The border
    // pointer(8-11) sits between them and must stay untouched.
    for (let i = 0; i < 8; i += 1) allowed.add(layoutOffset + i)
    for (let i = 12; i < 16; i += 1) allowed.add(layoutOffset + i)

    const unexpected: number[] = []
    for (let i = 0; i < beforeBytes.length; i += 1) {
      if (beforeBytes[i] !== afterBytes[i] && !allowed.has(i)) unexpected.push(i)
    }
    expect(unexpected).toEqual([])
  })

  it('leaves the old grid bytes where they were, and restores on undo', () => {
    const before = gridDimensions(soleOwner)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: soleOwner, width: before.width + 4, height: before.height + 2, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()
    const { source } = outcome.plan
    const sourceBefore = session.image.readBytes(source.start, source.length)

    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    if (outcome.plan.strategy === 'relocated') {
      // §4.5: released, never blanked.
      expect(session.image.readBytes(source.start, source.length)).toEqual(sourceBefore)
    }
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })

  it('reads a resized grid back through the ordinary decoder at its new size', () => {
    const before = gridDimensions(soleOwner)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { key: soleOwner, width: before.width + 1, height: before.height + 1, policy: 'exclusive' },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)

    const descriptor = readMapIndex(session.image, EMERALD_US_MAP_PROFILE).get(soleOwner)!
    const layoutOffset = new GbaAddressSpace(session.image.size).tryToOffset(
      layoutPointerAt(session.image, EMERALD_US_MAP_PROFILE, descriptor.header.layoutId)!
    )!
    const layout = decodeMapLayout(session.image, layoutOffset)
    expect([layout.width, layout.height]).toEqual([before.width + 1, before.height + 1])

    const gridOffset = new GbaAddressSpace(session.image.size).tryToOffset(layout.map)!
    const { grid, issues } = readGridAtOffset(
      session.image,
      gridOffset,
      layout.width,
      layout.height,
      'mapGrid'
    )
    expect(issues).toEqual([])
    expect(grid?.cellCount).toBe((before.width + 1) * (before.height + 1))
  })
})

/**
 * Anchored resizes in a real image, on Mauville City (0.2): an exclusively
 * owned layout the harness already resizes, a heal location, and neighbours on
 * all four sides — so rows added on top must move its west and east offsets,
 * and Route 117's and Route 118's connections back by the opposite amount.
 */
describe.skipIf(!romPath)('anchoring a resize in a clean Emerald', () => {
  const mauville: MapKey = { group: 0, number: 2 }
  let rom: RomImage
  let options: OwnedPayloadOptions

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    options = {
      claimed,
      scriptOperandOffsets: collectScriptOperandOffsets(rom, {
        mapProfile: EMERALD_US_MAP_PROFILE
      }).offsets,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  })

  const headerOf = (image: RomImage, key: MapKey): MapHeader =>
    readMapIndex(image, EMERALD_US_MAP_PROFILE).get(key)!.header
  const sizeOf = (image: RomImage, key: MapKey): MapLayout =>
    layoutForMap(readMapLayoutTable(image, EMERALD_US_MAP_PROFILE), headerOf(image, key))!
  const eventsOf = (image: RomImage): number[][] => {
    const events = readMapEvents(image, headerOf(image, mauville))
    return [...events.objects, ...events.warps, ...events.coordEvents, ...events.bgEvents].map(
      (event) => [event.x, event.y]
    )
  }
  const healOf = (image: RomImage): number[][] =>
    healLocationsOnMap(readHealLocations(image, EMERALD_US_MAP_PROFILE), mauville).map((heal) => [
      heal.x,
      heal.y
    ])
  const connectionsOf = (image: RomImage, key: MapKey): readonly MapConnection[] =>
    readMapConnections(image, headerOf(image, key)).connections

  it('grows on top and on the left, carrying every event, the heal point and both halves of each seam', () => {
    const before = sizeOf(rom, mauville)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: mauville,
        width: before.width + 3,
        height: before.height + 2,
        policy: 'exclusive',
        anchor: 'bottom-right'
      },
      options
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()
    stageOwnedPayload(session, outcome.plan)
    session.applyChangeSet(outcome.plan.changeSet.id)
    const after = session.image

    // Known cells: the old top-left is now three right and two down.
    const oldGrid = readGridAtOffset(
      rom,
      new GbaAddressSpace(rom.size).tryToOffset(before.map)!,
      before.width,
      before.height,
      'mapGrid'
    ).grid!
    expect(outcome.plan.observed.raw(3, 2)).toBe(oldGrid.raw(0, 0))
    expect(outcome.plan.observed.raw(3 + 7, 2 + 5)).toBe(oldGrid.raw(7, 5))

    expect(eventsOf(after)).toEqual(eventsOf(rom).map(([x, y]) => [x + 3, y + 2]))
    expect(healOf(rom).length).toBeGreaterThan(0)
    expect(healOf(after)).toEqual(healOf(rom).map(([x, y]) => [x + 3, y + 2]))

    const nearAfter = connectionsOf(after, mauville)
    const sides = new Set<number>()
    connectionsOf(rom, mauville).forEach((connection, at) => {
      const delta =
        connection.direction === ConnectionDirection.West ||
        connection.direction === ConnectionDirection.East
          ? 2
          : 3
      expect(nearAfter[at].offset).toBe(connection.offset + delta)
      // The neighbour's way back moves the other way.
      const back = connectionsOf(rom, connection.destination).findIndex(
        (far) =>
          far.destination.group === mauville.group && far.destination.number === mauville.number
      )
      expect(connectionsOf(after, connection.destination)[back].offset).toBe(
        connectionsOf(rom, connection.destination)[back].offset - delta
      )
      sides.add(connection.direction)
    })
    expect(sides.has(ConnectionDirection.West) || sides.has(ConnectionDirection.East)).toBe(true)

    session.undo()
    expect(digest()).toBe(original)
  })

  it('refuses a crop that would push a person off the map, and names them', () => {
    const before = sizeOf(rom, mauville)
    const people = readMapEvents(rom, headerOf(rom, mauville)).objects
    const leftmost = people.reduce((best, person) => (person.x < best.x ? person : best))
    const at = people.indexOf(leftmost)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: mauville,
        width: before.width - (leftmost.x + 1),
        height: before.height,
        policy: 'exclusive',
        anchor: 'right'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toContain(`person ${at} at ${leftmost.x}, ${leftmost.y}`)
  })

  it('refuses to move the content of a shared layout, pointing at Detach', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const shared = index.maps.find(
      (descriptor) =>
        index.maps.filter((other) => other.header.layout === descriptor.header.layout).length > 1
    )!
    const before = sizeOf(rom, shared.key)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: shared.key,
        // Two, not one: a centred grow by one puts it all on the right, which
        // moves nothing and so is allowed on a shared layout.
        width: before.width + 2,
        height: before.height + 2,
        policy: 'accepted-shared',
        anchor: 'center'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toContain('Layout → Detach')
  })

  it('refuses to move events another map reads too, even on a layout of its own', () => {
    // Retail's contest halls each have their own layout but read one events
    // list; moving it for one hall moved every hall's people.
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const borrower = index.maps.find(
      (descriptor) =>
        index.maps.filter((other) => other.header.layout === descriptor.header.layout).length ===
          1 &&
        index.maps.filter((other) => other.header.events === descriptor.header.events).length > 1
    )!
    expect(borrower).toBeDefined()
    const before = sizeOf(rom, borrower.key)
    const outcome = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      {
        key: borrower.key,
        width: before.width + 2,
        height: before.height + 2,
        policy: 'exclusive',
        anchor: 'center'
      },
      options
    )

    expect(isPayloadRefusal(outcome)).toBe(true)
    if (!isPayloadRefusal(outcome)) return
    expect(outcome.refusal.detail).toContain('shares its events with')
  })

  it('writes exactly the original change for a top-left grow, anchor or none', () => {
    const before = sizeOf(rom, mauville)
    const request = {
      key: mauville,
      width: before.width + 2,
      height: before.height + 1,
      policy: 'exclusive' as const
    }
    const plain = planMapLayoutResize(rom, EMERALD_US_MAP_PROFILE, request, options)
    const anchored = planMapLayoutResize(
      rom,
      EMERALD_US_MAP_PROFILE,
      { ...request, anchor: 'top-left' },
      options
    )
    if (isPayloadRefusal(plain) || isPayloadRefusal(anchored)) throw new Error('refused')

    const shape = (patches: readonly { offset: number; after: Uint8Array }[]): unknown[] =>
      patches.map((patch) => [patch.offset, [...patch.after].join(',')])
    expect(shape(anchored.plan.changeSet.patches)).toEqual(shape(plain.plan.changeSet.patches))
  })
})
