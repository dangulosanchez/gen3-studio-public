import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage, RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type RootTable } from '@gen3/rom-maps'

/**
 * Three tables the game rolls dice against.
 *
 * What Pickup finds, where a roamer wanders, and what the lottery pays. Each is
 * a handful of bytes, none had a reader, and all three are things a hack tunes
 * early — Pickup because it is the closest thing Gen III has to a loot table,
 * the roamer because "I cannot find Latios" is a design problem, and the lottery
 * because a Master Ball is in it.
 *
 * **Pickup is two tables, not one, and the second is not "rare drops".** The
 * ability rolls `sPickupItems` by a level bracket; `sRarePickupItems` is the
 * uncommon result *within* the same roll. They are the same length in neither
 * count nor meaning — eighteen against eleven — so they are read as two lists
 * rather than as one table with a rarity column.
 *
 * **The roamer table is a graph, not a list.** Each row is one location set:
 * the first byte is a route the roamer can be on, and the rest are the routes
 * it may move to from there, padded with 0xFF. The last row is all 0xFF and
 * terminates it, which is why the game's own `NUM_LOCATION_SETS` is the array
 * count minus one. The map group is not stored at all — `ROAMER_MAP_GROUP` is a
 * compile-time 0 — so every route here is group 0, and a hack that moves its
 * routes elsewhere needs that constant patched rather than this table changed.
 *
 * Deliberately not here: `sPickupItemsLvl50` and `sPickupItemsLvlOpen`, which
 * are the Battle Pyramid's floor rewards despite the name, and the Game Corner
 * prizes, which are not a table at all — they live in the Mauville scripts as
 * `multichoice` menus and `giveitem` calls, so they are script edits.
 */

/** An unused slot in a roamer's location set. */
export const ROAMER_SLOT_EMPTY = 0xff
/** `ROAMER_MAP_GROUP` in `roamer.c` — a compile-time constant, not stored. */
export const ROAMER_MAP_GROUP = 0
/** Each set is one route plus up to five it can move to. */
export const ROAMER_SET_SIZE = 6

export const EMERALD_US_PICKUP_ITEMS: RootTable = {
  symbol: 'sPickupItems',
  baselineAddress: 0x0831c440,
  referenceSites: [0x5_5df4],
  byteLength: 36,
  entryStride: 2,
  entryCount: 18,
  description:
    'What the Pickup ability finds, as u16 item ids, chosen by a level bracket. Verified against the decompilation: POTION, ANTIDOTE, SUPER POTION, GREAT BALL.'
}

export const EMERALD_US_RARE_PICKUP_ITEMS: RootTable = {
  symbol: 'sRarePickupItems',
  baselineAddress: 0x0831c464,
  referenceSites: [0x5_5d2c],
  byteLength: 22,
  entryStride: 2,
  entryCount: 11,
  description:
    'The uncommon result of the same Pickup roll. Verified: HYPER POTION, NUGGET, KING’S ROCK, FULL RESTORE.'
}

export const EMERALD_US_ROAMER_LOCATIONS: RootTable = {
  symbol: 'sRoamerLocations',
  baselineAddress: 0x085cec30,
  referenceSites: [0x16_1cb8, 0x16_1d50, 0x16_1dd0],
  byteLength: 126,
  entryStride: ROAMER_SET_SIZE,
  // Twenty-one rows, of which the last is the all-0xFF terminator: the game's
  // own NUM_LOCATION_SETS is ARRAY_COUNT minus one.
  entryCount: 21,
  description:
    'Where a roaming Pokémon can be and where it may move next, one set per row, map numbers in group 0. Verified: set 0 begins on route 110 (map 25).'
}

export const EMERALD_US_LOTTERY_PRIZES: RootTable = {
  symbol: 'sLotteryPrizes',
  baselineAddress: 0x085e7080,
  referenceSites: [0x17_7730],
  byteLength: 8,
  entryStride: 2,
  entryCount: 4,
  description:
    'What the ID lottery pays, worst to best, by how many digits matched. Verified: PP UP, EXP SHARE, MAX REVIVE, MASTER BALL.'
}

/** How many matching digits each lottery prize needs, for a readable panel. */
export const LOTTERY_MATCH_LABELS = [
  'Two digits',
  'Three digits',
  'Four digits',
  'All five digits'
] as const

export interface ItemRoll {
  readonly index: number
  readonly recordOffset: RomOffset
  readonly itemId: number
}

export interface RoamerSet {
  readonly index: number
  readonly recordOffset: RomOffset
  /** The route the roamer can be on. */
  readonly route: number
  /** Routes it may move to, with empty slots dropped. */
  readonly moves: readonly number[]
  /** True for the all-0xFF row that ends the table. */
  readonly terminator: boolean
}

function readU16List(
  rom: RomImage,
  root: RootTable
): { readonly rolls: readonly ItemRoll[]; readonly issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { rolls: [], issues }

  const count = root.entryCount ?? Math.floor(root.byteLength / 2)
  const rolls: ItemRoll[] = []
  for (let index = 0; index < count; index += 1) {
    const recordOffset = located.offset + index * 2
    if (recordOffset + 2 > rom.size) break
    rolls.push({ index, recordOffset, itemId: rom.readU16LE(recordOffset) })
  }
  return { rolls, issues }
}

