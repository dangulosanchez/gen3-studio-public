import { realpathSync } from 'node:fs'
import { projectWrites } from '../project-build/coordination'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyBattleBackgroundGraphicsWrite,
  applyEmitPlan,
  applyEncounterWrite,
  applyLayoutWrite,
  applyMapWrite,
  applyOverworldWrite,
  applyRegionMapGraphicsWrite,
  applyScriptFileWrite,
  applySpeciesGraphicWrite,
  applyTitleScreenWrite,
  applyTextWrite,
  applyTilesetWrite,
  buildMapIdIndex,
  applyTrainerPortraitWrite,
  invertBattleBackgroundGraphicsWrite,
  invertEmitPlan,
  invertEncounterWrite,
  invertLayoutWrite,
  invertMapWrite,
  invertOverworldWrite,
  invertRegionMapGraphicsWrite,
  invertScriptFileWrite,
  invertSpeciesGraphicWrite,
  invertTitleScreenWrite,
  invertTextWrite,
  invertTilesetWrite,
  invertTrainerPortraitWrite,
  listMapNames,
  loadSymbolRegistry,
  openExpansionProject,
  readLayoutIndex,
  readMap,
  readLayoutBorder,
  readLayoutGrid,
  readMapGroupIndex,
  readTileset,
  ObjectGraphicsReader,
  listTilesets,
  readRegionMapSectionIndex,
  loadEncounterSymbols,
  readProjectText,
  readWildEncounterJson,
  PATHS,
  type ExpansionMap,
  type ExpansionVersion,
  type LayoutIndex,
  type MapGroupIndex,
  type MapIdIndex,
  type Facing,
  type LayoutGrid,
  type LayoutRecord,
  type EncounterWritePlan,
  type EmitPlan,
  type LayoutWritePlan,
  type BattleBackgroundGraphicsPlan,
  type OverworldWritePlan,
  type ProjectTextIndex,
  type RegionMapGraphicsPlan,
  type ScriptFilePlan,
  type SpeciesGraphicWritePlan,
  type TextWritePlan,
  type TitleScreenPlan,
  type TrainerPortraitWritePlan,
  type RegionMapSectionIndex,
  type MapWritePlan,
  type SymbolRegistry,
  type TilesetData,
  type TilesetSource,
  type TilesetWritePlan,
  type WildEncounterFile,
  readDesignatedArray
} from '@gen3/expansion'

/**
 * A session over a pokeemerald-expansion project.
 *
 * Deliberately *not* a subclass of `RomDocumentSession`, and deliberately not
 * hiding behind a shared abstract base. That class is five hundred lines of
 * things a project does not have — an allocation floor, claimed spans, free
 * space, song base images, a mutable `RomImage`. Inheriting it would mean
 * implementing a dozen methods that can only throw, and every handler would
 * still have to know which kind it was holding.
 *
 * What the two genuinely share is small and lives in `DocumentSessionCommon`
 * below: an id, a display name, dirty state, and undo. Handlers that only need
 * that can take the union; handlers that read a domain branch on `kind`, which
 * the compiler then checks.
 *
 * **Caching is the other half of this class's job.** Reading a project means
 * hundreds of small files — 939 map documents, 785 layout entries, 137
 * tilesets. Re-reading them per IPC call would make the map list take seconds.
 * So the indexes are read once and held, and `invalidate` is the single place
 * that drops them when the tool itself writes.
 */

/** What a handler can rely on without knowing which backend it has. */
export interface DocumentSessionCommon {
  readonly id: string
  /** Shown in the window title and the recent list. */
  readonly displayName: string
  readonly isDirty: boolean
}

export class ExpansionDocumentSession implements DocumentSessionCommon {
  readonly kind = 'expansion' as const
  readonly id = randomUUID()
  readonly rootPath: string
  readonly version: ExpansionVersion

