import type { RomImage, RomOffset } from '@gen3/rom-core'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { recogniseIdioms, type ScriptGraph } from '@gen3/rom-scripts'
import { readShops } from './mart-edit'
import { readLotteryPrizes, readPickupItems, readRarePickupItems } from './chance-tables'

/**
 * Every way the player can end up holding a given item.
 *
 * A different question from any editor here answers, and one no table can:
 * "where do I get a Rare Candy" is spread across five unrelated places — an NPC
 * script, a sparkle on the ground, a shop's stock, the Pickup roll, and the
 * lottery — and until now finding them meant knowing where to look in each.
 *
 * **The script half is discovery through the corpus graph, not a table read.**
 * Every command that names an item does so through an operand whose semantic
 * domain is `item`, so asking the graph for those finds `giveitem`,
 * `giveitem_hidden`, `addpcitem`, `bufferitemname` and anything else the
 * command table marks the same way — including commands added later, without
 * this module knowing their names. That is the same axis the shops editor used
 * to find `pokemart` lists, applied to a question about instances rather than
 * definitions.
 *
 * **What this deliberately does not claim.** A `checkitem` is not a source, so
 * commands are classified by what they do rather than lumped together, and the
 * ones that only *read* an item are reported as checks. An item behind a script
 * the root set never reaches is invisible here, exactly as it is to the flag
 * census. And a source being listed says the game *can* give the item, never
 * that any particular playthrough will.
 */

export type SourceKind =
  /** A script hands it over: `giveitem` and friends. */
  | 'script-gift'
  /** A sparkle on the ground — a bg event of the hidden-item kind. */
  | 'hidden-item'
  /** Stocked by a shop. */
  | 'shop'
  /** The Pickup ability's roll. */
  | 'pickup'
  /** A prize in the ID lottery. */
  | 'lottery'
  /** The script only inspects the item; it is not a way to get one. */
  | 'check'

/**
 * Statements that hand an item over rather than merely naming one.
 *
 * `giveitem` and `finditem` are **idioms**, not opcodes — two `setorcopyvar`s
 * and a `callstd` — so at the raw command level their item is a
 * `var-or-literal` operand and a domain filter never sees it. That is how the
 * single most common way an item reaches the player would have been missed
 * entirely, and why this reads the projected statements rather than the
 * commands underneath them.
 */
const GIVING = new Set(['additem', 'addpcitem', 'giveitem', 'finditem'])

export interface ItemSource {
  readonly itemId: number
  readonly kind: SourceKind
  /** Where it is: a map name, a shop's clerk, or the table's own name. */
  readonly where: string
  /** What it is: the command, or the reason it counts. */
  readonly detail: string
  readonly offset: RomOffset
  /** Quantity, when the command carried one. */
  readonly quantity: number | null
}

export interface ItemSourceIndex {
  readonly sources: readonly ItemSource[]
  /** Distinct items with at least one way of being obtained. */
  readonly obtainableItems: number
  readonly scriptsWalked: number
  readonly mapsRead: number
}

