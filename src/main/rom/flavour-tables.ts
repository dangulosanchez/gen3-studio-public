import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage, RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type RootTable } from '@gen3/rom-maps'
import { decodeGen3Text, encodeGen3Text, Gen3TextError } from '@gen3/rom-text'

/**
 * Berries and natures — two small tables that shape how a hack plays.
 *
 * Berry *trees* have been visible in scripts for a while; what a berry **is**
 * had no reader at all, so growth time, yield, and the five flavours that drive
 * Pokéblocks and contests were unreachable. Natures are the other half of the
 * same story: the stat table is what every "+10% Attack" in the game comes from
 * and it is twenty-five rows of five signed bytes.
 *
 * **`struct Berry` is 27 bytes of fields in a 28-byte stride.** Two pointers
 * inside it force four-byte alignment, so the record is padded — read at 27 and
 * every berry after the first is shifted by one and the names turn to noise.
 * That is the third table in this project whose declared size differs from the
 * one the array actually steps (`sHealLocations` 6 against 8,
 * `gTrainerMoneyTable` 2 against 4), which is enough of a pattern to say
 * plainly: measure the stride, never take it from the header.
 *
 * The two description pointers are read but not offered here. They are ordinary
 * relocatable strings, which means the Text Search panel already edits them and
 * doing it twice would be two paths to the same bytes.
 */

/** `u8 name[7]`, then fields, then one byte of padding to a four-byte stride. */
export const BERRY_SIZE = 28
/** `BERRY_NAME_LENGTH + 1`, terminator-padded like every fixed-width name. */
export const BERRY_NAME_LENGTH = 7

export const EMERALD_US_BERRIES: RootTable = {
  symbol: 'gBerries',
  baselineAddress: 0x0858a670,
  referenceSites: [0x2_1ca4],
  byteLength: 1204,
  // Measured. The struct's fields total 27; the two `const u8 *` descriptions
  // align the record to four, so the array steps 28 and 1204 / 28 == 43.
  entryStride: BERRY_SIZE,
  entryCount: 43,
  description:
    'Every berry: name, firmness, size, yield, growth time, the five contest flavours, and smoothness. Verified against the decompilation — berry 0 is CHERI, soft, 2.0cm, 10 spicy, smoothness 25.'
}

export const EMERALD_US_NATURE_STATS: RootTable = {
  symbol: 'gNatureStatTable',
  baselineAddress: 0x0831e818,
  referenceSites: [0x6_d914, 0x19_2bb0, 0x19_2d00],
  byteLength: 125,
  entryStride: 5,
  entryCount: 25,
  description:
    'Twenty-five natures by five signed bytes — Attack, Defense, Speed, Sp. Attack, Sp. Defense — where +1 is the 10% rise and -1 the 10% fall. Verified: HARDY is all zeroes, LONELY is +Attack / -Defense.'
}

/**
 * Nature names in id order, from `include/constants/pokemon.h`.
 *
 * There is no name table in the ROM for these — the game builds them from a
 * text bank the Pokédex uses — so they are the reference build's constants
 * rather than something read from the open image, and a hack that reordered
 * natures would need its own list.
 */
export const NATURE_NAMES = [
  'Hardy',
  'Lonely',
  'Brave',
  'Adamant',
  'Naughty',
  'Bold',
  'Docile',
  'Relaxed',
  'Impish',
  'Lax',
  'Timid',
  'Hasty',
  'Serious',
  'Jolly',
  'Naive',
  'Modest',
  'Mild',
  'Quiet',
  'Bashful',
  'Rash',
  'Calm',
  'Gentle',
  'Sassy',
  'Careful',
  'Quirky'
] as const

/** The order the five columns are stored in, which is not the summary screen's. */
export const NATURE_STATS = ['Attack', 'Defense', 'Speed', 'Sp. Attack', 'Sp. Defense'] as const

