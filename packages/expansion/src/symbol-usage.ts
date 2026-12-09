import { existsSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { loadSymbolRegistry } from './symbols'

/**
 * What every flag and variable a source project declares is doing.
 *
 * The binary census (`src/main/rom/flag-usage.ts`) walks a decoded script
 * graph and two map-data tables, because a ROM has no other place a flag or
 * variable id could appear. A project has neither: what it has is
 * `include/constants/{flags,vars}.h`, which declares the names, and every
 * `.pory`/`.inc` file under `data/maps` and `data/scripts`, which is where a
 * name gets used. This reader walks that source text directly rather than
 * compiling it, the same trade `symbols.ts` already makes for the same
 * reason — a partial, honest answer today beats a correct one that needs a
 * poryscript-and-C front end that does not exist here.
 *
 * **A `.inc` beside a `.pory` is the poryscript compiler's own output, not a
 * second source.** `project-text.ts` discovered this the hard way for the
 * string index; the same fact applies here, and counting both would double
 * every use in a converted map and make its flags look twice as spent as
 * they are. The rule is identical: `data/maps/Foo/scripts.inc` is skipped
 * whenever `data/maps/Foo/scripts.pory` exists beside it. A map that has not
 * been converted yet has only the `.inc`, which is then the real source and
 * is walked.
 *
 * **Declared, not enumerated.** The binary census counts every id from 1 up
 * to a fixed ceiling because a ROM's flag table has a fixed size. A source
 * project does not: this hack's `flags.h` alone has a second range at
 * `0x4000`-`0x407F` for "special flags" stored outside the normal array, and
 * nothing here should assume a hack's numbering matches vanilla's. The
 * universe of ids is instead exactly what `flags.h`/`vars.h` name — which is
 * also what makes `FLAG_UNUSED_*` a meaningful signal here: it is this
 * project's own source saying a slot is spare, not a fact inherited from the
 * reference build.
 */

export type UsageKind = 'script' | 'object-visibility' | 'coord-trigger'

export interface ProjectSymbolUse {
  readonly kind: UsageKind
  /** 1-based, into the file that named it. There is no byte offset to give. */
  readonly line: number
  /** The command, or the field, that names it. */
  readonly detail: string
  /** A map name where one is known, else the nearest script label. */
  readonly source: string
  /** Project-relative path, forward-slashed. */
  readonly file: string
}

export type FreedomGrade =
  /** This project's own header names it `FLAG_UNUSED_*`/`VAR_UNUSED_*`. */
  | 'declared-unused'
  /** No use found, and the name (if any) does not say "unused". */
  | 'unnamed-unreferenced'
  /** A name exists but nothing this walk reached uses it. */
  | 'named-unreferenced'
  /** Something uses it. */
  | 'in-use'

export interface ProjectSymbolRecord {
  readonly id: number
  readonly name: string | null
  readonly uses: readonly ProjectSymbolUse[]
  readonly grade: FreedomGrade
}

export interface ProjectSymbolCensus {
  readonly flags: readonly ProjectSymbolRecord[]
  readonly variables: readonly ProjectSymbolRecord[]
  /** `.pory`/`.inc` files actually read (compiled duplicates excluded). */
  readonly filesWalked: number
  /** Map directories under `data/maps` that contributed at least one file. */
  readonly mapsRead: number
}

/**
 * Only a name that is *entirely* a spare-slot marker counts as declared
 * unused — matches the binary census's own rule (`flag-usage.ts`) so the two
 * panels never disagree about what "declared unused" means. `FLAG_UNUSED_0x8FF`
 * qualifies; `FLAG_SPECIAL_FLAG_UNUSED_0x4003` does too (the marker anchors at
 * the start), but a name like `FLAG_GIFT_UNUSED_1` that merely contains the
 * word inside a longer, purposeful name would not — this project's headers do
 * not currently produce that shape for flags, but the anchored form costs
 * nothing and stays correct if they ever do.
 */
const DECLARED_UNUSED = /^(FLAG|VAR)_UNUSED/

function gradeOf(name: string | null, used: boolean): FreedomGrade {
  if (used) return 'in-use'
  if (name === null) return 'unnamed-unreferenced'
  if (DECLARED_UNUSED.test(name)) return 'declared-unused'
  return 'named-unreferenced'
}

const SKIP_DIRECTORIES = new Set(['.git'])

/** Files under `data/maps` and `data/scripts` this census actually reads. */
function* listWalkableFiles(rootPath: string): Generator<string> {
  for (const base of ['data/maps', 'data/scripts']) {
    yield* walk(join(rootPath, base))
  }
}

function* walk(directory: string): Generator<string> {
  let entries: Dirent[]
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue
      yield* walk(join(directory, entry.name))
    } else if (entry.isFile()) {
      const extension = extname(entry.name)
      if (extension !== '.pory' && extension !== '.inc') continue
      if (extension === '.inc') {
        const pory = join(directory, entry.name.slice(0, -'.inc'.length) + '.pory')
        if (existsSync(pory)) continue
      }
      yield join(directory, entry.name)
    }
  }
}

