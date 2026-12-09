import type { EditorEntity, EntityPage, EntityQuery, EditorValue } from '@gen3/editor-core'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './gba-lz77'
import { renderTiled4bppPng } from './gba-graphics'
import { decodeGen3WesternText } from './gen3-text'
import { expandLigatureGlyphs } from './ligature-glyphs'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'
import type { TextLookupDefinition } from './species'

export interface BattleMusicRule {
  readonly songId: number
  readonly label: string
}

export interface BattleMusicDefinition {
  /** Used by every class the engine does not special-case. */
  readonly fallback: BattleMusicRule
  readonly byClassId: Readonly<Record<number, BattleMusicRule>>
  /**
   * Classes whose song also depends on the trainer's name.
   *
   * Only the rival does this: Wally battles use the ordinary trainer theme
   * while Brendan and May get the rival theme, decided by a name comparison.
   */
  readonly nameExceptions: readonly (BattleMusicRule & {
    readonly classId: number
    readonly name: string
  })[]
}

export interface TrainerDetailsDefinition {
  readonly classNames: TextLookupDefinition
  readonly lookups: {
    readonly species: TextLookupDefinition
    readonly items: TextLookupDefinition
    readonly moves: TextLookupDefinition
  }
  readonly portraits: {
    readonly graphicsTableOffset: number
    readonly paletteTableOffset: number
    readonly tableStride: number
    readonly width: number
    readonly height: number
  }
  readonly speciesSprites: {
    readonly frontTableOffset: number
    readonly normalPaletteTableOffset: number
    readonly tableStride: number
    readonly width: number
    readonly height: number
  }
  readonly partyFlags: {
    readonly customMovesMask: number
    readonly heldItemMask: number
  }
  readonly encounterMusicLabels: readonly string[]
  /**
   * Names for the bits of `aiFlags`, from `battle_ai.h`.
   *
   * Engine constants rather than ROM data — the trainer row stores the word,
   * and which behaviour each bit selects is compiled into the battle AI. Listed
   * here so the editor can offer them by name; bits with no entry stay
   * reachable through the raw value, because a hack may set one.
   */
  readonly aiFlagLabels?: readonly { readonly bit: number; readonly label: string }[]
  /**
   * How a trainer's battle theme is chosen.
   *
   * Unlike encounter music this is not a field on the trainer — `GetBattleBGM`
   * switches on the trainer's *class*, with one case that also inspects the
   * trainer's name. So it is derived, never stored, and editing it means
   * changing the class rather than a music value.
   */
  readonly battleMusic?: BattleMusicDefinition
  /** Song id per encounter-music id; empty when a profile has not mapped them. */
  readonly encounterMusicSongIds?: readonly number[]
  readonly moneyTableOffset: number
  readonly moneyTableMaximumEntries: number
}

interface TrainerPartyMember {
  readonly iv: number
  readonly level: number
  readonly speciesId: number
  readonly heldItemId: number
  readonly moveIds: readonly number[]
}

/**
 * Resolves Emerald's four trainer-party record layouts and all graphics through
 * profile data. Renderer and IPC layers only receive ordinary editor values.
 */
export class TrainerTableReader {
  readonly definition
  readonly #addressSpace: GbaAddressSpace

  constructor(
    private readonly rom: RomImage,
    private readonly base: RomTableReader,
    private readonly details: TrainerDetailsDefinition
  ) {
    this.definition = base.definition
    this.#addressSpace = new GbaAddressSpace(rom.size)
  }

  runProbes(): readonly TableProbeResult[] {
    return this.base.runProbes()
  }

  assertProbes(): void {
    this.base.assertProbes()
  }

  /** Delegates the content-independent readability check to the base table. */
  checkPlausibility(sampleSize?: number): PlausibilityResult {
    return this.base.checkPlausibility(sampleSize)
  }