/** `firmness` is an index into this; the game shows the word, not the number. */
export const BERRY_FIRMNESS = [
  'Unknown',
  'Very soft',
  'Soft',
  'Hard',
  'Very hard',
  'Super hard'
] as const

export interface Berry {
  readonly id: number
  readonly recordOffset: RomOffset
  readonly name: string
  readonly firmness: number
  /** Tenths of a centimetre, as the Berry Master reports it. */
  readonly size: number
  readonly maxYield: number
  readonly minYield: number
  /** Hours per growth stage; a berry passes through four of them. */
  readonly stageDuration: number
  readonly spicy: number
  readonly dry: number
  readonly sweet: number
  readonly bitter: number
  readonly sour: number
  readonly smoothness: number
}

export interface NatureStats {
  readonly id: number
  readonly recordOffset: RomOffset
  /** Five signed bytes, in `NATURE_STATS` order. */
  readonly modifiers: readonly number[]
}

export function readBerries(
  rom: RomImage,
  root: RootTable = EMERALD_US_BERRIES
): { readonly berries: readonly Berry[]; readonly issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { berries: [], issues }

  const stride = root.entryStride ?? BERRY_SIZE
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const berries: Berry[] = []

  for (let id = 0; id < count; id += 1) {
    const recordOffset = located.offset + id * stride
    if (recordOffset + stride > rom.size) break
    berries.push({
      id,
      recordOffset,
      name: decodeGen3Text(rom.readBytes(recordOffset, BERRY_NAME_LENGTH)),
      firmness: rom.readU8(recordOffset + 7),
      size: rom.readU16LE(recordOffset + 8),
      maxYield: rom.readU8(recordOffset + 10),
      minYield: rom.readU8(recordOffset + 11),
      // 12 and 16 are the two description pointers, edited through Text Search.
      stageDuration: rom.readU8(recordOffset + 20),
      spicy: rom.readU8(recordOffset + 21),
      dry: rom.readU8(recordOffset + 22),
      sweet: rom.readU8(recordOffset + 23),
      bitter: rom.readU8(recordOffset + 24),
      sour: rom.readU8(recordOffset + 25),
      smoothness: rom.readU8(recordOffset + 26)
    })
  }

  return { berries, issues }
}

export function readNatureStats(
  rom: RomImage,
  root: RootTable = EMERALD_US_NATURE_STATS
): { readonly natures: readonly NatureStats[]; readonly issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { natures: [], issues }

  const stride = root.entryStride ?? 5
  const count = root.entryCount ?? Math.floor(root.byteLength / stride)
  const natures: NatureStats[] = []

  for (let id = 0; id < count; id += 1) {
    const recordOffset = located.offset + id * stride
    if (recordOffset + stride > rom.size) break
    natures.push({
      id,
      recordOffset,
      // Signed: -1 is the 10% fall, and reading it unsigned makes it 255.
      modifiers: Array.from({ length: stride }, (_, index) => rom.readS8(recordOffset + index))
    })
  }

  return { natures, issues }
}

export class FlavourTableEditError extends Error {}

export interface BerryEditRequest {
  readonly id: number
  readonly name?: string
  readonly firmness?: number
  readonly size?: number
  readonly maxYield?: number
  readonly minYield?: number
  readonly stageDuration?: number
  readonly spicy?: number
  readonly dry?: number
  readonly sweet?: number
  readonly bitter?: number
  readonly sour?: number
  readonly smoothness?: number
}

/** The single-byte fields, so the writer stays a table rather than a cascade. */
type BerryByteField =
  | 'firmness'
  | 'maxYield'
  | 'minYield'
  | 'stageDuration'
  | 'spicy'
  | 'dry'
  | 'sweet'
  | 'bitter'
  | 'sour'
  | 'smoothness'

