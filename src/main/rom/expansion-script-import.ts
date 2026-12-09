import { writeProjectFiles } from '../project-build/coordination'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  isConditionalScriptType,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  type MapEvents
} from '@gen3/rom-maps'
import {
  decodeMovementProgram,
  FLAG_NAMES,
  readMartList,
  recogniseIdioms,
  resolveStdScripts,
  SPECIAL_NAME_MAP,
  STD_SCRIPT_NAMES,
  TrainerBattleType,
  VARIABLE_NAMES,
  walkScriptGraph,
  type ProjectedArgument,
  type ProjectedStatement,
  type ScriptBlockId,
  type ScriptBlockRecord,
  type ScriptEntryRequest,
  type ScriptGraph,
  type ScriptLabelResolver
} from '@gen3/rom-scripts'
import {
  applyConfiguredTableExtents,
  resolveAnchoredOffsets,
  type TableProfileDefinition
} from '@gen3/rom-tables'
import {
  applyMapWrite,
  applyScriptFileWrite,
  compilePory,
  decodeCharmapText,
  invertMapWrite,
  invertScriptFileWrite,
  loadSymbolRegistry,
  planMapWrite,
  planPoryFileWrite,
  poryQuote,
  readCharmap,
  readLegacyMap,
  readMap,
  readMapScriptFile,
  readProjectScriptLabels,
  readScriptMacros,
  renderProgram,
  setEventScript,
  splitTextLines,
  type Charmap,
  type ExpansionMap,
  type LegacyMap,
  type MapEdit,
  type MapWritePlan,
  type PoryCompileResult,
  type PoryMapScriptEntry,
  type PoryVarOperator,
  type PoryStatement,
  type PoryTopLevel,
  type ProjectScriptLabels,
  type ScriptFilePlan,
  type ScriptMacros,
  type SymbolRegistry
} from '@gen3/expansion'
import {
  buildScriptEntityIdentifiers,
  buildScriptLabelResolver,
  type ScriptEntityIdentifiers
} from './script-labels'
import type { ExpansionDocumentSession } from './expansion-sessions'
import type { VocabularyAlignment } from './expansion-trainer-import'

/**
 * A map's scripts, from the binary hack into the project as poryscript.
 *
 * The ROM side already decodes every script a map can reach into a graph of
 * typed commands (`walkScriptGraph`) and folds the common command pairs into
 * the macros the decomp writes (`recogniseIdioms`). What this adds is the
 * bridge to source: naming, resolving every number into the project's own
 * constant, and emitting `data/maps/<Map>/scripts.pory` plus the labels in
 * `map.json` that point at it — both in one plan, applied together or not at
 * all, because a label written without its script is a link error and a
 * script without its label is dead code.
 *
 * **Two thirds of the work is naming, not decompiling.** Measured over the
 * 96 ledger maps of the user's hack on 2026-09-07: 1,188 of 1,770 reachable
 * blocks are byte-identical to vanilla Emerald at the same offset, and 1,131
 * of those sit on a label in the reference build's `pokeemerald.map`. The
 * reference build is byte-identical to retail, so the map file's addresses
 * *are* the ROM's, and a block that matches vanilla there is that vanilla
 * script — which the project already declares under the same label in all but
 * 13 cases. Such a block is **linked**: its label goes into `map.json` and
 * nothing is emitted. Everything else is **emitted** as a `script` block.
 *
 * **Every number means something different in the project**, and the trainer
 * importer's rule holds here: resolve through a name, count the disagreement,
 * never trust an index that has not been measured to agree. Flags, variables,
 * specials and movement actions were measured to agree with vanilla by value
 * and are resolved by vanilla's names, then checked against the project's
 * headers. Items, species and moves are resolved through the name the ROM
 * stores. Trainers are resolved by row through `opponents.h`, which is the
 * convention the trainer importer's `replace` action establishes, and is
 * only right once those trainers have been imported — the plan says so.
 *
 * What is emitted is straightforward poryscript: one `script` per block, with
 * the block's `goto_if_*`/`goto`/`call` edges as the commands they were, and
 * an explicit `goto` where the ROM fell through into the next block. No
 * `if`/`else` structuring yet; that is a readability pass over correct output,
 * not a correctness requirement, and the compiler accepts this form as-is.
 */

export class ScriptImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScriptImportError'
  }
}

export interface ScriptImportReference {
  /** Vanilla Emerald, byte-identical to the reference build. */
  readonly vanillaRomPath?: string
  /** The reference build's linker map, whose addresses name the ROM's scripts. */
  readonly mapFilePath?: string
}

export interface ScriptImportRequest {
  /** The hack, so its migration ledger can be found beside it. */
  readonly romPath: string
  /** `"0.9"` — binary map keys, as the ledger records them. */
  readonly mapKeys: readonly string[]
  readonly reference?: ScriptImportReference
  /** Replace a `scripts.pory` that already holds scripts. Off by default. */
  readonly overwrite?: boolean
}

export type LinkedReferenceKind = 'object' | 'coord' | 'background' | 'map-script'

export interface LinkedScript {
  readonly kind: LinkedReferenceKind
  /** Array index for events; the type name for a map script. */
  readonly index: number | string
  readonly label: string
  /** True when the label is vanilla's and nothing was emitted for it. */
  readonly vanilla: boolean
}

export interface MapScriptImportPlan {
  readonly key: string
  readonly mapName: string
  readonly status: 'ready' | 'refused'
  /** Why the map cannot be imported, when refused. */
  readonly reason: string
  readonly pory: ScriptFilePlan | null
  readonly mapJson: MapWritePlan | null
  /** The rendered poryscript, for a preview. */
  readonly source: string
  readonly compile: PoryCompileResult | null
  readonly links: readonly LinkedScript[]
  /** Labels of the `script` blocks written. */
  readonly emitted: readonly string[]
  readonly blocksLinked: number
  readonly blocksEmitted: number
  readonly commandsEmitted: number
  /** Things the output carries that a person should look at. Not blocking. */
  readonly problems: readonly string[]
  readonly notes: readonly string[]
}

export interface ScriptImportPlan {
  readonly maps: readonly MapScriptImportPlan[]
  readonly alignment: readonly VocabularyAlignment[]
  readonly notes: readonly string[]
  /** True when a vanilla ROM and map file were found and used for linking. */
  readonly vanillaLinking: boolean
}

export interface ScriptImportReport {
  readonly written: readonly string[]
  readonly skipped: readonly string[]
}

/* -------------------------------------------------------------------------- */
/* The vanilla reference                                                      */
/* -------------------------------------------------------------------------- */

interface VanillaReference {
  readonly rom: Uint8Array
  /** ROM offset → label, from the linker map. */
  readonly labels: ReadonlyMap<number, string>
}

const MAP_FILE_SYMBOL = /^\s+0x(08[0-9a-f]{6})\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/gmu

