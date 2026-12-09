import type { DeclaredReference } from '@gen3/rom-alloc'
import { GBA_ROM_BASE, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  encodeMartList,
  MART_TERMINATOR,
  OPERAND_WIDTHS,
  readMartList,
  type MartList,
  type ScriptCommand,
  type ScriptGraph
} from '@gen3/rom-scripts'
import {
  planOwnedPayload,
  type Consumer,
  type OwnedPayloadOptions,
  type PayloadOutcome
} from './owned-payload'

/**
 * What the shops sell.
 *
 * A `pokemart` command carries a pointer and nothing else; the stock is a
 * zero-terminated run of `u16` item ids somewhere else entirely. The decoder
 * for that run has existed here for a while — what did not exist was any way to
 * find the runs, or to change one.
 *
 * **Finding them is the corpus graph's job, not a scan's.** Every mart pointer
 * in the game is an operand of a decoded command, and the walker already
 * records those as resource references with a semantic domain. Asking it for
 * `domain === 'mart'` returns every shop the map data can reach, with the
 * command that named it — which is also the thing a relocation would have to
 * rewrite. A byte scan for "runs of plausible item ids" would find hundreds of
 * false shops and give none of them an owner.
 *
 * **Two shops can be one list.** Several `pokemart` commands pointing at the
 * same address is ordinary — the Poké Mart in two towns often sells the same
 * things — so a shop is keyed by its address and carries every command that
 * names it. Editing one of those changes both, which is a fact about the ROM
 * rather than a limitation, and the plan says so before anything is written.
 *
 * ## Growing a shop
 *
 * Shortening or keeping the length writes over the old bytes and moves nothing.
 * Adding an item makes the payload longer than its span, so it goes through
 * `planOwnedPayload` like any other structure that grows: allocate, write,
 * repoint every command that named the old address, and re-read through
 * `readMartList` to prove the shop the domain intended is the shop the ROM now
 * has. The old bytes are left where they were, so anything this tool failed to
 * find still reads what it always read.
 */

export type ShopKind = 'items' | 'decorations'

/** Which command kinds name a stock list, and what kind of stock it is. */
const SHOP_MNEMONICS: ReadonlyMap<string, ShopKind> = new Map([
  ['pokemart', 'items'],
  ['pokemartdecoration', 'decorations'],
  ['pokemartdecoration2', 'decorations']
])

export interface ShopReference {
  /** Where the command starts. */
  readonly commandOffset: RomOffset
  /** Where its pointer operand is stored — the four bytes a move rewrites. */
  readonly pointerOffset: RomOffset
  readonly mnemonic: string
  /** The map or script the command belongs to, for naming the shop. */
  readonly source: string
}

export interface Shop {
  readonly offset: RomOffset
  readonly pointer: GbaPointer
  readonly kind: ShopKind
  readonly items: readonly number[]
  /** Encoded length including the terminator, when one was found. */
  readonly byteLength: number
  /** False when the list hit the entry cap or the end of the ROM first. */
  readonly terminated: boolean
  /** Every command that names this list. More than one means a shared shop. */
  readonly references: readonly ShopReference[]
}

/**
 * Labels every decoded block with an entry point that reaches it.
 *
 * A `pokemart` rarely sits in the block a map event points at — it is usually
 * two `goto`s deep — so the block's own offset is a poor name for a shop. One
 * multi-source breadth-first pass from every entry point at once gives each
 * block *an* owning entry, which is what "the Oldale Town clerk's shop" needs
 * and is O(V+E) rather than a walk per entry.
 */
function labelBlocks(graph: ScriptGraph): Map<string, string> {
  const labels = new Map<string, string>()
  const queue: string[] = []

  for (const entry of graph.entryPoints) {
    if (entry.blockId === null) continue
    const key = String(entry.blockId)
    if (labels.has(key)) continue
    labels.set(key, entry.source.label ?? entry.source.kind)
    queue.push(key)
  }

  const outgoing = new Map<string, string[]>()
  for (const edge of graph.edges) {
    if (edge.to === null) continue
    const from = String(edge.from)
    const list = outgoing.get(from)
    if (list) list.push(String(edge.to))
    else outgoing.set(from, [String(edge.to)])
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!
    const label = labels.get(current)!
    for (const next of outgoing.get(current) ?? []) {
      if (labels.has(next)) continue
      labels.set(next, label)
      queue.push(next)
    }
  }

  return labels
}

/** Where a command's pointer operand is stored, by walking its operand widths. */
function pointerOffsetOf(command: ScriptCommand, operandKey: string): RomOffset | null {
  // One byte of opcode, then each operand in declaration order.
  let cursor = command.offset + 1
  for (const operand of command.operands) {
    if (operand.key === operandKey) return cursor
    cursor += OPERAND_WIDTHS[operand.storage]
  }
  return null
}

/**
 * Every shop the map data reaches.
 *
 * Takes the corpus graph rather than building one, for the same reason the flag
 * census does: the walk is already paid for once per image.
 */
