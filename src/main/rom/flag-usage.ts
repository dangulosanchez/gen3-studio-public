import type { RomImage, RomOffset } from '@gen3/rom-core'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { FLAG_NAMES, VARIABLE_NAMES, type ScriptGraph } from '@gen3/rom-scripts'

/**
 * What every flag and variable in the ROM is doing.
 *
 * The question this answers is the one a hacker asks constantly and no tool
 * here could answer: *which flag can I use for my new event?* Guessing is how
 * two events end up sharing one flag and a door stops opening two hours later.
 *
 * Three sources are counted, because a flag is spent if **any** of them uses
 * it, and only one of the three is a script:
 *
 * 1. **Script operands.** Every `setflag`, `checkflag`, `setvar`, `compare` and
 *    the rest, taken from the decoded operand's semantic domain rather than
 *    from the mnemonic, so a command this table has not seen still counts.
 * 2. **Object visibility flags.** An NPC's `flagId` is stored in map data and
 *    never appears in a script. Miss these and the census says a flag is free
 *    while an NPC is standing on it.
 * 3. **Coord event trigger variables**, for the same reason.
 *
 * ## What "free" can and cannot mean here
 *
 * A flag with no uses is **unreferenced by everything this tool can reach**,
 * which is not the same as unused. Flags are also read from compiled code —
 * `FLAG_SYS_POKEDEX_GET` is tested in C, not in a script — and a script the
 * root set never reaches is a script this census never saw. So the report
 * grades a candidate rather than declaring it safe:
 *
 * - **Declared unused.** The reference build itself names it `FLAG_UNUSED_*`.
 *   That is a statement from the game's own source that nothing uses it, and it
 *   is the strongest evidence available. 391 flags qualify.
 * - **Unnamed and unreferenced.** No name in the reference build and no use
 *   found. Very likely free, but the absence of a name is the absence of
 *   evidence rather than evidence of absence.
 * - **Named but unreferenced.** The build gave it a name, so something meant
 *   something by it — most often compiled code. Treated as spent.
 *
 * The panel shows the grade, never a bare "free" count, because the difference
 * between the first and the third is the difference between a safe edit and a
 * bug that appears in the endgame.
 */

export type UsageKind = 'script' | 'object-visibility' | 'coord-trigger'

export interface SymbolUse {
  readonly kind: UsageKind
  readonly offset: RomOffset
  /** The command, or the field, that names it. */
  readonly detail: string
  /** Where it lives: a map name, or the script's own entry label. */
  readonly source: string
}

export type FreedomGrade =
  /** The reference build names it `FLAG_UNUSED_*`. */
  | 'declared-unused'
  /** No name and no reference found. */
  | 'unnamed-unreferenced'
  /** Named by the build but never referenced by anything reachable here. */
  | 'named-unreferenced'
  /** Something uses it. */
  | 'in-use'

export interface SymbolRecord {
  readonly id: number
  readonly name: string | null
  readonly uses: readonly SymbolUse[]
  readonly grade: FreedomGrade
}

export interface SymbolCensus {
  readonly flags: readonly SymbolRecord[]
  readonly variables: readonly SymbolRecord[]
  /** Entry points walked, so a caller can say how complete the census is. */
  readonly scriptsWalked: number
  readonly blocksWalked: number
  readonly mapsRead: number
}

/** Temporary flags and variables are scratch space, reused everywhere. */
const TEMP_FLAG_LIMIT = 0x20
const TEMP_VARIABLE_START = 0x4000
const TEMP_VARIABLE_END = 0x4010

/** Flag ids the game reserves for its own systems, above the story range. */
const FLAG_ID_LIMIT = 0x900
/** `VAR_*` ids start here; a `var-or-literal` operand below this is a literal. */
const VARIABLE_ID_START = 0x4000
const VARIABLE_ID_LIMIT = 0x40ff

