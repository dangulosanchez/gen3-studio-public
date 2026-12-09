import type { RomImage, RomOffset } from '@gen3/rom-core'

/**
 * A shop's stock: `u16` item ids, terminated by zero.
 *
 * `pokemart` points at one of these, and until it is decoded a shop renders as
 * a bare pointer — the one thing about a shop a user actually wants to see is
 * what it sells.
 */
export const MART_TERMINATOR = 0x0000

/** A shop with more entries than this is not a shop. */
const MAX_ENTRIES = 64

export interface MartList {
  readonly offset: RomOffset
  /** Encoded length including the terminator, when one was found. */
  readonly length: number
  readonly items: readonly number[]
  /** False when the list hit the entry cap or the end of the ROM first. */
  readonly terminated: boolean
}

export function readMartList(rom: RomImage, offset: RomOffset): MartList {
  const items: number[] = []
  let cursor = offset

  for (let index = 0; index < MAX_ENTRIES; index += 1) {
    if (cursor + 2 > rom.size) {
      return { offset, length: cursor - offset, items, terminated: false }
    }

    const item = rom.readU16LE(cursor)
    cursor += 2

    if (item === MART_TERMINATOR) {
      return { offset, length: cursor - offset, items, terminated: true }
    }

    items.push(item)
  }

  return { offset, length: cursor - offset, items, terminated: false }
}

/** Re-encodes a list, appending the terminator only if the decode found one. */
export function encodeMartList(list: MartList): Uint8Array {
  const out = new Uint8Array((list.items.length + (list.terminated ? 1 : 0)) * 2)

  for (let index = 0; index < list.items.length; index += 1) {
    out[index * 2] = list.items[index] & 0xff
    out[index * 2 + 1] = (list.items[index] >>> 8) & 0xff
  }

  return out
}