  #groups: MapGroupIndex | null = null
  #layouts: LayoutIndex | null = null
  #mapsPerTileset: ReadonlyMap<string, number> | null = null
  #mapIds: MapIdIndex | null = null
  #symbols: SymbolRegistry | null = null
  #tilesetSources: Map<string, TilesetSource> | null = null
  #regionMapSections: RegionMapSectionIndex | null = null
  #sprites: ObjectGraphicsReader | null = null
  #encounters: WildEncounterFile | null = null
  #encounterSymbols: SymbolRegistry | null = null
  #facings: Facing[] | null = null
  readonly #grids = new Map<string, LayoutGrid>()
  readonly #borders = new Map<string, LayoutGrid>()
  readonly #maps = new Map<string, ExpansionMap>()
  readonly #tilesets = new Map<string, TilesetData>()
  #text: ProjectTextIndex | null = null

  /**
   * Applied writes, newest last, each holding the bytes it replaced.
   *
   * The same trick the binary side uses: a plan carries `before`, so undo is
   * exact without depending on git. Git is the wider safety net, not the
   * mechanism for a single Cmd-Z.
   */
  readonly #undo: ProjectWritePlan[] = []
  readonly #redo: ProjectWritePlan[] = []

  /**
   * Planned edits the renderer has been shown but not yet applied.
   *
   * The ROM session stages change sets the same way and for the same reason:
   * the preview a person approves has to be the thing that gets written, not a
   * fresh plan computed from a file that may have moved in between.
   */
  readonly #staged = new Map<string, ProjectWritePlan>()

  private constructor(rootPath: string, version: ExpansionVersion) {
    this.rootPath = rootPath
    this.version = version
  }

  static open(rootPath: string): ExpansionDocumentSession {
    const project = openExpansionProject(realpathSync(rootPath))
    if (project.kind !== 'expansion') {
      throw new Error(`${rootPath} is not a pokeemerald-expansion project`)
    }
    projectWrites.registerRoot(project.rootPath)
    return new ExpansionDocumentSession(project.rootPath, project.version)
  }

  get displayName(): string {
    return this.rootPath.split('/').filter(Boolean).pop() ?? this.rootPath
  }

  /**
   * Always false, for now, and that is honest rather than lazy.
   *
   * A project's edits land in files the moment they are applied — there is no
   * in-memory image waiting to be saved, so there is nothing to be dirty about.
   * The unsaved-work question a ROM session answers with `isDirty` is answered
   * here by `git status`, which is a better answer and not this class's job.
   */
  get isDirty(): boolean {
    return false
  }

  get groups(): MapGroupIndex {
    this.#groups ??= readMapGroupIndex(this.rootPath)
    return this.#groups
  }

  get layouts(): LayoutIndex {
    this.#layouts ??= readLayoutIndex(this.rootPath)
    return this.#layouts
  }