export function indexItemSources(
  rom: RomImage,
  profile: MapProfileDefinition,
  graph: ScriptGraph
): ItemSourceIndex {
  const sources: ItemSource[] = []

  // Which entry point owns each block, so a source reads as a place.
  const label = new Map<string, string>()
  for (const entry of graph.entryPoints) {
    if (entry.blockId === null) continue
    label.set(String(entry.blockId), entry.source.label ?? entry.source.kind)
  }
  const outgoing = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (edge.to === null) continue
    const from = String(edge.from)
    const list = outgoing.get(from)
    if (list) list.push(String(edge.to))
    else outgoing.set(from, [String(edge.to)])
  }
  const queue = [...label.keys()]
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!
    for (const next of outgoing.get(current) ?? []) {
      if (label.has(next)) continue
      label.set(next, label.get(current)!)
      queue.push(next)
    }
  }

  // 1. Scripts, read as projected statements so the idioms are visible.
  for (const block of graph.blocks.values()) {
    const where = label.get(String(block.id)) ?? `script at 0x${block.offset.toString(16)}`
    for (const statement of recogniseIdioms(block.commands)) {
      const giving = GIVING.has(statement.mnemonic)
      for (const argument of statement.args) {
        // An idiom's item argument is `var-or-literal`, because underneath it
        // is a `setorcopyvar` — so the key matters as much as the domain.
        const isItem =
          argument.domain === 'item' ||
          (giving && (argument.key === 'item' || argument.key === 'itemId'))
        if (!isItem || argument.value === 0) continue

        const quantity =
          statement.args.find((other) => other.key === 'amount' || other.key === 'quantity')
            ?.value ?? null

        sources.push({
          itemId: argument.value,
          kind: giving ? 'script-gift' : 'check',
          where,
          detail: statement.mnemonic,
          offset: statement.commandSpan[0] ?? block.offset,
          quantity: giving ? quantity : null
        })
      }
    }
  }

  // 2. Hidden items, which are map data and appear in no script at all.
  const index = readMapIndex(rom, profile)
  for (const map of index.maps) {
    const name = mapKeyToString(map.key)
    for (const bg of readMapEvents(rom, map.header).bgEvents) {
      if (bg.type !== 'hidden-item' || bg.itemId === 0) continue
      sources.push({
        itemId: bg.itemId,
        kind: 'hidden-item',
        where: name,
        detail: `hidden at ${bg.x}, ${bg.y}`,
        offset: bg.recordOffset,
        quantity: null
      })
    }
  }

  // 3. Shops — item shops only.
  //
  // `pokemartdecoration` stocks *decorations*, which are a separate id space:
  // decoration 68 is not item 68. Reading those as items put a Rare Candy in
  // the Lilycove decoration shop, which is the kind of wrong that looks right.
  for (const shop of readShops(rom, graph)) {
    if (shop.kind !== 'items') continue
    for (const itemId of shop.items) {
      sources.push({
        itemId,
        kind: 'shop',
        where: shop.references[0]?.source ?? `shop at 0x${shop.offset.toString(16)}`,
        detail: 'sold here',
        offset: shop.offset,
        quantity: null
      })
    }
  }

  // 4 and 5. The two roll tables, which are sources with no place attached.
  for (const roll of readPickupItems(rom).rolls) {
    if (roll.itemId === 0) continue
    sources.push({
      itemId: roll.itemId,
      kind: 'pickup',
      where: 'Pickup',
      detail: `common slot ${roll.index + 1}`,
      offset: roll.recordOffset,
      quantity: null
    })
  }
  for (const roll of readRarePickupItems(rom).rolls) {
    if (roll.itemId === 0) continue
    sources.push({
      itemId: roll.itemId,
      kind: 'pickup',
      where: 'Pickup',
      detail: `rare slot ${roll.index + 1}`,
      offset: roll.recordOffset,
      quantity: null
    })
  }
  for (const roll of readLotteryPrizes(rom).rolls) {
    if (roll.itemId === 0) continue
    sources.push({
      itemId: roll.itemId,
      kind: 'lottery',
      where: 'ID lottery',
      detail: `prize ${roll.index + 1}`,
      offset: roll.recordOffset,
      quantity: null
    })
  }

  const obtainable = new Set(
    sources.filter((source) => source.kind !== 'check').map((source) => source.itemId)
  )

  return {
    sources,
    obtainableItems: obtainable.size,
    scriptsWalked: graph.entryPoints.length,
    mapsRead: index.maps.length
  }
}

/** Every source for one item, gifts first and bare checks last. */
export function sourcesFor(index: ItemSourceIndex, itemId: number): readonly ItemSource[] {
  const rank: Record<SourceKind, number> = {
    'script-gift': 0,
    'hidden-item': 1,
    shop: 2,
    pickup: 3,
    lottery: 4,
    check: 5
  }
  return index.sources
    .filter((source) => source.itemId === itemId)
    .sort((left, right) => rank[left.kind] - rank[right.kind] || left.offset - right.offset)
}