function toProjectPath(rootPath: string, path: string): string {
  return relative(rootPath, path).split(sep).join('/')
}

/** `data/maps/ExampleTown/scripts.pory` → `ExampleTown`. */
function mapNameOf(projectPath: string): string | null {
  const match = /^data\/maps\/([^/]+)\//.exec(projectPath)
  return match ? match[1] : null
}

/** The file's own name, extension dropped, as a fallback source label. */
function baseLabel(projectPath: string): string {
  const file = projectPath.slice(projectPath.lastIndexOf('/') + 1)
  return file.replace(/\.[^.]+$/, '')
}

/**
 * A block boundary: an asm label (`Foo_Bar::`) or a poryscript block header
 * (`script Foo_Bar {`, `mapscripts Foo {`, `text Foo`). Whichever one names
 * the block a `setflag` line actually lives inside, so a use reads "the
 * Trigger1 script did this" rather than just "ExampleTown did this
 * somewhere."
 */
const LABEL_LINE = /^([A-Za-z_]\w*)::?\s*$/
const BLOCK_HEADER = /^\s*(?:script|mapscripts|text)\s+([A-Za-z_]\w*)/

function matchLabel(line: string): string | null {
  return LABEL_LINE.exec(line)?.[1] ?? BLOCK_HEADER.exec(line)?.[1] ?? null
}

/** Splits `keyword a, b, c` into `['a', 'b', 'c']`, or null if absent. */
function fieldsAfter(line: string, keyword: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith(keyword)) return null
  const boundary = trimmed[keyword.length]
  if (boundary !== undefined && boundary !== ' ' && boundary !== '\t') return null
  return trimmed
    .slice(keyword.length)
    .split(',')
    .map((field) => field.trim())
}

/** Every `FLAG_`/`VAR_`-shaped identifier on a line, in order, deduplicated. */
const SYMBOL_TOKEN = /\b(FLAG_[A-Za-z0-9_]+|VAR_[A-Za-z0-9_]+)\b/g

function symbolTokensOn(line: string): string[] {
  return [...line.matchAll(SYMBOL_TOKEN)].map((match) => match[1])
}

/** The line's leading command word, stopping at `(` — poryscript writes both `setflag FLAG_X` and `setflag(FLAG_X)`. */
function mnemonicOf(line: string): string {
  return /^\s*([A-Za-z_]\w*)/.exec(line)?.[1] ?? line.trim()
}