  /**
   * How many maps load each tileset, by symbol.
   *
   * Counted in maps rather than layouts because that is the question the
   * warning answers — "changing this metatile changes it in N maps" — and the
   * two numbers genuinely differ: on this hack `gTileset_Building` is reached
   * by 271 maps through 183 layouts, while `gTileset_General` has 230 layouts
   * of which only 219 are on a map. Neither direction is a safe stand-in.
   *
   * Walks every map once, which reads about a thousand small JSON documents in
   * a quarter of a second, and is then held until something under data/maps
   * changes. Counting lazily on the first tileset a person opens keeps that off
   * the path of merely opening a project.
   */
  get mapsPerTileset(): ReadonlyMap<string, number> {
    if (this.#mapsPerTileset) return this.#mapsPerTileset

    // Grouped maps only. A `map.json` with no entry in `map_groups.json` is not
    // in the build, so it is not a map this edit can reach — and asking for one
    // by name throws rather than returning a record.
    const mapsPerLayout = new Map<string, number>()
    for (const name of this.groups.groups.flat()) {
      const id = this.map(name).layout
      mapsPerLayout.set(id, (mapsPerLayout.get(id) ?? 0) + 1)
    }

    const counts = new Map<string, number>()
    for (const layout of this.layouts.layouts) {
      const maps = mapsPerLayout.get(layout.id) ?? 0
      for (const symbol of [layout.primaryTileset, layout.secondaryTileset]) {
        if (symbol) counts.set(symbol, (counts.get(symbol) ?? 0) + maps)
      }
    }

    this.#mapsPerTileset = counts
    return counts
  }

  get symbols(): SymbolRegistry {
    this.#symbols ??= loadSymbolRegistry(this.rootPath)
    return this.#symbols
  }

  /** Built lazily: it reads every map, so nothing should trigger it casually. */
  get mapIds(): MapIdIndex {
    this.#mapIds ??= buildMapIdIndex(this.rootPath, this.groups)
    return this.#mapIds
  }

  /** The region map's sections, cached like every other index this session holds. */
  get regionMapSections(): RegionMapSectionIndex {
    this.#regionMapSections ??= readRegionMapSectionIndex(this.rootPath)
    return this.#regionMapSections
  }

  get tilesetSources(): Map<string, TilesetSource> {
    this.#tilesetSources ??= listTilesets(this.rootPath)
    return this.#tilesetSources
  }

  get sprites(): ObjectGraphicsReader {
    this.#sprites ??= new ObjectGraphicsReader(this.rootPath, this.symbols)
    return this.#sprites
  }

  /**
   * Every string the project declares, built once and held.
   *
   * The one index here expensive enough that the laziness matters: 5,018 files
   * opened for 29,501 strings, a couple of seconds. A search panel that rebuilt
   * it per keystroke would be unusable, so it is cached like the rest and
   * dropped by `invalidate` — which any write reaches, because a text edit
   * lands in an ordinary source file and there is no path prefix that rules
   * one out.
   */
  get text(): ProjectTextIndex {
    this.#text ??= readProjectText(this.rootPath)
    return this.#text
  }

  get encounters(): WildEncounterFile {
    this.#encounters ??= readWildEncounterJson(this.rootPath)
    return this.#encounters
  }

  /**
   * A registry that knows species, kept apart from `symbols`.
   *
   * Map headers resolve against a small set of constants; folding 1,674 species
   * names into that namespace invites a collision to shadow something silently.
   * Two registries cost one extra file read and remove the question.
   */
  get encounterSymbols(): SymbolRegistry {
    this.#encounterSymbols ??= loadEncounterSymbols(this.rootPath)
    return this.#encounterSymbols
  }

  layoutGrid(layout: LayoutRecord): LayoutGrid {
    const cached = this.#grids.get(layout.id)
    if (cached) return cached
    const grid = readLayoutGrid(this.rootPath, layout)
    this.#grids.set(layout.id, grid)
    return grid
  }

  layoutBorder(layout: LayoutRecord): LayoutGrid {
    const cached = this.#borders.get(layout.id)
    if (cached) return cached
    const border = readLayoutBorder(this.rootPath, layout)
    this.#borders.set(layout.id, border)
    return border
  }

  /**
   * Which way a movement type looks when the map loads.
   *
   * Read from `gInitialMovementTypeFacingDirections`, the same table the ROM
   * holds — so a person's resting direction comes from the project rather than
   * from an assumption about how movement types are numbered. Types past the
   * table's end face south, which is the game's own fallback.
   */
  facingFor(movementType: number): Facing {
    this.#facings ??= readInitialFacings(this.rootPath)
    return this.#facings[movementType] ?? 'south'
  }

  /** Directory names, including any absent from `map_groups.json`. */
  mapNames(): string[] {
    return listMapNames(this.rootPath)
  }

  map(name: string): ExpansionMap {
    const cached = this.#maps.get(name)
    if (cached) return cached
    const map = readMap(this.rootPath, name, this.groups)
    this.#maps.set(name, map)
    return map
  }

  tileset(symbol: string): TilesetData | null {
    if (symbol === '') return null
    const cached = this.#tilesets.get(symbol)
    if (cached) return cached

    const source = this.tilesetSources.get(symbol)
    if (!source) return null

    const data = readTileset(this.rootPath, source)
    this.#tilesets.set(symbol, data)
    return data
  }

  /**
   * Writes a planned edit and records it for undo.
   *
   * The plan's precondition check happens inside `applyMapWrite`: if the file
   * moved since planning, this throws rather than clobbering whatever changed
   * it. That matters more here than on a ROM, because Porymap, an agent or an
   * editor could all be holding the same file.
   */
  stage(id: string, plan: ProjectWritePlan): void {
    this.#staged.set(id, plan)
  }

  apply(plan: ProjectWritePlan): void {
    return projectWrites.writeSync(this.rootPath, 'Apply project edit', () => this.applyOwned(plan))
  }

  private applyOwned(plan: ProjectWritePlan): void {
    writePlan(plan, this.rootPath)
    this.#undo.push(plan)
    this.#redo.length = 0
    for (const path of pathsOf(plan)) this.invalidate(path)
  }

  /**
   * Puts an already-performed change on the undo stack.
   *
   * For work that writes through its own path and still wants to be undoable —
   * an import, which has to save a ledger and roll back on failure and so
   * cannot go through `apply`. The plan is recorded, not replayed.
   */
  record(plan: ProjectWritePlan): void {
    this.#undo.push(plan)
    this.#redo.length = 0
    for (const path of pathsOf(plan)) this.invalidate(path)
  }

  /**
   * What this session has written, oldest first, with the reason for each.
   *
   * Derived from the undo stack rather than recorded beside it, for the same
   * reason the ROM's change list is: it cannot then disagree with what an undo
   * would actually take back. A batch reports the files its parts touched,
   * under the one reason the batch was given, because that is the change
   * somebody made — "make this person a trainer" is one act even though it
   * writes a script and a map.
   */
  appliedChanges(): { title: string; files: { path: string; summary: string; bytes: number }[] }[] {
    return this.#undo.map((plan) => ({
      title: plan.reason,
      files: pathsOf(plan).map((path) => ({
        path: path.startsWith(`${this.rootPath}/`) ? path.slice(this.rootPath.length + 1) : path,
        summary: plan.reason,
        bytes: sizeOf(plan, path)
      }))
    }))
  }

  /** Applies a plan the renderer previewed, by the id it was shown under. */
  stagedPaths(id: string): string[] {
    const plan = this.#staged.get(id)
    return plan ? pathsOf(plan) : []
  }

  hasStaged(id: string): boolean {
    return this.#staged.has(id)
  }

  applyStaged(id: string): boolean {
    const plan = this.#staged.get(id)
    if (!plan) return false
    this.apply(plan)
    this.#staged.delete(id)
    return true
  }

  undo(): ProjectWritePlan | null {
    return projectWrites.writeSync(this.rootPath, 'Undo project edit', () => this.undoOwned())
  }

  private undoOwned(): ProjectWritePlan | null {
    const plan = this.#undo.at(-1)
    if (!plan) return null

    // An emit is undone by restoring and deleting rather than by writing an
    // inverse plan, because "this file did not exist" has no representation as
    // a write. Everything else inverts to a plan and goes the ordinary way.
    if (isEmitPlan(plan)) {
      invertEmitPlan(this.rootPath, plan)
      this.#undo.pop()
      this.#redo.push(plan)
      for (const path of pathsOf(plan)) this.invalidate(path)
      return plan
    }

    const inverse = invertPlan(plan)
    writePlan(inverse, this.rootPath)
    this.#undo.pop()
    this.#redo.push(plan)
    for (const path of pathsOf(plan)) this.invalidate(path)
    return inverse
  }

  redo(): ProjectWritePlan | null {
    return projectWrites.writeSync(this.rootPath, 'Redo project edit', () => this.redoOwned())
  }

  private redoOwned(): ProjectWritePlan | null {
    const plan = this.#redo.at(-1)
    if (!plan) return null

    writePlan(plan, this.rootPath)
    this.#redo.pop()
    this.#undo.push(plan)
    for (const path of pathsOf(plan)) this.invalidate(path)
    return plan
  }

  get undoDepth(): number {
    return this.#undo.length
  }

  get redoDepth(): number {
    return this.#redo.length
  }

  /** What the next undo takes back, as the plan was named. */
  get undoTitle(): string | null {
    return this.#undo.at(-1)?.reason ?? null
  }

  get redoTitle(): string | null {
    return this.#redo.at(-1)?.reason ?? null
  }

  /**
   * Drops cached reads touched by a path.
   *
   * Coarse on purpose. Working out precisely which index a file feeds is the
   * kind of cleverness that eventually serves a stale map, and re-reading a
   * few JSON documents costs milliseconds. Called with no argument it drops
   * everything, which is what an external change to the checkout warrants.
   */
  invalidate(path?: string): void {
    if (path === undefined) {
      this.#groups = null
      this.#layouts = null
      this.#mapsPerTileset = null
      this.#mapIds = null
      this.#symbols = null
      this.#tilesetSources = null
      this.#sprites = null
      this.#facings = null
      this.#encounters = null
      this.#encounterSymbols = null
      this.#text = null
      this.#maps.clear()
      this.#tilesets.clear()
      this.#regionMapSections = null
      this.#grids.clear()
      this.#borders.clear()
      return
    }

    const mapPrefix = join(this.rootPath, PATHS.mapDirectory)
    if (path.startsWith(mapPrefix)) {
      // The map's own record, plus the id index that was built from every map,
      // plus the strings — `data/maps/**/scripts.inc` is under this prefix and
      // holds game text like any other assembly file.
      this.#maps.clear()
      this.#mapIds = null
      // Built by reading every map, so a map that now points at another layout
      // moves a count. Dropped here rather than only on a full invalidate.
      this.#mapsPerTileset = null
      this.#text = null
      return
    }

    this.invalidate()
  }
}

