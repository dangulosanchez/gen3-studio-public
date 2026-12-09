import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  EditorEntity,
  EditorEntitySummary,
  EditorValue,
  EntityPage,
  EntityQuery
} from '@gen3/editor-core'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import {
  PARTY_FILES,
  TRAINERPROC_DEFAULT_LEVEL,
  readPartyFile,
  type PartyDocument,
  type PartyPokemon,
  type PartyTrainer,
  type StatSpread
} from './party-reader'
import {
  addPokemon,
  editPokemon,
  editTrainer,
  mergeStats,
  planPartyWrite,
  removePokemon,
  PartyWriteError,
  type NewPokemon,
  type PartyEdit,
  type PartyWritePlan,
  type PokemonChange,
  type StatChange,
  type TrainerChange
} from './party-write'
import { readTrainerClasses, type TrainerClassRow } from './trainer-classes'
import {
  describeSpeciesPalette,
  describeSpeciesSheet,
  type SpeciesPaletteField,
  type SpeciesPicField
} from './species-graphics-write'
import { loadSymbolRegistry, type SymbolRegistry } from './symbols'
import {
  projectItemIconPaths,
  readIconPalettes,
  readItemIconPalette,
  readSpeciesIconPalIndex
} from './species-icons'
import type { ProjectTableAvailability } from './project-table-reader'

/**
 * A project's trainers, in the shape the Trainers catalog editor consumes.
 *
 * The species adapter (`project-table-reader.ts`) answers the same four
 * questions for a table of C entries. This answers them for the `.party` files,
 * and the difference between the two decides everything below: a species field
 * is one C statement whose text is either a value or an expression, while a
 * trainer is a *record in another language* — Showdown team syntax — that the
 * build compiles into the struct the ROM editor was written against.
 *
 * So this reader is a translator, not a classifier. Three translations, each of
 * which fails honestly rather than guessing:
 *
 * **Names to numbers.** The editor's party controls are numeric: they send
 * `speciesId: 227`, not `Skarmory`. A project states `Skarmory`, which
 * `trainerproc` turns into `SPECIES_SKARMORY` by the rules in its own
 * `fprint_constant` (mirrored here as `partyConstant`), and `include/constants`
 * gives that constant its number. A name the project's own headers do not
 * declare resolves to 0 rather than to a guess — that is a trainer the build
 * would reject too.
 *
 * **Numbers back to names, on the way in.** A write arrives as ids and has to
 * become text again. It is written as the *constant* (`ITEM_FULL_RESTORE`),
 * never as a prettified label: `trainerproc` accepts both spellings, and
 * inventing "Full Restore" from the constant would be a guess about
 * capitalisation the file's own vocabulary might not share. Where an id already
 * resolves to what the file states, nothing is written at all.
 *
 * **Art from PNGs rather than from LZ77 spans.** The ROM reader decompresses a
 * pointer; the same picture here is an indexed PNG on disk plus the `.pal` file
 * the game actually loads. Both end as a `data:image/png;base64,…`, because
 * that is what the editor's `<img>` takes, and both are cached per subject —
 * 1,483 trainers hold about 3,400 Pokémon between them, and decoding a species
 * sheet once per *slot* rather than once per *species* would be a thousandfold
 * waste.
 *
 * ## What a project cannot answer, and says so
 *
 * `partyPointer` is an address in a cartridge that is not open. `battleMusic`
 * comes from `GetBattleBGM`, compiled code rather than data. Both report their
 * empty value and refuse edits with the reason, in the same spirit as the
 * species adapter's expression refusal: a number nobody computed must not
 * appear in a box as though somebody had.
 */

/* -------------------------------------------------------------------------- */
/* The snapshot                                                               */
/* -------------------------------------------------------------------------- */

interface TrainerEntry {
  readonly index: number
  readonly trainer: PartyTrainer
  /** Which of the four documents declares it, so a write re-reads the right one. */
  readonly document: PartyDocument
  readonly label: string
  readonly className: string
  /** The level a Pokémon in this file gets when it does not state one. */
  readonly defaultLevel: number
  readonly revision: string
  readonly haystack: string
}

interface NamedChoice {
  readonly value: number
  readonly label: string
}

interface TrainerSnapshot {
  readonly stamp: string
  readonly entries: readonly TrainerEntry[]
  readonly byIndex: ReadonlyMap<number, TrainerEntry>
  readonly classes: ReadonlyMap<string, TrainerClassRow>
  readonly classChoices: readonly NamedChoice[]
  readonly musicChoices: readonly NamedChoice[]
  readonly aiFlags: AiFlagTable
  readonly symbols: SymbolRegistry
  /** Value → constant, per prefix, so `ITEM_1` cannot answer for `SPECIES_1`. */
  readonly reverse: ReadonlyMap<string, ReadonlyMap<number, string>>
  readonly portraitPaths: ReadonlyMap<string, string>
  readonly portraitCount: number
  readonly notes: readonly string[]
}

/**
 * The headers the trainer vocabulary is spelled in.
 *
 * `pokeball.h` is here for one field. A Pokémon's `Ball:` is printed by
 * `fprint_constant(f, "BALL", …)`, so its namespace is `enum PokeBall` and not
 * the item table — `BALL_ULTRA`, never `ITEM_ULTRA_BALL` — and without the
 * header there is nothing to check a ball name against.
 */
const TRAINER_HEADERS = [
  'trainers.h',
  'species.h',
  'moves.h',
  'items.h',
  'abilities.h',
  'pokemon.h',
  'pokeball.h'
] as const

const PORTRAIT_TABLE = 'src/data/graphics/trainers.h'
const AI_FLAGS_HEADER = 'include/constants/battle_ai.h'

/** The prefixes a `.party` value can be spelled with, by the field that holds it. */
const PREFIX = {
  species: 'SPECIES',
  item: 'ITEM',
  move: 'MOVE',
  trainerClass: 'TRAINER_CLASS',
  pic: 'TRAINER_PIC',
  music: 'TRAINER_ENCOUNTER_MUSIC',
  ability: 'ABILITY',
  nature: 'NATURE',
  // `Ball: Ultra` becomes `BALL_ULTRA`, which is `enum PokeBall` and not the
  // item table. Writing `ITEM_ULTRA_BALL` here compiles to
  // `BALL_ITEM_ULTRA_BALL` and stops the build.
  ball: 'BALL',
  teraType: 'TYPE'
} as const

/**
 * `trainerproc`'s `fprint_constant`, character for character.
 *
 * Letters upper-cased, digits kept, apostrophes dropped, everything else an
 * underscore, and the prefix added unless the text already carries it. This is
 * why `Full Restore`, `full restore` and `ITEM_FULL_RESTORE` are one item, and
 * why matching a `.party` value by string equality would find three.
 */
export function partyConstant(label: string, prefix: string): string {
  const trimmed = label.trim()
  if (trimmed === '') return `${prefix}_NONE`

  let body = ''
  for (const character of trimmed) {
    if (/[A-Z0-9]/u.test(character)) body += character
    else if (/[a-z]/u.test(character)) body += character.toUpperCase()
    else if (character === "'") continue
    else body += '_'
  }
  return body.startsWith(`${prefix}_`) ? body : `${prefix}_${body}`
}

const snapshots = new Map<string, TrainerSnapshot>()

/**
 * A cheap answer to "have the party files changed".
 *
 * The four `.party` files by size and modification time in nanoseconds — the
 * same reasoning as the species snapshot. Hashing four megabytes on every list
 * call would cost more than the parse it protects, and milliseconds are too
 * coarse when an apply is followed immediately by the read that displays it.
 */
function stampParty(rootPath: string): string {
  return Object.values(PARTY_FILES)
    .map((relative) => {
      try {
        const stats = statSync(join(rootPath, relative), { bigint: true })
        return `${relative}:${stats.size}:${stats.mtimeNs}`
      } catch {
        return `${relative}:absent`
      }
    })
    .join('|')
}

