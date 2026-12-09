import { projectWrites } from '../project-build/coordination'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  decodeGen3WesternText,
  expandLigatureGlyphs,
  type EntityTableDefinition,
  type TableProfileDefinition,
  type TextLookupDefinition,
  type TrainerDetailsDefinition
} from '@gen3/rom-tables'
import {
  addPokemon,
  applyPartyWrite,
  editPokemon,
  editTrainer,
  findTrainer,
  loadSymbolRegistry,
  PARTY_FILES,
  planPartyWrite,
  readPartyFile,
  readSpecies,
  readTable,
  removePokemon,
  stringField,
  type DataRecord,
  type NewPokemon,
  type PartyDocument,
  type PartyEdit,
  type PartyFileKey,
  type PartyPokemon,
  type PartyTrainer,
  type PokemonChange,
  type SymbolRegistry,
  type TrainerChange
} from '@gen3/expansion'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import { resolveTrainerTable } from './trainer-party-edit'
import type { ExpansionDocumentSession } from './expansion-sessions'
import type { ProjectTrainerImportPlan, ProjectTrainerImportReport } from '@gen3/contracts'

/**
 * Bringing a trainer out of a ROM and into a source project's `.party` files.
 *
 * The trainer half of `expansion-import.ts`, and it faces the same way: the ROM
 * stores numbers, the project stores names, and this is where one becomes the
 * other. Nothing here emits `.party` text — `party-write.ts` owns that format
 * and every line this module causes to be written comes out of its renderers.
 *
 * **The two artefacts do not agree on what the numbers mean, and that is the
 * whole problem.** A binary Emerald hack and a pokeemerald-expansion checkout
 * were numbered by different people for different reasons. Measured against
 * this project's own headers: moves agree on all 354 vanilla ids, species
 * disagree on 135 of 385 (expansion renumbered them to national-dex order, so
 * Treecko is 277 in the ROM and 252 here), and items agree on exactly one of
 * 240 (Potion is 13 there and 28 here). An importer that trusted the index
 * would hand back a party that builds, boots, and is wrong — invisible until
 * somebody fought the gym.
 *
 * So **every value is resolved by name, never by index**, and the name comes
 * from the ROM itself: Emerald carries a species-name table, a move-name table,
 * an item-name table and a class-name table, and expansion's headers still
 * declare the vanilla spellings as aliases (`MOVE_VICEGRIP = MOVE_VISE_GRIP`,
 * `ITEM_STICK = ITEM_LEEK`). Matching `SPECIES_` + the ROM's own text against
 * the project's constants resolves 385 of 386 species, 354 of 354 moves and
 * every item a vanilla trainer can hold, and it does so without this file
 * carrying a table of its own that could go stale.
 *
 * The fields with no name anywhere in the ROM — the trainer's picture, its
 * encounter music, its AI flags — are recovered by **calibration**: the ROM's
 * 855-row trainer table and the project's 855 upstream trainers are the same
 * table twice, so pairing them by `opponents.h` index and keeping only the rows
 * whose names still agree yields the correspondence directly. On this pair that
 * is 854 agreeing rows, which pins 93 pictures, 64 classes, 14 encounter themes
 * and every AI combination with no conflicts at all. Where calibration cannot
 * see a value, the plan says so by name and number rather than guessing.
 *
 * A value the project does not declare is never invented and never dropped: it
 * is reported, and the field it belonged to is left as the project already had
 * it.
 */

export class TrainerImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TrainerImportError'
  }
}

/* -------------------------------------------------------------------------- */
/* What a caller asks for and what it gets back                               */
/* -------------------------------------------------------------------------- */

export interface TrainerImportRequest {
  /** Rows of the ROM's trainer table, by index — `TRAINER_ROXANNE_1` is 265. */
  readonly romTrainerIds: readonly number[]
  /**
   * Which `.party` file receives them. Defaults to `trainers`.
   *
   * Named rather than searched because the id alone is not unique: index 1 is
   * `TRAINER_SAWYER_1` in `opponents.h` and `TRAINER_YOUNGSTER_BEN` in
   * `opponents_frlg.h`, and `TRAINER_NONE` is declared in two files. The file
   * is what disambiguates, exactly as it does in `expansion-party-edits.ts`.
   */
  readonly file?: PartyFileKey
}

/** Something found in the ROM that this project cannot be told about. */
export interface TrainerImportProblem {
  /** Where it was found — a trainer id, or a party slot within one. */
  readonly scope: string
  readonly detail: string
}

/** How one ROM number was turned into project text. */
export type ResolutionRoute =
  /** The ROM's own name for it matched a constant this project declares. */
  | 'name'
  /** The ROM's name matched a record's display name rather than a constant. */
  | 'display-name'
  /** Learned from the rows where the two trainer tables still agree. */
  | 'calibrated'
  /** The index, used only where this ROM's numbering was measured to agree. */
  | 'index'
  /** The index, with nothing available to check it against. */
  | 'index-unverified'
  /** The value is the same in both worlds — a gender bit, a yes-or-no flag. */
  | 'direct'

export interface PlannedPokemon {
  /** One-based, as a party list shows it. */
  readonly slot: number
  /** `Nosepass`, or `SPECIES_NOSEPASS` where the display name is ambiguous. */
  readonly species: string
  readonly speciesRoute: ResolutionRoute
  readonly romSpeciesId: number
  /** What this project numbers the resolved species, for comparison. */
  readonly projectSpeciesId: number | null
  readonly level: number
  readonly heldItem: string | null
  readonly moves: readonly string[]
  /**
   * The ROM's single 0–255 party IV, and the per-stat 0–31 value it becomes.
   *
   * `battle_main.c` computes `iv * MAX_PER_STAT_IVS / 255` when it builds the
   * party, so the conversion is the engine's own and loses nothing a battle
   * could observe — the byte is not recoverable, the behaviour is exact.
   */
  readonly romIv: number
  readonly iv: number
  readonly problems: readonly TrainerImportProblem[]
}

export interface PlannedTrainer {
  readonly romTrainerId: number
  /** The name stored in the ROM row, which is what a player sees. */
  readonly romName: string
  /** `TRAINER_ROXANNE_1`, from the project's own `opponents.h`. */
  readonly id: string
  readonly file: PartyFileKey
  /** `replace` overwrites a trainer the project already declares. */
  readonly action: 'replace' | 'create'
  /** The trainer-level fields, in `party-write.ts`'s vocabulary. */
  readonly changes: TrainerChange
  readonly party: readonly PlannedPokemon[]
  /** How many Pokémon the project's copy has now, for a `replace`. */
  readonly existingPartySize: number
  readonly problems: readonly TrainerImportProblem[]
  /** Worth saying, but not a reason to hold the import back. */
  readonly notes: readonly string[]
  /** False when something the format requires could not be resolved. */
  readonly importable: boolean
}

/** What was measured about one vocabulary's numbering, and what follows. */
export interface VocabularyAlignment {
  readonly label: string
  /** ROM entries whose name resolved to a project constant. */
  readonly resolved: number
  readonly total: number
  /** Resolved entries whose project number is also the ROM's number. */
  readonly sameIndex: number
  /** Resolved entries whose project number differs. Any at all disables index use. */
  readonly differentIndex: number
  /**
   * True when nothing disagreed and enough agreed to mean it.
   *
   * The only thing this licenses is using the index for the handful of entries
   * no name resolved. It is never a licence to skip the name lookup.
   */
  readonly indexUsable: boolean
}

export interface CalibratedField {
  readonly label: string
  /** Distinct ROM values the paired rows pinned to exactly one project text. */
  readonly learned: number
  /** Values two agreeing rows spelled differently; excluded and reported. */
  readonly conflicts: readonly string[]
}