/**
 * An edit to one file, either kind.
 *
 * Text and binary need different writers but the same lifecycle — plan, stage,
 * apply, invert — so the session holds the union and dispatches once, rather
 * than keeping two stacks that could get out of order with each other.
 */
/**
 * Several file writes that are one change.
 *
 * A connection is the case that forced this: joining two maps writes both their
 * files, and a person who undoes it means both. Staging them separately would
 * make the second half a change nobody asked for and the undo stack two deep
 * for one action — and a failure between them would leave one map joined to a
 * neighbour that does not join back, which reads as an engine bug.
 *
 * `path` is the first plan's, because the type needs one and the batch is
 * invalidated as a whole anyway.
 */
export interface BatchWritePlan {
  readonly kind: 'batch'
  readonly path: string
  readonly reason: string
  readonly plans: readonly ProjectWritePlan[]
}

/**
 * A history entry that writes no project file: its work is `redo` and `undo`
 * (a Heights answer in the per-machine store). It sits in the undo stack so
 * ⌘Z takes it back like everything else.
 */
export interface EffectPlan {
  readonly kind: 'effect'
  readonly path: string
  readonly reason: string
  readonly redo: () => void
  readonly undo: () => void
}

export function isEffectPlan(plan: ProjectWritePlan): plan is EffectPlan {
  return (plan as EffectPlan).kind === 'effect'
}

