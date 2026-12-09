import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { resolveStdScripts, walkScriptGraph } from '@gen3/rom-scripts'
import { indexItemSources, sourcesFor, type ItemSourceIndex } from './item-sources'
import { collectMapScriptRoots } from './script-roots'

const romPath = process.env['GEN3_EMERALD_ROM']

/** ITEM_RARE_CANDY and ITEM_MASTER_BALL, from `include/constants/items.h`. */
const RARE_CANDY = 68
const MASTER_BALL = 1

/**
 * Where an item comes from.
 *
 * The point of these expectations is that the five sources are genuinely
 * different mechanisms — a script, map data, a shop list, an ability roll and a
 * prize table — and a regression in any one of them would otherwise just look
 * like a slightly smaller number.
 */
describe.skipIf(!romPath)('item sources', () => {
  let index: ItemSourceIndex

  beforeAll(() => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const graph = walkScriptGraph(rom, collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts: resolveStdScripts(rom)
    })
    index = indexItemSources(rom, EMERALD_US_MAP_PROFILE, graph)
  }, 300_000)

  it('finds all five kinds of source', () => {
    const kinds = new Set(index.sources.map((source) => source.kind))
    expect([...kinds].sort()).toEqual(
      ['check', 'hidden-item', 'lottery', 'pickup', 'script-gift', 'shop'].sort()
    )
    expect(index.mapsRead).toBe(518)
    expect(index.obtainableItems).toBeGreaterThan(100)
  })

  it('answers where a Rare Candy comes from', () => {
    const sources = sourcesFor(index, RARE_CANDY)
    expect(sources.length).toBeGreaterThan(5)
    // It is given by scripts, lying on the ground, and in the Pickup roll.
    expect(sources.some((source) => source.kind === 'script-gift')).toBe(true)
    expect(sources.some((source) => source.kind === 'hidden-item')).toBe(true)
    expect(sources.some((source) => source.kind === 'pickup')).toBe(true)
  })

  it('knows the lottery is the only place a Master Ball is a prize', () => {
    const lottery = sourcesFor(index, MASTER_BALL).filter((source) => source.kind === 'lottery')
    expect(lottery.length).toBe(1)
    expect(lottery[0].where).toBe('ID lottery')
  })

  it('names the place, not the block address', () => {
    const gifts = index.sources.filter((source) => source.kind === 'script-gift')
    expect(gifts.length).toBeGreaterThan(50)
    // Entry labels carry a map key; a bare offset means the walk lost the owner.
    expect(gifts.filter((source) => source.where.startsWith('script at 0x')).length).toBeLessThan(
      gifts.length / 2
    )
  })

  it('does not count inspecting an item as a way to get one', () => {
    // `checkitem` names an item and gives nothing; counting it would make every
    // quest gate look like a source.
    const checks = index.sources.filter((source) => source.kind === 'check')
    expect(checks.length).toBeGreaterThan(0)
    expect(checks.every((source) => source.quantity === null)).toBe(true)

    const onlyChecked = new Set(checks.map((source) => source.itemId))
    for (const source of index.sources) {
      if (source.kind !== 'check') onlyChecked.delete(source.itemId)
    }
    // Some items are only ever inspected, and those are not obtainable.
    expect(onlyChecked.size).toBeGreaterThan(0)
  })

  it('does not read a decoration shop’s ids as item ids', () => {
    // `pokemartdecoration` stocks decorations, a separate id space: decoration
    // 68 is not item 68. Reading them as items put a Rare Candy in the Lilycove
    // decoration shop — wrong in a way that looks entirely plausible.
    const shopSources = index.sources.filter((source) => source.kind === 'shop')
    expect(shopSources.length).toBeGreaterThan(0)
    expect(shopSources.every((source) => source.detail === 'sold here')).toBe(true)

    // A Rare Candy is bought nowhere in Emerald.
    expect(sourcesFor(index, RARE_CANDY).some((source) => source.kind === 'shop')).toBe(false)
  })

  it('carries the quantity a gift hands over', () => {
    const withQuantity = index.sources.filter(
      (source) => source.kind === 'script-gift' && source.quantity !== null && source.quantity > 1
    )
    expect(withQuantity.length).toBeGreaterThan(0)
  })
})
