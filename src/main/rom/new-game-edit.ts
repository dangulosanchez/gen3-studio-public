import type { DeclaredReference } from '@gen3/rom-alloc'
import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GBA_ROM_BASE, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue, type RootTable } from '@gen3/rom-maps'
import { measureStringStrictly } from './text-index'
import { decodeGen3Text, decodeGen3TextForDisplay } from '@gen3/rom-text'

/**
 * The first five minutes of the game.
 *
 * Everything a new save touches before the player can walk: the three starters
 * in Birch's bag, the speech he gives, and the twenty preset names each gender
 * is offered. It is the most-edited part of any hack and, until now, the least
 * reachable part of this tool — none of it hangs off a script or a table the
 * catalogue knows, so nothing could see it.
 *
 * **What is data here, and what is not.** The starters are a three-entry array
 * and the speech is ordinary text, so both are edited exactly like any other
 * table row or string. Three neighbouring things in `new_game.c` are *not*:
 *
 * - the starting map is `SetWarpDestination(MAP_GROUP(MAP_INSIDE_OF_TRUCK), …)`,
 *   two immediates inside `WarpToTruck`;
 * - the starting money is `SetMoney(&gSaveBlock1Ptr->money, 3000)`;
 * - the Pokémon Birch releases during the speech is `SPECIES_LOTAD`, an
 *   immediate in two separate call sites in `main_menu.c`.
 *
 * Each is code, so each is engine-patch work rather than an edit to this
 * screen, and the panel says so rather than offering a field that would write
 * bytes nothing reads.
 */

/**
 * `sStarterMon` in the Emerald US reference build.
 *
 * Three `u16` species ids read by `GetStarterPokemon`, whose literal pool holds
 * the only word in the ROM that addresses them. Verified against the
 * decompilation: 277, 280, 283 — Treecko, Torchic, Mudkip.
 */
export const EMERALD_US_STARTERS: RootTable = {
  symbol: 'sStarterMon',
  baselineAddress: 0x085b1df8,
  referenceSites: [0x13_3ef4],
  byteLength: 6,
  entryStride: 2,
  entryCount: 3,
  description:
    'The three species offered in Birch’s bag, as u16 ids. Indexed by the ball the player picks, so the order is left, middle, right.'
}

/** Pointer arrays of twenty names each, offered on the naming screen. */
export const EMERALD_US_MALE_PRESET_NAMES: RootTable = {
  symbol: 'sMalePresetNames',
  baselineAddress: 0x082ff128,
  referenceSites: [0x3_1de0],
  byteLength: 80,
  entryStride: 4,
  entryCount: 20,
  description: 'Twenty pointers to the default names offered when the player is a boy.'
}

export const EMERALD_US_FEMALE_PRESET_NAMES: RootTable = {
  symbol: 'sFemalePresetNames',
  baselineAddress: 0x082ff178,
  referenceSites: [0x3_1e10],
  byteLength: 80,
  entryStride: 4,
  entryCount: 20,
  description: 'Twenty pointers to the default names offered when the player is a girl.'
}

/**
 * One line of the opening, anchored by the literal pool word that names it.
 *
 * Anchoring text this way is the same policy the tables use, and it earns the
 * same thing: a hack that moved the string still resolves, because the resolver
 * reads the pointer out of the open ROM rather than trusting the address this
 * build happened to have. It also hands the editing path its owner for free —
 * the site that located the string is the site a relocation would rewrite.
 */
export interface NewGameTextDefinition extends RootTable {
  /** What the player is looking at when this line appears. */
  readonly when: string
}

function speech(
  symbol: string,
  baselineAddress: number,
  site: RomOffset,
  when: string
): NewGameTextDefinition {
  return {
    symbol,
    baselineAddress,
    referenceSites: [site],
    byteLength: 1,
    entryStride: null,
    entryCount: null,
    description: when,
    when
  }
}