  /**
   * The base list matches names alone, but dozens of Emerald's trainers are
   * literally named GRUNT — their identity lives in the class. So every row
   * carries its class, and the search sees it too: "aqua" finds every Team
   * Aqua trainer even though no trainer's name contains the word.
   */
  list(query: EntityQuery): EntityPage {
    const all = this.base.list({ search: '', offset: 0, limit: Number.MAX_SAFE_INTEGER })
    const search = query.search.trim().toLocaleLowerCase()
    const matches = all.items
      .map((item) => {
        const index = Number(item.id.slice(item.id.lastIndexOf(':') + 1))
        const classId = numberValue(this.base.readNamedField(index, 'classId'))
        const className = cleanLookupLabel(this.lookupLabel(this.details.classNames, classId))
        return { ...item, description: `${item.description ?? ''} · ${className}` }
      })
      .filter(
        (item) =>
          !search ||
          item.label.toLocaleLowerCase().includes(search) ||
          item.description.toLocaleLowerCase().includes(search)
      )
    return {
      items: matches.slice(query.offset, query.offset + query.limit),
      total: matches.length
    }
  }

  readEntityById(entityId: string): EditorEntity {
    const entity = this.base.readEntityById(entityId)
    const values: Record<string, EditorValue> = { ...entity.values }
    const classId = numberValue(values.classId)
    const spriteId = numberValue(values.spriteId)
    const partyFlags = numberValue(values.partyFlags)
    const partySize = numberValue(values.partySize)
    const partyPointer = numberValue(values.partyPointer)
    const hasCustomMoves = (partyFlags & this.details.partyFlags.customMovesMask) !== 0
    const hasHeldItems = (partyFlags & this.details.partyFlags.heldItemMask) !== 0
    const party = this.readParty(partyPointer, partySize, hasCustomMoves, hasHeldItems)

    values.class = this.lookupLabel(this.details.classNames, classId)
    values.sprite = this.renderPortrait(spriteId)
    values.gender = numberValue(values.genderId) === 1 ? 'Female' : 'Male'
    const encounterMusicId = numberValue(values.encounterMusicId)
    values.encounterMusic = labelAt(this.details.encounterMusicLabels, encounterMusicId)
    // A song id of -1 reads as "no song" in the renderer rather than song 0,
    // which is the dummy entry.
    values.encounterMusicSongId = this.details.encounterMusicSongIds?.[encounterMusicId] ?? -1

    const battle = this.resolveBattleMusic(numberValue(values.classId), String(values.name ?? ''))
    values.battleMusic = battle?.label ?? ''
    values.battleMusicSongId = battle?.songId ?? -1
    values.partyFormat = partyFormatLabel(hasCustomMoves, hasHeldItems)
    values.doubleBattle = numberValue(values.doubleBattle) !== 0
    values.money = this.calculateReward(classId, party)

    const trainerItems = [1, 2, 3, 4]
      .map((slot) => numberValue(values[`item${slot}`]))
      .filter((itemId) => itemId !== 0)
      .map((itemId) => this.lookupLabel(this.details.lookups.items, itemId))
    values.trainerItems = trainerItems

    values.party = party.map((member) => this.formatPartyMember(member))
    party.forEach((member, offset) => this.addPartyMemberValues(values, offset + 1, member))

    return { ...entity, values }
  }

  /**
   * The battle theme this trainer would get, following `GetBattleBGM`.
   *
   * Class first, then the name exception, then the fallback. Battle-type flags
   * the engine also checks — link, frontier, legendary encounters — are runtime
   * state with no equivalent here, so this answers for an ordinary battle.
   */
  private resolveBattleMusic(classId: number, name: string): BattleMusicRule | null {
    const music = this.details.battleMusic
    if (!music) return null

    const exception = music.nameExceptions.find(
      (entry) => entry.classId === classId && entry.name === name.trim().toUpperCase()
    )
    return exception ?? music.byClassId[classId] ?? music.fallback
  }