function loadTrainers(rootPath: string): TrainerSnapshot {
  const stamp = stampParty(rootPath)
  const cached = snapshots.get(rootPath)
  if (cached && cached.stamp === stamp) return cached

  const notes: string[] = []
  const symbols = loadSymbolRegistry(rootPath, { headers: TRAINER_HEADERS })

  let classes: ReadonlyMap<string, TrainerClassRow> = new Map()
  try {
    classes = readTrainerClasses(rootPath).byConstant
  } catch (cause) {
    notes.push(
      `Trainer classes could not be read (${cause instanceof Error ? cause.message : String(cause)}); ` +
        `class names and reward money fall back to what each trainer states.`
    )
  }

  const entries: TrainerEntry[] = []
  for (const relative of Object.values(PARTY_FILES)) {
    let document: PartyDocument
    try {
      document = readPartyFile(rootPath, relative)
    } catch {
      // A project without all four files is normal — `trainers_frlg.party`
      // arrived after 1.9 — and a missing one is silence, not a failure.
      continue
    }
    const defaultLevel = defaultLevelOf(document)
    for (const trainer of document.trainers) {
      entries.push(toEntry(trainer, document, entries.length, defaultLevel, classes))
    }
  }

  const portraitPaths = readPortraitPaths(rootPath)
  const snapshot: TrainerSnapshot = {
    stamp,
    entries,
    byIndex: new Map(entries.map((entry) => [entry.index, entry])),
    classes,
    classChoices: classChoicesOf(classes),
    musicChoices: musicChoicesOf(symbols),
    aiFlags: readAiFlags(rootPath),
    symbols,
    reverse: reverseByPrefix(symbols),
    portraitPaths,
    portraitCount: symbols.values.get('TRAINER_PIC_COUNT') ?? portraitPaths.size,
    notes
  }

  snapshots.set(rootPath, snapshot)
  return snapshot
}

/** `#pragma trainerproc level 5` makes every level-less Pokémon in the file a 5. */
function defaultLevelOf(document: PartyDocument): number {
  const pragma = [...document.pragmas].reverse().find((entry) => entry.name === 'level')
  const value = pragma ? Number.parseInt(pragma.value, 10) : Number.NaN
  return Number.isInteger(value) ? value : TRAINERPROC_DEFAULT_LEVEL
}

function toEntry(
  trainer: PartyTrainer,
  document: PartyDocument,
  index: number,
  defaultLevel: number,
  classes: ReadonlyMap<string, TrainerClassRow>
): TrainerEntry {
  const row = classes.get(partyConstant(trainer.trainerClass ?? '', PREFIX.trainerClass))
  const className = expandCharmapGlyphs(row?.name ?? trainer.trainerClass ?? '')
  const revision = createHash('sha1')
    .update(trainer.sourcePath)
    .update(' ')
    .update(trainer.lines.map((line) => line.text).join('\n'))
    .digest('hex')
    .slice(0, 16)

  return {
    index,
    trainer,
    document,
    // Dozens of trainers are literally named GRUNT, exactly as in the ROM, so
    // the id is what tells two of them apart when the name cannot.
    label: (trainer.name ?? '').trim() || trainer.id,
    className,
    defaultLevel,
    revision,
    haystack: (
      `${trainer.name ?? ''} ${trainer.id} ${className} ${trainer.trainerClass ?? ''} ` +
      trainer.party.map((mon) => mon.species).join(' ')
    ).toLocaleLowerCase()
  }
}

/* -------------------------------------------------------------------------- */
/* The vocabulary                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Value → constant, kept separate per prefix.
 *
 * `SymbolRegistry.names` is one flat map with first-name-wins, and these
 * namespaces all start at zero — asking it "what is 92" would answer with
 * whichever header loaded first. A move id must resolve through moves and
 * nothing else.
 */
function reverseByPrefix(
  symbols: SymbolRegistry
): ReadonlyMap<string, ReadonlyMap<number, string>> {
  const byPrefix = new Map<string, Map<number, string>>()
  for (const prefix of Object.values(PREFIX)) byPrefix.set(prefix, new Map())

  for (const [name, value] of symbols.values) {
    for (const prefix of Object.values(PREFIX)) {
      if (!name.startsWith(`${prefix}_`)) continue
      const table = byPrefix.get(prefix)
      // First name wins, matching the registry's own convention: expansion
      // gives a species several names when a form shares an id.
      if (table && !table.has(value)) table.set(value, name)
    }
  }
  return byPrefix
}

function classChoicesOf(classes: ReadonlyMap<string, TrainerClassRow>): readonly NamedChoice[] {
  return [...classes.values()]
    .filter((row): row is TrainerClassRow & { id: number } => row.id !== null)
    .map((row) => ({ value: row.id, label: row.name ?? row.partyLabel }))
    .sort((left, right) => left.value - right.value)
}

function musicChoicesOf(symbols: SymbolRegistry): readonly NamedChoice[] {
  return [...symbols.values]
    .filter(([name]) => name.startsWith(`${PREFIX.music}_`))
    .map(([name, value]) => ({ value, label: titleCase(name.slice(PREFIX.music.length + 1)) }))
    .sort((left, right) => left.value - right.value)
}

interface AiFlagTable {
  /** The single-bit behaviours, by bit position. */
  readonly bits: ReadonlyMap<string, number>
  /** Every name the header declares, single or composite, as its whole word. */
  readonly words: ReadonlyMap<string, number>
}

/**
 * The AI behaviours the header declares, single-bit ones and bundles.
 *
 * `AI_FLAG_RISKY` is `AI_FLAG(4)` — a macro call, which `symbols.ts` correctly
 * declines to evaluate rather than half-evaluate, so the bit is read from the
 * text here. But most trainers do not name a bit at all: this project's write
 * `AI: Basic Trainer`, and `AI_FLAG_BASIC_TRAINER` is three bits or-ed
 * together. Reading only the single-bit form would report those trainers as
 * having no AI at all — a zero in a hex box over a trainer that plays well.
 *
 * So the bundles are expanded too, by substitution rather than by evaluation:
 * a name resolves once every name it mentions has, and the pass repeats while
 * it is still making progress, because `AI_FLAG_SMART_TRAINER` is written in
 * terms of `AI_FLAG_BASIC_TRAINER`. A definition mentioning something this
 * cannot resolve is left out rather than half-counted.
 */