export type ProjectWritePlan =
  | EffectPlan
  | MapWritePlan
  | LayoutWritePlan
  | EncounterWritePlan
  | BatchWritePlan
  | EmitPlan
  | OverworldWritePlan
  | RegionMapGraphicsPlan
  | SpeciesGraphicWritePlan
  | TitleScreenPlan
  | TrainerPortraitWritePlan
  | BattleBackgroundGraphicsPlan
  | TextWritePlan
  | ScriptFilePlan
  | TilesetWritePlan

export function isBatchPlan(plan: ProjectWritePlan): plan is BatchWritePlan {
  return (plan as BatchWritePlan).kind === 'batch'
}

/** One change out of several, so a caller cannot forget half of it. */
export function batchPlan(reason: string, plans: readonly ProjectWritePlan[]): BatchWritePlan {
  if (plans.length === 0) throw new Error('A batch needs at least one plan')
  return { kind: 'batch', path: plans[0].path, reason, plans }
}

function isLayoutPlan(plan: ProjectWritePlan): plan is LayoutWritePlan {
  return 'changedCells' in plan
}

// Anything text-shaped that is not an encounter plan goes through the map
// writer, including `layouts.json` rewritten by a resize. That is not a
// coincidence to be tidied away: the operation is identical — compare the file
// to the bytes the plan was made against, refuse if it moved, write the rest —
// and giving it a second implementation would give it a second place to drift.