/**
 * Only a name that is *entirely* a spare-slot marker counts as declared unused.
 *
 * `FLAG_UNUSED_0x020` is the build saying this id has no purpose.
 * `FLAG_WONDER_CARD_UNUSED_3` and `VAR_GIFT_UNUSED_1` are saying something
 * weaker and easy to misread — that a *system block* which owns a range does
 * not currently spend one of its slots. Taking those would put a hack's story
 * flag inside the Wonder Card block, so they fall through to
 * `named-unreferenced` and are treated as spent.
 */
const DECLARED_UNUSED = /^(FLAG|VAR)_UNUSED/

function gradeOf(name: string | null, used: boolean): FreedomGrade {
  if (used) return 'in-use'
  if (name === null) return 'unnamed-unreferenced'
  if (DECLARED_UNUSED.test(name)) return 'declared-unused'
  return 'named-unreferenced'
}

/**
 * Counts every flag and variable the ROM's own data spends.
 *
 * Takes the corpus graph rather than building one: walking every script in the
 * game is seconds of work that the text editor and the span claimer already pay
 * for once per image, and doing it again here would triple the cost of opening
 * a panel.
 */
export interface CensusNames {
  /**
   * This project's own names for flags, from its sidecar.
   *
   * Deliberately the **overrides**, not a map already merged with the reference
   * build's. A name is two things here — a label and a claim — and only the
   * override set can tell them apart: the build names nearly every id in range,
   * `FLAG_UNUSED_0x493` included, so "has a name" cannot mean "is spoken for".
   * A name *this project* added does mean that, whether or not any script the
   * walk can reach mentions it yet, and offering it as spare is how two events
   * end up sharing one flag.
   *
   * The script viewer merges the same sidecar maps for display; not reading
   * them here made the two panels disagree about the same flag.
   */
  readonly flagOverrides?: ReadonlyMap<number, string>
  readonly variableOverrides?: ReadonlyMap<number, string>
}

export function censusSymbols(
  rom: RomImage,
  profile: MapProfileDefinition,
  graph: ScriptGraph,
  names: CensusNames = {}
): SymbolCensus {
  const flagUses = new Map<number, SymbolUse[]>()
  const variableUses = new Map<number, SymbolUse[]>()

  const record = (into: Map<number, SymbolUse[]>, id: number, use: SymbolUse): void => {
    const list = into.get(id)
    if (list) list.push(use)
    else into.set(id, [use])
  }

  // 1. Script operands, by semantic domain.
  const blockSource = new Map<string, string>()
  for (const entry of graph.entryPoints) {
    if (entry.blockId === null) continue
    blockSource.set(String(entry.blockId), entry.source.label ?? entry.source.kind)
  }

  for (const block of graph.blocks.values()) {
    const source = blockSource.get(String(block.id)) ?? `script at 0x${block.offset.toString(16)}`
    for (const command of block.commands) {
      for (const operand of command.operands) {
        if (operand.domain === 'flag') {
          record(flagUses, operand.value, {
            kind: 'script',
            offset: command.offset,
            detail: `${command.mnemonic} ${operand.key}`,
            source
          })
        } else if (
          operand.domain === 'variable' ||
          (operand.domain === 'var-or-literal' &&
            operand.value >= VARIABLE_ID_START &&
            operand.value <= VARIABLE_ID_LIMIT)
        ) {
          record(variableUses, operand.value, {
            kind: 'script',
            offset: command.offset,
            detail: `${command.mnemonic} ${operand.key}`,
            source
          })
        }
      }
    }
  }

  // 2 and 3. Map data, which no script walk can see.
  const index = readMapIndex(rom, profile)
  for (const map of index.maps) {
    const name = mapKeyToString(map.key)
    const events = readMapEvents(rom, map.header)

    for (const object of events.objects) {
      // Zero is "always visible", not flag zero.
      if (object.flagId === 0) continue
      record(flagUses, object.flagId, {
        kind: 'object-visibility',
        offset: object.recordOffset,
        detail: `object ${object.localId} is hidden until this is set`,
        source: name
      })
    }

    for (const coord of events.coordEvents) {
      if (coord.triggerVariable === 0) continue
      record(variableUses, coord.triggerVariable, {
        kind: 'coord-trigger',
        offset: coord.recordOffset,
        detail: `coord event fires when this equals ${coord.comparisonValue}`,
        source: name
      })
    }
  }

  const flagOverrides = names.flagOverrides ?? new Map<number, string>()
  const variableOverrides = names.variableOverrides ?? new Map<number, string>()

  const flags: SymbolRecord[] = []
  for (let id = 1; id < FLAG_ID_LIMIT; id += 1) {
    const uses = flagUses.get(id) ?? []
    // The project's own name wins for display, and counts as a claim.
    const claimed = flagOverrides.has(id)
    const name = flagOverrides.get(id) ?? FLAG_NAMES.get(id) ?? null
    flags.push({ id, name, uses, grade: gradeOf(name, uses.length > 0 || claimed) })
  }

  const variables: SymbolRecord[] = []
  for (let id = VARIABLE_ID_START; id <= VARIABLE_ID_LIMIT; id += 1) {
    const uses = variableUses.get(id) ?? []
    const claimed = variableOverrides.has(id)
    const name = variableOverrides.get(id) ?? VARIABLE_NAMES.get(id) ?? null
    variables.push({ id, name, uses, grade: gradeOf(name, uses.length > 0 || claimed) })
  }

  return {
    flags,
    variables,
    scriptsWalked: graph.entryPoints.length,
    blocksWalked: graph.blocks.size,
    mapsRead: index.maps.length
  }
}