function readAiFlags(rootPath: string): AiFlagTable {
  const bits = new Map<string, number>()
  const words = new Map<string, number>()
  let source: string
  try {
    source = readFileSync(join(rootPath, AI_FLAGS_HEADER), 'utf8')
  } catch {
    return { bits, words }
  }

  for (const match of source.matchAll(/#define\s+(AI_FLAG_\w+)\s+AI_FLAG\((\d+)\)/gu)) {
    const bit = Number.parseInt(match[2], 10)
    bits.set(match[1], bit)
    words.set(match[1], 2 ** bit)
  }

  const composites = [...source.matchAll(/#define\s+(AI_FLAG_\w+)\s+\(([^)]*\|[^)]*)\)/gu)].map(
    (match) => [match[1], match[2].split('|').map((part) => part.trim())] as const
  )
  for (let pass = 0; pass < composites.length + 1; pass += 1) {
    let progressed = false
    for (const [name, parts] of composites) {
      if (words.has(name)) continue
      if (!parts.every((part) => words.has(part))) continue
      words.set(
        name,
        parts.reduce((word, part) => word + (words.get(part) ?? 0), 0)
      )
      progressed = true
    }
    if (!progressed) break
  }

  return { bits, words }
}

/**
 * `TRAINER_PIC_STEVEN` → `graphics/trainers/front_pics/steven.png`.
 *
 * Two hops, both in one file: the designated row names a `.frontPic` symbol,
 * and that symbol's `INCGFX_U32` names the PNG. Read by pairing rather than by
 * transforming the constant's name into a path — the two conventions agree by
 * habit and nothing enforces it, which is the trap `object-graphics.ts`
 * documents for palette tags.
 */
function readPortraitPaths(rootPath: string): ReadonlyMap<string, string> {
  const paths = new Map<string, string>()
  let source: string
  try {
    source = readFileSync(join(rootPath, PORTRAIT_TABLE), 'utf8')
  } catch {
    return paths
  }

  const bySymbol = new Map<string, string>()
  const declaration = /\b(gTrainerFrontPic_\w+)\s*\[\s*\]\s*=\s*INCGFX_U32\(\s*"([^"]+)"/gu
  for (const match of source.matchAll(declaration)) bySymbol.set(match[1], match[2])

  const row = /\[\s*(TRAINER_PIC_\w+)\s*\]\s*=\s*\{([\s\S]*?)\n\s*\},/gu
  for (const match of source.matchAll(row)) {
    const front = /\.frontPic\s*=\s*TRAINER_FRONT_PIC\(\s*(\w+)/u.exec(match[2])
    if (!front) continue
    const path = bySymbol.get(front[1])
    if (path) paths.set(match[1], path)
  }
  return paths
}

/**
 * `{PKMN} TRAINER` → `PKMN TRAINER`, which is what the cartridge shows.
 *
 * A class name is a charmap string in the C source, and the multi-byte glyphs
 * are written as named escapes. The ROM stores them as the glyph bytes and
 * `expandLigatureGlyphs` turns those back into the letters they draw — so the
 * two backends agree only if the braces come off here. Nothing else in a class
 * name uses braces, and a name this does not recognise keeps them rather than
 * losing a character to a guess.
 */
function expandCharmapGlyphs(text: string): string {
  return text.includes('{') ? text.replace(/\{([A-Z_]+)\}/gu, '$1') : text
}

function titleCase(constantBody: string): string {
  return constantBody
    .split('_')
    .map((word) => (word === '' ? '' : word[0] + word.slice(1).toLowerCase()))
    .join(' ')
}

/* -------------------------------------------------------------------------- */
/* Graphics                                                                   */
/* -------------------------------------------------------------------------- */

/** Per project root, because one data URL is the same picture for every trainer. */
const portraitCache = new Map<string, Map<string, string>>()
const speciesCache = new Map<string, Map<string, string>>()

function cacheFor(store: Map<string, Map<string, string>>, rootPath: string): Map<string, string> {
  const held = store.get(rootPath)
  if (held) return held
  const created = new Map<string, string>()
  store.set(rootPath, created)
  return created
}

/**
 * One indexed PNG as a data URL, with index 0 transparent.
 *
 * The same convention `renderTiled4bppPng` uses for the ROM, so a project
 * sprite and a cartridge sprite sit in the same card without one of them
 * carrying a black box where the background should be. `rowLimit` clips the
 * sheet to its first frame: species front pics stack their frames downwards.
 */
function pngDataUrl(
  bytes: Uint8Array,
  rowLimit: number | null,
  palette: Uint8Array | null
): string {
  const decoded = decodeIndexedPng(bytes)
  const rows = rowLimit === null ? decoded.height : Math.min(rowLimit, decoded.height)
  const colors = palette ?? decoded.palette
  const rgba = new Uint8Array(decoded.width * rows * 4)

  for (let pixel = 0; pixel < decoded.width * rows; pixel += 1) {
    const index = decoded.indices[pixel] ?? 0
    if (index === 0) continue
    const source = index * 4
    rgba[pixel * 4] = colors[source] ?? 0
    rgba[pixel * 4 + 1] = colors[source + 1] ?? 0
    rgba[pixel * 4 + 2] = colors[source + 2] ?? 0
    rgba[pixel * 4 + 3] = 255
  }

  return encodeRgbaPngDataUrl(decoded.width, rows, rgba)
}

/** A trainer portrait as a data URL, or `''` where the project resolves none. */
export function projectTrainerPortrait(rootPath: string, picConstant: string): string {
  const cache = cacheFor(portraitCache, rootPath)
  const held = cache.get(picConstant)
  if (held !== undefined) return held

  let url = ''
  try {
    const relative = loadTrainers(rootPath).portraitPaths.get(picConstant)
    if (relative) {
      // The portrait's palette is the PNG's own: `src/data/graphics/trainers.h`
      // takes `.gbapal` from that same file for all but a handful of rows, so
      // the picture on screen is the picture the build compiles.
      url = pngDataUrl(new Uint8Array(readFileSync(join(rootPath, relative))), null, null)
    }
  } catch {
    // A sheet in a format this decoder cannot read must not blank the rest of
    // the record, exactly as an undecodable ROM sprite does not.
    url = ''
  }

  cache.set(picConstant, url)
  return url
}

/**
 * One species sheet drawn under one species palette, first frame only, as a
 * data URL, or `''` when the project states neither.
 *
 * Four pairings are meaningful and all four are what the species editor shows:
 * front and back, each under the normal and the shiny palette. Species declared
 * through a macro rather than a literal entry (Unown, Vivillon and their kin)
 * name no readable sheet, and those return `''` rather than throwing, exactly as
 * an undecodable ROM sprite leaves the rest of a record intact.
 */
export function projectSpeciesPic(
  rootPath: string,
  speciesConstant: string,
  picField: SpeciesPicField = 'frontPic',
  paletteField: SpeciesPaletteField = 'palette'
): string {
  const cache = cacheFor(speciesCache, rootPath)
  // The variant belongs in the key: one species has four of these, and caching
  // them all under the species constant would serve the front pic for the back.
  const key = `${speciesConstant}:${picField}:${paletteField}`
  const held = cache.get(key)
  if (held !== undefined) return held

  let url = ''
  try {
    const { symbols } = loadTrainers(rootPath)
    const sheet = describeSpeciesSheet(rootPath, symbols, speciesConstant, picField)
    // The `.pal` file, not the sheet's own PLTE: the game loads the palette
    // file, and drawing by the PNG's colours would show a picture the hardware
    // never puts on screen. `expansion-species-graphics.ts` reasons the same way.
    const palette = describeSpeciesPalette(rootPath, symbols, speciesConstant, paletteField)
    const colors = new Uint8Array(palette.colors.length * 4)
    palette.colors.forEach((color, slot) => {
      colors[slot * 4] = color.red
      colors[slot * 4 + 1] = color.green
      colors[slot * 4 + 2] = color.blue
      colors[slot * 4 + 3] = 255
    })
    url = pngDataUrl(
      new Uint8Array(readFileSync(join(rootPath, sheet.path))),
      sheet.frameHeight,
      colors
    )
  } catch {
    url = ''
  }

  cache.set(key, url)
  return url
}

/** A species' front pic under its normal palette, as a data URL, or `''`. */
export function projectSpeciesFrontPic(rootPath: string, speciesConstant: string): string {
  return projectSpeciesPic(rootPath, speciesConstant, 'frontPic', 'palette')
}

/**
 * A species' menu icon, under the shared palette the game gives it.
 *
 * Not `projectSpeciesPic(…, 'iconSprite', 'palette')`, which would draw the
 * icon's pixels through the battle palette and produce colours the hardware
 * never shows. `pokemon_icon.c` indexes a shared table by `.iconPalIndex`, and
 * `species-icons.ts` reads both halves of that.
 *
 * The palettes and the index table are read once per project: six files and one
 * pass over the species headers, against a panel that asks for a few hundred
 * icons.
 */
export function projectSpeciesIcon(rootPath: string, speciesConstant: string): string {
  const cache = cacheFor(speciesCache, rootPath)
  const key = `${speciesConstant}:icon`
  const held = cache.get(key)
  if (held !== undefined) return held

  let url = ''
  try {
    const shared = iconPalettesFor(rootPath)
    const index = shared.indexes.get(speciesConstant) ?? 0
    const colors = shared.palettes[index] ?? null
    if (colors !== null) {
      const { symbols } = loadTrainers(rootPath)
      const sheet = describeSpeciesSheet(rootPath, symbols, speciesConstant, 'iconSprite')
      url = pngDataUrl(
        new Uint8Array(readFileSync(join(rootPath, sheet.path))),
        sheet.frameHeight,
        colors
      )
    }
  } catch {
    url = ''
  }

  cache.set(key, url)
  return url
}

/**
 * A fishing rod's icon, by the label the encounter file uses.
 *
 * The ROM draws these from its item table; a project has the same pictures as
 * loose PNGs, so the label — "Old Rod" — becomes `old_rod.png` and its palette
 * beside it. Only the rods are asked for today, but nothing here is rod-shaped:
 * any item whose label matches its file gets an icon.
 */
export function projectItemIcon(rootPath: string, label: string): string {
  const cache = cacheFor(speciesCache, rootPath)
  const key = `item:${label}`
  const held = cache.get(key)
  if (held !== undefined) return held

  let url = ''
  try {
    const paths = projectItemIconPaths(rootPath, label)
    const colors = paths === null ? null : readItemIconPalette(paths.pal)
    if (paths !== null && colors !== null) {
      url = pngDataUrl(new Uint8Array(readFileSync(paths.png)), null, colors)
    }
  } catch {
    url = ''
  }

  cache.set(key, url)
  return url
}

/** The shared icon palettes and the per-species index, read once per project. */
const iconPaletteCache = new Map<
  string,
  { readonly palettes: readonly (Uint8Array | null)[]; readonly indexes: Map<string, number> }
>()

function iconPalettesFor(rootPath: string): {
  readonly palettes: readonly (Uint8Array | null)[]
  readonly indexes: Map<string, number>
} {
  const held = iconPaletteCache.get(rootPath)
  if (held) return held
  const built = {
    palettes: readIconPalettes(rootPath),
    indexes: readSpeciesIconPalIndex(rootPath)
  }
  iconPaletteCache.set(rootPath, built)
  return built
}

/* -------------------------------------------------------------------------- */
/* The reader                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Six stats as the party channel states them: a number, or unstated.
 *
 * `null` is the file's own third answer and not a zero. A spread that wrote six
 * numbers where the author wrote two would change four values nobody asked
 * about, so an unstated stat is removed from the line rather than filled in.
 */
export interface ProjectPartyStatSpreadEdit {
  readonly hp: number | null
  readonly attack: number | null
  readonly defense: number | null
  readonly spAttack: number | null
  readonly spDefense: number | null
  readonly speed: number | null
}

/**
 * The `.party` attributes a compiled party record has nowhere to put.
 *
 * Three-valued like the writer beneath it: absent leaves the line alone, null
 * removes it, a value writes it.
 */
export interface ProjectPartySourceEdit {
  readonly nickname?: string | null
  readonly gender?: 'M' | 'F' | null
  readonly ability?: string | null
  readonly nature?: string | null
  readonly ball?: string | null
  readonly happiness?: number | null
  readonly shiny?: boolean | null
  readonly teraType?: string | null
  readonly gigantamax?: boolean | null
  readonly dynamaxLevel?: number | null
  readonly ivs?: ProjectPartyStatSpreadEdit | null
  readonly evs?: ProjectPartyStatSpreadEdit | null
}

/** What the party channel sends, in the contract's own numeric vocabulary. */
export interface ProjectPartyMemberEdit {
  readonly iv: number
  readonly level: number
  readonly speciesId: number
  readonly heldItemId: number
  readonly moveIds: readonly number[]
  /** Which slot of the file as read this is, one-based; absent means append. */
  readonly fileSlot?: number
  readonly source?: ProjectPartySourceEdit
}

/** Trainer-level `.party` fields the compiled record derives rather than holds. */
export interface ProjectTrainerFieldEdit {
  readonly battleType?: string | null
  readonly mugshot?: string | null
  readonly startingStatus?: string | null
  readonly difficulty?: string | null
}

export interface ProjectPartyEdit {
  readonly trainerId: number
  readonly hasCustomMoves: boolean
  readonly hasHeldItems: boolean
  readonly members: readonly ProjectPartyMemberEdit[]
  /** One-based slots of the file as read, deleted after every edit lands. */
  readonly removeSlots?: readonly number[]
  readonly trainer?: ProjectTrainerFieldEdit
}

/** Named values the trainer editor's pickers offer, from the project's headers. */
export interface ProjectTrainerChoices {
  readonly classes: readonly NamedChoice[]
  readonly encounterMusic: readonly NamedChoice[]
  /** `value` is a bit position in `aiFlags`, matching the ROM contract. */
  readonly aiFlags: readonly NamedChoice[]
  readonly portraitCount: number
}

/** The identity fields a project trainer accepts a plain edit on. */
const WRITABLE_FIELDS: readonly string[] = [
  'name',
  'classId',
  'spriteId',
  'encounterMusicId',
  'genderId',
  'aiFlags',
  'doubleBattle',
  'item1',
  'item2',
  'item3',
  'item4'
]

/**
 * Fields the ROM computes or addresses and a project does not hold.
 *
 * Each answers with its type's empty value and this sentence. Kept separate
 * from "not implemented": nothing here is missing work, and saying so would
 * send somebody looking for a reader that should not exist.
 */
const REFUSALS: Readonly<Record<string, string>> = {
  partyPointer:
    'A party pointer is an address inside a compiled ROM. A project states its parties as ' +
    'text in a .party file and the build decides where they land, so there is no address ' +
    'here to show or to set.',
  money:
    'Reward money is not stored on a trainer. The game multiplies the last party ' +
    "member's level by the class's money column, so it changes when either does — edit " +
    'the class in Trainer Classes, or the level in the Party section.',
  battleMusic:
    'The battle theme is chosen by GetBattleBGM from the trainer class, in compiled code ' +
    'rather than in data, so a project has no field for it. Changing the class changes it.',
  partyFlags:
    'Party flags describe how a compiled party record is laid out. A .party file states ' +
    'moves and held items per Pokémon instead, so this is derived from what the file says ' +
    'and cannot be set on its own.'
}

export class ProjectTrainerReader {
  readonly editorId = 'trainers'
  readonly #rootPath: string

  constructor(rootPath: string, editorId: string) {
    if (editorId !== 'trainers') {
      throw new PartyWriteError(`No project trainer reader is built for the ${editorId} table`)
    }
    this.#rootPath = rootPath
  }

  availability(): ProjectTableAvailability {
    const snapshot = this.#snapshot()
    return {
      status: 'ready',
      entityCount: snapshot.entries.length,
      writableFields: WRITABLE_FIELDS,
      reason: snapshot.notes.join(' ')
    }
  }

  list(query: EntityQuery): EntityPage {
    if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
      throw new RangeError('Entity query offset must be a non-negative integer')
    }
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new RangeError('Entity query limit must be a positive integer')
    }

    const search = query.search.trim().toLocaleLowerCase()
    const matches: EditorEntitySummary[] = []
    for (const entry of this.#snapshot().entries) {
      if (search && !entry.haystack.includes(search)) continue
      matches.push({
        id: `trainers:${entry.index}`,
        label: entry.label,
        // The same two-part description the ROM list carries, because a party
        // of GRUNTs is only distinguishable by class and position.
        description: `#${entry.index} · ${entry.className}`
      })
    }

    return {
      items: matches.slice(query.offset, query.offset + query.limit),
      total: matches.length
    }
  }

  readEntityById(entityId: string): EditorEntity {
    const entry = this.#require(entityId)
    const snapshot = this.#snapshot()
    const trainer = entry.trainer
    const values: Record<string, EditorValue> = {}

    const classConstant = partyConstant(trainer.trainerClass ?? '', PREFIX.trainerClass)
    const classRow = snapshot.classes.get(classConstant)
    const picConstant = partyConstant(trainer.pic ?? '', PREFIX.pic)
    const musicConstant = partyConstant(trainer.music ?? '', PREFIX.music)

    values.trainerId = entry.index
    values.trainerOverview = ''
    values.name = (trainer.name ?? '').trim()
    values.class = entry.className
    values.classId = classRow?.id ?? 0
    values.spriteId = snapshot.symbols.values.get(picConstant) ?? 0
    values.sprite = projectTrainerPortrait(this.#rootPath, picConstant)
    values.encounterMusicId = snapshot.symbols.values.get(musicConstant) ?? 0
    values.encounterMusic =
      (trainer.music ?? '').trim() || titleCase(musicConstant.slice(PREFIX.music.length + 1))
    // A project has no table pairing an encounter-music id with a song id, and
    // -1 is the renderer's own "this document has not mapped a song" marker.
    values.encounterMusicSongId = -1
    values.battleMusic = ''
    values.battleMusicSongId = -1
    values.gender = /female/iu.test(trainer.gender ?? '') ? 'Female' : 'Male'
    values.genderId = /female/iu.test(trainer.gender ?? '') ? 1 : 0
    values.doubleBattle = trainer.doubleBattle === true
    values.aiFlags = this.#aiWord(trainer)

    // Four trainer-level lines a `.party` file states and a compiled record
    // derives from elsewhere. Empty string is "the file does not say", which
    // for each of these means the engine's own default — singles, no mugshot,
    // no starting status, normal difficulty.
    values.battleType = (trainer.battleType ?? '').trim()
    values.mugshot = (trainer.mugshot ?? '').trim()
    values.startingStatus = (trainer.startingStatus ?? '').trim()
    values.difficulty = (trainer.difficulty ?? '').trim()

    trainer.items.forEach((item, slot) => {
      if (slot < 4) values[`item${slot + 1}`] = this.#idOf(item, PREFIX.item)
    })
    for (let slot = 1; slot <= 4; slot += 1) {
      if (values[`item${slot}`] === undefined) values[`item${slot}`] = 0
    }
    values.trainerItems = trainer.items.map((item) => item.trim())

    const party = trainer.party.slice(0, 6)
    values.partySize = trainer.party.length
    // Named for what it is, so the renderer can tell a `.party` record from a
    // compiled one without inspecting the flags it synthesises below.
    values.partyFormat = 'expansion-party'
    values.partyFlags =
      (party.some((mon) => mon.moves.length > 0) ? 0x01 : 0) |
      (party.some((mon) => (mon.heldItem ?? '') !== '') ? 0x02 : 0)
    values.partyPointer = 0
    values.money = this.#reward(classRow, party, entry.defaultLevel)
    values.party = party.map((mon) => this.#summary(mon, entry.defaultLevel))

    party.forEach((mon, offset) =>
      this.#addPartyValues(values, offset + 1, mon, entry.defaultLevel)
    )

    return { id: `trainers:${entry.index}`, revision: entry.revision, values }
  }

  /** Named values for the identity pickers, from the project's own headers. */
  choices(): ProjectTrainerChoices {
    const snapshot = this.#snapshot()
    return {
      classes: snapshot.classChoices,
      encounterMusic: snapshot.musicChoices,
      aiFlags: [...snapshot.aiFlags.bits]
        .filter(([, bit]) => bit < 32)
        .map(([name, bit]) => ({ value: bit, label: titleCase(name.slice('AI_FLAG_'.length)) }))
        .sort((left, right) => left.value - right.value),
      portraitCount: snapshot.portraitCount
    }
  }

  /** One species' front pic and one portrait, by the numeric ids a picker holds. */
  assets(request: {
    readonly speciesIds: readonly number[]
    readonly portraitIds: readonly number[]
  }): {
    readonly species: readonly { readonly id: number; readonly image: string }[]
    readonly items: readonly { readonly id: number; readonly image: string }[]
    readonly portraits: readonly { readonly id: number; readonly image: string }[]
  } {
    const snapshot = this.#snapshot()
    const speciesNames = snapshot.reverse.get(PREFIX.species)
    const picNames = snapshot.reverse.get(PREFIX.pic)

    return {
      species: request.speciesIds.map((id) => ({
        id,
        image: speciesNames?.has(id)
          ? projectSpeciesFrontPic(this.#rootPath, speciesNames.get(id)!)
          : ''
      })),
      // Item icons live under `graphics/items/icons`, one sheet per item, and
      // nothing in this lane resolves that table yet. An empty list is what the
      // ROM path already produces for a profile that cannot read them, and the
      // picker stays a working picker without pictures.
      items: [],
      portraits: request.portraitIds.map((id) => ({
        id,
        image: picNames?.has(id) ? projectTrainerPortrait(this.#rootPath, picNames.get(id)!) : ''
      }))
    }
  }

  /**
   * Stages nothing and writes nothing: it plans the file edit and hands it back.
   *
   * The same division the species adapter keeps — the session owns staging,
   * undo and apply, and this package owns no session.
   */
  planEntityUpdate(update: {
    readonly entityId: string
    readonly baseRevision: string
    readonly changes: Readonly<
      Record<string, { readonly before: EditorValue; readonly after: EditorValue }>
    >
  }): PartyWritePlan {
    const entry = this.#require(update.entityId)
    if (entry.revision !== update.baseRevision) {
      throw new PartyWriteError(
        `${entry.trainer.id} changed after it was loaded; reload it before editing`
      )
    }

    const changes = Object.entries(update.changes)
    if (changes.length === 0) throw new PartyWriteError('This update contains no changes')

    const current = this.readEntityById(update.entityId).values
    const change: Record<string, unknown> = {}
    const reasons: string[] = []
    let items: string[] | null = null

    for (const [key, edit] of changes) {
      const refusal = REFUSALS[key]
      if (refusal) throw new PartyWriteError(refusal)
      if (!WRITABLE_FIELDS.includes(key)) {
        throw new PartyWriteError(`${key} is not a field this project reader writes`)
      }
      if (current[key] !== edit.before) {
        throw new PartyWriteError(
          `${key} changed after it was opened. Reload the trainer and try again.`
        )
      }
      if (edit.before === edit.after) throw new PartyWriteError(`${key} has not changed`)

      if (key === 'name') {
        change.name = String(edit.after)
        reasons.push(`name to ${String(edit.after)}`)
      } else if (key === 'classId') {
        const constant = this.#constantFor(PREFIX.trainerClass, Number(edit.after))
        change.trainerClass = this.#snapshot().classes.get(constant)?.partyLabel ?? constant
        reasons.push(`class to ${String(change.trainerClass)}`)
      } else if (key === 'spriteId') {
        change.pic = this.#constantFor(PREFIX.pic, Number(edit.after))
        reasons.push(`portrait to ${String(change.pic)}`)
      } else if (key === 'encounterMusicId') {
        change.music = this.#constantFor(PREFIX.music, Number(edit.after))
        reasons.push(`encounter music to ${String(change.music)}`)
      } else if (key === 'genderId') {
        change.gender = Number(edit.after) === 1 ? 'Female' : 'Male'
        reasons.push(`gender to ${String(change.gender)}`)
      } else if (key === 'doubleBattle') {
        change.doubleBattle = edit.after === true
        reasons.push(`double battle to ${edit.after === true ? 'Yes' : 'No'}`)
      } else if (key === 'aiFlags') {
        change.aiFlags = this.#aiNames(Number(edit.after))
        reasons.push(`AI flags to ${(change.aiFlags as string[]).join(' / ') || 'none'}`)
      } else {
        // The four item slots are one `Items:` line, so they are collected and
        // written together rather than four times over the same line.
        items ??= [1, 2, 3, 4]
          .map((slot) => String(current[`item${slot}`] ?? 0))
          .map(Number)
          .map((id) => (id === 0 ? '' : this.#constantFor(PREFIX.item, id)))
        items[Number(key.slice(4)) - 1] =
          Number(edit.after) === 0 ? '' : this.#constantFor(PREFIX.item, Number(edit.after))
      }
    }

    if (items) {
      change.items = items.filter((item) => item !== '')
      reasons.push(`battle items to ${(change.items as string[]).join(' / ') || 'none'}`)
    }

    const edit = editTrainer(entry.trainer.id, change as TrainerChange)
    return this.#plan(entry, [{ ...edit, reason: `${entry.trainer.id}: ${reasons.join(', ')}` }])
  }

  /**
   * The party channel's edit, mapped out of numbers and into the file's words.
   *
   * `expectedPartyPointer` is informational here: there is no pointer to
   * compare, and the precondition that matters — the file has not moved since
   * the plan was made — is the one `planPartyWrite` already holds.
   *
   * **Three acts in one request, in the order the file needs them.** Slots the
   * request still names are edited, members it names without a slot are
   * appended, and `removeSlots` is deleted last — descending, so the second
   * deletion still addresses the block it meant after the first one closed the
   * gap. Editing before deleting is what makes `removeSlots` mean *the file as
   * it was read*: nothing in front of a doomed block has moved when its turn
   * comes.
   *
   * **`fileSlot` is what makes that safe.** A list the person has shortened
   * arrives as the members that remain, and aligned by position the survivors
   * would be compared against the wrong blocks — remove slot 2 and the third
   * Pokémon is checked against, and rewritten into, the second. A member that
   * carries `fileSlot` is compared against that block whatever position it now
   * holds; one that carries none is a Pokémon the file does not have yet. A
   * request where nobody carries one — a ROM party, or a client older than this
   * field — aligns by position, as it always did.
   */
  planPartyEdit(request: ProjectPartyEdit): PartyWritePlan {
    const entry = this.#requireIndex(request.trainerId)
    const held = entry.trainer.party
    const id = entry.trainer.id

    // One request speaks one of the two dialects, never a mix: a list where
    // some members name their slot and others are silent cannot say whether the
    // silent ones are appends or positions.
    const pinned = request.members.some((member) => member.fileSlot !== undefined)
    const slotFor = (member: ProjectPartyMemberEdit, index: number): number | null =>
      pinned ? (member.fileSlot ?? null) : index < held.length ? index + 1 : null

    const claimed = new Set<number>()
    request.members.forEach((member, index) => {
      const slot = slotFor(member, index)
      if (slot === null) return
      if (slot > held.length) {
        throw new PartyWriteError(
          `${id} has ${held.length} Pokémon, so this edit's slot ${slot} names none of them`
        )
      }
      if (claimed.has(slot)) {
        throw new PartyWriteError(`This edit describes ${id}'s slot ${slot} twice`)
      }
      claimed.add(slot)
    })

    const removals = [...new Set(request.removeSlots ?? [])].sort((left, right) => left - right)
    for (const slot of removals) {
      if (slot > held.length) {
        throw new PartyWriteError(
          `${id} has ${held.length} Pokémon, so slot ${slot} cannot be removed`
        )
      }
      if (claimed.has(slot)) {
        throw new PartyWriteError(
          `This edit both changes and removes ${id}'s slot ${slot}. Removing a Pokémon and ` +
            `editing it are not a sequence — say which one you meant.`
        )
      }
    }

    // The editor sends the whole party on every prepare, changed or not, and
    // the file states each value in the author's own spelling. Writing every
    // slot back would turn `Skarmory @ Sitrus Berry` into
    // `SPECIES_SKARMORY @ ITEM_SITRUS_BERRY` on a level edit two slots away —
    // a correct file and an unreviewable diff. So each field is written only
    // where the value it arrived as means something other than what is there.
    const edits: PartyEdit[] = []
    const appends: PartyEdit[] = []

    request.members.forEach((member, index) => {
      const slot = slotFor(member, index)
      if (slot === null) {
        appends.push(addPokemon(id, this.#newPokemon(request, member)))
        return
      }
      const change = this.#memberChange(request, member, held[slot - 1], entry.defaultLevel)
      if (Object.keys(change).length > 0) {
        edits.push(editPokemon(id, slot - 1, change as PokemonChange))
      }
    })

    edits.push(...appends)
    // Descending: `removePokemon` addresses the party as it stands when its own
    // turn comes, and taking slot 2 first would make slot 5 the fourth Pokémon.
    for (const slot of [...removals].reverse()) edits.push(removePokemon(id, slot - 1))

    const trainerChange = trainerFieldChange(entry.trainer, request.trainer)
    if (trainerChange) edits.unshift(editTrainer(id, trainerChange))

    if (edits.length === 0) {
      throw new PartyWriteError(`${id}'s party already reads that way`)
    }
    return this.#plan(entry, edits)
  }

  /* ---------------------------------------------------------------------- */

  /** One existing slot's change, holding only what differs from the file. */
  #memberChange(
    request: ProjectPartyEdit,
    member: ProjectPartyMemberEdit,
    mon: PartyPokemon,
    defaultLevel: number
  ): Record<string, unknown> {
    const change: Record<string, unknown> = {}

    const species = this.#constantFor(PREFIX.species, member.speciesId)
    if (species !== partyConstant(mon.species, PREFIX.species)) change.species = species

    if (member.level !== (mon.level ?? defaultLevel)) change.level = member.level

    const heldItem =
      !request.hasHeldItems || member.heldItemId === 0
        ? null
        : this.#constantFor(PREFIX.item, member.heldItemId)
    const heldNow = mon.heldItem === null ? null : partyConstant(mon.heldItem, PREFIX.item)
    if (heldItem !== heldNow) change.heldItem = heldItem

    const moves = request.hasCustomMoves
      ? member.moveIds
          .filter((moveId) => moveId !== 0)
          .map((moveId) => this.#constantFor(PREFIX.move, moveId))
      : []
    const movesNow = mon.moves.map((move) => partyConstant(move, PREFIX.move))
    if (moves.length !== movesNow.length || moves.some((move, at) => move !== movesNow[at])) {
      change.moves = moves
    }

    if (member.source) Object.assign(change, this.#sourceChange(member.source, mon))
    return change
  }

  /**
   * The `.party`-only attributes of one existing Pokémon, where they differ.
   *
   * "Differ" is measured through `partyConstant` for the named fields, because
   * `Keen Eye` and `ABILITY_KEEN_EYE` are the same ability and rewriting one as
   * the other would put a change in the diff that changes nothing. What is
   * *written*, though, is the caller's own spelling: this project writes its
   * files in display names, and an edit that dragged constants in behind it
   * would leave a file in two vocabularies.
   */
  #sourceChange(source: ProjectPartySourceEdit, mon: PartyPokemon): Record<string, unknown> {
    const change: Record<string, unknown> = {}

    if (source.nickname !== undefined) {
      const next = (source.nickname ?? '').trim() || null
      if (next !== mon.nickname) change.nickname = next
    }

    if (source.gender !== undefined) {
      const next = source.gender ?? null
      // The file writes `(M)` in the header; anything else there is not a
      // gender this reader recognised, and comparing upper-cased keeps a
      // lower-case `(f)` from being rewritten for no reason.
      const now = (mon.gender ?? '').trim().toUpperCase() || null
      if (next !== now) change.gender = next
    }

    const named = [
      ['ability', PREFIX.ability, mon.ability],
      ['nature', PREFIX.nature, mon.nature],
      ['ball', PREFIX.ball, mon.ball],
      ['teraType', PREFIX.teraType, mon.teraType]
    ] as const
    for (const [key, prefix, current] of named) {
      const wanted = source[key]
      if (wanted === undefined) continue
      const next = (wanted ?? '').trim() || null
      if (next === null) {
        if (current !== null) change[key] = null
        continue
      }
      this.#requireVocabulary(next, prefix, key)
      if (current === null || partyConstant(current, prefix) !== partyConstant(next, prefix)) {
        change[key] = next
      }
    }

    const scalars = [
      ['happiness', source.happiness, mon.happiness],
      ['shiny', source.shiny, mon.shiny],
      ['gigantamax', source.gigantamax, mon.gigantamax],
      ['dynamaxLevel', source.dynamaxLevel, mon.dynamaxLevel]
    ] as const
    for (const [key, wanted, current] of scalars) {
      if (wanted === undefined) continue
      if ((wanted ?? null) !== current) change[key] = wanted ?? null
    }

    const spreads = [
      ['ivs', source.ivs, mon.ivs],
      ['evs', source.evs, mon.evs]
    ] as const
    for (const [key, wanted, current] of spreads) {
      if (wanted === undefined) continue
      if (wanted === null) {
        if (current !== null) change[key] = null
        continue
      }
      // Merged against what is written rather than re-serialised, so a spread
      // the author spelled `252 Atk / 252 Def / 6 SpA` keeps its order and its
      // spacing when one number in it moves.
      const stats = statChange(wanted)
      if (mergeStats(current?.text ?? null, stats) !== (current?.text ?? null)) change[key] = stats
    }

    return change
  }

  /** A Pokémon the file does not have yet, from the same request vocabulary. */
  #newPokemon(request: ProjectPartyEdit, member: ProjectPartyMemberEdit): NewPokemon {
    const pokemon: { -readonly [K in keyof NewPokemon]: NewPokemon[K] } = {
      species: this.#constantFor(PREFIX.species, member.speciesId),
      // Written rather than left to the file's default, because a party slot
      // the person filled in has a level on it and silence here would mean
      // whatever `#pragma trainerproc level` happens to say.
      level: member.level
    }

    if (request.hasHeldItems && member.heldItemId !== 0) {
      pokemon.heldItem = this.#constantFor(PREFIX.item, member.heldItemId)
    }
    const moves = request.hasCustomMoves
      ? member.moveIds
          .filter((moveId) => moveId !== 0)
          .map((moveId) => this.#constantFor(PREFIX.move, moveId))
      : []
    if (moves.length > 0) pokemon.moves = moves

    const source = member.source
    if (source) {
      // Only stated values reach a Pokémon that does not exist yet: `null` here
      // means "the game's default", and on a new record saying nothing is
      // exactly how that is spelled.
      const nickname = (source.nickname ?? '').trim()
      if (nickname !== '') pokemon.nickname = nickname
      if (source.gender) pokemon.gender = source.gender
      if (source.happiness !== undefined && source.happiness !== null) {
        pokemon.happiness = source.happiness
      }
      if (source.shiny !== undefined && source.shiny !== null) pokemon.shiny = source.shiny
      if (source.gigantamax !== undefined && source.gigantamax !== null) {
        pokemon.gigantamax = source.gigantamax
      }
      if (source.dynamaxLevel !== undefined && source.dynamaxLevel !== null) {
        pokemon.dynamaxLevel = source.dynamaxLevel
      }

      const named = [
        ['ability', PREFIX.ability],
        ['nature', PREFIX.nature],
        ['ball', PREFIX.ball],
        ['teraType', PREFIX.teraType]
      ] as const
      for (const [key, prefix] of named) {
        const value = (source[key] ?? '').trim()
        if (value === '') continue
        this.#requireVocabulary(value, prefix, key)
        pokemon[key] = value
      }

      if (source.ivs) pokemon.ivs = statChange(source.ivs)
      if (source.evs) pokemon.evs = statChange(source.evs)
    }

    return pokemon
  }

  /**
   * Refuses a name this project's own headers do not declare.
   *
   * The build would refuse it too, later and less clearly — `trainerproc` turns
   * the text into a constant without checking, and the C compiler is the thing
   * that finally says `ABILITY_KEAN_EYE` undeclared, in a generated file nobody
   * edited.
   *
   * A project that declares *no* constant with the prefix at all is a different
   * case: the header is missing rather than the name wrong, and there is
   * nothing here to check against. The caller's spelling goes through, because
   * refusing every ball in a project without `pokeball.h` would be this reader
   * asserting something it cannot see.
   */
  #requireVocabulary(value: string, prefix: string, field: string): void {
    const snapshot = this.#snapshot()
    const constant = partyConstant(value, prefix)
    if (snapshot.symbols.values.has(constant)) return
    if ((snapshot.reverse.get(prefix)?.size ?? 0) === 0) return
    throw new PartyWriteError(
      `${value} is not a ${field} this project declares — nothing in its headers is called ` +
        `${constant}. A .party file states names, and the build resolves them, so a name that ` +
        `is not there stops the build rather than this edit.`
    )
  }

  #snapshot(): TrainerSnapshot {
    return loadTrainers(this.#rootPath)
  }

  #require(entityId: string): TrainerEntry {
    const prefix = 'trainers:'
    if (!entityId.startsWith(prefix)) {
      throw new PartyWriteError(`Entity ${entityId} belongs to another editor`)
    }
    return this.#requireIndex(Number(entityId.slice(prefix.length)))
  }

  #requireIndex(index: number): TrainerEntry {
    const entry = this.#snapshot().byIndex.get(index)
    if (!entry) throw new PartyWriteError(`This project declares no trainer #${index}`)
    return entry
  }

  #plan(entry: TrainerEntry, edits: readonly PartyEdit[]): PartyWritePlan {
    // Re-read rather than trust the snapshot: it may be minutes old, and the
    // plan's whole value is that its `before` is what is on disk.
    const document = readPartyFile(this.#rootPath, relativeOf(entry.document.sourcePath))
    return planPartyWrite(document, edits)
  }

  #idOf(label: string, prefix: string): number {
    return this.#snapshot().symbols.values.get(partyConstant(label, prefix)) ?? 0
  }

  #constantFor(prefix: string, id: number): string {
    const constant = this.#snapshot().reverse.get(prefix)?.get(id)
    if (!constant) {
      throw new PartyWriteError(
        `No ${prefix}_ constant in this project's headers has the value ${id}. A .party file ` +
          `states names, not numbers, so an id the project does not declare cannot be written.`
      )
    }
    return constant
  }

  #aiWord(trainer: PartyTrainer): number {
    const { words } = this.#snapshot().aiFlags
    let word = 0
    for (const flag of trainer.aiFlags) {
      // Bits past 31 exist — expansion's AI word is 64 bits — and JavaScript's
      // bitwise operators are not, so the words are added rather than or-ed.
      // Safe because a name contributes each bit once and the names on one
      // trainer are distinct; `|` would silently truncate at bit 31.
      word += words.get(partyConstant(flag, 'AI_FLAG')) ?? 0
    }
    return word
  }

  #aiNames(word: number): readonly string[] {
    const { bits, words } = this.#snapshot().aiFlags
    // A bundle whose word is exactly this one is written as itself, so a
    // trainer that said `AI: Basic Trainer` and had one unrelated field edited
    // does not come back as three constants nobody typed.
    const bundle = [...words].find(([name, value]) => value === word && !bits.has(name))
    if (bundle) return [bundle[0]]

    const byBit = new Map([...bits].map(([name, bit]) => [bit, name] as const))
    const names: string[] = []
    let remaining = word

    for (let bit = 0; bit < 53 && remaining > 0; bit += 1) {
      const mask = 2 ** bit
      if (remaining % (mask * 2) < mask) continue
      remaining -= mask
      const name = byBit.get(bit)
      if (!name) {
        throw new PartyWriteError(
          `Bit ${bit} of this AI word names no AI_FLAG_ constant in ` +
            `include/constants/battle_ai.h, and a .party file states behaviours by name. ` +
            `Clear it, or add the constant to the header first.`
        )
      }
      names.push(name)
    }
    return names
  }

  #addPartyValues(
    values: Record<string, EditorValue>,
    slot: number,
    mon: PartyPokemon,
    defaultLevel: number
  ): void {
    const prefix = `party${slot}`
    const speciesConstant = partyConstant(mon.species, PREFIX.species)

    values[`${prefix}Species`] = mon.species.trim()
    values[`${prefix}SpeciesId`] = this.#snapshot().symbols.values.get(speciesConstant) ?? 0
    values[`${prefix}Sprite`] = projectSpeciesFrontPic(this.#rootPath, speciesConstant)
    values[`${prefix}Level`] = mon.level ?? defaultLevel
    values[`${prefix}Iv`] = ivScalar(mon.ivs)
    values[`${prefix}HeldItem`] = (mon.heldItem ?? '').trim() || 'None'
    values[`${prefix}HeldItemId`] = mon.heldItem ? this.#idOf(mon.heldItem, PREFIX.item) : 0
    values[`${prefix}Moves`] = mon.moves.map((move) => move.trim())
    for (let move = 1; move <= 4; move += 1) {
      const named = mon.moves[move - 1]
      values[`${prefix}Move${move}Id`] = named ? this.#idOf(named, PREFIX.move) : 0
    }

    // What a `.party` file holds and a compiled party record does not. The keys
    // are this reader's own; the values are the file's text, unprettified, so
    // what a card shows is what a person would grep for.
    values[`${prefix}Nature`] = (mon.nature ?? '').trim()
    values[`${prefix}Ability`] = (mon.ability ?? '').trim()
    values[`${prefix}Ball`] = (mon.ball ?? '').trim()
    values[`${prefix}Nickname`] = (mon.nickname ?? '').trim()
    values[`${prefix}Shiny`] = mon.shiny === true
    values[`${prefix}Ivs`] = mon.ivs?.text.trim() ?? ''
    values[`${prefix}Evs`] = mon.evs?.text.trim() ?? ''
    values[`${prefix}Gender`] = (mon.gender ?? '').trim()
    values[`${prefix}TeraType`] = (mon.teraType ?? '').trim()
    // -1, not 0, for a line the file does not write: zero happiness and zero
    // Dynamax level are both real values a trainer states on purpose, and the
    // editor has to be able to tell them from silence. The same marker
    // `encounterMusicSongId` uses above, for the same reason.
    values[`${prefix}Happiness`] = mon.happiness ?? -1
    values[`${prefix}DynamaxLevel`] = mon.dynamaxLevel ?? -1
    values[`${prefix}Gigantamax`] = mon.gigantamax === true
    // The spreads a second time, structured, so a form with six boxes fills
    // them without parsing `252 Atk / 252 Spe` back out of prose. `Ivs`/`Evs`
    // above stay the author's own text, which is what a card shows.
    values[`${prefix}IvSpread`] = spreadJson(mon.ivs)
    values[`${prefix}EvSpread`] = spreadJson(mon.evs)
    // Which block of the file this is, so an edit can name it after the list on
    // screen has been reordered or shortened. One-based, as the party channel
    // counts slots.
    values[`${prefix}FileSlot`] = slot
  }

  #summary(mon: PartyPokemon, defaultLevel: number): string {
    const parts = [`Lv. ${mon.level ?? defaultLevel}`, mon.species.trim()]
    if (mon.ivs) parts.push(`IVs ${mon.ivs.text.trim()}`)
    if (mon.heldItem) parts.push(mon.heldItem.trim())
    if (mon.moves.length > 0) parts.push(mon.moves.map((move) => move.trim()).join(' / '))
    return parts.join(' · ')
  }

  /** `GetTrainerMoneyToGive` for a single battle with no multiplier. */
  #reward(
    classRow: TrainerClassRow | undefined,
    party: readonly PartyPokemon[],
    defaultLevel: number
  ): number {
    if (party.length === 0) return 0
    const last = party[party.length - 1]
    return 4 * (last.level ?? defaultLevel) * (classRow?.effectiveMoney ?? 5)
  }
}