  private readParty(
    pointer: number,
    partySize: number,
    hasCustomMoves: boolean,
    hasHeldItems: boolean
  ): readonly TrainerPartyMember[] {
    if (pointer === 0 || partySize === 0) return []
    const partyOffset = this.#addressSpace.tryToOffset(pointer)
    if (partyOffset === null) return []

    // Every party record is 8 bytes, or 16 once it carries a moveset. The two
    // formats with no held item do not shrink by the two bytes they leave
    // unused: those bytes are padding at the tail of the record, not absence.
    // Reading them as 6 and 14 walks each slot backwards into the previous
    // record, which is invisible on slot 1 and wrong for every slot after it.
    const stride = hasCustomMoves ? 16 : 8
    return Array.from({ length: Math.min(partySize, 6) }, (_, index) => {
      const offset = partyOffset + index * stride
      const heldItemOffset = hasHeldItems ? 6 : -1
      const movesOffset = hasCustomMoves ? (hasHeldItems ? 8 : 6) : -1
      return {
        iv: this.rom.readU16LE(offset),
        level: this.rom.readU8(offset + 2),
        speciesId: this.rom.readU16LE(offset + 4),
        heldItemId: heldItemOffset < 0 ? 0 : this.rom.readU16LE(offset + heldItemOffset),
        moveIds:
          movesOffset < 0
            ? []
            : Array.from({ length: 4 }, (_, move) =>
                this.rom.readU16LE(offset + movesOffset + move * 2)
              )
      }
    })
  }

  private addPartyMemberValues(
    values: Record<string, EditorValue>,
    slot: number,
    member: TrainerPartyMember
  ): void {
    const prefix = `party${slot}`
    values[`${prefix}Iv`] = member.iv
    values[`${prefix}Level`] = member.level
    values[`${prefix}SpeciesId`] = member.speciesId
    values[`${prefix}Species`] = this.lookupLabel(this.details.lookups.species, member.speciesId)
    values[`${prefix}Sprite`] = this.renderSpeciesFront(member.speciesId)
    values[`${prefix}HeldItem`] =
      member.heldItemId === 0
        ? 'None'
        : this.lookupLabel(this.details.lookups.items, member.heldItemId)
    values[`${prefix}HeldItemId`] = member.heldItemId
    member.moveIds.forEach((moveId, move) => {
      values[`${prefix}Move${move + 1}Id`] = moveId
    })
    values[`${prefix}Moves`] = member.moveIds
      .filter((moveId) => moveId !== 0)
      .map((moveId) => this.lookupLabel(this.details.lookups.moves, moveId))
  }

  private formatPartyMember(member: TrainerPartyMember): string {
    const parts = [
      `Lv. ${member.level}`,
      this.lookupLabel(this.details.lookups.species, member.speciesId),
      `IV ${member.iv}`
    ]
    if (member.heldItemId !== 0) {
      parts.push(this.lookupLabel(this.details.lookups.items, member.heldItemId))
    }
    if (member.moveIds.some((moveId) => moveId !== 0)) {
      parts.push(
        member.moveIds
          .filter((moveId) => moveId !== 0)
          .map((moveId) => cleanLookupLabel(this.lookupLabel(this.details.lookups.moves, moveId)))
          .join(' / ')
      )
    }
    return parts.join(' · ')
  }

  private renderPortrait(spriteId: number): string {
    return renderTrainerPortrait(this.rom, this.details.portraits, spriteId)
  }

  private renderSpeciesFront(speciesId: number): string {
    const definition = this.details.speciesSprites
    const entry = definition.frontTableOffset + speciesId * definition.tableStride
    const paletteEntry = definition.normalPaletteTableOffset + speciesId * definition.tableStride
    return this.renderCompressedSprite(
      this.rom.readU32LE(entry),
      this.rom.readU32LE(paletteEntry),
      definition.width,
      definition.height
    )
  }

  /**
   * Renders a sprite, or an empty string when it cannot be decoded.
   *
   * A hack may point a sprite slot at data in a format we do not read, or at
   * space it has since freed. That must not blank every other field on the
   * record, so a graphics failure degrades to "no image" rather than throwing.
   */
  private renderCompressedSprite(
    graphicsPointer: number,
    palettePointer: number,
    width: number,
    height: number
  ): string {
    return renderCompressedSprite(this.rom, graphicsPointer, palettePointer, width, height)
  }