export function readPickupItems(
  rom: RomImage,
  root: RootTable = EMERALD_US_PICKUP_ITEMS
): ReturnType<typeof readU16List> {
  return readU16List(rom, root)
}

export function readRarePickupItems(
  rom: RomImage,
  root: RootTable = EMERALD_US_RARE_PICKUP_ITEMS
): ReturnType<typeof readU16List> {
  return readU16List(rom, root)
}

export function readLotteryPrizes(
  rom: RomImage,
  root: RootTable = EMERALD_US_LOTTERY_PRIZES
): ReturnType<typeof readU16List> {
  return readU16List(rom, root)
}

export function readRoamerLocations(
  rom: RomImage,
  root: RootTable = EMERALD_US_ROAMER_LOCATIONS
): { readonly sets: readonly RoamerSet[]; readonly issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { sets: [], issues }

  const stride = root.entryStride ?? ROAMER_SET_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const sets: RoamerSet[] = []

  for (let index = 0; index < count; index += 1) {
    const recordOffset = located.offset + index * stride
    if (recordOffset + stride > rom.size) break
    const row = Array.from({ length: stride }, (_, slot) => rom.readU8(recordOffset + slot))
    sets.push({
      index,
      recordOffset,
      route: row[0]!,
      moves: row.slice(1).filter((value) => value !== ROAMER_SLOT_EMPTY),
      terminator: row.every((value) => value === ROAMER_SLOT_EMPTY)
    })
  }

  return { sets, issues }
}

export class ChanceTableEditError extends Error {}

export type ItemRollTable = 'pickup' | 'rare-pickup' | 'lottery'

const ITEM_ROLL_ROOTS: Readonly<Record<ItemRollTable, RootTable>> = {
  pickup: EMERALD_US_PICKUP_ITEMS,
  'rare-pickup': EMERALD_US_RARE_PICKUP_ITEMS,
  lottery: EMERALD_US_LOTTERY_PRIZES
}

/**
 * Replaces one entry of a fixed-length item list.
 *
 * Every one of these arrays has its length compiled into the code that reads it
 * — `ARRAY_COUNT` in the Pickup roll, a digit count in the lottery — so entries
 * are rewritten and never added. Two bytes, no allocation, nothing to repoint.
 */
export function planItemRollEdit(
  rom: RomImage,
  request: { readonly table: ItemRollTable; readonly index: number; readonly itemId: number }
): { readonly changeSet: ChangeSet; readonly before: ItemRoll } {
  const root = ITEM_ROLL_ROOTS[request.table]
  if (!root) throw new ChanceTableEditError(`There is no table named ${request.table}`)

  const { rolls } = readU16List(rom, root)
  const before = rolls.find((entry) => entry.index === request.index)
  if (!before) {
    throw new ChanceTableEditError(`${root.symbol} has no entry ${request.index}`)
  }
  if (!Number.isInteger(request.itemId) || request.itemId < 0 || request.itemId > 0xffff) {
    throw new ChanceTableEditError('An item id is a u16')
  }

  return {
    changeSet: new ChangeSetBuilder(rom, `${root.symbol}[${request.index}]`)
      .patch(
        before.recordOffset,
        Uint8Array.of(request.itemId & 0xff, (request.itemId >>> 8) & 0xff),
        `${root.symbol}[${request.index}] = item ${request.itemId}`
      )
      .build(),
    before
  }
}

export interface RoamerSetEditRequest {
  readonly index: number
  readonly route: number
  /** Up to five; the row is padded to six with 0xFF. */
  readonly moves: readonly number[]
}

/**
 * Rewrites one roamer location set.
 *
 * Six bytes over an existing row. The terminator row is refused: blanking it
 * would make `NUM_LOCATION_SETS` count a row of 0xFF as a real destination and
 * send the roamer to map 255.
 */
export function planRoamerSetEdit(
  rom: RomImage,
  request: RoamerSetEditRequest,
  root: RootTable = EMERALD_US_ROAMER_LOCATIONS
): { readonly changeSet: ChangeSet; readonly before: RoamerSet } {
  const { sets } = readRoamerLocations(rom, root)
  const before = sets.find((entry) => entry.index === request.index)
  if (!before) throw new ChanceTableEditError(`This ROM has no roamer set ${request.index}`)
  if (before.terminator) {
    throw new ChanceTableEditError(
      'That row is the table’s terminator. Writing a route into it would make the game treat it as a destination and send the roamer to map 255.'
    )
  }

  const stride = root.entryStride ?? ROAMER_SET_SIZE
  if (request.moves.length > stride - 1) {
    throw new ChanceTableEditError(`A set holds at most ${stride - 1} destinations`)
  }
  for (const value of [request.route, ...request.moves]) {
    if (!Number.isInteger(value) || value < 0 || value > 0xfe) {
      throw new ChanceTableEditError('A map number is a byte, and 0xFF marks an empty slot')
    }
  }

  const row = new Uint8Array(stride).fill(ROAMER_SLOT_EMPTY)
  row[0] = request.route
  request.moves.forEach((value, slot) => {
    row[slot + 1] = value
  })

  return {
    changeSet: new ChangeSetBuilder(rom, `Roamer location set ${request.index}`)
      .patch(before.recordOffset, row, `sRoamerLocations[${request.index}]`)
      .build(),
    before
  }
}