/**
 * The opening, in the order the player hears it.
 *
 * `gText_Birch_Pokemon` is deliberately absent. It sits between two lines that
 * are used, and **no word anywhere in the ROM addresses it** — aligned or not.
 * It is a leftover the shipped game never reads, so offering it would be
 * offering an edit that changes nothing.
 */
export const EMERALD_US_NEW_GAME_TEXTS: readonly NewGameTextDefinition[] = [
  speech(
    'gText_Birch_Welcome',
    0x082c897b,
    0x3_09c4,
    'Birch’s first line, before the Pokémon appears'
  ),
  speech(
    'gText_Birch_MainSpeech',
    0x082c8a1f,
    0x3_0a64,
    'The main speech about the world of Pokémon'
  ),
  speech('gText_Birch_AndYouAre', 0x082c8bd0, 0x3_0c0c, 'Asked just before the gender question'),
  speech('gText_Birch_BoyOrGirl', 0x082c8bdd, 0x3_0dfc, 'The gender question'),
  speech('gText_Birch_WhatsYourName', 0x082c8bff, 0x3_1008, 'Asked before the naming screen'),
  speech('gText_Birch_SoItsPlayer', 0x082c8c1c, 0x3_1138, 'Read back after a name is chosen'),
  speech('gText_Birch_YourePlayer', 0x082c8c2a, 0x3_1334, 'The confirmation line'),
  speech('gText_Birch_AreYouReady', 0x082c8c7a, 0x3_14bc, 'The last line before the game begins')
]

export interface StarterSlot {
  /** 0, 1, 2 — left, middle, right, as the balls sit on the table. */
  readonly slot: number
  readonly recordOffset: RomOffset
  readonly speciesId: number
}

export interface NewGameText {
  readonly symbol: string
  readonly when: string
  readonly pointer: GbaPointer
  readonly offset: RomOffset
  /** Encoded length including the terminator, or null when it does not decode. */
  readonly byteLength: number | null
  /** For reading. Line controls become newlines; not reversible. */
  readonly text: string
  /** For editing: the reversible `{XX}`-escape form the encoder accepts. */
  readonly source: string
  /** Where the pointer to it is stored — the owner an edit would retarget. */
  readonly owner: DeclaredReference
}

export interface PresetName {
  readonly index: number
  readonly pointer: GbaPointer
  readonly offset: RomOffset
  readonly name: string
  /** The reversible form, so a name is edited like any other string. */
  readonly source: string
  /** The table slot holding the pointer, which owns this string. */
  readonly owner: DeclaredReference
}

export interface NewGameView {
  readonly starters: readonly StarterSlot[]
  readonly texts: readonly NewGameText[]
  readonly maleNames: readonly PresetName[]
  readonly femaleNames: readonly PresetName[]
  readonly issues: readonly MapIndexIssue[]
}

export function readStarters(
  rom: RomImage,
  root: RootTable = EMERALD_US_STARTERS
): { starters: readonly StarterSlot[]; issues: readonly MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { starters: [], issues }

  const count = root.entryCount ?? 3
  const stride = root.entryStride ?? 2
  const starters: StarterSlot[] = []
  for (let slot = 0; slot < count; slot += 1) {
    const recordOffset = located.offset + slot * stride
    if (recordOffset + stride > rom.size) {
      issues.push({ root: root.symbol, detail: `Starter ${slot} runs past the ROM` })
      break
    }
    starters.push({ slot, recordOffset, speciesId: rom.readU16LE(recordOffset) })
  }
  return { starters, issues }
}