export function readShops(rom: RomImage, graph: ScriptGraph): readonly Shop[] {
  const labels = labelBlocks(graph)
  const byOffset = new Map<RomOffset, { kind: ShopKind; references: ShopReference[] }>()

  for (const resource of graph.resources) {
    if (resource.domain !== 'mart' || resource.offset === null) continue

    const block = graph.blocks.get(resource.blockId)
    if (!block) continue
    const command = block.commands.find((entry) => entry.offset === resource.commandOffset)
    const kind = command ? SHOP_MNEMONICS.get(command.mnemonic) : undefined
    if (!command || kind === undefined) continue

    const pointerOffset = pointerOffsetOf(command, resource.operandKey)
    if (pointerOffset === null) continue

    const reference: ShopReference = {
      commandOffset: resource.commandOffset,
      pointerOffset,
      mnemonic: command.mnemonic,
      source: labels.get(String(resource.blockId)) ?? `script at 0x${block.offset.toString(16)}`
    }

    const existing = byOffset.get(resource.offset)
    if (existing) existing.references.push(reference)
    else byOffset.set(resource.offset, { kind, references: [reference] })
  }

  const shops: Shop[] = []
  for (const [offset, found] of byOffset) {
    const list = readMartList(rom, offset)
    shops.push({
      offset,
      pointer: (GBA_ROM_BASE + offset) >>> 0,
      kind: found.kind,
      items: list.items,
      byteLength: list.length,
      terminated: list.terminated,
      // Stable order so a panel does not reshuffle between reads.
      references: [...found.references].sort((a, b) => a.pointerOffset - b.pointerOffset)
    })
  }

  return shops.sort((left, right) => left.offset - right.offset)
}

export class ShopEditError extends Error {}

export interface ShopEditRequest {
  /** Which shop, by the address its commands point at. */
  readonly offset: RomOffset
  readonly items: readonly number[]
  /**
   * Required when more than one command names this list.
   *
   * Editing a shared list changes every shop that uses it. Refusing without
   * this is the same rule the map domain applies to a shared layout: the tool
   * will not guess which one was meant.
   */
  readonly acceptShared?: boolean
}

export type ShopEditOutcome = PayloadOutcome<MartList>

/**
 * Rewrites a shop's stock.
 *
 * The item ids are validated as `u16` and the terminator is re-appended only if
 * the decode found one, so a list this tool read as unterminated — a decode
 * that ran off the end — is never silently given an ending it did not have.
 */
export function planShopEdit(
  rom: RomImage,
  graph: ScriptGraph,
  request: ShopEditRequest,
  options: OwnedPayloadOptions
): ShopEditOutcome {
  const shop = readShops(rom, graph).find((entry) => entry.offset === request.offset)
  if (!shop) {
    throw new ShopEditError(`No shop in this ROM is stocked from 0x${request.offset.toString(16)}`)
  }

  for (const item of request.items) {
    if (!Number.isInteger(item) || item < 0 || item > 0xffff) {
      throw new ShopEditError('An item id is a u16')
    }
    if (item === MART_TERMINATOR) {
      throw new ShopEditError('Item 0 ends the list, so it cannot be stocked')
    }
  }

  const intended: MartList = {
    offset: shop.offset,
    length: (request.items.length + (shop.terminated ? 1 : 0)) * 2,
    items: [...request.items],
    terminated: shop.terminated
  }

  const owners: readonly DeclaredReference[] = shop.references.map((reference) => ({
    offset: reference.pointerOffset,
    describedBy: `${reference.mnemonic} in ${reference.source}`
  }))

  const consumers: readonly Consumer[] = shop.references.map((reference) => ({
    id: `0x${reference.commandOffset.toString(16)}`,
    describedBy: `${reference.mnemonic} in ${reference.source}`
  }))

  return planOwnedPayload<MartList>(
    rom,
    {
      source: { start: shop.offset, length: shop.byteLength },
      payload: encodeMartList(intended),
      owners,
      impact: {
        consumers,
        requestedConsumer: consumers[0]!,
        policy: consumers.length > 1 && request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      decode: (image, at) => readMartList(image, at),
      intended,
      differences: (wanted, observed) => {
        const problems: string[] = []
        if (wanted.items.length !== observed.items.length) {
          problems.push(`stock length ${observed.items.length}, expected ${wanted.items.length}`)
        }
        wanted.items.forEach((item, index) => {
          const found = observed.items[index]
          if (found !== item) problems.push(`slot ${index} reads ${found}, expected ${item}`)
        })
        if (wanted.terminated !== observed.terminated) problems.push('terminator disagrees')
        return problems
      },
      describedBy: `shop at 0x${shop.offset.toString(16)}`
    },
    // Item ids are u16 and nothing loads the list a word at a time, so two is
    // the alignment the structure actually needs.
    { ...options, alignment: options.alignment ?? 2 }
  )
}
