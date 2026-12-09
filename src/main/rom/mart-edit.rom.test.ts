import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { resolveStdScripts, walkScriptGraph, type ScriptGraph } from '@gen3/rom-scripts'
import { collectClaimedSpans } from './claimed-spans'
import { isPayloadRefusal } from './owned-payload'
import { planShopEdit, readShops, ShopEditError, type Shop } from './mart-edit'
import { collectMapScriptRoots } from './script-roots'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * What the shops sell.
 *
 * The counts here are measurements of a clean Emerald, not guesses: if the
 * command table, the walker, or the mart decoder drifts, the number of shops
 * found is the first thing to move.
 */
describe.skipIf(!romPath)('shops', () => {
  let rom: RomImage
  let graph: ScriptGraph
  let shops: readonly Shop[]
  let options: Parameters<typeof planShopEdit>[3]

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    graph = walkScriptGraph(rom, collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts: resolveStdScripts(rom)
    })
    shops = readShops(rom, graph)

    const claimed = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    options = {
      claimed,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }, 300_000)

  it('finds the shops through the script graph, with their stock decoded', () => {
    expect(shops.length).toBeGreaterThan(20)
    expect(shops.every((shop) => shop.items.length > 0)).toBe(true)
    expect(shops.every((shop) => shop.terminated)).toBe(true)
  })

  it('names each shop by a script that reaches it, not by its address', () => {
    expect(shops.every((shop) => shop.references.length > 0)).toBe(true)
    expect(shops.some((shop) => /\d+\.\d+/.test(shop.references[0].source))).toBe(true)
  })

  it('separates item shops from decoration shops', () => {
    expect(shops.some((shop) => shop.kind === 'items')).toBe(true)
    expect(shops.some((shop) => shop.kind === 'decorations')).toBe(true)
  })

  it('gives every vanilla list exactly one owning command', () => {
    // Measured, not assumed. Sharing one stock list between two `pokemart`
    // commands is possible and the editing path handles it — but a clean
    // Emerald never does it, and the two shops a single clerk owns are two
    // separate lists (the pre- and post-badge stock), not one shared one.
    expect(shops.every((shop) => shop.references.length === 1)).toBe(true)

    const byClerk = new Map<string, number>()
    for (const shop of shops) {
      const source = shop.references[0].source
      byClerk.set(source, (byClerk.get(source) ?? 0) + 1)
    }
    expect([...byClerk.values()].some((count) => count > 1)).toBe(true)
  })

  it('points at the four bytes a move would rewrite', () => {
    for (const shop of shops) {
      for (const reference of shop.references) {
        expect(rom.readU32LE(reference.pointerOffset) >>> 0).toBe(shop.pointer)
      }
    }
  })

  it('changes an item in place when the length does not grow', () => {
    const shop = shops.find((entry) => entry.kind === 'items' && entry.references.length === 1)!
    const items = [...shop.items]
    items[0] = 13

    const outcome = planShopEdit(rom, graph, { offset: shop.offset, items }, options)
    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('in-place')
    const after = readShops(applyChangeSet(rom, outcome.plan.changeSet), graph)
    expect(after.find((entry) => entry.offset === shop.offset)?.items[0]).toBe(13)
  })

  it('drops an item without moving the list', () => {
    const shop = shops.find(
      (entry) => entry.kind === 'items' && entry.references.length === 1 && entry.items.length > 2
    )!
    const items = shop.items.slice(0, -1)

    const outcome = planShopEdit(rom, graph, { offset: shop.offset, items }, options)
    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('in-place')
    const after = readShops(applyChangeSet(rom, outcome.plan.changeSet), graph)
    expect(after.find((entry) => entry.offset === shop.offset)?.items).toEqual(items)
  })

  it('relocates and repoints when a shop gains an item', () => {
    const shop = shops.find((entry) => entry.kind === 'items' && entry.references.length === 1)!
    const items = [...shop.items, 13]

    const outcome = planShopEdit(rom, graph, { offset: shop.offset, items }, options)
    expect(isPayloadRefusal(outcome)).toBe(false)
    if (isPayloadRefusal(outcome)) return

    expect(outcome.plan.strategy).toBe('relocated')
    expect(outcome.plan.destination.start).not.toBe(shop.offset)

    // The command now names the new address, and reading through it finds the
    // longer stock — which is the only thing that proves the repoint landed.
    const moved = applyChangeSet(rom, outcome.plan.changeSet)
    expect(moved.readU32LE(shop.references[0].pointerOffset) >>> 0).not.toBe(shop.pointer)

    const after = readShops(
      moved,
      walkScriptGraph(moved, collectMapScriptRoots(moved, EMERALD_US_MAP_PROFILE), {
        maxBlocks: 65536,
        stdScripts: resolveStdScripts(moved)
      })
    )
    const relocated = after.find((entry) => entry.offset === outcome.plan.destination.start)
    expect(relocated?.items).toEqual(items)
  })

  it('refuses to stock item zero, which ends the list', () => {
    const shop = shops[0]
    expect(() =>
      planShopEdit(rom, graph, { offset: shop.offset, items: [13, 0, 14] }, options)
    ).toThrow(ShopEditError)
  })

  it('finds every shop in the game, counted', () => {
    // A number rather than a lower bound, because this is the measurement that
    // says the walker still reaches every clerk in Hoenn.
    expect(shops.length).toBe(37)
    expect(shops.filter((shop) => shop.kind === 'items').length).toBe(27)
    expect(shops.filter((shop) => shop.kind === 'decorations').length).toBe(10)
  })
})