/**
 * Encounter plans are text like map plans, but land in a different file and
 * carry their own precondition check, so they dispatch separately rather than
 * being told apart by their path.
 */
function isEncounterPlan(plan: ProjectWritePlan): plan is EncounterWritePlan {
  return !isLayoutPlan(plan) && plan.path.endsWith('wild_encounters.json')
}

/**
 * A sprite sheet, which is the second plan shape whose bytes are not text.
 *
 * Told apart by `changedPixels` rather than by its path, for the same reason
 * the layout plan is told apart by `changedCells`: `.png` is not a promise
 * about which writer made the plan, and the cost of guessing wrong here is
 * `applyMapWrite` reading a PNG as UTF-8 and writing back mojibake.
 */
function isOverworldPlan(plan: ProjectWritePlan): plan is OverworldWritePlan {
  return 'changedPixels' in plan
}

/**
 * A game-text edit, which is text like a map plan but not shaped like one.
 *
 * It carries the line operations it compiled to and no `wasCanonical`, and its
 * own writer preserves those on the inverse — so unlike `layouts.json`, this
 * one does not go through `applyMapWrite`. The three lines that check the
 * precondition are the same; the plan either side of them is not.
 */
function isTextPlan(plan: ProjectWritePlan): plan is TextWritePlan {
  return 'ops' in plan
}

/**
 * A map's `scripts.pory`, whole-file, where `before` or `after` may be null
 * because the file may not exist yet or may be being removed. Told apart by
 * that nullability, which no other text plan has: the others edit a file
 * that is there and stays there.
 */
function isScriptFilePlan(plan: ProjectWritePlan): plan is ScriptFilePlan {
  return 'file' in plan && !('ops' in plan) && 'before' in plan && 'after' in plan
}

/**
 * A region map artwork write, told apart by its own discriminant.
 *
 * **Checked before every overlapping shape predicate**, and that ordering is load-bearing:
 * its tilemap variant carries `changedCells`, which is exactly what
 * `isLayoutPlan` looks for. Testing shape first would send a region map's
 * tilemap through the writer for a *map's* metatile grid — a different file, a
 * different unit, and a silent one. Title-screen plans are checked immediately
 * before this because they deliberately share the `asset` field.
 */
function isRegionArtPlan(plan: ProjectWritePlan): plan is RegionMapGraphicsPlan {
  return 'asset' in plan
}

/**
 * A species sprite or palette write.
 *
 * Like the region map's, this is checked before the shape-based predicates:
 * its sheet variant carries `changedPixels`, which is what `isOverworldPlan`
 * looks for, and an overworld writer handed a species front pic would refuse
 * on a precondition that names the wrong file.
 */
function isSpeciesGraphicPlan(plan: ProjectWritePlan): plan is SpeciesGraphicWritePlan {
  const kind = (plan as SpeciesGraphicWritePlan).kind
  return kind === 'sheet' || kind === 'palette'
}

function isTitleScreenPlan(plan: ProjectWritePlan): plan is TitleScreenPlan {
  return 'layerId' in plan && 'target' in plan && 'asset' in plan
}