const BERRY_BYTE_FIELDS: ReadonlyMap<BerryByteField, number> = new Map([
  ['firmness', 7],
  ['maxYield', 10],
  ['minYield', 11],
  ['stageDuration', 20],
  ['spicy', 21],
  ['dry', 22],
  ['sweet', 23],
  ['bitter', 24],
  ['sour', 25],
  ['smoothness', 26]
])

export function planBerryEdit(
  rom: RomImage,
  request: BerryEditRequest,
  root: RootTable = EMERALD_US_BERRIES
): { readonly changeSet: ChangeSet; readonly before: Berry } {
  const { berries } = readBerries(rom, root)
  const before = berries.find((entry) => entry.id === request.id)
  if (!before) throw new FlavourTableEditError(`This ROM has no berry ${request.id}`)

  const builder = new ChangeSetBuilder(rom, `Berry ${before.name.trim() || request.id}`)
  let changed = false

  if (request.name !== undefined && request.name !== before.name) {
    let encoded: Uint8Array
    try {
      encoded = encodeGen3Text(request.name, { fixedLength: BERRY_NAME_LENGTH })
    } catch (error) {
      throw new FlavourTableEditError(
        error instanceof Gen3TextError ? error.message : String(error)
      )
    }
    builder.patch(before.recordOffset, encoded, `gBerries[${request.id}] name`)
    changed = true
  }

  if (request.size !== undefined && request.size !== before.size) {
    if (!Number.isInteger(request.size) || request.size < 0 || request.size > 0xffff) {
      throw new FlavourTableEditError('A berry size is a u16')
    }
    builder.patch(
      before.recordOffset + 8,
      Uint8Array.of(request.size & 0xff, (request.size >>> 8) & 0xff),
      `gBerries[${request.id}] size`
    )
    changed = true
  }

  for (const [field, offset] of BERRY_BYTE_FIELDS) {
    const value = request[field]
    if (value === undefined || value === before[field]) continue
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
      throw new FlavourTableEditError(`${String(field)} is a single byte`)
    }
    builder.patch(
      before.recordOffset + offset,
      Uint8Array.of(value),
      `gBerries[${request.id}] ${String(field)}`
    )
    changed = true
  }

  if (!changed) throw new FlavourTableEditError('Nothing to change')
  return { changeSet: builder.build(), before }
}

export interface NatureEditRequest {
  readonly id: number
  /** Five values in `NATURE_STATS` order, each -128 to 127. */
  readonly modifiers: readonly number[]
}

/**
 * Rewrites one nature's five modifiers.
 *
 * The game reads these as `+1` and `-1` and turns them into 110% and 90%, so
 * anything outside that pair is not a bigger boost — `ModifyStatByNature`
 * switches on the value and treats everything else as no change. Values are
 * accepted anyway, because a hack that has patched that function is exactly the
 * hack that would want them, and refusing would be guessing about code this
 * module has not looked at.
 */
export function planNatureEdit(
  rom: RomImage,
  request: NatureEditRequest,
  root: RootTable = EMERALD_US_NATURE_STATS
): { readonly changeSet: ChangeSet; readonly before: NatureStats } {
  const { natures } = readNatureStats(rom, root)
  const before = natures.find((entry) => entry.id === request.id)
  if (!before) throw new FlavourTableEditError(`This ROM has no nature ${request.id}`)

  if (request.modifiers.length !== before.modifiers.length) {
    throw new FlavourTableEditError(
      `A nature has ${before.modifiers.length} modifiers, not ${request.modifiers.length}`
    )
  }
  for (const value of request.modifiers) {
    if (!Number.isInteger(value) || value < -128 || value > 127) {
      throw new FlavourTableEditError('A nature modifier is a signed byte')
    }
  }

  const bytes = Uint8Array.from(request.modifiers.map((value) => value & 0xff))
  return {
    changeSet: new ChangeSetBuilder(rom, `Nature ${request.id}`)
      .patch(before.recordOffset, bytes, `gNatureStatTable[${request.id}]`)
      .build(),
    before
  }
}