/**
 * One IV number for a control that only has room for one.
 *
 * A compiled party record stores a single 0-255 scale; a `.party` file states
 * six values between 0 and 31, and there is no number that means both. The HP
 * value is shown because a spread is uniform on all but a handful of this
 * project's Pokémon, and `party{n}Ivs` carries the whole line beside it for the
 * ones where it is not.
 */
function ivScalar(spread: StatSpread | null): number {
  if (!spread) return 0
  return spread.hp ?? spread.attack ?? 0
}

/**
 * A spread as `{"hp":252,"attack":null,…}`, six keys always present.
 *
 * JSON in a string because an entity value is one scalar, list or picture, and
 * a spread is six numbers with a third state. `null` is what the file does not
 * say — `IVs: 31 HP` states one stat and defers five — and a form that read
 * those five as zeroes would write a Pokémon nobody described. A Pokémon with
 * no spread line at all answers with six nulls rather than with nothing, so the
 * caller has one shape to handle instead of two.
 */
function spreadJson(spread: StatSpread | null): string {
  return JSON.stringify({
    hp: spread?.hp ?? null,
    attack: spread?.attack ?? null,
    defense: spread?.defense ?? null,
    spAttack: spread?.spAttack ?? null,
    spDefense: spread?.spDefense ?? null,
    speed: spread?.speed ?? null
  })
}