function readTextAt(
  rom: RomImage,
  definition: NewGameTextDefinition
): { text: NewGameText | null; issues: MapIndexIssue[] } {
  const located = locateRoot(rom, definition)
  const issues = [...located.issues, ...located.warnings]
  if (located.offset === null) return { text: null, issues }

  const span = measureStringStrictly(rom, located.offset)
  const byteLength = span?.length ?? null
  const bytes = span === null ? null : rom.readBytes(located.offset, span.length)
  const text = bytes === null ? '' : decodeGen3TextForDisplay(bytes)
  const source = bytes === null ? '' : decodeGen3Text(bytes)

  return {
    text: {
      symbol: definition.symbol,
      when: definition.when,
      pointer: (GBA_ROM_BASE + located.offset) >>> 0,
      offset: located.offset,
      byteLength,
      text,
      source,
      owner: {
        offset: definition.referenceSites[0]!,
        describedBy: `${definition.symbol}’s literal pool word`
      }
    },
    issues
  }
}

function readPresetNames(
  rom: RomImage,
  root: RootTable
): { names: PresetName[]; issues: MapIndexIssue[] } {
  const located = locateRoot(rom, root)
  const issues = [...located.issues, ...located.warnings]
  const names: PresetName[] = []
  if (located.offset === null) return { names, issues }

  const count = root.entryCount ?? 20
  for (let index = 0; index < count; index += 1) {
    const slotOffset = located.offset + index * 4
    if (slotOffset + 4 > rom.size) break

    const pointer = rom.readU32LE(slotOffset) >>> 0
    const offset = pointer - GBA_ROM_BASE
    if (offset < 0 || offset >= rom.size) {
      issues.push({
        root: root.symbol,
        detail: `Preset name ${index} points outside the ROM`
      })
      continue
    }

    const span = measureStringStrictly(rom, offset)
    const bytes = span === null ? null : rom.readBytes(offset, span.length)
    names.push({
      index,
      pointer,
      offset,
      name: bytes === null ? '' : decodeGen3TextForDisplay(bytes),
      source: bytes === null ? '' : decodeGen3Text(bytes),
      owner: { offset: slotOffset, describedBy: `${root.symbol}[${index}]` }
    })
  }
  return { names, issues }
}

export function readNewGame(rom: RomImage): NewGameView {
  const issues: MapIndexIssue[] = []

  const starters = readStarters(rom)
  issues.push(...starters.issues)

  const texts: NewGameText[] = []
  for (const definition of EMERALD_US_NEW_GAME_TEXTS) {
    const read = readTextAt(rom, definition)
    issues.push(...read.issues)
    if (read.text) texts.push(read.text)
  }

  const male = readPresetNames(rom, EMERALD_US_MALE_PRESET_NAMES)
  const female = readPresetNames(rom, EMERALD_US_FEMALE_PRESET_NAMES)
  issues.push(...male.issues, ...female.issues)

  return {
    starters: starters.starters,
    texts,
    maleNames: male.names,
    femaleNames: female.names,
    issues
  }
}

export class StarterEditError extends Error {}

export interface StarterEditRequest {
  readonly slot: number
  readonly speciesId: number
}

export interface PlannedStarterEdit {
  readonly changeSet: ChangeSet
  readonly before: StarterSlot
}

/**
 * Two bytes over one entry.
 *
 * `GetStarterPokemon` clamps its index to the array's length, so the three
 * slots are fixed and only their contents change — the same shape as a heal
 * location, and for the same reason.
 */
export function planStarterEdit(
  rom: RomImage,
  request: StarterEditRequest,
  root: RootTable = EMERALD_US_STARTERS
): PlannedStarterEdit {
  const { starters } = readStarters(rom, root)
  const before = starters.find((entry) => entry.slot === request.slot)
  if (!before) throw new StarterEditError(`This ROM has no starter slot ${request.slot}`)

  if (!Number.isInteger(request.speciesId) || request.speciesId < 0 || request.speciesId > 0xffff) {
    throw new StarterEditError('A species id is a u16')
  }

  const bytes = Uint8Array.of(request.speciesId & 0xff, (request.speciesId >>> 8) & 0xff)
  const changeSet = new ChangeSetBuilder(rom, `Starter ${request.slot + 1}`)
    .patch(
      before.recordOffset,
      bytes,
      `sStarterMon[${request.slot}] = species ${request.speciesId}`
    )
    .build()

  return { changeSet, before }
}
