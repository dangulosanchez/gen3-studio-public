import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet, ChangeSetBuilder } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  CodeValueEditError,
  EMERALD_US_NEW_GAME_CODE_VALUES,
  planCodeRestore,
  planCodeValueEdit,
  readCodeRestores,
  readCodeValues
} from './new-game-code-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The opening's compiled immediates.
 *
 * Every number here was read out of the reference build's own instructions and
 * confirmed against `include/constants/map_groups.h`, `src/money.c` and
 * `include/constants/species.h`. A drift in any offset shows up as a value that
 * stopped matching, which is the point: these write into code, so being wrong
 * about them crashes a new game rather than showing a wrong number.
 */
describe.skipIf(!romPath)('new game code values', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads what retail compiled', () => {
    const values = readCodeValues(rom)
    const byId = new Map(values.map((entry) => [entry.id, entry]))

    // MAP_INSIDE_OF_TRUCK = (40 | (25 << 8)), so group 25 and number 40.
    expect(byId.get('starting-map-group')?.value).toBe(25)
    expect(byId.get('starting-map-number')?.value).toBe(40)
    // SetMoney(&gSaveBlock1Ptr->money, 3000)
    expect(byId.get('starting-money')?.value).toBe(3000)
    // SPECIES_LOTAD == 295
    expect(byId.get('birch-pokemon')?.value).toBe(295)

    expect(values.every((entry) => entry.blockedReason === null)).toBe(true)
    expect(values.every((entry) => !entry.sitesDisagree)).toBe(true)

    // Retail's call has no explicit landing tile, so there is nothing to show.
    expect(byId.has('starting-spawn-x')).toBe(false)
    expect(byId.has('starting-spawn-y')).toBe(false)
  })

  it('writes one byte for a map immediate, and only that byte', () => {
    const planned = planCodeValueEdit(rom, { id: 'starting-map-group', value: 0 })
    expect(planned.changeSet.changedByteCount).toBe(1)

    const after = readCodeValues(applyChangeSet(rom, planned.changeSet))
    expect(after.find((entry) => entry.id === 'starting-map-group')?.value).toBe(0)
    // The neighbouring immediate belongs to the same call and must not move.
    expect(after.find((entry) => entry.id === 'starting-map-number')?.value).toBe(40)
  })

  it('writes Birch’s Pokémon at both call sites at once', () => {
    // One site alone would release one species from a ball showing another.
    const planned = planCodeValueEdit(rom, { id: 'birch-pokemon', value: 25 })
    expect(planned.sites).toBe(2)
    expect(planned.changeSet.changedByteCount).toBe(8)

    const moved = applyChangeSet(rom, planned.changeSet)
    const after = readCodeValues(moved).find((entry) => entry.id === 'birch-pokemon')
    expect(after?.value).toBe(25)
    expect(after?.sitesDisagree).toBe(false)
  })

  it('keeps an edited ROM editable — the guard checks the code, not the value', () => {
    const once = applyChangeSet(
      rom,
      planCodeValueEdit(rom, { id: 'starting-money', value: 50 }).changeSet
    )
    expect(
      readCodeValues(once).find((entry) => entry.id === 'starting-money')?.blockedReason
    ).toBeNull()

    const twice = applyChangeSet(
      once,
      planCodeValueEdit(once, { id: 'starting-money', value: 9 }).changeSet
    )
    expect(readCodeValues(twice).find((entry) => entry.id === 'starting-money')?.value).toBe(9)
  })

  it('refuses when the instruction that owns the value has been recompiled', () => {
    // Overwrite the `ldr` that reaches the money literal. The literal itself is
    // untouched, so only the guard can catch this.
    const definition = EMERALD_US_NEW_GAME_CODE_VALUES.find(
      (entry) => entry.id === 'starting-money'
    )!
    const guard = definition.variants[0].sites[0].guards[0]
    const broken = applyChangeSet(
      rom,
      new ChangeSetBuilder(rom, 'recompiled')
        .patch(guard.offset, Uint8Array.of(0x00, 0x00), 'pretend a hack rebuilt new_game.c')
        .build()
    )

    const reading = readCodeValues(broken).find((entry) => entry.id === 'starting-money')
    expect(reading?.blockedReason).toMatch(/already changed|no longer/i)
    expect(() => planCodeValueEdit(broken, { id: 'starting-money', value: 1 })).toThrow(
      CodeValueEditError
    )
  })

  describe('the explicit-coordinates WarpToTruck rewrite', () => {
    /**
     * The shape older map tools (AdvanceMap's "change start map") leave
     * behind, byte-for-byte as found in a real hack: warp to map 1.1 landing
     * on (1, 4). The `bl`'s offset field shifts by exactly one halfword
     * (0xc6 → 0xc5) because every instruction after the window's start moved
     * by two bytes.
     */
    const rewritten = (): RomImage =>
      applyChangeSet(
        rom,
        new ChangeSetBuilder(rom, 'rewritten')
          .patch(
            0x08_4450,
            Uint8Array.of(
              0x01,
              0x22,
              0x52,
              0x42, // movs r2, #1 ; negs r2, r2
              0x04,
              0x20,
              0x00,
              0x90, // movs r0, #4 ; str r0, [sp]
              0x01,
              0x20,
              0x01,
              0x21, // movs r0, #1 ; movs r1, #1
              0x01,
              0x23,
              0x00,
              0xf0, // movs r3, #1 ; bl SetWarpDestination
              0xc5,
              0xfb,
              0x00,
              0xf0, // ... ; bl WarpIntoMap
              0xb9,
              0xfb,
              0x01,
              0xb0, // ... ; add sp, #4
              0x01,
              0xbc,
              0x00,
              0x47 // pop {r0} ; bx r0 — into retail's pad
            ),
            'what an older map tool wrote'
          )
          .build()
      )

    it('reads the immediates where the rewrite actually put them', () => {
      const byId = new Map(readCodeValues(rewritten()).map((entry) => [entry.id, entry]))

      expect(byId.get('starting-map-group')?.value).toBe(1)
      expect(byId.get('starting-map-group')?.blockedReason).toBeNull()
      expect(byId.get('starting-map-number')?.value).toBe(1)
      expect(byId.get('starting-map-number')?.blockedReason).toBeNull()
      // The landing tile only exists in this shape, and here it does exist.
      expect(byId.get('starting-spawn-x')?.value).toBe(1)
      expect(byId.get('starting-spawn-y')?.value).toBe(4)
    })

    it('writes each immediate at its shifted offset, one byte each', () => {
      const start = rewritten()
      const planned = planCodeValueEdit(start, { id: 'starting-map-group', value: 27 })
      expect(planned.changeSet.changedByteCount).toBe(1)

      const after = readCodeValues(applyChangeSet(start, planned.changeSet))
      const byId = new Map(after.map((entry) => [entry.id, entry]))
      expect(byId.get('starting-map-group')?.value).toBe(27)
      // Its neighbours in the same call must not move.
      expect(byId.get('starting-map-number')?.value).toBe(1)
      expect(byId.get('starting-spawn-x')?.value).toBe(1)
      expect(byId.get('starting-spawn-y')?.value).toBe(4)

      const movedSpawn = applyChangeSet(
        start,
        planCodeValueEdit(start, { id: 'starting-spawn-y', value: 50 }).changeSet
      )
      expect(
        readCodeValues(movedSpawn).find((entry) => entry.id === 'starting-spawn-y')?.value
      ).toBe(50)
    })

    it('offers restoring the warp to retail, and the restore round-trips', () => {
      const start = rewritten()
      const before = readCodeRestores(start).find((entry) => entry.id === 'warp-to-truck')
      expect(before?.state).toBe('edited')
      expect(before?.differingBytes).toBeGreaterThan(0)

      const restored = applyChangeSet(start, planCodeRestore(start, 'warp-to-truck').changeSet)
      expect(readCodeRestores(restored).find((entry) => entry.id === 'warp-to-truck')?.state).toBe(
        'retail'
      )
      // Byte-identical to what this test started from means truly retail.
      const byId = new Map(readCodeValues(restored).map((entry) => [entry.id, entry]))
      expect(byId.get('starting-map-group')?.value).toBe(25)
      expect(byId.get('starting-map-number')?.value).toBe(40)
      expect(byId.has('starting-spawn-x')).toBe(false)
    })

    it('still refuses a window matching neither shape', () => {
      const start = rewritten()
      const mangled = applyChangeSet(
        start,
        new ChangeSetBuilder(start, 'mangled')
          .patch(0x08_4450, Uint8Array.of(0x00, 0x00), 'pretend a hack rebuilt WarpToTruck')
          .build()
      )

      const byId = new Map(readCodeValues(mangled).map((entry) => [entry.id, entry]))
      expect(byId.get('starting-map-group')?.blockedReason).toMatch(/already changed|no longer/i)
      // A blocked reading carries no value for anything to mis-name a map from.
      expect(byId.get('starting-map-group')?.value).toBe(0)
      // The landing tile is not claimed to exist at all.
      expect(byId.has('starting-spawn-x')).toBe(false)
      expect(byId.has('starting-spawn-y')).toBe(false)
      expect(() => planCodeValueEdit(mangled, { id: 'starting-map-group', value: 1 })).toThrow(
        CodeValueEditError
      )
      // The restore refuses the same window for the same reason.
      const restore = readCodeRestores(mangled).find((entry) => entry.id === 'warp-to-truck')
      expect(restore?.state).toBe('unrecognized')
      expect(() => planCodeRestore(mangled, 'warp-to-truck')).toThrow(CodeValueEditError)
    })
  })

  describe('the truck ride’s handler task', () => {
    it('reads retail as retail and refuses a pointless restore', () => {
      const reading = readCodeRestores(rom).find((entry) => entry.id === 'truck-sequence-task')
      expect(reading?.state).toBe('retail')
      expect(() => planCodeRestore(rom, 'truck-sequence-task')).toThrow(CodeValueEditError)
    })

    it('restores a repointed handler literal to Task_HandleTruckSequence', () => {
      // The silence-the-truck edit found in a real hack: the CreateTask literal
      // pointed at CB2_LoadMap2 instead. The pool words around it are data the
      // edit never touches, which is what makes the site provable.
      const silenced = applyChangeSet(
        rom,
        new ChangeSetBuilder(rom, 'silenced')
          .patch(0x0f_b53c, Uint8Array.of(0xfd, 0x5f, 0x08, 0x08), 'repoint at CB2_LoadMap2')
          .build()
      )

      const reading = readCodeRestores(silenced).find((entry) => entry.id === 'truck-sequence-task')
      expect(reading?.state).toBe('edited')
      expect(reading?.differingBytes).toBe(3)

      const restored = applyChangeSet(
        silenced,
        planCodeRestore(silenced, 'truck-sequence-task').changeSet
      )
      expect(
        readCodeRestores(restored).find((entry) => entry.id === 'truck-sequence-task')?.state
      ).toBe('retail')
    })

    it('refuses when the pool around the literal is not retail', () => {
      const moved = applyChangeSet(
        rom,
        new ChangeSetBuilder(rom, 'moved')
          .patch(0x0f_b534, Uint8Array.of(0x00), 'pretend the pool moved')
          .build()
      )
      expect(
        readCodeRestores(moved).find((entry) => entry.id === 'truck-sequence-task')?.state
      ).toBe('unrecognized')
    })
  })

  it('refuses a value the instruction cannot hold', () => {
    // `movs rN, #imm8` has eight bits, and money is capped by SetMoney itself.
    expect(() => planCodeValueEdit(rom, { id: 'starting-map-group', value: 300 })).toThrow(
      CodeValueEditError
    )
    expect(() => planCodeValueEdit(rom, { id: 'starting-money', value: 1_000_000 })).toThrow(
      CodeValueEditError
    )
  })
})