export function parseMapFileLabels(text: string): Map<number, string> {
  const labels = new Map<number, string>()
  for (const match of text.matchAll(MAP_FILE_SYMBOL)) {
    const offset = parseInt(match[1], 16) - 0x08000000
    // First symbol at an address wins; aliases follow their real name.
    if (!labels.has(offset)) labels.set(offset, match[2])
  }
  return labels
}

function loadVanillaReference(
  reference: ScriptImportReference | undefined
): VanillaReference | null {
  if (!reference?.vanillaRomPath || !reference.mapFilePath) return null
  if (!existsSync(reference.vanillaRomPath) || !existsSync(reference.mapFilePath)) return null
  return {
    rom: new Uint8Array(readFileSync(reference.vanillaRomPath)),
    labels: parseMapFileLabels(readFileSync(reference.mapFilePath, 'utf8'))
  }
}

function vanillaLabelFor(
  reference: VanillaReference | null,
  rom: RomImage,
  block: ScriptBlockRecord
): string | null {
  if (reference === null) return null
  if (block.offset + block.length > reference.rom.length) return null
  const label = reference.labels.get(block.offset)
  if (label === undefined) return null
  const bytes = rom.readBytes(block.offset, block.length)
  for (let index = 0; index < block.length; index += 1) {
    if (bytes[index] !== reference.rom[block.offset + index]) return null
  }
  return label
}

/* -------------------------------------------------------------------------- */
/* Naming: every number into the project's constant                           */
/* -------------------------------------------------------------------------- */

const VOCABULARY_HEADERS = [
  'flags.h',
  'vars.h',
  'items.h',
  'species.h',
  'moves.h',
  'songs.h',
  'opponents.h',
  'map_groups.h',
  'event_objects.h',
  'decorations.h'
] as const

/** Emerald's string buffers, which `message`/`loadword` may point into. */
const WORK_RAM_STRINGS: ReadonlyMap<number, string> = new Map([
  [0x02021cc4, 'gStringVar1'],
  [0x02021cd8, 'gStringVar2'],
  [0x02021cec, 'gStringVar3'],
  [0x02021fc4, 'gStringVar4']
])

const hex = (value: number): string => `0x${(value >>> 0).toString(16).toUpperCase()}`

function isVariableId(value: number): boolean {
  return (value >= 0x4000 && value <= 0x40ff) || (value >= 0x8000 && value <= 0x8015)
}

interface Tally {
  readonly seen: Set<number>
  readonly resolved: Set<number>
  readonly sameIndex: Set<number>
}

/**
 * A ROM's display name as the project would spell its constant.
 *
 * `Mr. Mime` → `MR_MIME`, `Farfetch'd` → `FARFETCHD`, `Nidoran♀` → `NIDORAN_F`:
 * uppercase, the gender signs spelt out, everything else that is not a letter
 * or digit collapsed to one underscore.
 */