function isTrainerPortraitPlan(plan: ProjectWritePlan): plan is TrainerPortraitWritePlan {
  return (plan as { readonly kind?: string }).kind === 'trainer-portrait'
}

function isBattleBackgroundPlan(plan: ProjectWritePlan): plan is BattleBackgroundGraphicsPlan {
  return (plan as { readonly kind?: string }).kind === 'battle-background'
}

/**
 * A tileset file write — `metatiles.bin`, `metatile_attributes.bin`, or one
 * `palettes/NN.pal`.
 *
 * Checked before `isSpeciesGraphicPlan`, and that ordering is load-bearing:
 * this plan's `kind` can also be `'palette'`, the exact value
 * `isSpeciesGraphicPlan` looks for. `tilesetWrite` is a field nothing else in
 * this union sets, so testing it first is unambiguous regardless of what
 * either plan's `kind` says.
 */
function isTilesetWritePlan(plan: ProjectWritePlan): plan is TilesetWritePlan {
  return (plan as TilesetWritePlan).tilesetWrite === true
}

function writePlan(plan: ProjectWritePlan, rootPath: string): void {
  if (isEffectPlan(plan)) {
    plan.redo()
    return
  }
  if (isEmitPlan(plan)) {
    applyEmitPlan(rootPath, plan)
    return
  }
  if (isBatchPlan(plan)) {
    const applied: ProjectWritePlan[] = []
    try {
      for (const inner of plan.plans) {
        writePlan(inner, rootPath)
        applied.push(inner)
      }
    } catch (cause) {
      // A source change can span several authoritative files. Restore every
      // file already written before exposing the failure; half a title screen
      // or one side of a connection is not a valid project state.
      try {
        for (const inner of applied.reverse()) writePlan(invertPlan(inner), rootPath)
      } catch (rollbackCause) {
        throw new AggregateError(
          [cause, rollbackCause],
          `Applying ${plan.reason} failed and its automatic rollback also failed`
        )
      }
      throw cause
    }
    return
  }
  if (isTilesetWritePlan(plan)) applyTilesetWrite(plan)
  else if (isTitleScreenPlan(plan)) applyTitleScreenWrite(plan)
  else if (isTrainerPortraitPlan(plan)) applyTrainerPortraitWrite(plan)
  else if (isBattleBackgroundPlan(plan)) applyBattleBackgroundGraphicsWrite(plan)
  else if (isRegionArtPlan(plan)) applyRegionMapGraphicsWrite(plan)
  else if (isSpeciesGraphicPlan(plan)) applySpeciesGraphicWrite(plan)
  else if (isLayoutPlan(plan)) applyLayoutWrite(plan)
  else if (isOverworldPlan(plan)) applyOverworldWrite(plan)
  else if (isTextPlan(plan)) applyTextWrite(plan)
  else if (isScriptFilePlan(plan)) applyScriptFileWrite(plan)
  else if (isEncounterPlan(plan)) applyEncounterWrite(plan)
  else applyMapWrite(plan)
}

function isEmitPlan(plan: ProjectWritePlan): plan is EmitPlan {
  return (plan as EmitPlan).kind === 'emit'
}