export function censusProjectSymbols(rootPath: string): ProjectSymbolCensus {
  const flagRegistry = loadSymbolRegistry(rootPath, { headers: ['flags.h'] })
  const varRegistry = loadSymbolRegistry(rootPath, { headers: ['vars.h'] })

  // The registries resolve every #define in the header, including helper
  // bases like `SPECIAL_FLAGS_START` that happen to share a flag's value.
  // Only a `FLAG_`/`VAR_`-named entry is a real symbol; keep the first one
  // seen per id, which is file order — the concrete name before any alias
  // defined later (`FLAG_TEMP_SKIP_GABBY_INTERVIEW` aliases `FLAG_TEMP_1`).
  const declaredFlags = new Map<number, string>()
  for (const [name, id] of flagRegistry.values) {
    if (id > 0 && name.startsWith('FLAG_') && !declaredFlags.has(id)) declaredFlags.set(id, name)
  }
  const declaredVariables = new Map<number, string>()
  for (const [name, id] of varRegistry.values) {
    if (id > 0 && name.startsWith('VAR_') && !declaredVariables.has(id)) {
      declaredVariables.set(id, name)
    }
  }

  const flagUses = new Map<number, ProjectSymbolUse[]>()
  const variableUses = new Map<number, ProjectSymbolUse[]>()
  const addUse = (
    into: Map<number, ProjectSymbolUse[]>,
    id: number,
    use: ProjectSymbolUse
  ): void => {
    const list = into.get(id)
    if (list) list.push(use)
    else into.set(id, [use])
  }

  let filesWalked = 0
  const mapsSeen = new Set<string>()

  for (const file of listWalkableFiles(rootPath)) {
    filesWalked += 1
    const projectPath = toProjectPath(rootPath, file)
    const mapName = mapNameOf(projectPath)
    if (mapName !== null) mapsSeen.add(mapName)

    const lines = readFileSync(file, 'utf8').split('\n')
    let currentLabel = baseLabel(projectPath)

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      const lineNumber = index + 1
      const trimmed = line.trim()
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('@')) continue

      const label = matchLabel(line)
      if (label !== null) {
        currentLabel = label
        continue
      }

      // Object visibility: the flag no script walk can see — it lives in the
      // event's own record, not a command.
      const objectFields = fieldsAfter(line, 'object_event')
      if (objectFields !== null && objectFields.length >= 2) {
        const flagField = objectFields[objectFields.length - 1]
        const id = flagField.startsWith('FLAG_') ? flagRegistry.values.get(flagField) : undefined
        if (id !== undefined && id > 0) {
          addUse(flagUses, id, {
            kind: 'object-visibility',
            line: lineNumber,
            detail: `object ${objectFields[0]} is hidden until this is set`,
            source: mapName ?? currentLabel,
            file: projectPath
          })
        }
        continue
      }

      // Coord-event trigger variables, same reasoning.
      const coordFields = fieldsAfter(line, 'coord_event')
      if (coordFields !== null && coordFields.length >= 5) {
        const varField = coordFields[3]
        const id = varField.startsWith('VAR_') ? varRegistry.values.get(varField) : undefined
        if (id !== undefined && id > 0) {
          addUse(variableUses, id, {
            kind: 'coord-trigger',
            line: lineNumber,
            detail: `coord event fires when this equals ${coordFields[4]}`,
            source: mapName ?? currentLabel,
            file: projectPath
          })
        }
        continue
      }

      const tokens = symbolTokensOn(line)
      if (tokens.length === 0) continue
      const mnemonic = mnemonicOf(line)
      for (const token of tokens) {
        if (token.startsWith('FLAG_')) {
          const id = flagRegistry.values.get(token)
          if (id !== undefined && id > 0) {
            addUse(flagUses, id, {
              kind: 'script',
              line: lineNumber,
              detail: mnemonic,
              source: currentLabel,
              file: projectPath
            })
          }
        } else {
          const id = varRegistry.values.get(token)
          if (id !== undefined && id > 0) {
            addUse(variableUses, id, {
              kind: 'script',
              line: lineNumber,
              detail: mnemonic,
              source: currentLabel,
              file: projectPath
            })
          }
        }
      }
    }
  }

  const flags: ProjectSymbolRecord[] = [...declaredFlags.entries()]
    .sort(([left], [right]) => left - right)
    .map(([id, name]) => {
      const uses = flagUses.get(id) ?? []
      return { id, name, uses, grade: gradeOf(name, uses.length > 0) }
    })

  const variables: ProjectSymbolRecord[] = [...declaredVariables.entries()]
    .sort(([left], [right]) => left - right)
    .map(([id, name]) => {
      const uses = variableUses.get(id) ?? []
      return { id, name, uses, grade: gradeOf(name, uses.length > 0) }
    })

  return { flags, variables, filesWalked, mapsRead: mapsSeen.size }
}

export interface ProjectFreeRun {
  readonly start: number
  readonly end: number
  readonly length: number
  readonly grade: Exclude<FreedomGrade, 'in-use'>
}

/** `FLAG_TEMP_*`/`VAR_TEMP_*` are scratch every script reuses — never a real run to hand out. */
const TEMP_NAME = /^(FLAG|VAR)_TEMP_/

/**
 * The contiguous runs a hack can take, best evidence first.
 *
 * Same shape and ordering as the binary census's `freeRuns` (`flag-usage.ts`)
 * — strongest evidence first, then longest — kept as an independent copy
 * rather than a shared import because the two operate on structurally
 * different `uses` entries (an offset into a ROM image versus a line in a
 * source file) and this project's own id space is not contiguous the way a
 * ROM's fixed table is (see the module doc: the `0x4000`-`0x407F` special
 * flags are a second range, not an extension of the first).
 */
export function projectSymbolFreeRuns(
  records: readonly ProjectSymbolRecord[],
  minimumLength = 1
): readonly ProjectFreeRun[] {
  interface OpenRun {
    start: number
    end: number
    grade: Exclude<FreedomGrade, 'in-use'>
  }

  const runs: ProjectFreeRun[] = []
  let open: OpenRun | null = null

  for (const entry of records) {
    const temp = entry.name !== null && TEMP_NAME.test(entry.name)
    const free = entry.grade !== 'in-use' && !temp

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
    if (open === null)
      open = {
        start: entry.id,
        end: entry.id,
        grade: entry.grade as Exclude<FreedomGrade, 'in-use'>
      }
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

  const rank: Record<Exclude<FreedomGrade, 'in-use'>, number> = {
    'declared-unused': 0,
    'unnamed-unreferenced': 1,
    'named-unreferenced': 2
  }
  return [...runs].sort(
    (left, right) => rank[left.grade] - rank[right.grade] || right.length - left.length
  )
}