export interface TrainerImportCalibration {
  /** ROM rows that matched exactly one trainer in the receiving file. */
  readonly pairedRows: number
  /** Of those, rows whose stored name still agrees; only these teach anything. */
  readonly agreeingRows: number
  readonly fields: readonly CalibratedField[]
}

export interface TrainerImportPlan {
  readonly file: PartyFileKey
  /** Relative to the project root, which is what a person recognises. */
  readonly path: string
  readonly trainers: readonly PlannedTrainer[]
  /** Ids this import would add to the file. */
  readonly created: readonly string[]
  /** Ids this import would overwrite — usually upstream's, which is the point. */
  readonly replaced: readonly string[]
  readonly alignment: readonly VocabularyAlignment[]
  readonly calibration: TrainerImportCalibration
  readonly problems: readonly TrainerImportProblem[]
  readonly notes: readonly string[]
}

export interface TrainerImportReport {
  readonly path: string
  readonly written: readonly string[]
  readonly skipped: readonly string[]
  /** True when every write left the file exactly as it was. */
  readonly unchanged: boolean
  readonly notes: readonly string[]
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Reads the named trainers out of a ROM and resolves them into this project's
 * vocabulary, writing nothing.
 *
 * Everything expensive — the species directory, the item and move tables, the
 * calibration pass over 855 rows — is done once for the whole request, so
 * importing a gym's worth of trainers costs what importing one does.
 */
export function planTrainerImport(
  rom: RomImage,
  profile: TableProfileDefinition,
  session: ExpansionDocumentSession,
  request: TrainerImportRequest
): TrainerImportPlan {
  const details = profile.trainerDetails
  if (!details) throw new TrainerImportError('This ROM profile does not describe trainer records')

  const file = request.file ?? 'trainers'
  const relative = PARTY_FILES[file]
  const document = readPartyFile(session.rootPath, relative)
  const table = readTrainerLayout(rom, profile)

  const vocabularies = buildVocabularies(session.rootPath, rom, profile, details)
  const names = readTrainerNames(session.rootPath, file)
  const calibration = calibrate(rom, table, document, names)
  const engineFlags = readEngineFlags(session.rootPath, details)

  const problems: TrainerImportProblem[] = []
  const notes: string[] = [...vocabularies.notes]
  const planned: PlannedTrainer[] = []

  for (const romTrainerId of request.romTrainerIds) {
    if (!Number.isInteger(romTrainerId) || romTrainerId < 0 || romTrainerId >= table.count) {
      throw new TrainerImportError(
        `The ROM's trainer table has ${table.count} rows, so there is none at ${romTrainerId}`
      )
    }
    planned.push(
      planOne(rom, details, readRomTrainer(rom, table, romTrainerId), {
        document,
        file,
        names,
        calibration,
        vocabularies,
        engineFlags
      })
    )
  }

  for (const trainer of planned) problems.push(...trainer.problems)

  if (calibration.agreeingRows === 0) {
    notes.push(
      `No row of this ROM's trainer table still carries the name the project's trainer of the ` +
        `same id has, so nothing could be calibrated: classes, pictures, encounter themes and AI ` +
        `flags fall back to the project's own constant order, which this ROM may not share`
    )
  }

  return {
    file,
    path: relative,
    trainers: planned,
    // A row this project's header does not name has no id to list under
    // either, so it appears in `problems` and in neither of these.
    created: planned
      .filter((entry) => entry.action === 'create' && entry.id !== '')
      .map((entry) => entry.id),
    replaced: planned.filter((entry) => entry.action === 'replace').map((entry) => entry.id),
    alignment: vocabularies.alignment,
    calibration: calibration.report,
    problems,
    // Deduplicated because a note is written per record and read per import:
    // six party slots resolving the same held item produced six identical
    // lines, which buries the one note that is about something else.
    notes: [...new Set(notes)]
  }
}

/* -------------------------------------------------------------------------- */
/* Committing                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Writes a planned import through `party-write.ts`.
 *
 * One `.party` file is touched and its original bytes are held for the length
 * of the call, because a plan covering six trainers is six sequential writes
 * and a failure on the fourth would otherwise leave the file holding two
 * imported gym leaders and four upstream ones — a state neither artefact
 * describes and nobody asked for. On any failure the file goes back to what it
 * was and the error is re-thrown.
 *
 * A trainer the plan marked unimportable is skipped rather than half-written.
 */
export function commitTrainerImport(
  session: ExpansionDocumentSession,
  plan: TrainerImportPlan
): TrainerImportReport {
  return projectWrites.writeSync(session.rootPath, 'commitTrainerImport', () => {
    const path = join(session.rootPath, plan.path)
    const before = readFileSync(path, 'utf8')

    const written: string[] = []
    const skipped: string[] = []
    const notes: string[] = []

    try {
      for (const trainer of plan.trainers) {
        if (!trainer.importable) {
          skipped.push(trainer.id)
          continue
        }
        if (trainer.action === 'create') applyPartyWrite(sectionStub(path, trainer.id))

        // Re-read between trainers rather than reusing the plan's document: every
        // edit here is expressed against line numbers, and the previous trainer's
        // write moved them.
        const document = readPartyFile(session.rootPath, plan.path)
        const existing = findTrainer(document, trainer.id)
        if (!existing) {
          throw new TrainerImportError(
            `${plan.path} has no trainer called ${trainer.id} to write to`
          )
        }

        const write = planPartyWrite(document, editsFor(trainer, existing, document))
        applyPartyWrite(write)
        notes.push(...write.notes)
        written.push(trainer.id)
      }
    } catch (cause: unknown) {
      writeFileSync(path, before, 'utf8')
      throw cause
    }

    const after = readFileSync(path, 'utf8')

    // Recorded rather than applied: the writes already happened, one per trainer,
    // and what the undo stack needs is the single before-and-after that undoes
    // all of them. Shaped as the plan every other text write on this session
    // uses, so `undo` dispatches to the same writer.
    session.record({
      path,
      before,
      after,
      reason: `Import ${written.length} trainer${written.length === 1 ? '' : 's'} from the ROM`,
      unchanged: after === before,
      wasCanonical: true
    })

    return { path: plan.path, written, skipped, unchanged: after === before, notes }
  })
}

/**
 * The two lines that make a new trainer exist for the reader.
 *
 * `planPartyWrite` refuses any edit that changes which trainers a file
 * declares — a deliberate guard, and it means the writer has no way to add a
 * section. So the section marker and the one field `trainerproc` requires
 * before anything else are appended here, and every other line of the new
 * trainer is then written by `party-write.ts` through the ordinary edits. It is
 * shaped as a plan and handed to `applyPartyWrite` so it inherits that
 * function's precondition check instead of writing behind it.
 */
function sectionStub(
  path: string,
  trainerId: string
): {
  path: string
  before: string
  after: string
  reason: string
  unchanged: boolean
  wasCanonical: boolean
  notes: readonly string[]
} {
  const before = readFileSync(path, 'utf8')
  const separator = before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  return {
    path,
    before,
    after: `${before}${separator}=== ${trainerId} ===\nName:\n`,
    reason: `Declare ${trainerId}`,
    unchanged: false,
    wasCanonical: true,
    notes: []
  }
}

/**
 * The edits one trainer becomes.
 *
 * Slots the project already has are **edited in place** rather than removed and
 * re-added. That is not only for the diff: `removePokemon` takes the blank line
 * after the Pokémon it removes, and for the last member of the last trainer in
 * a run that blank is the separator before the next `===`. Editing in place
 * never reaches it, and `restoreSeparator` covers the case where a shrinking
 * party does.
 */
function editsFor(
  trainer: PlannedTrainer,
  existing: PartyTrainer,
  document: PartyDocument
): PartyEdit[] {
  const edits: PartyEdit[] = [editTrainer(trainer.id, trainer.changes)]

  const shared = Math.min(existing.party.length, trainer.party.length)
  for (let index = 0; index < shared; index += 1) {
    edits.push(
      editPokemon(trainer.id, index, pokemonChange(trainer.party[index], existing.party[index]))
    )
  }
  for (let index = existing.party.length - 1; index >= shared; index -= 1) {
    edits.push(removePokemon(trainer.id, index))
  }
  for (const pokemon of trainer.party.slice(shared)) {
    edits.push(addPokemon(trainer.id, newPokemon(pokemon)))
  }
  if (existing.party.length > trainer.party.length) {
    edits.push(restoreSeparator(trainer.id, document))
  }
  return edits
}

/**
 * Puts back the blank line a shrinking party took with it.
 *
 * The format needs a blank between a trainer and the next `=== id ===`, and the
 * last Pokémon removed from a trainer owns that blank as its own trailing
 * separator. Expressed as an ordinary `PartyEdit` so it runs inside the same
 * plan, against the document as the removals left it, rather than as a second
 * write nobody would associate with the first.
 */
function restoreSeparator(trainerId: string, document: PartyDocument): PartyEdit {
  return {
    trainerId,
    reason: `Keep the blank line before the trainer after ${trainerId}`,
    plan: ({ document: current }) => {
      const trainer = findTrainer(current, trainerId)
      if (!trainer) return []
      // The last trainer in a file has no separator to keep, and the original
      // document says which one that is — after the removals it is still the
      // same trainer, because nothing here adds or drops a section.
      const last = document.trainers[document.trainers.length - 1]
      if (last && last.id === trainerId) return []

      const tail = trainer.lines[trainer.lines.length - 1]
      if (!tail || tail.role === 'blank') return []
      return [{ at: tail.number + 1, remove: 0, insert: [''] }]
    }
  }
}

function newPokemon(pokemon: PlannedPokemon): NewPokemon {
  return {
    species: pokemon.species,
    heldItem: pokemon.heldItem,
    level: pokemon.level,
    ivs: uniformIvs(pokemon.iv),
    moves: pokemon.moves
  }
}

/**
 * What changes about a Pokémon the project already has in that slot.
 *
 * The ROM defines a party member by six things — species, held item, level, one
 * IV value and up to four moves — and those are set unconditionally. Everything
 * else a `.party` Pokémon can carry (ability, nature, EVs, ball, Tera type,
 * pool tags) has no ROM equivalent at all, so the ROM cannot be read as asking
 * for it to be removed either.
 *
 * **Unless the species changed.** Then those extras described a different
 * Pokémon, and keeping them would leave the imported slot carrying a nature and
 * an ability chosen for the mon it replaced. So they are cleared exactly when
 * the species is not the one that was there, and the plan says so.
 */
function pokemonChange(planned: PlannedPokemon, current: PartyPokemon): PokemonChange {
  const base: PokemonChange = {
    species: planned.species,
    nickname: null,
    gender: null,
    heldItem: planned.heldItem,
    level: planned.level,
    ivs: uniformIvs(planned.iv),
    moves: planned.moves
  }
  if (sameSpecies(planned.species, current.species)) return base
  return {
    ...base,
    ability: null,
    nature: null,
    ball: null,
    happiness: null,
    shiny: null,
    gigantamax: null,
    dynamaxLevel: null,
    teraType: null,
    tags: null,
    evs: null
  }
}

function uniformIvs(value: number): {
  hp: number
  attack: number
  defense: number
  spAttack: number
  spDefense: number
  speed: number
} {
  return {
    hp: value,
    attack: value,
    defense: value,
    spAttack: value,
    spDefense: value,
    speed: value
  }
}

/** `Nosepass` and `SPECIES_NOSEPASS` are the same Pokémon to `trainerproc`. */
function sameSpecies(left: string, right: string): boolean {
  return constantise(left.replace(/^SPECIES_/, '')) === constantise(right.replace(/^SPECIES_/, ''))
}

/* -------------------------------------------------------------------------- */
/* The ROM's trainer record                                                   */
/* -------------------------------------------------------------------------- */

interface TrainerLayout {
  readonly offset: number
  readonly stride: number
  readonly count: number
  readonly definition: EntityTableDefinition
}

interface RomTrainer {
  readonly id: number
  readonly partyFlags: number
  readonly classId: number
  readonly encounterMusicId: number
  readonly genderId: number
  readonly spriteId: number
  readonly name: string
  readonly itemIds: readonly number[]
  readonly doubleBattle: boolean
  readonly aiFlags: number
  readonly partySize: number
  readonly partyPointer: number
}

interface RomPartyMember {
  readonly iv: number
  readonly level: number
  readonly speciesId: number
  readonly heldItemId: number
  readonly moveIds: readonly number[]
}

function readTrainerLayout(rom: RomImage, profile: TableProfileDefinition): TrainerLayout {
  // Through `resolveTrainerTable` rather than the profile's baseline offset,
  // because a hack that repointed `gTrainers` is exactly the ROM this importer
  // exists for, and the anchor resolver is what finds it there.
  const resolved = resolveTrainerTable(rom, profile)
  return {
    offset: resolved.offset,
    stride: resolved.stride,
    count: resolved.definition.entityCount,
    definition: resolved.definition
  }
}

/** A field's byte offset within a row, taken from the profile rather than here. */
function fieldOffset(definition: EntityTableDefinition, key: string): number {
  const field = definition.fields.find((entry) => entry.key === key)
  if (!field || !('offset' in field)) {
    throw new TrainerImportError(`This ROM profile's trainer table has no ${key} field`)
  }
  return field.offset
}

function readRomTrainer(rom: RomImage, table: TrainerLayout, id: number): RomTrainer {
  const row = table.offset + id * table.stride
  const at = (key: string): number => row + fieldOffset(table.definition, key)

  // Encounter music and gender share a byte: the low seven bits are the theme
  // and the top bit is the gender, which is why the profile models both as
  // bitfields at the same offset.
  const packed = rom.readU8(at('encounterMusicId'))

  return {
    id,
    partyFlags: rom.readU8(at('partyFlags')),
    classId: rom.readU8(at('classId')),
    encounterMusicId: packed & 0x7f,
    genderId: (packed >> 7) & 1,
    spriteId: rom.readU8(at('spriteId')),
    name: romText(rom, at('name'), 11),
    itemIds: ['item1', 'item2', 'item3', 'item4'].map((key) => rom.readU16LE(at(key))),
    doubleBattle: (rom.readU8(at('doubleBattle')) & 1) !== 0,
    aiFlags: rom.readU32LE(at('aiFlags')),
    partySize: rom.readU8(at('partySize')),
    partyPointer: rom.readU32LE(at('partyPointer'))
  }
}

/**
 * The party a trainer row points at.
 *
 * Every record is 8 bytes, or 16 once it carries a moveset, and the two formats
 * without a held item do not shrink by the two bytes they leave unused — those
 * are padding at the tail. Reading them as 6 and 14 walks every slot after the
 * first backwards into the previous record, which is invisible on slot 1.
 */
function readRomParty(
  rom: RomImage,
  details: TrainerDetailsDefinition,
  trainer: RomTrainer,
  count: number
): readonly RomPartyMember[] {
  const start = new GbaAddressSpace(rom.size).tryToOffset(trainer.partyPointer)
  if (start === null) return []

  const hasMoves = (trainer.partyFlags & details.partyFlags.customMovesMask) !== 0
  const hasItems = (trainer.partyFlags & details.partyFlags.heldItemMask) !== 0
  const stride = hasMoves ? 16 : 8

  return Array.from({ length: count }, (_, index) => {
    const offset = start + index * stride
    const movesAt = hasMoves ? (hasItems ? 8 : 6) : -1
    return {
      iv: rom.readU16LE(offset),
      level: rom.readU8(offset + 2),
      speciesId: rom.readU16LE(offset + 4),
      heldItemId: hasItems ? rom.readU16LE(offset + 6) : 0,
      moveIds:
        movesAt < 0
          ? []
          : Array.from({ length: 4 }, (_, move) => rom.readU16LE(offset + movesAt + move * 2))
    }
  })
}

function romText(rom: RomImage, offset: number, length: number): string {
  return expandLigatureGlyphs(decodeGen3WesternText(rom.readBytes(offset, length))).trim()
}

function romLookup(rom: RomImage, definition: TextLookupDefinition, id: number): string | null {
  if (id < 0 || id >= definition.entryCount) return null
  const text = romText(
    rom,
    definition.romOffset + id * definition.entryStride,
    definition.textLength
  )
  // The unused slots of every one of these tables are filled with question
  // marks or dashes, and neither is a name to look up.
  return text === '' || /^[?–—-]+$/.test(text) ? null : text
}

/* -------------------------------------------------------------------------- */
/* Vocabularies — a ROM number, this project's word for it                    */
/* -------------------------------------------------------------------------- */

/** The headers that declare the four numbered vocabularies a party uses. */
const VOCABULARY_HEADERS = ['species.h', 'moves.h', 'items.h', 'trainers.h'] as const

/**
 * Where a ROM keeps the names for one of its numbered tables, found rather
 * than assumed.
 *
 * `trainerDetails.lookups` gives these as bare offsets measured on retail
 * Emerald, and a hack that has expanded its species list has moved them. On the
 * hack this importer was written for, reading species names at the retail
 * offset yields five names out of 412 and item names none at all — from which
 * every party member would be reported unresolvable and no trainer could be
 * imported.
 *
 * The profile already knows how to find them: each table's source carries the
 * symbol and the literal-pool sites that hold its address, which is what
 * `resolveTableAnchor` reads. So the anchor is asked first and the retail
 * offset is the fallback, and whichever answered is said out loud — a name
 * table read at the wrong address decodes to plausible-looking rubbish rather
 * than failing.
 */
interface NameTable {
  readonly definition: TextLookupDefinition
  /** Null when the profile's baseline was used because no anchor resolved. */
  readonly foundAt: 'anchor' | 'baseline'
  readonly relocated: boolean
}

function locateNames(
  rom: RomImage,
  profile: TableProfileDefinition,
  editorId: string,
  fallback: TextLookupDefinition
): NameTable {
  const table = profile.tables[editorId]
  const field = table?.fields.find((entry) => entry.key === 'name')
  const source =
    field && 'sourceId' in field
      ? table?.sources.find((entry) => entry.id === field.sourceId)
      : undefined

  if (!table || !field || !source || !('offset' in field) || !('length' in field)) {
    return { definition: fallback, foundAt: 'baseline', relocated: false }
  }

  const { resolved } = resolveTableAnchor(rom, {
    symbol: source.symbol,
    baselineAddress: (0x0800_0000 + source.romOffset) >>> 0,
    referenceSites: source.referenceSites ?? []
  })
  if (!resolved) return { definition: fallback, foundAt: 'baseline', relocated: false }

  return {
    definition: {
      // The name is a field inside the record, not a table of its own: an item
      // name sits at offset 0 of a 44-byte `gItems` entry.
      romOffset: resolved.offset + field.offset,
      entryCount: source.entryCount,
      entryStride: source.entryStride,
      textLength: field.length
    },
    foundAt: 'anchor',
    relocated: resolved.relocated
  }
}

interface Resolved {
  /** What to write into the `.party` file, verbatim. */
  readonly text: string
  /** What this project numbers it, which is often not what the ROM does. */
  readonly projectValue: number | null
  readonly route: ResolutionRoute
}

interface Vocabulary {
  /** `SPECIES`, `MOVE`, `ITEM` — the prefix its constants are declared under. */
  readonly prefix: string
  readonly label: string
  readonly registry: SymbolRegistry
  /** Which field of a record holds its display name. */
  readonly nameField: string
  readonly byValue: ReadonlyMap<number, DataRecord>
  readonly byDisplayName: ReadonlyMap<string, readonly DataRecord[]>
  readonly romName: (id: number) => string | null
  readonly alignment: VocabularyAlignment
}

interface Vocabularies {
  readonly species: Vocabulary
  readonly moves: Vocabulary
  readonly items: Vocabulary
  readonly registry: SymbolRegistry
  readonly alignment: readonly VocabularyAlignment[]
  readonly notes: readonly string[]
}

function buildVocabularies(
  rootPath: string,
  rom: RomImage,
  profile: TableProfileDefinition,
  details: TrainerDetailsDefinition
): Vocabularies {
  const registry = loadSymbolRegistry(rootPath, { headers: [...VOCABULARY_HEADERS] })
  const notes: string[] = []

  const build = (
    prefix: string,
    label: string,
    nameField: string,
    editorId: string,
    fallback: TextLookupDefinition,
    records: readonly DataRecord[]
  ): Vocabulary => {
    const table = locateNames(rom, profile, editorId, fallback)
    if (table.foundAt === 'baseline') {
      notes.push(
        `This ROM's ${label} names were read at the profile's retail offset because the ` +
          `references to that table could not be resolved; if it has been moved, every ${label} ` +
          `here will fail to resolve rather than resolving wrongly`
      )
    } else if (table.relocated) {
      notes.push(
        `This ROM keeps its ${label} names at ${toHex(table.definition.romOffset)}, not where ` +
          `retail Emerald does`
      )
    }
    return buildVocabulary(
      prefix,
      label,
      nameField,
      registry,
      records,
      (id) => romLookup(rom, table.definition, id),
      table.definition.entryCount
    )
  }

  const species = build(
    'SPECIES',
    'species',
    'speciesName',
    'species',
    details.lookups.species,
    readSpecies(rootPath).records
  )
  const moves = build(
    'MOVE',
    'moves',
    'name',
    'moves',
    details.lookups.moves,
    readTable(rootPath, 'moves').records
  )
  const items = build(
    'ITEM',
    'items',
    'name',
    'items',
    details.lookups.items,
    readTable(rootPath, 'items').records
  )

  return {
    species,
    moves,
    items,
    registry,
    alignment: [species.alignment, moves.alignment, items.alignment],
    notes
  }
}

function buildVocabulary(
  prefix: string,
  label: string,
  nameField: string,
  registry: SymbolRegistry,
  records: readonly DataRecord[],
  romName: (id: number) => string | null,
  romEntryCount: number
): Vocabulary {
  const byValue = new Map<number, DataRecord>()
  const byDisplayName = new Map<string, DataRecord[]>()

  for (const record of records) {
    const value = registry.values.get(record.key)
    // First wins: expansion declares base forms before their Mega, Gmax and
    // regional variants, and those variants share a display name with the base.
    if (value !== undefined && !byValue.has(value)) byValue.set(value, record)

    const shown = stringField(record, nameField)
    if (shown === null) continue
    const key = looseName(shown)
    byDisplayName.set(key, [...(byDisplayName.get(key) ?? []), record])
  }

  // Measured before anything is resolved for real, because whether the index
  // may be used at all is a property of these two artefacts rather than of the
  // value being looked up.
  let resolved = 0
  let total = 0
  let sameIndex = 0
  let differentIndex = 0
  for (let id = 1; id < romEntryCount; id += 1) {
    const name = romName(id)
    if (name === null) continue
    total += 1
    const value = registry.values.get(`${prefix}_${constantise(name)}`)
    if (value === undefined) continue
    resolved += 1
    if (value === id) sameIndex += 1
    else differentIndex += 1
  }

  return {
    prefix,
    label,
    registry,
    nameField,
    byValue,
    byDisplayName,
    romName,
    alignment: {
      label,
      resolved,
      total,
      sameIndex,
      differentIndex,
      // One disagreement is enough to disqualify the index everywhere: a
      // vocabulary is renumbered as a whole, and "mostly aligned" describes an
      // importer that is wrong about a minority of parties rather than all of
      // them, which is harder to notice and no better.
      indexUsable: differentIndex === 0 && sameIndex >= 32
    }
  }
}

/**
 * One ROM id, resolved through this project's own headers.
 *
 * The constant route is first and does nearly all the work, because expansion
 * keeps the old spellings as aliases — `MOVE_VICEGRIP`, `ITEM_PARLYZ_HEAL`,
 * `ITEM_STICK`, `SPECIES_DEOXYS` — so the ROM's own text usually *is* a symbol
 * this project declares. The display-name route catches the handful it renamed
 * outright (`MYSTICTICKET` became `Mystic Ticket`), and the index route runs
 * only for a vocabulary measured to be numbered identically.
 */
function resolveValue(vocabulary: Vocabulary, romId: number): Resolved | null {
  if (romId === 0) return null
  const name = vocabulary.romName(romId)

  if (name !== null) {
    const symbol = `${vocabulary.prefix}_${constantise(name)}`
    const value = vocabulary.registry.values.get(symbol)
    if (value !== undefined) {
      const record = vocabulary.byValue.get(value)
      // A symbol with no record behind it is normal rather than broken: TMs are
      // declared as `ITEM_TM01` and defined under their move's name, and Unown
      // is written with a macro this reader does not expand. The symbol is a
      // perfectly good thing to write — `trainerproc` passes a constant
      // straight through.
      return {
        text: record ? spelling(vocabulary, record, value) : symbol,
        projectValue: value,
        route: 'name'
      }
    }

    // Only records whose key the headers still declare. A data file can carry a
    // record the constants header has dropped or renamed, and writing that key
    // would put a symbol in the `.party` file that nothing defines — which
    // fails at the link, long after anyone would connect it to an import.
    const candidates = (vocabulary.byDisplayName.get(looseName(name)) ?? []).filter((record) =>
      vocabulary.registry.values.has(record.key)
    )
    if (candidates.length > 0) {
      const chosen = lowestValued(vocabulary, candidates)
      const value = vocabulary.registry.values.get(chosen.key) as number
      return {
        text: spelling(vocabulary, chosen, value),
        projectValue: value,
        route: 'display-name'
      }
    }
  }

  if (vocabulary.alignment.indexUsable) {
    const record = vocabulary.byValue.get(romId)
    if (record)
      return { text: spelling(vocabulary, record, romId), projectValue: romId, route: 'index' }
  }

  return null
}

/**
 * How to spell a resolved record in the file.
 *
 * The display name, when reading it back lands on the same record — which is
 * what the rest of the file uses, so an imported trainer looks like the ones
 * beside it and a replaced upstream trainer produces no spelling churn in the
 * diff. Otherwise the constant, which cannot be misread: `Farfetch'd` is the
 * declared name of both `SPECIES_FARFETCHD` and `SPECIES_FARFETCHD_GALAR`, and
 * `Bike` does not read back as `ITEM_BICYCLE` at all.
 */
function spelling(vocabulary: Vocabulary, record: DataRecord, value: number): string {
  const shown = stringField(record, vocabulary.nameField)
  if (shown === null || shown === '') return record.key
  // Parentheses, `@` and `/` are the header line's own punctuation, so a name
  // carrying one could not be written there unambiguously.
  if (/[()@/]/.test(shown)) return record.key
  const round = vocabulary.registry.values.get(`${vocabulary.prefix}_${constantise(shown)}`)
  return round === value ? shown : record.key
}

function lowestValued(vocabulary: Vocabulary, records: readonly DataRecord[]): DataRecord {
  let best = records[0]
  let bestValue = vocabulary.registry.values.get(best.key) ?? Number.MAX_SAFE_INTEGER
  for (const record of records.slice(1)) {
    const value = vocabulary.registry.values.get(record.key) ?? Number.MAX_SAFE_INTEGER
    if (value < bestValue) {
      best = record
      bestValue = value
    }
  }
  return best
}

/**
 * A ROM name as the constant a project would declare it under.
 *
 * Follows `tools/trainerproc/main.c`'s own `fprint_constant` — uppercase,
 * apostrophes dropped, everything else to an underscore — with two additions
 * the ROM forces. Runs of punctuation collapse, because `RM. 1 KEY` is declared
 * as `ITEM_RM_1_KEY` and not `ITEM_RM__1_KEY`; and the gender glyphs become
 * `_F` and `_M`, because `NIDORAN♀` is `SPECIES_NIDORAN_F` and stripping the
 * glyph would make the two Nidoran the same word.
 */
function constantise(name: string): string {
  return name
    .replace(/♀/g, '_F')
    .replace(/♂/g, '_M')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/['’]/g, '')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/** The same, with the separators dropped, for matching a display name. */
function looseName(name: string): string {
  return constantise(name).replace(/_/g, '')
}

/* -------------------------------------------------------------------------- */
/* Which TRAINER_ constant a ROM row is                                       */
/* -------------------------------------------------------------------------- */

/**
 * Which header numbers the trainers in each `.party` file.
 *
 * **Both headers number from zero**, so `TRAINER_SAWYER_1` and
 * `TRAINER_YOUNGSTER_BEN` are both row 1, and `TRAINER_ROXANNE_1` shares row
 * 265 with `TRAINER_TEAM_ROCKET_GRUNT_15`. That is not a bug in either: the
 * FireRed trainers have their own file and their own generated table. It does
 * mean a row index alone never names a trainer — which file is receiving it is
 * the other half of the answer, and this is that half written down.
 *
 * The other two files are deliberately absent, because neither is numbered by
 * these headers: `battle_partners.party` declares `PARTNER_*` from its own
 * table, and `debug_trainers.party` declares `DEBUG_TRAINER_*`. A ROM trainer
 * row has no meaning in either.
 */
const OPPONENT_HEADER_FOR: Partial<Record<PartyFileKey, string>> = {
  trainers: 'opponents.h',
  trainersFrlg: 'opponents_frlg.h'
}

interface TrainerNames {
  /** Row index to the `TRAINER_*` the receiving file's header gives it. */
  readonly idsAt: ReadonlyMap<number, string>
}

function readTrainerNames(rootPath: string, file: PartyFileKey): TrainerNames {
  const header = OPPONENT_HEADER_FOR[file]
  if (header === undefined) {
    throw new TrainerImportError(
      `${PARTY_FILES[file]} is not numbered by a trainer header, so a ROM trainer row has no name in it`
    )
  }

  const idsAt = new Map<number, string>()
  const registry = loadSymbolRegistry(rootPath, { headers: [header] })
  for (const [name, value] of registry.values) {
    // First wins, which is the order the header declares them in: a later
    // `#define TRAINER_X TRAINER_Y` alias does not displace the real name.
    if (name.startsWith('TRAINER_') && !idsAt.has(value)) idsAt.set(value, name)
  }
  return { idsAt }
}

/** The id from a row that the receiving file already declares, if it does. */
function declaredId(names: TrainerNames, document: PartyDocument, romId: number): string | null {
  const id = names.idsAt.get(romId)
  return id !== undefined && findTrainer(document, id) !== null ? id : null
}

/* -------------------------------------------------------------------------- */
/* Calibration — the same table twice, read from both sides                   */
/* -------------------------------------------------------------------------- */

interface Calibration {
  readonly trainerClass: ReadonlyMap<number, string>
  readonly pic: ReadonlyMap<number, string>
  readonly music: ReadonlyMap<number, string>
  readonly gender: ReadonlyMap<number, string>
  /** Keyed by the whole 32-bit word, because the project spells combinations. */
  readonly ai: ReadonlyMap<number, string>
  readonly agreeingRows: number
  readonly report: TrainerImportCalibration
}

interface Learner {
  readonly label: string
  readonly seen: Map<number, Map<string, number>>
}

/**
 * Learns what this project calls the ROM's class, picture, theme and AI ids.
 *
 * None of those four has a name anywhere in the ROM — the picture is graphics,
 * the theme and the AI flags are numbers the engine switches on — so no lookup
 * can recover them the way species and moves are recovered. What *is* available
 * is that both artefacts hold the same 855-row table: the ROM's row 265 and the
 * project's `TRAINER_ROXANNE_1` are the same trainer, and the project's copy
 * already spells every one of these fields.
 *
 * Only rows whose stored name still agrees are used. A hack rewrites the
 * trainers it changes, so a row where the two names differ is precisely a row
 * that can teach nothing, and including it would teach the hack's picture id
 * under upstream's picture name.
 *
 * A value two agreeing rows spell differently is dropped rather than
 * majority-voted, and named in the report. Over this project's 854 agreeing
 * rows there were none.
 */
function calibrate(
  rom: RomImage,
  table: TrainerLayout,
  document: PartyDocument,
  names: TrainerNames
): Calibration {
  const trainerClass: Learner = { label: 'trainer class', seen: new Map() }
  const pic: Learner = { label: 'trainer picture', seen: new Map() }
  const music: Learner = { label: 'encounter theme', seen: new Map() }
  const gender: Learner = { label: 'gender', seen: new Map() }
  const ai: Learner = { label: 'AI flags', seen: new Map() }

  let pairedRows = 0
  let agreeingRows = 0

  for (let romId = 0; romId < table.count; romId += 1) {
    const id = declaredId(names, document, romId)
    if (id === null) continue
    const projected = findTrainer(document, id)
    if (!projected) continue
    pairedRows += 1

    const record = readRomTrainer(rom, table, romId)
    if (record.name.toUpperCase() !== (projected.name ?? '').trim().toUpperCase()) continue
    agreeingRows += 1

    observe(trainerClass, record.classId, projected.trainerClass)
    observe(pic, record.spriteId, projected.pic)
    observe(music, record.encounterMusicId, projected.music)
    observe(gender, record.genderId, projected.gender)
    observe(ai, record.aiFlags, projected.aiFlags.length > 0 ? projected.aiFlags.join(' / ') : null)
  }

  const learners = [trainerClass, pic, music, gender, ai]
  const resolved = new Map(learners.map((learner) => [learner, settled(learner)]))

  return {
    trainerClass: resolved.get(trainerClass)!,
    pic: resolved.get(pic)!,
    music: resolved.get(music)!,
    gender: resolved.get(gender)!,
    ai: resolved.get(ai)!,
    agreeingRows,
    report: {
      pairedRows,
      agreeingRows,
      fields: learners.map((learner) => ({
        label: learner.label,
        learned: resolved.get(learner)!.size,
        conflicts: conflictsOf(learner)
      }))
    }
  }
}

function observe(learner: Learner, value: number, text: string | null): void {
  if (text === null) return
  const bucket = learner.seen.get(value) ?? new Map<string, number>()
  bucket.set(text, (bucket.get(text) ?? 0) + 1)
  learner.seen.set(value, bucket)
}

function settled(learner: Learner): ReadonlyMap<number, string> {
  const out = new Map<number, string>()
  for (const [value, bucket] of learner.seen) {
    if (bucket.size === 1) out.set(value, [...bucket.keys()][0])
  }
  return out
}

function conflictsOf(learner: Learner): readonly string[] {
  const out: string[] = []
  for (const [value, bucket] of learner.seen) {
    if (bucket.size < 2) continue
    out.push(`${value} is spelled ${[...bucket.keys()].map((text) => `"${text}"`).join(' and ')}`)
  }
  return out
}

/* -------------------------------------------------------------------------- */
/* AI flags, when calibration has not seen the combination                    */
/* -------------------------------------------------------------------------- */

interface EngineFlags {
  /** Bit position to the `AI_FLAG_*` this project declares for it. */
  readonly projectBits: ReadonlyMap<number, string>
  /** Bit position to the name the ROM's engine has for it, from the profile. */
  readonly vanillaBits: ReadonlyMap<number, string>
}

/**
 * The AI flag bits, from both sides, so a novel combination can be checked.
 *
 * The bits were reassigned between the two engines and the reassignment is not
 * uniform: bits 0–2 are the same flag under the same name, bit 3 was renamed,
 * bit 5 became a different behaviour entirely, and vanilla's roaming, safari
 * and first-battle flags moved from 29–31 to 61–63 while expansion put new
 * behaviour in the bits they left. So a bit is only trusted when both sides
 * call it the same thing, and every other set bit is reported by number.
 *
 * The project's own header is parsed here rather than through the symbol
 * registry because these are written `AI_FLAG(3)` — a function-like macro the
 * registry deliberately does not evaluate.
 */
function readEngineFlags(rootPath: string, details: TrainerDetailsDefinition): EngineFlags {
  const projectBits = new Map<number, string>()
  try {
    const source = readFileSync(join(rootPath, 'include/constants/battle_ai.h'), 'utf8')
    for (const match of source.matchAll(
      /^[ \t]*#define[ \t]+(AI_FLAG_[A-Z0-9_]+)[ \t]+AI_FLAG\((\d+)\)/gm
    )) {
      const bit = Number.parseInt(match[2], 10)
      if (!projectBits.has(bit)) projectBits.set(bit, match[1])
    }
  } catch {
    // A project without the header is a version difference, not a failure: the
    // AI flags then simply never resolve, which the plan reports by number.
  }

  const vanillaBits = new Map<number, string>()
  for (const entry of details.aiFlagLabels ?? []) {
    vanillaBits.set(entry.bit, constantise(entry.label))
  }

  return { projectBits, vanillaBits }
}

/** The flags a raw AI word becomes, and the bits that could not be named. */
function resolveAiFlags(
  flags: EngineFlags,
  value: number
): { readonly names: readonly string[]; readonly unnamed: readonly number[] } {
  const names: string[] = []
  const unnamed: number[] = []

  for (let bit = 0; bit < 32; bit += 1) {
    if ((value & (1 << bit)) === 0) continue
    const project = flags.projectBits.get(bit)
    const vanilla = flags.vanillaBits.get(bit)
    if (project && vanilla && project.replace(/^AI_FLAG_/, '') === vanilla) names.push(project)
    else unnamed.push(bit)
  }

  return { names, unnamed }
}

/* -------------------------------------------------------------------------- */
/* One trainer                                                                */
/* -------------------------------------------------------------------------- */

interface PlanContext {
  readonly document: PartyDocument
  readonly file: PartyFileKey
  readonly names: TrainerNames
  readonly calibration: Calibration
  readonly vocabularies: Vocabularies
  readonly engineFlags: EngineFlags
}

/** The engine builds six; a seventh member of a ROM party never battles. */
const BATTLE_PARTY_SIZE = 6

function planOne(
  rom: RomImage,
  details: TrainerDetailsDefinition,
  record: RomTrainer,
  context: PlanContext
): PlannedTrainer {
  const problems: TrainerImportProblem[] = []
  const notes: string[] = []

  const target = resolveTarget(context, record)
  const scope = target.id ?? `ROM trainer ${record.id}`
  if (target.problem) problems.push({ scope, detail: target.problem })

  const changes: { -readonly [K in keyof TrainerChange]: TrainerChange[K] } = {
    name: record.name,
    gender: record.genderId === 1 ? 'Female' : 'Male',
    doubleBattle: record.doubleBattle
  }

  const trainerClass = context.calibration.trainerClass.get(record.classId)
  if (trainerClass !== undefined) changes.trainerClass = trainerClass
  else {
    const className = romLookup(rom, details.classNames, record.classId)
    const symbol = className === null ? null : `TRAINER_CLASS_${constantise(className)}`
    if (symbol !== null && context.vocabularies.registry.values.has(symbol)) {
      changes.trainerClass = symbol
    } else {
      problems.push({
        scope,
        detail:
          `trainer class ${record.classId}` +
          (className === null ? '' : ` (${className} in this ROM)`) +
          ` is not one this project declares; its Class line is left as it was`
      })
    }
  }

  // The picture is the one field with no name on either side of the bridge: a
  // ROM sprite id indexes graphics, and expansion's `TRAINER_PIC_*` order is
  // its own — vanilla's Hiker is 0 and this project's is 11. Only calibration
  // can cross it, and where calibration has not seen the id, saying so is the
  // only honest answer.
  const pic = context.calibration.pic.get(record.spriteId)
  if (pic !== undefined) changes.pic = pic
  else {
    problems.push({
      scope,
      detail:
        `trainer picture ${record.spriteId} could not be matched to a TRAINER_PIC constant — ` +
        `pictures have no name in the ROM, and this project's picture order is not the ROM's`
    })
  }

  const music = context.calibration.music.get(record.encounterMusicId)
  if (music !== undefined) changes.music = music
  else {
    const symbol = musicSymbolAt(context.vocabularies.registry, record.encounterMusicId)
    if (symbol !== null) {
      changes.music = symbol
      notes.push(
        `${scope}: encounter theme ${record.encounterMusicId} was taken as ${symbol} on the ` +
          `project's own constant order, which nothing in the ROM confirms`
      )
    } else {
      problems.push({
        scope,
        detail: `encounter theme ${record.encounterMusicId} is not one this project declares`
      })
    }
  }

  const items = resolveItems(context.vocabularies, record.itemIds, scope, problems)
  if (items !== undefined) changes.items = items

  const aiText = context.calibration.ai.get(record.aiFlags)
  if (aiText !== undefined) changes.aiFlags = aiText === '' ? null : aiText.split(' / ')
  else {
    const { names: flagNames, unnamed } = resolveAiFlags(context.engineFlags, record.aiFlags)
    for (const bit of unnamed) {
      problems.push({
        scope,
        detail:
          `AI flag bit ${bit} is set in the ROM, and this project's flag at that bit is not the ` +
          `one the ROM's engine has there; it is left out of the AI line`
      })
    }
    changes.aiFlags = flagNames.length > 0 ? flagNames : null
  }

  // Vanilla defines two bits of this byte, and both are the party record's
  // shape rather than anything the format stores. A third bit is a hack's own
  // and has nowhere to go.
  const knownFlags = details.partyFlags.customMovesMask | details.partyFlags.heldItemMask
  if ((record.partyFlags & ~knownFlags) !== 0) {
    problems.push({
      scope,
      detail:
        `party flags ${toHex(record.partyFlags)} set bit(s) outside the two this ROM's engine ` +
        `defines, and the .party format has no field for them`
    })
  }

  const party = planParty(rom, details, record, context, scope, problems, notes)

  const existing = target.id === null ? null : findTrainer(context.document, target.id)
  for (const line of replacedSlotNotes(party, existing)) notes.push(`${scope}: ${line}`)
  if (existing?.copyPool) {
    notes.push(
      `${scope} borrows its party from ${existing.copyPool} with Copy Pool; the imported party ` +
        `is written beside that line and the engine will still take the borrowed one`
    )
  }
  if (existing?.poolRules) {
    notes.push(`${scope} declares Pool Rules, so its party is a pool the engine draws from`)
  }

  const missingPicture = target.action === 'create' && changes.pic === undefined
  if (missingPicture) {
    problems.push({
      scope,
      detail: `a new trainer needs a Pic line and this one could not be resolved, so ${scope} cannot be created`
    })
  }

  const importable =
    target.id !== null && !missingPicture && party.every((member) => member.problems.length === 0)

  return {
    romTrainerId: record.id,
    romName: record.name,
    id: target.id ?? '',
    file: context.file,
    action: target.action,
    changes,
    party,
    existingPartySize: existing?.party.length ?? 0,
    problems,
    notes: [...new Set(notes)],
    importable
  }
}

/**
 * What a slot loses when the species in it changes.
 *
 * Said at plan time because it is the one thing an import silently *removes*
 * that the ROM never mentioned. A key outside the set `pokemonChange` clears is
 * kept instead, and that is worth saying too — an unrecognised attribute
 * written for a Wobbuffet is still there when the slot becomes a Nosepass.
 */
const CLEARED_ON_SPECIES_CHANGE = new Set([
  'Ability',
  'Nature',
  'Ball',
  'Happiness',
  'Shiny',
  'Gigantamax',
  'Dynamax Level',
  'Tera Type',
  'Tags',
  'EVs'
])

function replacedSlotNotes(
  party: readonly PlannedPokemon[],
  existing: PartyTrainer | null
): readonly string[] {
  if (!existing) return []
  const notes: string[] = []

  for (const member of party) {
    const current = existing.party[member.slot - 1]
    if (!current || member.species === '' || sameSpecies(member.species, current.species)) continue

    const keys = [...current.fields.keys()].filter((key) => key !== 'Level' && key !== 'IVs')
    const cleared = keys.filter((key) => CLEARED_ON_SPECIES_CHANGE.has(key))
    const kept = keys.filter((key) => !CLEARED_ON_SPECIES_CHANGE.has(key))

    if (cleared.length > 0) {
      notes.push(
        `slot ${member.slot} becomes ${member.species} where the project had ${current.species}, ` +
          `so its ${cleared.join(', ')} — chosen for the Pokémon that was there — is dropped`
      )
    }
    if (kept.length > 0) {
      notes.push(
        `slot ${member.slot} keeps its ${kept.join(', ')} although the species changed; the ROM ` +
          `has no field for those and this importer does not guess at them`
      )
    }
  }

  return notes
}

interface TargetTrainer {
  readonly id: string | null
  readonly action: 'replace' | 'create'
  readonly problem: string | null
}

/**
 * Which trainer in the receiving file this ROM row is, and whether it is there.
 *
 * A row the file already declares is a **replace**, and replacing upstream's
 * copy is the point of the exercise — the project was seeded with 855 trainers
 * nobody wrote. It is still named in the plan rather than done quietly.
 */
function resolveTarget(context: PlanContext, record: RomTrainer): TargetTrainer {
  const declared = declaredId(context.names, context.document, record.id)
  if (declared !== null) return { id: declared, action: 'replace', problem: null }

  const named = context.names.idsAt.get(record.id)
  if (named !== undefined) return { id: named, action: 'create', problem: null }
  return {
    id: null,
    action: 'create',
    problem:
      `${OPPONENT_HEADER_FOR[context.file]} declares no TRAINER_ constant for row ${record.id}, ` +
      `so there is nothing to import it as`
  }
}

/** `TRAINER_ENCOUNTER_MUSIC_*` for an id, from the project's own header. */
function musicSymbolAt(registry: SymbolRegistry, id: number): string | null {
  for (const [name, value] of registry.values) {
    if (value === id && name.startsWith('TRAINER_ENCOUNTER_MUSIC_')) return name
  }
  return null
}

/**
 * The trainer's own bag — Full Restores and the like, not held items.
 *
 * Returns `undefined` to leave the project's line alone, which is what an
 * unresolved item means: dropping it would quietly make the fight easier, and
 * writing a number would not build.
 */
function resolveItems(
  vocabularies: Vocabularies,
  itemIds: readonly number[],
  scope: string,
  problems: TrainerImportProblem[]
): readonly string[] | null | undefined {
  const carried = itemIds.filter((id) => id !== 0)
  if (carried.length === 0) return null

  const names: string[] = []
  for (const id of carried) {
    const resolved = resolveValue(vocabularies.items, id)
    if (!resolved) {
      problems.push({ scope, detail: unresolvedDetail(vocabularies.items, id, 'a bag item') })
      return undefined
    }
    names.push(resolved.text)
  }
  return names
}

function planParty(
  rom: RomImage,
  details: TrainerDetailsDefinition,
  record: RomTrainer,
  context: PlanContext,
  scope: string,
  problems: TrainerImportProblem[],
  notes: string[]
): readonly PlannedPokemon[] {
  if (record.partySize === 0) return []

  if (record.partySize > BATTLE_PARTY_SIZE) {
    notes.push(
      `${scope} declares ${record.partySize} party members in the ROM; only the first ` +
        `${BATTLE_PARTY_SIZE} are read, because that is all the engine builds`
    )
  }
  const count = Math.min(record.partySize, BATTLE_PARTY_SIZE)
  const members = readRomParty(rom, details, record, count)
  if (members.length === 0) {
    problems.push({
      scope,
      detail: `the party pointer ${toHex(record.partyPointer)} is not an address in this ROM, so its ${record.partySize} Pokémon could not be read`
    })
    return []
  }

  return members.map((member, index) => planMember(member, index, context, scope))
}

function planMember(
  member: RomPartyMember,
  index: number,
  context: PlanContext,
  scope: string
): PlannedPokemon {
  const slot = index + 1
  const problems: TrainerImportProblem[] = []
  const where = `${scope} slot ${slot}`

  const species = resolveValue(context.vocabularies.species, member.speciesId)
  if (!species) {
    problems.push({
      scope: where,
      detail: unresolvedDetail(context.vocabularies.species, member.speciesId, 'a species')
    })
  }

  let heldItem: string | null = null
  if (member.heldItemId !== 0) {
    const item = resolveValue(context.vocabularies.items, member.heldItemId)
    if (item) heldItem = item.text
    else {
      problems.push({
        scope: where,
        detail: unresolvedDetail(context.vocabularies.items, member.heldItemId, 'a held item')
      })
    }
  }

  const moves: string[] = []
  for (const moveId of member.moveIds) {
    if (moveId === 0) continue
    const move = resolveValue(context.vocabularies.moves, moveId)
    if (move) moves.push(move.text)
    else {
      problems.push({
        scope: where,
        detail: unresolvedDetail(context.vocabularies.moves, moveId, 'a move')
      })
    }
  }

  return {
    slot,
    species: species?.text ?? '',
    speciesRoute: species?.route ?? 'direct',
    romSpeciesId: member.speciesId,
    projectSpeciesId: species?.projectValue ?? null,
    level: member.level,
    heldItem,
    moves,
    romIv: member.iv,
    // `battle_main.c`: `fixedIV = partyData[i].iv * MAX_PER_STAT_IVS / 255`.
    iv: Math.floor((member.iv * 31) / 255),
    problems
  }
}

/** A refusal that names what was actually found, not merely that it failed. */
function unresolvedDetail(vocabulary: Vocabulary, romId: number, what: string): string {
  const name = vocabulary.romName(romId)
  const symbol = name === null ? null : `${vocabulary.prefix}_${constantise(name)}`
  if (symbol === null) {
    return (
      `${what} of ${romId}, which this ROM's ${vocabulary.label} table has no name for and this ` +
      `project's ${vocabulary.label} numbering does not share`
    )
  }
  return `${symbol} is not declared by this project (${what} the ROM calls ${name}, number ${romId})`
}

function toHex(value: number): string {
  return `0x${value.toString(16)}`
}

/* -------------------------------------------------------------------------- */
/* The channel layer                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The plan in the shape the renderer takes.
 *
 * **The profile must be anchor-resolved before it gets here.** At retail
 * offsets the user's hack yields 5 species names out of 412 and no item names
 * at all — its tables have moved — so every party would be refused for reasons
 * that read like the ROM was corrupt. `resolveWholeTableProfile` in the
 * handler layer is what produces the profile this expects; the caller passes
 * it in rather than this file reaching for one, because only the handler knows
 * which ROM session is open.
 */
export function planProjectTrainerImport(
  rom: RomImage,
  profile: TableProfileDefinition,
  session: ExpansionDocumentSession,
  request: {
    readonly romTrainerIds: readonly number[]
    readonly file?: PartyFileKey
  }
): ProjectTrainerImportPlan {
  let plan: TrainerImportPlan
  try {
    plan = planTrainerImport(rom, profile, session, {
      romTrainerIds: request.romTrainerIds,
      ...(request.file === undefined ? {} : { file: request.file })
    })
  } catch (cause) {
    return {
      status: 'unavailable',
      reason: cause instanceof Error ? cause.message : 'The trainer import could not be planned',
      file: request.file ?? 'trainers',
      path: '',
      trainers: [],
      created: [],
      replaced: [],
      alignment: [],
      calibration: { pairedRows: 0, agreeingRows: 0, fields: [] },
      problems: [],
      notes: []
    }
  }

  return {
    status: 'ready',
    reason: '',
    file: plan.file,
    path: plan.path,
    trainers: plan.trainers.map((trainer) => ({
      romTrainerId: trainer.romTrainerId,
      id: trainer.id,
      name: trainer.romName,
      partySize: trainer.party.length,
      // The plan's own verdict, not a lookup against `replaced` — a trainer
      // that could not be resolved is in neither list and would otherwise
      // read as a create.
      replaces: trainer.action === 'replace',
      importable: trainer.importable,
      problems: trainer.problems.map((problem) => `${problem.scope}: ${problem.detail}`)
    })),
    created: [...plan.created],
    replaced: [...plan.replaced],
    alignment: plan.alignment.map((entry) => ({
      label: entry.label,
      resolved: entry.resolved,
      total: entry.total,
      sameIndex: entry.sameIndex,
      differentIndex: entry.differentIndex,
      indexUsable: entry.indexUsable
    })),
    calibration: {
      pairedRows: plan.calibration.pairedRows,
      agreeingRows: plan.calibration.agreeingRows,
      fields: plan.calibration.fields.map((field) => ({
        label: field.label,
        learned: field.learned,
        conflicts: [...field.conflicts]
      }))
    },
    problems: plan.problems.map((problem) => ({ scope: problem.scope, detail: problem.detail })),
    notes: [...plan.notes]
  }
}

export function commitProjectTrainerImport(
  rom: RomImage,
  profile: TableProfileDefinition,
  session: ExpansionDocumentSession,
  request: {
    readonly romTrainerIds: readonly number[]
    readonly file?: PartyFileKey
  }
): ProjectTrainerImportReport {
  // Re-planned rather than carried back from the preview: a plan holds every
  // resolved species, move and item for every party member, and letting that
  // round-trip through the renderer would let a caller hand back something the
  // ROM never said.
  const plan = planTrainerImport(rom, profile, session, {
    romTrainerIds: request.romTrainerIds,
    ...(request.file === undefined ? {} : { file: request.file })
  })
  const report = commitTrainerImport(session, plan)
  return {
    path: report.path,
    written: [...report.written],
    skipped: [...report.skipped],
    unchanged: report.unchanged,
    notes: [...report.notes]
  }
}