export interface FreeRun {
  readonly start: number
  readonly end: number
  readonly length: number
  readonly grade: Exclude<FreedomGrade, 'in-use'>
}

/**
 * The contiguous runs a hack can take, best evidence first.
 *
 * A run rather than a list because that is how flags get spent: a new town
 * wants eight in a row so its scripts read as a block, not eight scattered ids
 * that nobody can keep track of. Temporary flags and variables are excluded —
 * they are scratch that every script reuses, so "unreferenced" says nothing
 * about them.
 */
export function freeRuns(
  records: readonly SymbolRecord[],
  kind: 'flag' | 'variable',
  minimumLength = 1
): readonly FreeRun[] {
  const isTemp = (id: number): boolean =>
    kind === 'flag' ? id < TEMP_FLAG_LIMIT : id >= TEMP_VARIABLE_START && id < TEMP_VARIABLE_END

  interface OpenRun {
    start: number
    end: number
    grade: Exclude<FreedomGrade, 'in-use'>
  }

  const runs: FreeRun[] = []
  let open: OpenRun | null = null

  for (const entry of records) {
    const free = entry.grade !== 'in-use' && !isTemp(entry.id)

    if (open !== null && (!free || entry.grade !== open.grade || entry.id !== open.end + 1)) {
      if (open.end - open.start + 1 >= minimumLength) {
        runs.push({
          start: open.start,
          end: open.end,
          length: open.end - open.start + 1,
          grade: open.grade
        })
      }
      open = null
    }

    if (!free) continue
    if (open === null) open = { start: entry.id, end: entry.id, grade: entry.grade }
    else open.end = entry.id
  }

  if (open !== null && open.end - open.start + 1 >= minimumLength) {
    runs.push({
      start: open.start,
      end: open.end,
      length: open.end - open.start + 1,
      grade: open.grade
    })
  }

  // Strongest evidence first, then longest: a hacker wants the run the game's
  // own source says is spare before one that merely has no name.
  const rank: Record<Exclude<FreedomGrade, 'in-use'>, number> = {
    'declared-unused': 0,
    'unnamed-unreferenced': 1,
    'named-unreferenced': 2
  }
  return [...runs].sort(
    (left, right) => rank[left.grade] - rank[right.grade] || right.length - left.length
  )
}