  private lookupLabel(definition: TextLookupDefinition, id: number): string {
    if (id < 0 || id >= definition.entryCount) return `#${id} · Unknown`
    const bytes = this.rom.readBytes(
      definition.romOffset + id * definition.entryStride,
      definition.textLength
    )
    return `#${id} · ${expandLigatureGlyphs(decodeGen3WesternText(bytes))}`
  }

  private calculateReward(classId: number, party: readonly TrainerPartyMember[]): number {
    if (party.length === 0) return 0
    let multiplier = 5
    for (let index = 0; index < this.details.moneyTableMaximumEntries; index += 1) {
      const offset = this.details.moneyTableOffset + index * 2
      const tableClass = this.rom.readU8(offset)
      const value = this.rom.readU8(offset + 1)
      if (tableClass === classId || tableClass === 0xff) {
        multiplier = value
        break
      }
    }
    return 4 * party.at(-1)!.level * multiplier
  }
}

function numberValue(value: EditorValue | undefined): number {
  return typeof value === 'number' ? value : 0
}

function labelAt(labels: readonly string[], id: number): string {
  return labels[id] ?? `Unknown (${id})`
}

function partyFormatLabel(hasCustomMoves: boolean, hasHeldItems: boolean): string {
  if (hasCustomMoves && hasHeldItems) return 'Custom moves · held items'
  if (hasCustomMoves) return 'Custom moves · no held items'
  if (hasHeldItems) return 'Default moves · held items'
  return 'Default moves · no held items'
}

function cleanLookupLabel(value: string): string {
  return value.replace(/^#\d+\s*·\s*/u, '')
}

/**
 * Renders a sprite, or an empty string when it cannot be decoded.
 *
 * A hack may point a sprite slot at data in a format we do not read, or at
 * space it has since freed. That must not blank every other field on the
 * record, so a graphics failure degrades to "no image" rather than throwing.
 */
function renderCompressedSprite(
  rom: RomImage,
  graphicsPointer: number,
  palettePointer: number,
  width: number,
  height: number
): string {
  try {
    const addressSpace = new GbaAddressSpace(rom.size)
    const graphicsOffset = addressSpace.tryToOffset(graphicsPointer)
    const paletteOffset = addressSpace.tryToOffset(palettePointer)
    if (graphicsOffset === null || paletteOffset === null) return ''

    const graphics = decompressGbaLz77(rom, graphicsOffset)
    const palette = decompressGbaLz77(rom, paletteOffset)
    return renderTiled4bppPng(graphics, palette, width, height)
  } catch {
    return ''
  }
}

/**
 * One trainer class's front portrait as a PNG data URL, or `''`.
 *
 * Standalone so the trainer editor can preview the portrait a person is
 * *choosing* — which is not the one stored on the record, and so is not
 * reachable through the entity the reader produces.
 */
export function renderTrainerPortrait(
  rom: RomImage,
  portraits: TrainerDetailsDefinition['portraits'],
  spriteId: number
): string {
  const entry = portraits.graphicsTableOffset + spriteId * portraits.tableStride
  const paletteEntry = portraits.paletteTableOffset + spriteId * portraits.tableStride
  try {
    return renderCompressedSprite(
      rom,
      rom.readU32LE(entry),
      rom.readU32LE(paletteEntry),
      portraits.width,
      portraits.height
    )
  } catch {
    return ''
  }
}

/**
 * Every trainer class name in the ROM, indexed by class id.
 *
 * The reader resolves one name at a time because a record names one class. A
 * picker needs the whole list, and the list is small and fixed-width, so it is
 * read in one pass rather than by asking the reader 66 times.
 */
export function readTrainerClassNames(
  rom: RomImage,
  classNames: TextLookupDefinition
): readonly string[] {
  return Array.from({ length: classNames.entryCount }, (_, id) => {
    try {
      return expandLigatureGlyphs(
        decodeGen3WesternText(
          rom.readBytes(classNames.romOffset + id * classNames.entryStride, classNames.textLength)
        )
      )
    } catch {
      return ''
    }
  })
}