function invertPlan(plan: ProjectWritePlan): ProjectWritePlan {
  if (isEffectPlan(plan))
    return { ...plan, reason: `Undo ${plan.reason}`, redo: plan.undo, undo: plan.redo }
  if (isBatchPlan(plan)) {
    // Reversed, so undoing a batch unwinds it in the order it was laid down.
    // It does not matter for two independent map files and would for anything
    // where a later plan's `before` was written by an earlier one.
    return batchPlan(
      `Undo ${plan.reason}`,
      [...plan.plans].reverse().map((inner) => invertPlan(inner))
    )
  }
  if (isTilesetWritePlan(plan)) return invertTilesetWrite(plan)
  if (isTitleScreenPlan(plan)) return invertTitleScreenWrite(plan)
  if (isTrainerPortraitPlan(plan)) return invertTrainerPortraitWrite(plan)
  if (isBattleBackgroundPlan(plan)) return invertBattleBackgroundGraphicsWrite(plan)
  if (isRegionArtPlan(plan)) return invertRegionMapGraphicsWrite(plan)
  if (isSpeciesGraphicPlan(plan)) return invertSpeciesGraphicWrite(plan)
  if (isLayoutPlan(plan)) return invertLayoutWrite(plan)
  if (isOverworldPlan(plan)) return invertOverworldWrite(plan)
  if (isTextPlan(plan)) return invertTextWrite(plan)
  if (isScriptFilePlan(plan)) return invertScriptFileWrite(plan)
  if (isEncounterPlan(plan)) return invertEncounterWrite(plan)
  if (isEmitPlan(plan)) {
    // An emit has no inverse *plan* — "this file did not exist" is not a write.
    // `undo` handles it directly and never reaches here; a batch containing one
    // would, so this refuses rather than silently inverting it as a map write.
    throw new Error('An emit is undone by restoring and deleting, not by an inverse plan')
  }
  return invertMapWrite(plan)
}

/** Every file a plan touches, so a batch invalidates all of them. */
/** How many bytes one path in a plan gained or lost, where that is knowable. */
function sizeOf(plan: ProjectWritePlan, path: string): number {
  if (isBatchPlan(plan)) {
    for (const part of plan.plans) {
      if (pathsOf(part).includes(path)) return sizeOf(part, path)
    }
    return 0
  }
  if (isEmitPlan(plan)) {
    const at = plan.files.findIndex((file) => file.path === path)
    if (at === -1) return 0
    const before = plan.before[at]
    const after = plan.files[at].contents
    return lengthOf(after) - lengthOf(before)
  }
  if (isEffectPlan(plan)) return 0
  return lengthOf(plan.after) - lengthOf(plan.before)
}

function lengthOf(value: string | Uint8Array | null | undefined): number {
  if (value === null || value === undefined) return 0
  return typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : value.byteLength
}

function pathsOf(plan: ProjectWritePlan): string[] {
  if (isEffectPlan(plan)) return []
  if (isBatchPlan(plan)) return plan.plans.flatMap(pathsOf)
  if (isEmitPlan(plan)) return plan.files.map((file) => file.path)
  return [plan.path]
}

const sessions = new Map<string, ExpansionDocumentSession>()

export function createExpansionSession(rootPath: string): ExpansionDocumentSession {
  const session = ExpansionDocumentSession.open(rootPath)
  sessions.set(session.id, session)
  return session
}

export function getExpansionSession(id: string): ExpansionDocumentSession | undefined {
  return sessions.get(id)
}

export function releaseExpansionSession(id: string): boolean {
  return sessions.delete(id)
}

/**
 * `gInitialMovementTypeFacingDirections[]`, as facings.
 *
 * A designated array of `DIR_*` constants in `src/event_object_movement.c`.
 * Read rather than assumed: movement types are numerous and their resting
 * directions are not derivable from their names — several "face" types share a
 * direction and several "walk" types do not face the way they walk.
 */
function readInitialFacings(rootPath: string): Facing[] {
  let source = ''
  try {
    source = readFileSync(join(rootPath, 'src/event_object_movement.c'), 'utf8')
  } catch {
    return []
  }

  const entries = readDesignatedArray(source, 'gInitialMovementTypeFacingDirections')
  const facings: Facing[] = []

  for (const [key, span] of entries) {
    const index = Number.parseInt(key.replace(/^MOVEMENT_TYPE_/, ''), 10)
    const at = Number.isInteger(index) ? index : facings.length
    facings[at] = DIRECTION_FACING[span.text.trim()] ?? 'south'
  }

  return facings
}

const DIRECTION_FACING: Readonly<Record<string, Facing>> = {
  DIR_SOUTH: 'south',
  DIR_NORTH: 'north',
  DIR_WEST: 'west',
  DIR_EAST: 'east'
}