export function constantise(name: string): string {
  return name
    .replace(/♀/gu, '_F')
    .replace(/♂/gu, '_M')
    .replace(/é/gu, 'e')
    .replace(/['’.]/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
}

class Namer {
  /** Where problems land; `planOneMap` points it at the map being planned. */
  problems = new Set<string>()
  readonly registry: SymbolRegistry
  private readonly tallies = new Map<string, Tally>()
  private readonly byPrefix = new Map<string, Map<number, string>>()
  private readonly display: ScriptLabelResolver

  constructor(
    private readonly rom: RomImage,
    profile: TableProfileDefinition,
    private readonly identifiers: ScriptEntityIdentifiers,
    readonly ledger: LegacyMap,
    readonly macros: ScriptMacros,
    readonly charmap: Charmap,
    rootPath: string
  ) {
    this.registry = loadSymbolRegistry(rootPath, {
      headers: VOCABULARY_HEADERS.filter((header) =>
        existsSync(`${rootPath}/include/constants/${header}`)
      )
    })
    // Display names, not identifiers: the identifier table drops any name the
    // ROM uses twice (this hack names two species "Venusaur"), which is right
    // for a parser and wrong here, where the id is known and only its spelling
    // is wanted.
    this.display = buildScriptLabelResolver(rom, profile)
  }

  /**
   * Value → name for one constant family. The registry's own reverse map is
   * one map across every header, so `names.get(21)` may answer with a flag
   * when a song was asked for; this keeps the families apart.
   */
  private named(prefix: string, id: number): string | undefined {
    let family = this.byPrefix.get(prefix)
    if (family === undefined) {
      family = new Map()
      for (const [name, value] of this.registry.values) {
        if (name.startsWith(prefix) && !family.has(value)) family.set(value, name)
      }
      this.byPrefix.set(prefix, family)
    }
    return family.get(id)
  }

  private tally(label: string, id: number, resolved: boolean, sameIndex: boolean): void {
    let tally = this.tallies.get(label)
    if (tally === undefined) {
      tally = { seen: new Set(), resolved: new Set(), sameIndex: new Set() }
      this.tallies.set(label, tally)
    }
    tally.seen.add(id)
    if (resolved) tally.resolved.add(id)
    if (resolved && sameIndex) tally.sameIndex.add(id)
  }

  alignment(): VocabularyAlignment[] {
    return [...this.tallies].map(([label, tally]) => {
      const differentIndex = tally.resolved.size - tally.sameIndex.size
      return {
        label,
        resolved: tally.resolved.size,
        total: tally.seen.size,
        sameIndex: tally.sameIndex.size,
        differentIndex,
        indexUsable: differentIndex === 0 && tally.resolved.size > 0
      }
    })
  }

  /** A vanilla-named registry value, when the project declares it at the same number. */
  private declared(label: string, id: number, vanillaName: string | null, prefix: string): string {
    if (vanillaName !== null && this.registry.values.get(vanillaName) === id) {
      this.tally(label, id, true, true)
      return vanillaName
    }
    const projectName = this.named(prefix, id)
    if (projectName !== undefined) {
      this.tally(label, id, true, true)
      return projectName
    }
    this.tally(label, id, false, false)
    this.problems.add(
      `${label} ${hex(id)}${vanillaName === null ? '' : ` (${vanillaName})`} is not one this project declares; written as a number`
    )
    return hex(id)
  }

  flag(id: number): string {
    return this.declared('flags', id, FLAG_NAMES.get(id) ?? null, 'FLAG_')
  }

  variable(id: number): string {
    return this.declared('variables', id, VARIABLE_NAMES.get(id) ?? null, 'VAR_')
  }

  varOrLiteral(value: number): string {
    return isVariableId(value) ? this.variable(value) : String(value)
  }

  special(id: number): string {
    const name = SPECIAL_NAME_MAP.get(id) ?? null
    if (name !== null && this.macros.specials.includes(name)) {
      this.tally('specials', id, true, this.macros.specials[id] === name)
      return name
    }
    this.tally('specials', id, false, false)
    this.problems.add(
      `special ${id}${name === null ? '' : ` (${name})`} is not in this project's data/specials.inc`
    )
    return name ?? String(id)
  }

  /**
   * Items, species and moves: through the name the ROM stores.
   *
   * Zero is `*_NONE` in every table and never worth a lookup. Otherwise the
   * unique identifier is tried first, then the display name spelt as a
   * constant — and only a spelling the project declares is written.
   */
  private entity(
    label: string,
    prefix: string,
    byId: ReadonlyMap<number, string>,
    displayName: string | null,
    id: number
  ): string {
    if (id === 0) return `${prefix}NONE`
    const candidates = [
      byId.get(id),
      displayName === null ? undefined : `${prefix}${constantise(displayName)}`
    ]
    for (const candidate of candidates) {
      if (candidate === undefined) continue
      const value = this.registry.values.get(candidate)
      if (value !== undefined) {
        this.tally(label, id, true, value === id)
        return candidate
      }
    }
    this.tally(label, id, false, false)
    const fallback = candidates.find((candidate) => candidate !== undefined) ?? `${prefix}${id}`
    this.problems.add(
      displayName === null
        ? `${label} ${id} has no name in this ROM's table; written as ${fallback}`
        : `${label} ${id} ("${displayName}") is not one this project declares; written as ${fallback}`
    )
    return fallback
  }

  item(id: number): string {
    if (isVariableId(id)) return this.variable(id)
    return this.entity(
      'items',
      'ITEM_',
      this.identifiers.items.byId,
      this.display.item?.(id) ?? null,
      id
    )
  }

  species(id: number): string {
    if (isVariableId(id)) return this.variable(id)
    return this.entity(
      'species',
      'SPECIES_',
      this.identifiers.species.byId,
      this.display.species?.(id) ?? null,
      id
    )
  }

  move(id: number): string {
    return this.entity(
      'moves',
      'MOVE_',
      this.identifiers.moves.byId,
      this.display.move?.(id) ?? null,
      id
    )
  }

  decoration(id: number): string {
    return this.declared('decorations', id, null, 'DECOR_')
  }

  /**
   * By row in `opponents.h`, the way the trainer importer's `replace` writes
   * a ROM trainer over the project's row of the same number.
   */
  trainer(id: number): string {
    const romName = this.display.trainer?.(id) ?? null
    const name = this.named('TRAINER_', id)
    if (name !== undefined) {
      this.tally('trainers', id, true, true)
      return name
    }
    this.tally('trainers', id, false, false)
    this.problems.add(
      `trainer ${id}${romName === null ? '' : ` (${romName})`} has no TRAINER_ constant at that row in opponents.h`
    )
    return String(id)
  }

  song(id: number): string {
    const name = this.named('MUS_', id) ?? this.named('SE_', id)
    if (name !== undefined) {
      this.tally('songs', id, true, true)
      return name
    }
    this.tally('songs', id, false, false)
    this.problems.add(
      `song ${id} is not a MUS_ or SE_ constant this project declares; written as a number`
    )
    return String(id)
  }

  map(group: number, number: number): string {
    const known = this.ledger.maps[`${group}.${number}`]
    if (known) {
      this.tally('maps', (group << 8) | number, true, false)
      return known.id
    }
    this.tally('maps', (group << 8) | number, false, false)
    this.problems.add(
      `map ${group}.${number} is not in the migration ledger; written as MAP_UNDEFINED`
    )
    return 'MAP_UNDEFINED'
  }

  localId(id: number): string {
    if (id === 0xff)
      return this.registry.values.has('LOCALID_PLAYER') ? 'LOCALID_PLAYER' : String(id)
    if (id === 0x7f)
      return this.registry.values.has('LOCALID_CAMERA') ? 'LOCALID_CAMERA' : String(id)
    return String(id)
  }

  std(index: number): string {
    return STD_SCRIPT_NAMES[index] ?? String(index)
  }

  /** Decoded text at a ROM pointer, or null when it does not decode as text. */
  text(pointer: number, space: GbaAddressSpace): string | null {
    const offset = space.tryToOffset(pointer)
    if (offset === null) return null
    const decoded = decodeCharmapText(
      this.charmap,
      this.rom.readBytes(offset, Math.min(4096, this.rom.size - offset))
    )
    if (decoded.unterminated || decoded.unknownBytes.length > 0) return null
    return decoded.text
  }
}

/* -------------------------------------------------------------------------- */
/* Emitting one map                                                           */
/* -------------------------------------------------------------------------- */

const MAP_SCRIPT_TYPE_NAMES: Readonly<Record<number, string>> = {
  1: 'MAP_SCRIPT_ON_LOAD',
  2: 'MAP_SCRIPT_ON_FRAME_TABLE',
  3: 'MAP_SCRIPT_ON_TRANSITION',
  4: 'MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE',
  5: 'MAP_SCRIPT_ON_RESUME',
  6: 'MAP_SCRIPT_ON_DIVE_WARP',
  7: 'MAP_SCRIPT_ON_RETURN_TO_FIELD'
}

const MAP_SCRIPT_LABEL_SUFFIX: Readonly<Record<number, string>> = {
  1: 'OnLoad',
  2: 'OnFrame',
  3: 'OnTransition',
  4: 'OnWarp',
  5: 'OnResume',
  6: 'OnDiveWarp',
  7: 'OnReturnToField'
}

/** `MSGBOX_*` names the idiom recogniser reports, which the macro also takes. */
const MSGBOX_DEFAULT = 'MSGBOX_DEFAULT'

interface Root {
  readonly kind: LinkedReferenceKind
  readonly index: number | string
  readonly pointer: number
  readonly label: string
}

interface MapContext {
  readonly mapName: string
  readonly graph: ScriptGraph
  readonly namer: Namer
  readonly space: GbaAddressSpace
  readonly rom: RomImage
  readonly reference: VanillaReference | null
  readonly projectLabels: ProjectScriptLabels
  /** Block id → the label it is emitted or linked under. */
  readonly labels: Map<ScriptBlockId, string>
  /** Blocks that resolve to a vanilla label the project already declares. */
  readonly linked: Set<ScriptBlockId>
  readonly byOffset: Map<number, ScriptBlockId>
  readonly extras: PoryTopLevel[]
  readonly movements: Map<number, string>
  readonly marts: Map<number, string>
  readonly texts: Map<number, string>
  readonly problems: Set<string>
  readonly notes: Set<string>
  readonly minted: Set<string>
  counters: Record<string, number>
  /**
   * Blocks with exactly one way in — a branch, a jump or a fallthrough from
   * one other emitted block — which are written inside that block as an
   * `if` body or as straight-line code rather than as a script of their own.
   */
  readonly inlineable: Set<ScriptBlockId>
  /** Candidates that were inlined, so they are not also written top-level. */
  readonly inlined: Set<ScriptBlockId>
  /** Candidates referenced some other way after all, so they need a label. */
  readonly demoted: ScriptBlockId[]
  /** Blocks that are a root's own, which always keep their label. */
  readonly entryBlocks: Set<ScriptBlockId>
  /** The map's own directory, project-relative; its script files' labels are being replaced. */
  readonly ownFile: string
}

function mint(context: MapContext, base: string): string {
  let label = base
  let suffix = 1
  // A label the map's own file declares is one this import is about to
  // replace, not one to avoid: otherwise re-importing a map renames all of
  // its scripts with `_2`.
  const taken = (name: string): boolean => {
    const held = context.projectLabels.byName.get(name)
    return held !== undefined && !held.file.startsWith(context.ownFile)
  }
  while (context.minted.has(label) || taken(label)) {
    suffix += 1
    label = `${base}_${suffix}`
  }
  context.minted.add(label)
  return label
}

function nextName(context: MapContext, kind: string, base: string): string {
  context.counters[kind] = (context.counters[kind] ?? 0) + 1
  return mint(context, `${base}${context.counters[kind]}`)
}

/**
 * Names every block a root reaches, the root's own first.
 *
 * A block byte-identical to vanilla on a label the project declares is linked
 * and never emitted; anything else is named after the entry that first reached
 * it, so a script's helper blocks sit beside it in the file.
 */
function nameBlocks(context: MapContext, root: Root, blockId: ScriptBlockId): void {
  const queue: ScriptBlockId[] = [blockId]
  let interior = 0
  while (queue.length > 0) {
    const id = queue.shift() as ScriptBlockId
    if (context.labels.has(id)) continue
    const block = context.graph.blocks.get(id)
    if (block === undefined) continue

    const vanilla = vanillaLabelFor(context.reference, context.rom, block)
    if (vanilla !== null && context.projectLabels.byName.has(vanilla)) {
      context.labels.set(id, vanilla)
      context.linked.add(id)
      continue
    }
    if (vanilla !== null) {
      context.notes.add(
        `${vanilla} is vanilla but this project does not declare it, so it was emitted`
      )
    }

    // `_Branch<n>`, never `_<n>`: poryscript names the chunks it splits a
    // script into `<Script>_<n>`, so a helper block called `<Script>_2` would
    // collide with the compiler's own label the moment the script gains an `if`.
    context.labels.set(
      id,
      id === blockId ? root.label : mint(context, `${root.label}_Branch${(interior += 1)}`)
    )
    for (const edge of context.graph.edges) {
      if (edge.from === id && edge.to !== null && !context.labels.has(edge.to)) queue.push(edge.to)
    }
  }
}

function scriptLabel(context: MapContext, pointer: number): string {
  const offset = context.space.tryToOffset(pointer)
  const id = offset === null ? undefined : context.byOffset.get(offset)
  const label = id === undefined ? undefined : context.labels.get(id)
  if (label === undefined || id === undefined) {
    context.problems.add(
      `script pointer ${hex(pointer)} reaches no decoded block; written as a number`
    )
    return hex(pointer)
  }
  // A label is being written for it, so it has to exist as a script after all.
  demote(context, id)
  return label
}

function demote(context: MapContext, id: ScriptBlockId): void {
  if (context.inlineable.delete(id) && !context.inlined.has(id)) context.demoted.push(id)
}

/** The block a `goto`/`goto_if` points at, when it can be written inline here. */
function inlineTarget(context: MapContext, pointer: number): ScriptBlockRecord | null {
  const offset = context.space.tryToOffset(pointer)
  const id = offset === null ? undefined : context.byOffset.get(offset)
  if (id === undefined || !context.inlineable.has(id) || context.inlined.has(id)) return null
  return context.graph.blocks.get(id) ?? null
}

function inlineBody(
  context: MapContext,
  target: ScriptBlockRecord,
  depth: number
): PoryStatement[] {
  context.inlined.add(target.id)
  context.inlineable.delete(target.id)
  return emitBlock(context, target, depth + 1)
}

/**
 * Which blocks can be folded into the block that reaches them.
 *
 * Exactly one way in, and that way a branch, a jump or a fallthrough from a
 * block that is itself emitted: then `goto_if_set FLAG, Target` becomes
 * `if (flag(FLAG)) { …Target… }`, and a trailing `goto Target` or a fallthrough
 * simply continues with Target's code. Anything a `call`, a `trainerbattle`
 * continuation or a second referrer reaches keeps its label, because the
 * code must exist once, at an address, for those to work.
 */
function findInlineable(context: MapContext): void {
  const inbound = new Map<ScriptBlockId, { count: number; kind: string; from: ScriptBlockId }>()
  for (const edge of context.graph.edges) {
    if (edge.to === null) continue
    const held = inbound.get(edge.to)
    if (held === undefined) inbound.set(edge.to, { count: 1, kind: edge.kind, from: edge.from })
    else held.count += 1
  }
  for (const [id] of context.labels) {
    if (context.linked.has(id) || context.entryBlocks.has(id)) continue
    const way = inbound.get(id)
    if (way === undefined || way.count !== 1) continue
    if (way.kind !== 'goto' && way.kind !== 'conditional' && way.kind !== 'fallthrough') continue
    if (context.linked.has(way.from) || !context.labels.has(way.from)) continue
    context.inlineable.add(id)
  }
}

const COMPARISON_OPERATORS: Readonly<Record<string, PoryVarOperator | undefined>> = {
  eq: '==',
  ne: '!=',
  lt: '<',
  le: '<=',
  gt: '>',
  ge: '>='
}

function textArgument(context: MapContext, pointer: number, inline: boolean): string {
  const ram = WORK_RAM_STRINGS.get(pointer >>> 0)
  if (ram !== undefined) return ram
  if (pointer === 0) {
    context.notes.add('a text argument was a null pointer in the ROM and was written as NULL')
    return 'NULL'
  }

  const text = context.namer.text(pointer, context.space)
  if (text === null) {
    context.problems.add(
      `text pointer ${hex(pointer)} does not decode as text; written as a number`
    )
    return hex(pointer)
  }
  const lines = splitTextLines(text)
  // Continuation lines are re-indented by the emitter to wherever the command lands.
  if (inline) return lines.map(poryQuote).join('\n')

  const offset = context.space.tryToOffset(pointer) as number
  let label = context.texts.get(offset)
  if (label === undefined) {
    label = nextName(context, 'text', `${context.mapName}_Text_`)
    context.texts.set(offset, label)
    context.extras.push({ kind: 'text', name: label, lines })
  }
  return label
}

function movementArgument(context: MapContext, pointer: number): string {
  const offset = context.space.tryToOffset(pointer)
  if (offset === null) {
    context.problems.add(`movement pointer ${hex(pointer)} does not address the ROM`)
    return hex(pointer)
  }
  let label = context.movements.get(offset)
  if (label !== undefined) return label

  const program = decodeMovementProgram(context.rom, offset)
  const actions: string[] = []
  for (const action of program.actions) {
    const macro =
      action.name === null
        ? undefined
        : context.namer.macros.movementMacros.get(`MOVEMENT_ACTION_${action.name.toUpperCase()}`)
    if (macro === undefined) {
      context.problems.add(
        `movement action ${hex(action.value)} at ${hex(offset)} has no macro in this project's movement.inc`
      )
      actions.push(hex(action.value))
    } else {
      actions.push(macro)
    }
  }
  if (!program.terminated)
    context.problems.add(`movement program at ${hex(offset)} has no step_end`)

  label = nextName(context, 'movement', `${context.mapName}_Movement_`)
  context.movements.set(offset, label)
  context.extras.push({ kind: 'movement', name: label, actions })
  return label
}

function martArgument(context: MapContext, pointer: number): string {
  const offset = context.space.tryToOffset(pointer)
  if (offset === null) {
    context.problems.add(`mart pointer ${hex(pointer)} does not address the ROM`)
    return hex(pointer)
  }
  let label = context.marts.get(offset)
  if (label !== undefined) return label

  const list = readMartList(context.rom, offset)
  if (!list.terminated) context.problems.add(`mart list at ${hex(offset)} has no terminator`)
  label = nextName(context, 'mart', `${context.mapName}_Pokemart_`)
  context.marts.set(offset, label)
  context.extras.push({
    kind: 'mart',
    name: label,
    items: list.items.map((item) => context.namer.item(item))
  })
  return label
}

/** One operand as poryscript text, by its semantic domain. */
function argument(context: MapContext, arg: ProjectedArgument, inlineText: boolean): string {
  const { namer } = context
  const value = arg.value >>> 0
  switch (arg.domain) {
    case 'flag':
      return namer.flag(value)
    case 'variable':
      return namer.variable(value)
    case 'var-or-literal':
      return namer.varOrLiteral(value)
    case 'special':
      return namer.special(value)
    case 'item':
      return namer.item(value)
    case 'species':
      return namer.species(value)
    case 'move':
      return namer.move(value)
    case 'trainer':
      return namer.trainer(value)
    case 'decoration':
      return namer.decoration(value)
    case 'song':
      return namer.song(value)
    case 'local-object':
      return namer.localId(value)
    case 'std-script':
      return namer.std(value)
    case 'text':
      return textArgument(context, value, inlineText)
    case 'script':
      return scriptLabel(context, value)
    case 'movement':
      return movementArgument(context, value)
    case 'mart':
      return martArgument(context, value)
    case 'raw-pointer':
    case 'native':
    case 'ram-pointer': {
      const ram = WORK_RAM_STRINGS.get(value)
      if (ram !== undefined) return ram
      context.problems.add(`${arg.key} ${hex(value)} is a raw pointer this importer cannot name`)
      return hex(value)
    }
    default:
      return String(value)
  }
}

/**
 * Merges each `xGroup`/`xNumber` operand pair into one `MAP_*` argument, since
 * every macro that takes a map takes it as one constant.
 */
function argumentsOf(
  context: MapContext,
  statement: ProjectedStatement,
  inlineText: boolean
): string[] {
  const out: string[] = []
  const args = statement.args
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    const next = args[index + 1]
    if (arg.domain === 'map-group' && next !== undefined && next.domain === 'map-number') {
      out.push(context.namer.map(arg.value, next.value))
      index += 1
      continue
    }
    out.push(argument(context, arg, inlineText))
  }
  return out
}

function command(name: string, args: string[]): PoryStatement {
  return { kind: 'command', name, args }
}

function argByKey(statement: ProjectedStatement, key: string): ProjectedArgument | undefined {
  return statement.args.find((arg) => arg.key === key)
}

/**
 * `trainerbattle`'s thirteen shapes, as the convenience macros expansion
 * writes them. The raw macro has a different signature in expansion, so the
 * ROM's type byte selects a convenience form rather than being written.
 */
function trainerBattle(context: MapContext, statement: ProjectedStatement): PoryStatement {
  const type = argByKey(statement, 'type')?.value ?? -1
  const trainer = context.namer.trainer(argByKey(statement, 'trainer')?.value ?? 0)
  const text = (key: string): string => {
    const arg = argByKey(statement, key)
    return arg === undefined ? '""' : textArgument(context, arg.value, true)
  }
  const script = (): string => {
    const arg = argByKey(statement, 'continueScript')
    return arg === undefined ? 'FALSE' : scriptLabel(context, arg.value)
  }

  switch (type) {
    case TrainerBattleType.Single:
      return command('trainerbattle_single', [trainer, text('introText'), text('defeatText')])
    case TrainerBattleType.ContinueScript:
      return command('trainerbattle_single', [
        trainer,
        text('introText'),
        text('defeatText'),
        script()
      ])
    case TrainerBattleType.ContinueScriptNoMusic:
      return command('trainerbattle_single', [
        trainer,
        text('introText'),
        text('defeatText'),
        script(),
        'FALSE'
      ])
    case TrainerBattleType.SingleNoIntroText:
      return command('trainerbattle_no_intro', [trainer, text('defeatText')])
    case TrainerBattleType.Double:
      return command('trainerbattle_double', [
        trainer,
        text('introText'),
        text('defeatText'),
        text('notEnoughMonsText')
      ])
    case TrainerBattleType.ContinueScriptDouble:
      return command('trainerbattle_double', [
        trainer,
        text('introText'),
        text('defeatText'),
        text('notEnoughMonsText'),
        script()
      ])
    case TrainerBattleType.ContinueScriptDoubleNoMusic:
      return command('trainerbattle_double', [
        trainer,
        text('introText'),
        text('defeatText'),
        text('notEnoughMonsText'),
        script(),
        'FALSE'
      ])
    case TrainerBattleType.Rematch:
      return command('trainerbattle_rematch', [trainer, text('introText'), text('defeatText')])
    case TrainerBattleType.RematchDouble:
      return command('trainerbattle_rematch_double', [
        trainer,
        text('introText'),
        text('defeatText'),
        text('notEnoughMonsText')
      ])
    default: {
      context.problems.add(
        `trainerbattle type ${type} has no convenience macro in expansion; written as trainerbattle_single`
      )
      return command('trainerbattle_single', [trainer, text('introText'), text('defeatText')])
    }
  }
}

/** The statements of one block, in poryscript. */
function emitBlock(context: MapContext, block: ScriptBlockRecord, depth = 0): PoryStatement[] {
  const out: PoryStatement[] = []
  const statements = recogniseIdioms(block.commands)
  const macros = context.namer.macros
  // Deep enough that a real script never reaches it; a chain this long is a
  // decoder walking data, and writing it as labels is the honest fallback.
  const canInline = depth < 64

  for (let index = 0; index < statements.length; index += 1) {
    const statement = statements[index]
    const next = statements[index + 1]
    const idiom = statement.idiom?.id

    if (idiom === 'msgbox') {
      const text = argByKey(statement, 'text')
      const variant = statement.idiom?.variant ?? MSGBOX_DEFAULT
      const args = [text === undefined ? '""' : textArgument(context, text.value, true)]
      if (variant !== MSGBOX_DEFAULT) args.push(variant)
      out.push(command('msgbox', args))
      continue
    }
    if (idiom === 'giveitem' || idiom === 'finditem') {
      const item = context.namer.item(argByKey(statement, 'item')?.value ?? 0)
      const amount = argByKey(statement, 'amount')?.value ?? 1
      out.push(command(statement.mnemonic, amount === 1 ? [item] : [item, String(amount)]))
      continue
    }
    if (idiom === 'givedecoration') {
      out.push(
        command('givedecoration', [
          context.namer.decoration(argByKey(statement, 'decoration')?.value ?? 0)
        ])
      )
      continue
    }
    if (idiom !== undefined && idiom.endsWith('_if_compare')) {
      // `goto_if_eq VAR, value, Label` re-derives var-versus-value from the
      // value's range, so a literal that *looks* like a variable id must stay
      // as the two raw commands the ROM held.
      const [compareWith, condition] = (statement.idiom?.variant ?? 'value:0').split(':')
      const left = argByKey(statement, 'left')?.value ?? 0
      const right = argByKey(statement, 'right')?.value ?? 0
      const destination = argByKey(statement, 'destination')?.value ?? 0
      const operator = COMPARISON_OPERATORS[statement.mnemonic.slice(-2)]
      const target =
        statement.mnemonic.startsWith('goto') && canInline
          ? inlineTarget(context, destination)
          : null
      if (
        target !== null &&
        operator !== undefined &&
        !(compareWith === 'value' && isVariableId(right))
      ) {
        out.push({
          kind: 'if',
          branches: [
            {
              condition: {
                kind: 'var',
                variable: context.namer.variable(left),
                operator,
                value: compareWith === 'var' ? context.namer.variable(right) : String(right)
              },
              body: inlineBody(context, target, depth)
            }
          ]
        })
        continue
      }
      if (compareWith === 'value' && isVariableId(right)) {
        out.push(command('compare_var_to_value', [context.namer.variable(left), String(right)]))
        out.push(
          command(statement.mnemonic.startsWith('goto') ? 'goto_if' : 'call_if', [
            condition,
            scriptLabel(context, destination)
          ])
        )
      } else {
        out.push(
          command(statement.mnemonic, [
            context.namer.variable(left),
            compareWith === 'var' ? context.namer.variable(right) : String(right),
            scriptLabel(context, destination)
          ])
        )
      }
      continue
    }
    if (idiom === 'goto_if_set' || idiom === 'goto_if_unset') {
      const flag = argByKey(statement, 'flag')?.value ?? 0
      const destination = argByKey(statement, 'destination')?.value ?? 0
      const target = canInline ? inlineTarget(context, destination) : null
      if (target !== null) {
        out.push({
          kind: 'if',
          branches: [
            {
              condition: {
                kind: 'flag',
                flag: context.namer.flag(flag),
                negated: idiom === 'goto_if_unset'
              },
              body: inlineBody(context, target, depth)
            }
          ]
        })
        continue
      }
    }
    if (idiom !== undefined) {
      // Flag branches and anything else the recogniser folds: the idiom's own
      // mnemonic is the macro, and its args carry their domains.
      out.push(command(statement.mnemonic, argumentsOf(context, statement, false)))
      continue
    }

    switch (statement.mnemonic) {
      case 'trainerbattle':
        out.push(trainerBattle(context, statement))
        continue
      case 'goto': {
        const destination =
          argByKey(statement, 'destination')?.value ?? statement.args[0]?.value ?? 0
        const target = canInline ? inlineTarget(context, destination) : null
        // A jump to a block only this jump reaches is that block's code.
        if (target !== null) out.push(...inlineBody(context, target, depth))
        else out.push({ kind: 'goto', target: scriptLabel(context, destination) })
        continue
      }
      case 'end':
      case 'return':
        out.push(command(statement.mnemonic, []))
        continue
      case 'special':
      case 'specialvar': {
        const args = argumentsOf(context, statement, false)
        const name = args[args.length - 1]
        out.push(command(statement.mnemonic, args))
        if (macros.waitstateSpecials.has(name)) {
          if (next?.mnemonic === 'waitstate') {
            index += 1
            context.notes.add(
              `waitstate after ${name} is implied by expansion's special macro and was not written`
            )
          } else {
            context.problems.add(
              `expansion's special macro adds a waitstate after ${name}, which the ROM did not have`
            )
          }
        }
        continue
      }
      case 'givemon': {
        // Vanilla's three trailing bytes are unused; expansion's macro reads
        // positions past the item as ball, nature and ability, so only the
        // three that mean the same thing are written.
        const args = argumentsOf(context, statement, false)
        out.push(command('givemon', args.slice(0, 3)))
        continue
      }
      case 'applymovementat':
      case 'waitmovementat':
        // Vanilla names for the optional-map forms of the plain commands.
        out.push(
          command(statement.mnemonic.replace(/at$/u, ''), argumentsOf(context, statement, false))
        )
        continue
      default:
        break
    }

    if (!macros.commands.has(statement.mnemonic)) {
      context.problems.add(`${statement.mnemonic} is not a macro this project's event.inc declares`)
    }
    out.push(command(statement.mnemonic, argumentsOf(context, statement, false)))
  }

  if (!block.terminated) {
    const fallthrough = context.graph.edges.find(
      (edge) => edge.from === block.id && edge.kind === 'fallthrough'
    )
    if (fallthrough?.to != null) {
      const next = context.graph.blocks.get(fallthrough.to)
      const label = context.labels.get(fallthrough.to)
      if (
        next !== undefined &&
        canInline &&
        context.inlineable.has(next.id) &&
        !context.inlined.has(next.id)
      ) {
        out.push(...inlineBody(context, next, depth))
      } else if (label !== undefined) {
        demote(context, fallthrough.to)
        out.push({ kind: 'goto', target: label })
      } else {
        context.problems.add(`block at ${hex(block.offset)} falls through into an unnamed block`)
      }
    } else {
      context.problems.add(
        `block at ${hex(block.offset)} ends without a terminator and nothing follows it`
      )
    }
  }

  return out
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

function eventsAgree(events: MapEvents, map: ExpansionMap): string | null {
  const check = (
    kind: string,
    romList: readonly { readonly x: number; readonly y: number }[],
    projectList: readonly Record<string, unknown>[]
  ): string | null => {
    if (romList.length !== projectList.length) {
      return `${kind}: the ROM has ${romList.length}, the project has ${projectList.length}; re-import the map first`
    }
    for (let index = 0; index < romList.length; index += 1) {
      const project = projectList[index]
      if (project.x !== romList[index].x || project.y !== romList[index].y) {
        return `${kind} ${index} is at (${romList[index].x}, ${romList[index].y}) in the ROM and (${String(project.x)}, ${String(project.y)}) in the project; re-import the map first`
      }
    }
    return null
  }
  return (
    check('object events', events.objects, map.objectEvents) ??
    check('coord events', events.coordEvents, map.coordEvents) ??
    check('background events', events.bgEvents, map.bgEvents)
  )
}

function refused(key: string, mapName: string, reason: string): MapScriptImportPlan {
  return {
    key,
    mapName,
    status: 'refused',
    reason,
    pory: null,
    mapJson: null,
    source: '',
    compile: null,
    links: [],
    emitted: [],
    blocksLinked: 0,
    blocksEmitted: 0,
    commandsEmitted: 0,
    problems: [],
    notes: []
  }
}

function planOneMap(
  rom: RomImage,
  session: ExpansionDocumentSession,
  namer: Namer,
  reference: VanillaReference | null,
  projectLabels: ProjectScriptLabels,
  key: string,
  overwrite: boolean
): MapScriptImportPlan {
  const ledgerEntry = namer.ledger.maps[key]
  if (!ledgerEntry)
    return refused(key, key, `Map ${key} is not in the migration ledger; import the map first`)
  const mapName = ledgerEntry.directory

  const [group, number] = key.split('.').map(Number)
  const descriptor = readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps.find(
    (candidate) => candidate.key.group === group && candidate.key.number === number
  )
  if (!descriptor) return refused(key, mapName, `The ROM has no map at ${key}`)

  let map: ExpansionMap
  try {
    map = readMap(session.rootPath, mapName, session.groups)
  } catch (cause) {
    return refused(key, mapName, (cause as Error).message)
  }
  if (map.sharedScriptsMap !== null) {
    return refused(
      key,
      mapName,
      `${mapName} shares ${map.sharedScriptsMap}'s scripts, so it has no file of its own`
    )
  }

  const current = readMapScriptFile(session.rootPath, mapName)
  if (current.source === 'asm' && !current.stub) {
    return refused(
      key,
      mapName,
      `${current.incPath} is hand-written assembly with content; convert it to poryscript first`
    )
  }
  if (current.source === 'pory' && !current.stub && !overwrite) {
    return refused(
      key,
      mapName,
      `${current.poryPath} already holds scripts; import with overwrite to replace them`
    )
  }

  const events = readMapEvents(rom, descriptor.header)
  const disagreement = eventsAgree(events, map)
  if (disagreement !== null) return refused(key, mapName, disagreement)

  const space = new GbaAddressSpace(rom.size)
  const roots: Root[] = []
  const requests: ScriptEntryRequest[] = []
  const push = (root: Root): void => {
    if (root.pointer === 0) return
    roots.push(root)
    requests.push({ pointer: root.pointer, source: { kind: 'manual', label: root.label } })
  }

  events.objects.forEach((object, index) =>
    push({
      kind: 'object',
      index,
      pointer: object.script,
      label: `${mapName}_EventScript_Npc${object.localId}`
    })
  )
  events.coordEvents.forEach((coord, index) =>
    push({
      kind: 'coord',
      index,
      pointer: coord.script,
      label: `${mapName}_EventScript_Trigger${index + 1}`
    })
  )
  events.bgEvents.forEach((bg, index) => {
    if (bg.type === 'script')
      push({
        kind: 'background',
        index,
        pointer: bg.script,
        label: `${mapName}_EventScript_Sign${index + 1}`
      })
  })

  const scripts = readMapScripts(rom, descriptor.header)
  const mapScriptEntries: PoryMapScriptEntry[] = []
  const tableRoots: { entry: number; caseIndex: number; root: Root }[] = []
  scripts.entries.forEach((entry, entryIndex) => {
    const typeName = MAP_SCRIPT_TYPE_NAMES[entry.type]
    const suffix = MAP_SCRIPT_LABEL_SUFFIX[entry.type]
    if (typeName === undefined || suffix === undefined) return
    if (isConditionalScriptType(entry.type)) {
      entry.conditions.forEach((condition, caseIndex) => {
        const root: Root = {
          kind: 'map-script',
          index: `${typeName}[${caseIndex}]`,
          pointer: condition.script,
          label: `${mapName}_${suffix}_${caseIndex}`
        }
        tableRoots.push({ entry: entryIndex, caseIndex, root })
        push(root)
      })
    } else if (entry.script !== null) {
      push({
        kind: 'map-script',
        index: typeName,
        pointer: entry.script,
        label: `${mapName}_${suffix}`
      })
    }
  })

  const graph = walkScriptGraph(rom, requests, {
    stdScripts: resolveStdScripts(rom),
    maxBlocks: 4096
  })
  const byOffset = new Map<number, ScriptBlockId>()
  for (const block of graph.blocks.values()) byOffset.set(block.offset, block.id)

  const problems = new Set<string>()
  namer.problems = problems
  const context: MapContext = {
    mapName,
    graph,
    namer,
    space,
    rom,
    reference,
    projectLabels,
    labels: new Map(),
    linked: new Set(),
    byOffset,
    extras: [],
    movements: new Map(),
    marts: new Map(),
    texts: new Map(),
    problems,
    notes: new Set(),
    minted: new Set(),
    counters: {},
    inlineable: new Set(),
    inlined: new Set(),
    demoted: [],
    entryBlocks: new Set(),
    ownFile: `data/maps/${mapName}/`
  }
  // The map-scripts table label is the one name the map header already uses.
  context.minted.add(`${mapName}_MapScripts`)

  // Entry blocks first, so a root's own block gets the root's label even when
  // another root's helper chain reaches it first.
  const entryBlock = new Map<Root, ScriptBlockId>()
  roots.forEach((root, index) => {
    const point = graph.entryPoints[index]
    if (point?.blockId != null) entryBlock.set(root, point.blockId)
  })
  for (const [root, blockId] of entryBlock) nameBlocks(context, root, blockId)
  for (const blockId of entryBlock.values()) context.entryBlocks.add(blockId)
  findInlineable(context)

  for (const issue of graph.issues) context.problems.add(issue.detail)

  const links: LinkedScript[] = []
  const edits: MapEdit[] = []
  const labelFor = (root: Root): string | null => {
    const blockId = entryBlock.get(root)
    if (blockId === undefined) {
      context.problems.add(
        `${root.label}: ${hex(root.pointer)} did not decode as a script; left unassigned`
      )
      return null
    }
    const label = context.labels.get(blockId) as string
    links.push({ kind: root.kind, index: root.index, label, vanilla: context.linked.has(blockId) })
    return label
  }

  for (const root of roots) {
    if (root.kind === 'map-script') continue
    const label = labelFor(root)
    if (label !== null) edits.push(setEventScript(root.kind, root.index as number, label))
  }

  scripts.entries.forEach((entry, entryIndex) => {
    const typeName = MAP_SCRIPT_TYPE_NAMES[entry.type]
    if (typeName === undefined) return
    if (isConditionalScriptType(entry.type)) {
      const cases = tableRoots
        .filter((row) => row.entry === entryIndex)
        .map((row) => {
          const condition = entry.conditions[row.caseIndex]
          const label = labelFor(row.root)
          return label === null
            ? null
            : {
                variable: namer.variable(condition.variable),
                value: String(condition.value),
                script: label
              }
        })
        .filter((row): row is NonNullable<typeof row> => row !== null)
      mapScriptEntries.push({ type: typeName, cases })
    } else {
      const root = roots.find(
        (candidate) => candidate.kind === 'map-script' && candidate.index === typeName
      )
      const label = root === undefined ? null : labelFor(root)
      if (label !== null) mapScriptEntries.push({ type: typeName, script: label })
    }
  })

  // Emit in name order of first reach: entry blocks in root order, each
  // followed by the helpers named after it.
  const statements: PoryTopLevel[] = [
    { kind: 'mapscripts', name: `${mapName}_MapScripts`, entries: mapScriptEntries }
  ]
  const emittedBlocks: { block: ScriptBlockRecord; label: string }[] = []
  const emit = (id: ScriptBlockId): void => {
    const block = graph.blocks.get(id) as ScriptBlockRecord
    const label = context.labels.get(id) as string
    emittedBlocks.push({ block, label })
    statements.push({ kind: 'script', name: label, body: emitBlock(context, block) })
  }
  // Candidates for inlining are skipped here and written inside their
  // referrer; one referenced another way is demoted while that referrer is
  // being written and picked up below, until nothing new is demoted.
  for (const [id] of context.labels) {
    if (context.linked.has(id) || context.inlineable.has(id) || context.inlined.has(id)) continue
    emit(id)
  }
  while (context.demoted.length > 0) {
    const id = context.demoted.shift() as ScriptBlockId
    if (!context.inlined.has(id)) emit(id)
  }
  for (const id of [...context.inlineable]) {
    // Nothing reached it after all — an unreachable block the walker kept.
    if (!context.inlined.has(id)) emit(id)
  }
  const commandsEmitted = [...context.labels.keys()]
    .filter((id) => !context.linked.has(id))
    .reduce((sum, id) => sum + (graph.blocks.get(id)?.commands.length ?? 0), 0)
  statements.push(...context.extras)

  const source = renderProgram({ statements })
  const compile = compilePory(session.rootPath, source)
  if (!compile.ok) {
    context.problems.add(
      `poryscript refused the output at line ${compile.line ?? '?'}: ${compile.message}`
    )
  }

  const pory = planPoryFileWrite(
    session.rootPath,
    mapName,
    source,
    `Import ${mapName}'s scripts from the ROM`
  )
  const mapJson = planMapWrite(map, {
    reason: `Point ${mapName}'s events at their imported scripts`,
    apply: (document) => {
      for (const edit of edits) edit.apply(document)
    }
  })

  return {
    key,
    mapName,
    status: compile.ok ? 'ready' : 'refused',
    reason: compile.ok
      ? ''
      : `The emitted poryscript does not compile: line ${compile.line ?? '?'}: ${compile.message}`,
    pory,
    mapJson,
    source,
    compile,
    links,
    emitted: emittedBlocks.map((entry) => entry.label),
    blocksLinked: context.linked.size,
    blocksEmitted: emittedBlocks.length,
    commandsEmitted,
    problems: [...context.problems],
    notes: [...context.notes]
  }
}

function resolvedProfile(rom: RomImage, profile: TableProfileDefinition): TableProfileDefinition {
  const anchored = profile.anchors
    ? resolveAnchoredOffsets(rom, profile, profile.anchors).value
    : profile
  return applyConfiguredTableExtents(rom, anchored).value
}

export function planScriptImport(
  rom: RomImage,
  profile: TableProfileDefinition,
  session: ExpansionDocumentSession,
  request: ScriptImportRequest
): ScriptImportPlan {
  const romSha1 = createHash('sha1').update(readFileSync(request.romPath)).digest('hex')
  const ledger = readLegacyMap(request.romPath, romSha1)
  const reference = loadVanillaReference(request.reference)
  const notes: string[] = []
  if (reference === null) {
    notes.push(
      'No vanilla ROM and linker map were supplied, so every script was emitted; with them, scripts the hack reuses from vanilla would be linked to the labels the project already has'
    )
  }

  const resolved = resolvedProfile(rom, profile)
  const identifiers = buildScriptEntityIdentifiers(rom, resolved, SPECIAL_NAME_MAP)
  const namer = new Namer(
    rom,
    resolved,
    identifiers,
    ledger,
    readScriptMacros(session.rootPath),
    readCharmap(session.rootPath),
    session.rootPath
  )
  const projectLabels = readProjectScriptLabels(session.rootPath)

  const maps = request.mapKeys.map((key) =>
    planOneMap(rom, session, namer, reference, projectLabels, key, request.overwrite === true)
  )

  notes.push(
    'Trainers are named by row in opponents.h, which is right once the same rows have been imported with the trainer importer'
  )
  return { maps, alignment: namer.alignment(), notes, vanillaLinking: reference !== null }
}

/** Writes every ready map's two files; a failure after the first leaves earlier maps written. */
export function commitScriptImport(plan: ScriptImportPlan): ScriptImportReport {
  return writeProjectFiles(
    plan.maps.flatMap((map) =>
      [map.pory?.path, map.mapJson?.path].filter((path): path is string => Boolean(path))
    ),
    'commitScriptImport',
    () => {
      const written: string[] = []
      const skipped: string[] = []
      for (const map of plan.maps) {
        if (map.status !== 'ready' || map.pory === null || map.mapJson === null) {
          skipped.push(map.mapName)
          continue
        }
        applyScriptFileWrite(map.pory)
        try {
          applyMapWrite(map.mapJson)
        } catch (cause) {
          applyScriptFileWrite(invertScriptFileWrite(map.pory))
          throw cause
        }
        written.push(map.mapName)
      }
      return { written, skipped }
    }
  )
}

export function invertScriptImport(plan: ScriptImportPlan): void {
  return writeProjectFiles(
    plan.maps.flatMap((map) =>
      [map.pory?.path, map.mapJson?.path].filter((path): path is string => Boolean(path))
    ),
    'invertScriptImport',
    () => {
      for (const map of [...plan.maps].reverse()) {
        if (map.status !== 'ready' || map.pory === null || map.mapJson === null) continue
        applyMapWrite(invertMapWrite(map.mapJson))
        applyScriptFileWrite(invertScriptFileWrite(map.pory))
      }
    }
  )
}
