import { lexPory, parsePory, type PoryArgument, type PoryStep } from '@gen3/rom-scripts'

/**
 * Names a script uses that this project does not declare.
 *
 * `checkProjectScript` runs poryscript, which does not know what a flag is:
 * `setflag(FLAG_BADGE1_GET)` compiles, and the assembler stops on it twenty
 * minutes later, a long way from where it was typed. The project's headers
 * say which names exist, so a name in a family the project declares, that the
 * project does not declare, is marked where it is written.
 *
 * Deliberately narrow, so it is never wrong in the loud direction:
 *
 * - Only families the vocabulary actually read. `MAP_` comes from a header
 *   the build generates, and on a project that has not been built it is
 *   absent — every map would be "unknown" — so an empty family is not checked.
 * - Never `LOCALID_`: a map's own local ids are declared in its `map.json`,
 *   which the vocabulary does not read.
 * - Never a name the file declares itself with `const`.
 */
export interface UndeclaredName {
  readonly name: string
  readonly offset: number
  /** 1-based, as the gutter counts. */
  readonly line: number
}

const UNCHECKED = new Set(['LOCALID_'])

/**
 * The labels a file declares itself: its scripts, texts, movements, marts and
 * map-script tables, labels inside scripts, and the labels of any `raw`
 * assembly it carries.
 */
export function fileLabels(source: string): Set<string> {
  const labels = new Set<string>()
  const walk = (steps: readonly PoryStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'label') labels.add(step.name)
      if (step.kind === 'if') step.branches.forEach((branch) => walk(branch.body.steps))
      if (step.kind === 'while' || step.kind === 'do-while') walk(step.body.steps)
      if (step.kind === 'switch') step.cases.forEach((entry) => walk(entry.steps))
    }
  }
  for (const statement of parsePory(source).statements) {
    if (statement.kind === 'raw') {
      for (const match of statement.body.matchAll(/^([A-Za-z_]\w*)::?/gmu)) labels.add(match[1])
      continue
    }
    if ('name' in statement) labels.add(statement.name)
    if (statement.kind === 'script') walk(statement.body.steps)
  }
  return labels
}

/** The names a file declares for itself: its labels and its `const`s. */
export function fileDeclarations(source: string): Set<string> {
  const names = fileLabels(source)
  for (const statement of parsePory(source).statements)
    if (statement.kind === 'const') names.add(statement.name)
  return names
}

/** Where a command names a label rather than a value: which argument, by command. */
function labelArguments(name: string, args: readonly PoryArgument[]): readonly PoryArgument[] {
  if (name === 'goto' || name === 'call') return args.slice(0, 1)
  if (/^(goto|call)_if/u.test(name)) return args.slice(-1)
  if (name === 'msgbox' || name === 'message' || name === 'messageautoscroll')
    return args.slice(0, 1)
  if (name === 'applymovement') return args.slice(1, 2)
  if (name.startsWith('trainerbattle')) return args.slice(1, 3)
  return []
}

/**
 * Labels a script names that neither the file nor the project declares — a
 * `goto` to a script that was renamed, a `msgbox` of a text that was never
 * written. Only when the project's labels are known: without them, every
 * label in another file would look missing.
 */
export function undeclaredLabels(
  source: string,
  projectLabels: ReadonlySet<string>
): UndeclaredName[] {
  const local = fileLabels(source)
  const found: UndeclaredName[] = []
  const lineOf = (offset: number): number => source.slice(0, offset).split('\n').length
  const walk = (steps: readonly PoryStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'command') {
        for (const argument of labelArguments(step.name, step.args)) {
          // Only a bare name: a string, format() and moves() are not labels.
          if (argument.kind !== 'value' || !/^[A-Za-z_]\w*$/u.test(argument.text)) continue
          if (/^[A-Z0-9_]+$/u.test(argument.text)) continue // a constant, like NULL or TRUE
          if (local.has(argument.text) || projectLabels.has(argument.text)) continue
          found.push({
            name: argument.text,
            offset: argument.span.start,
            line: lineOf(argument.span.start)
          })
        }
      }
      if (step.kind === 'if') step.branches.forEach((branch) => walk(branch.body.steps))
      if (step.kind === 'while' || step.kind === 'do-while') walk(step.body.steps)
      if (step.kind === 'switch') step.cases.forEach((entry) => walk(entry.steps))
    }
  }
  for (const statement of parsePory(source).statements) {
    if (statement.kind === 'script') walk(statement.body.steps)
  }
  return found
}

export function undeclaredNames(
  source: string,
  families: readonly { readonly prefix: string; readonly names: readonly string[] }[],
  /** Names declared outside `source` — the rest of the file, when one script is shown. */
  alsoDeclared: ReadonlySet<string> = new Set()
): UndeclaredName[] {
  const checked = families
    .filter((family) => family.names.length > 0 && !UNCHECKED.has(family.prefix))
    // Longest first, so `MAP_SCRIPT_ON_LOAD` belongs to `MAP_SCRIPT_`, not `MAP_`.
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .map((family) => ({ prefix: family.prefix, names: new Set(family.names) }))
  if (checked.length === 0) return []

  const local = new Set(
    parsePory(source)
      .statements.filter((statement) => statement.kind === 'const')
      .map((statement) => (statement.kind === 'const' ? statement.name : ''))
  )
  const found: UndeclaredName[] = []
  let line = 1
  let counted = 0
  for (const token of lexPory(source)) {
    if (token.type !== 'ident') continue
    const family = checked.find((candidate) => token.text.startsWith(candidate.prefix))
    if (
      family === undefined ||
      family.names.has(token.text) ||
      local.has(token.text) ||
      alsoDeclared.has(token.text)
    )
      continue
    for (; counted < token.start; counted += 1) if (source[counted] === '\n') line += 1
    found.push({ name: token.text, offset: token.start, line })
  }
  return found
}