/**
 * A stated spread as the writer's three-valued change.
 *
 * Every stat is named, so nothing is left alone: a number is written and a
 * `null` is taken off the line, which is what makes "252 Atk, 252 Spe and
 * nothing else" expressible. `mergeStats` then substitutes in place rather than
 * re-emitting, so the author's own stat order survives.
 */
function statChange(spread: ProjectPartyStatSpreadEdit): StatChange {
  return {
    hp: spread.hp,
    attack: spread.attack,
    defense: spread.defense,
    spAttack: spread.spAttack,
    spDefense: spread.spDefense,
    speed: spread.speed
  }
}

/**
 * The trainer's own lines, where the request states something different.
 *
 * Compared trimmed and written trimmed: these are free text to `trainerproc`
 * (`Battle Type: Singles`, `Mugshot: Purple`), and there is no constant table
 * to normalise them through, so the only spelling this can honour is the
 * caller's. Returns null when nothing differs, so an unchanged trainer block
 * contributes no edit at all rather than an edit that plans no operations.
 */
function trainerFieldChange(
  trainer: PartyTrainer,
  edit: ProjectTrainerFieldEdit | undefined
): TrainerChange | null {
  if (!edit) return null

  const change: Record<string, unknown> = {}
  const fields = [
    ['battleType', trainer.battleType],
    ['mugshot', trainer.mugshot],
    ['startingStatus', trainer.startingStatus],
    ['difficulty', trainer.difficulty]
  ] as const

  for (const [key, current] of fields) {
    const wanted = edit[key]
    if (wanted === undefined) continue
    const next = (wanted ?? '').trim() || null
    if (next !== (current === null ? null : current.trim())) change[key] = next
  }

  return Object.keys(change).length > 0 ? (change as TrainerChange) : null
}

/** `planPartyWrite` takes a document; `readPartyFile` takes a project-relative path. */
function relativeOf(sourcePath: string): string {
  const marker = sourcePath.lastIndexOf('src/data/')
  return marker < 0 ? sourcePath : sourcePath.slice(marker)
}
