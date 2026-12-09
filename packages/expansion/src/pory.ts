/**
 * Poryscript, as a document this tool can build, print and index.
 *
 * Poryscript (huderlem/poryscript) is the higher-level script language the
 * decomp community writes in: `if`/`elif`/`else`, `while`, `switch`, inline
 * text, and `movement`/`mart`/`mapscripts` blocks, compiled by a Go binary
 * into the `.inc` assembly the project assembles. This project adopts it as
 * the *source* form of a map's scripts — `data/maps/<Map>/scripts.pory` — and
 * treats the sibling `scripts.inc` as a build artefact the Makefile regenerates
 * (see `pory-compile.ts` for the install shape).
 *
 * Three things live here and nothing else:
 *
 * - **A model** of a `.pory` file: the six top-level statement kinds and the
 *   structured statements a `script` body can hold.
 * - **An emitter** that prints the model as poryscript text. The output is
 *   what the binary reads, so the emitter follows the README's grammar
 *   exactly: commands take parenthesised arguments, conditions are
 *   `flag(...)`/`var(...)`/`defeated(...)`, strings are double-quoted and the
 *   `$` terminator is the compiler's job.
 * - **An indexer** that finds the top-level statements in existing poryscript
 *   text with their line spans, without a full parser. It understands
 *   comments, strings, raw backtick blocks and brace depth, which is enough to
 *   list a map's scripts, replace one whole statement surgically, and know
 *   which labels a file declares. A full parser is a later job, wanted only
 *   when a structured *view* of hand-written poryscript is worth it.
 *
 * Nothing here checks a constant against the project. `FLAG_FOO` is emitted as
 * written; the compiler and then the assembler are the ones that know whether
 * it exists, and `pory-compile.ts` is how their answer gets back to the user.
 */

export type PoryScope = 'global' | 'local'

/** Comparison operators `var()` accepts. `flag()` and `defeated()` take only `==`. */
export type PoryVarOperator = '==' | '!=' | '<' | '<=' | '>' | '>='

export type PoryCondition =
  | { readonly kind: 'flag'; readonly flag: string; readonly negated?: boolean }
  | { readonly kind: 'defeated'; readonly trainer: string; readonly negated?: boolean }
  | {
      readonly kind: 'var'
      readonly variable: string
      readonly operator: PoryVarOperator
      /** Rendered verbatim: `5`, `VAR_TEMP_1`, `value(0x4000)`. */
      readonly value: string
    }
  | { readonly kind: 'and'; readonly left: PoryCondition; readonly right: PoryCondition }
  | { readonly kind: 'or'; readonly left: PoryCondition; readonly right: PoryCondition }
  | { readonly kind: 'not'; readonly inner: PoryCondition }

export type PoryStatement =
  /** `name(arg, arg)`; a command with no arguments prints bare. Args are pre-rendered. */
  | { readonly kind: 'command'; readonly name: string; readonly args: readonly string[] }
  | {
      readonly kind: 'if'
      /** First entry is the `if`, the rest are `elif`s. */
      readonly branches: readonly {
        readonly condition: PoryCondition
        readonly body: readonly PoryStatement[]
      }[]
      readonly otherwise?: readonly PoryStatement[]
    }
  | {
      readonly kind: 'while'
      /** Absent means `while { ... }`, the infinite form. */
      readonly condition?: PoryCondition
      readonly body: readonly PoryStatement[]
    }
  | {
      readonly kind: 'do-while'
      readonly condition: PoryCondition
      readonly body: readonly PoryStatement[]
    }
  | {
      readonly kind: 'switch'
      readonly variable: string
      readonly cases: readonly {
        readonly values: readonly string[]
        readonly body: readonly PoryStatement[]
      }[]
      readonly otherwise?: readonly PoryStatement[]
    }
  | { readonly kind: 'label'; readonly name: string; readonly scope?: PoryScope }
  | { readonly kind: 'goto'; readonly target: string }
  | { readonly kind: 'break' }
  | { readonly kind: 'continue' }
  | { readonly kind: 'comment'; readonly text: string }

export interface PoryScript {
  readonly kind: 'script'
  readonly name: string
  /** Default for `script` is global; only print a modifier when it differs. */
  readonly scope?: PoryScope
  readonly body: readonly PoryStatement[]
}

export interface PoryText {
  readonly kind: 'text'
  readonly name: string
  readonly scope?: PoryScope
  /** One quoted string per entry, already carrying `\n`/`\l`/`\p` as needed. */
  readonly lines: readonly string[]
}

export interface PoryMovement {
  readonly kind: 'movement'
  readonly name: string
  readonly scope?: PoryScope
  /** Action names as the movement macros spell them: `walk_left`, `face_up`. */
  readonly actions: readonly string[]
}

export interface PoryMart {
  readonly kind: 'mart'
  readonly name: string
  readonly scope?: PoryScope
  /** `ITEM_*` constants; the compiler appends `ITEM_NONE`. */
  readonly items: readonly string[]
}

export type PoryMapScriptEntry =
  | { readonly type: string; readonly script: string }
  | {
      readonly type: string
      readonly cases: readonly {
        readonly variable: string
        readonly value: string
        readonly script: string
      }[]
    }

export interface PoryMapScripts {
  readonly kind: 'mapscripts'
  readonly name: string
  readonly scope?: PoryScope
  readonly entries: readonly PoryMapScriptEntry[]
}

/** Verbatim assembly. The escape hatch; an importer should never need it. */
export interface PoryRaw {
  readonly kind: 'raw'
  readonly body: string
}

export interface PoryConstant {
  readonly kind: 'const'
  readonly name: string
  readonly value: string
}

export type PoryTopLevel =
  PoryScript | PoryText | PoryMovement | PoryMart | PoryMapScripts | PoryRaw | PoryConstant

export interface PoryProgram {
  readonly statements: readonly PoryTopLevel[]
}

/** Map-script table types that take `[variable, value: script]` rows. */
export const PORY_TABLE_MAP_SCRIPT_TYPES: ReadonlySet<string> = new Set([
  'MAP_SCRIPT_ON_FRAME_TABLE',
  'MAP_SCRIPT_ON_WARP_INTO_MAP_TABLE'
])

const INDENT = '    '

/**
 * Quotes text for a poryscript string.
 *
 * The decomp's text escapes — `\n`, `\l`, `\p`, `{PLAYER}`, `{COLOR RED}` —
 * are passed straight through to the `.string` directive, so the only
 * characters this has to protect are the quote and a stray backslash that is
 * not one of those escapes. A `$` is never written: the compiler adds the
 * terminator and doubling it would put a literal `$` in the game.
 */
export function poryQuote(text: string): string {
  return `"${text.replace(/\\(?![nlp])/gu, '\\\\').replace(/"/gu, '\\"')}"`
}

export function renderCondition(condition: PoryCondition): string {
  switch (condition.kind) {
    case 'flag':
      return `${condition.negated ? '!' : ''}flag(${condition.flag})`
    case 'defeated':
      return `${condition.negated ? '!' : ''}defeated(${condition.trainer})`
    case 'var':
      return `var(${condition.variable}) ${condition.operator} ${condition.value}`
    case 'not':
      return `!(${renderCondition(condition.inner)})`
    case 'and':
      return `${wrap(condition.left, 'and')} && ${wrap(condition.right, 'and')}`
    case 'or':
      return `${wrap(condition.left, 'or')} || ${wrap(condition.right, 'or')}`
  }
}

/** Parenthesise a mixed `and`/`or` operand so precedence is spelt out, never assumed. */
function wrap(condition: PoryCondition, parent: 'and' | 'or'): string {
  const text = renderCondition(condition)
  return (condition.kind === 'and' || condition.kind === 'or') && condition.kind !== parent
    ? `(${text})`
    : text
}

function scopeModifier(scope: PoryScope | undefined, defaultScope: PoryScope): string {
  return scope === undefined || scope === defaultScope ? '' : `(${scope})`
}

function renderBody(body: readonly PoryStatement[], depth: number, out: string[]): void {
  const pad = INDENT.repeat(depth)
  for (const statement of body) {
    switch (statement.kind) {
      case 'command':
        // A multi-line argument (inline text) carries its continuation lines
        // with a bare newline; they are indented one level past the command
        // wherever the command ends up.
        out.push(
          statement.args.length === 0
            ? `${pad}${statement.name}`
            : `${pad}${statement.name}(${statement.args.join(', ').replace(/\n/gu, `\n${pad}${INDENT}`)})`
        )
        break
      case 'if': {
        statement.branches.forEach((branch, index) => {
          const keyword = index === 0 ? 'if' : '} elif'
          out.push(`${pad}${keyword} (${renderCondition(branch.condition)}) {`)
          renderBody(branch.body, depth + 1, out)
        })
        if (statement.otherwise !== undefined) {
          out.push(`${pad}} else {`)
          renderBody(statement.otherwise, depth + 1, out)
        }
        out.push(`${pad}}`)
        break
      }
      case 'while':
        out.push(
          statement.condition === undefined
            ? `${pad}while {`
            : `${pad}while (${renderCondition(statement.condition)}) {`
        )
        renderBody(statement.body, depth + 1, out)
        out.push(`${pad}}`)
        break
      case 'do-while':
        out.push(`${pad}do {`)
        renderBody(statement.body, depth + 1, out)
        out.push(`${pad}} while (${renderCondition(statement.condition)})`)
        break
      case 'switch':
        out.push(`${pad}switch (var(${statement.variable})) {`)
        for (const branch of statement.cases) {
          for (const value of branch.values) out.push(`${pad}${INDENT}case ${value}:`)
          renderBody(branch.body, depth + 2, out)
        }
        if (statement.otherwise !== undefined) {
          out.push(`${pad}${INDENT}default:`)
          renderBody(statement.otherwise, depth + 2, out)
        }
        out.push(`${pad}}`)
        break
      case 'label':
        // Labels sit at the script's own indentation, the way C programmers
        // outdent them, so a reader scanning the left edge finds them.
        out.push(
          `${INDENT.repeat(Math.max(depth - 1, 0))}${statement.name}${scopeModifier(statement.scope, 'local')}:`
        )
        break
      case 'goto':
        out.push(`${pad}goto(${statement.target})`)
        break
      case 'break':
        out.push(`${pad}break`)
        break
      case 'continue':
        out.push(`${pad}continue`)
        break
      case 'comment':
        for (const line of statement.text.split('\n')) out.push(`${pad}# ${line}`.trimEnd())
        break
    }
  }
}

export function renderTopLevel(statement: PoryTopLevel): string {
  const out: string[] = []
  switch (statement.kind) {
    case 'const':
      out.push(`const ${statement.name} = ${statement.value}`)
      break
    case 'raw':
      out.push('raw `', statement.body.replace(/\n$/u, ''), '`')
      break
    case 'script':
      out.push(`script${scopeModifier(statement.scope, 'global')} ${statement.name} {`)
      renderBody(statement.body, 1, out)
      out.push('}')
      break
    case 'text':
      out.push(`text${scopeModifier(statement.scope, 'global')} ${statement.name} {`)
      for (const line of statement.lines) out.push(`${INDENT}${poryQuote(line)}`)
      out.push('}')
      break
    case 'movement': {
      out.push(`movement${scopeModifier(statement.scope, 'local')} ${statement.name} {`)
      // Runs collapse to `walk_left * 3`, which is how the README writes them
      // and how a reader counts steps.
      let index = 0
      while (index < statement.actions.length) {
        const action = statement.actions[index]
        let run = 1
        while (statement.actions[index + run] === action) run += 1
        out.push(run === 1 ? `${INDENT}${action}` : `${INDENT}${action} * ${run}`)
        index += run
      }
      out.push('}')
      break
    }
    case 'mart':
      out.push(`mart${scopeModifier(statement.scope, 'local')} ${statement.name} {`)
      for (const item of statement.items) out.push(`${INDENT}${item}`)
      out.push('}')
      break
    case 'mapscripts': {
      if (statement.entries.length === 0) {
        out.push(`mapscripts${scopeModifier(statement.scope, 'global')} ${statement.name} {}`)
        break
      }
      out.push(`mapscripts${scopeModifier(statement.scope, 'global')} ${statement.name} {`)
      for (const entry of statement.entries) {
        if ('cases' in entry) {
          out.push(`${INDENT}${entry.type} [`)
          for (const row of entry.cases) {
            out.push(`${INDENT}${INDENT}${row.variable}, ${row.value}: ${row.script}`)
          }
          out.push(`${INDENT}]`)
        } else {
          out.push(`${INDENT}${entry.type}: ${entry.script}`)
        }
      }
      out.push('}')
      break
    }
  }
  return out.join('\n')
}

/** The whole file: statements separated by one blank line, trailing newline. */
export function renderProgram(program: PoryProgram): string {
  return program.statements.map(renderTopLevel).join('\n\n') + '\n'
}

// ---------------------------------------------------------------------------
// Indexing existing poryscript

export type PoryIndexedKind = PoryTopLevel['kind'] | 'unknown'

export interface PoryIndexedStatement {
  readonly kind: PoryIndexedKind
  /** Null for `raw` and for a `const` (whose name is in `value`'s line). */
  readonly name: string | null
  /** As declared, or the kind's default when no modifier was written. */
  readonly scope: PoryScope
  /** 1-based, inclusive. */
  readonly startLine: number
  readonly endLine: number
  /** Character offsets into the source, `end` exclusive; the whole statement. */
  readonly start: number
  readonly end: number
  /** Labels declared inside a `script` body, with their scope. */
  readonly labels: readonly {
    readonly name: string
    readonly scope: PoryScope
    readonly line: number
  }[]
  /** The statement's source text, verbatim. */
  readonly text: string
}

export interface PoryIndex {
  readonly statements: readonly PoryIndexedStatement[]
  /** Every symbol this file makes visible to the assembler, by name. */
  readonly declared: ReadonlyMap<string, PoryIndexedStatement>
  /** Things the scanner could not place: unbalanced braces, a stray token. */
  readonly problems: readonly { readonly line: number; readonly message: string }[]
}

const DEFAULT_SCOPE: Readonly<Record<string, PoryScope>> = {
  script: 'global',
  text: 'global',
  movement: 'local',
  mart: 'local',
  mapscripts: 'global'
}

const TOP_LEVEL_KINDS = new Set(['script', 'text', 'movement', 'mart', 'mapscripts'])
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/uy

/**
 * Finds the top-level statements of a `.pory` file.
 *
 * A scanner, not a parser: it walks the text once, skipping comments (`#` and
 * `//` to end of line), double-quoted strings and backtick raw blocks, and at
 * brace depth zero recognises `const NAME = ...`, `raw \`...\`` and
 * `kind(scope) Name { ... }`. Everything inside the braces is kept as text.
 * Labels inside a script body are found by a line scan of that body, since
 * `Name:` at the start of a line is the only form the language allows.
 */
export function indexPory(source: string): PoryIndex {
  const statements: PoryIndexedStatement[] = []
  const problems: { line: number; message: string }[] = []
  const lineOf = lineIndexer(source)

  let position = 0
  const length = source.length

  const skipSpace = (): void => {
    for (;;) {
      const char = source[position]
      if (char === undefined) return
      if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
        position += 1
      } else if (char === '#' || (char === '/' && source[position + 1] === '/')) {
        const end = source.indexOf('\n', position)
        position = end === -1 ? length : end
      } else {
        return
      }
    }
  }

  const readIdentifier = (): string | null => {
    IDENTIFIER.lastIndex = position
    const match = IDENTIFIER.exec(source)
    if (match === null) return null
    position += match[0].length
    return match[0]
  }

  /** From an opening brace, returns the offset just past its match. */
  const skipBlock = (openAt: number): number | null => {
    let depth = 0
    let cursor = openAt
    while (cursor < length) {
      const char = source[cursor]
      if (char === '"') {
        cursor = skipString(source, cursor)
        continue
      }
      if (char === '`') {
        const close = source.indexOf('`', cursor + 1)
        cursor = close === -1 ? length : close + 1
        continue
      }
      if (char === '#' || (char === '/' && source[cursor + 1] === '/')) {
        const end = source.indexOf('\n', cursor)
        cursor = end === -1 ? length : end
        continue
      }
      if (char === '{') depth += 1
      if (char === '}') {
        depth -= 1
        if (depth === 0) return cursor + 1
      }
      cursor += 1
    }
    return null
  }

  while (position < length) {
    skipSpace()
    if (position >= length) break
    const start = position
    const startLine = lineOf(start)
    const word = readIdentifier()

    if (word === null) {
      problems.push({ line: startLine, message: `unexpected character '${source[position]}'` })
      const end = source.indexOf('\n', position)
      position = end === -1 ? length : end
      continue
    }

    if (word === 'const') {
      const end = source.indexOf('\n', position)
      const stop = end === -1 ? length : end
      skipSpace()
      const name = readIdentifier()
      position = stop
      statements.push(
        statement('const', name, 'global', start, stop, startLine, lineOf(stop), [], source)
      )
      continue
    }

    if (word === 'raw') {
      skipSpace()
      if (source[position] !== '`') {
        problems.push({ line: startLine, message: 'raw statement without a backtick block' })
        continue
      }
      const close = source.indexOf('`', position + 1)
      const stop = close === -1 ? length : close + 1
      if (close === -1) problems.push({ line: startLine, message: 'raw block never closes' })
      position = stop
      statements.push(
        statement('raw', null, 'global', start, stop, startLine, lineOf(stop), [], source)
      )
      continue
    }

    const kind: PoryIndexedKind = TOP_LEVEL_KINDS.has(word) ? (word as PoryIndexedKind) : 'unknown'
    let scope: PoryScope = DEFAULT_SCOPE[word] ?? 'global'

    skipSpace()
    if (source[position] === '(') {
      const close = source.indexOf(')', position)
      const modifier = close === -1 ? '' : source.slice(position + 1, close).trim()
      if (modifier === 'global' || modifier === 'local') scope = modifier
      position = close === -1 ? length : close + 1
      skipSpace()
    }

    const name = kind === 'unknown' ? null : readIdentifier()
    skipSpace()

    const open = source.indexOf('{', position)
    if (open === -1) {
      problems.push({ line: startLine, message: `${word} has no body` })
      break
    }
    const stop = skipBlock(open)
    if (stop === null) {
      problems.push({
        line: startLine,
        message: `${word} ${name ?? ''} never closes its brace`.trim()
      })
      position = length
      statements.push(
        statement(kind, name, scope, start, length, startLine, lineOf(length), [], source)
      )
      break
    }
    position = stop

    const labels = kind === 'script' ? findLabels(source, open, stop, lineOf) : []
    statements.push(
      statement(kind, name, scope, start, stop, startLine, lineOf(stop - 1), labels, source)
    )
  }

  const declared = new Map<string, PoryIndexedStatement>()
  for (const entry of statements) {
    if (entry.name !== null && !declared.has(entry.name)) declared.set(entry.name, entry)
    for (const label of entry.labels) if (!declared.has(label.name)) declared.set(label.name, entry)
  }

  return { statements, declared, problems }
}

function statement(
  kind: PoryIndexedKind,
  name: string | null,
  scope: PoryScope,
  start: number,
  end: number,
  startLine: number,
  endLine: number,
  labels: PoryIndexedStatement['labels'],
  source: string
): PoryIndexedStatement {
  return {
    kind,
    name,
    scope,
    startLine,
    endLine,
    start,
    end,
    labels,
    text: source.slice(start, end)
  }
}

const LABEL_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)(?:\((global|local)\))?:\s*(?:[#/].*)?$/u

function findLabels(
  source: string,
  open: number,
  stop: number,
  lineOf: (offset: number) => number
): PoryIndexedStatement['labels'] {
  const labels: { name: string; scope: PoryScope; line: number }[] = []
  const body = source.slice(open + 1, stop - 1)
  let offset = open + 1
  for (const line of body.split('\n')) {
    const match = LABEL_LINE.exec(line)
    // `case 1:` and `default:` share the trailing-colon shape; they are not labels.
    if (match !== null && match[1] !== 'default' && !/^\s*case\b/u.test(line)) {
      labels.push({
        name: match[1],
        scope: (match[2] as PoryScope | undefined) ?? 'local',
        line: lineOf(offset)
      })
    }
    offset += line.length + 1
  }
  return labels
}

function skipString(source: string, openAt: number): number {
  let cursor = openAt + 1
  while (cursor < source.length) {
    const char = source[cursor]
    if (char === '\\') {
      cursor += 2
      continue
    }
    if (char === '"') return cursor + 1
    cursor += 1
  }
  return source.length
}

function lineIndexer(source: string): (offset: number) => number {
  const starts: number[] = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') starts.push(index + 1)
  }
  return (offset) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= offset) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

/**
 * Replaces one indexed statement's text, leaving every other byte alone.
 *
 * The caller passes the index it read; the statement's `text` is re-checked
 * against the source so a stale index cannot splice into the wrong place.
 */
export function replaceStatement(
  source: string,
  target: PoryIndexedStatement,
  replacement: string
): string {
  if (source.slice(target.start, target.end) !== target.text) {
    throw new Error(
      `${target.kind} ${target.name ?? ''} moved since it was indexed; re-read the file`.replace(
        '  ',
        ' '
      )
    )
  }
  return source.slice(0, target.start) + replacement + source.slice(target.end)
}

/** Appends a statement after the last one, keeping one blank line between them. */
export function appendStatement(source: string, text: string): string {
  const trimmed = source.replace(/\s+$/u, '')
  return trimmed.length === 0 ? `${text}\n` : `${trimmed}\n\n${text}\n`
}

/**
 * The entries of a `mapscripts` block, read back out of its own text.
 *
 * The indexer hands back a statement's source verbatim; this turns the body of
 * a map-scripts block into the entries it declares, so a map's arrival
 * triggers can be listed and edited rather than only written. Three forms, all
 * of which the compiler accepts and real projects use:
 *
 * ```
 * MAP_SCRIPT_ON_TRANSITION: SomeLabel        one script
 * MAP_SCRIPT_ON_TRANSITION { … }             an inline body, named by its owner
 * MAP_SCRIPT_ON_FRAME_TABLE [                a table of conditions
 *     VAR_TEMP_1, 1: SomeLabel
 * ]
 * ```
 *
 * An inline body has no label of its own — poryscript mints one when it
 * compiles — so it is reported with an empty script and the caller says
 * "written here" rather than inventing a name that does not exist.
 */
export function parseMapScriptEntries(statementText: string): PoryMapScriptEntry[] {
  const open = statementText.indexOf('{')
  const close = statementText.lastIndexOf('}')
  if (open === -1 || close <= open) return []

  const body = statementText.slice(open + 1, close)
  const entries: PoryMapScriptEntry[] = []
  const lines = body.split('\n')

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/(^|\s)(#|\/\/).*$/u, '').trim()
    if (line === '') continue

    const table = /^([A-Z][A-Z0-9_]*)\s*\[$/u.exec(line)
    if (table !== null) {
      const cases: { variable: string; value: string; script: string }[] = []
      for (index += 1; index < lines.length; index += 1) {
        const row = lines[index].replace(/(^|\s)(#|\/\/).*$/u, '').trim()
        if (row === ']' || row === '') {
          if (row === ']') break
          continue
        }
        const parsed = /^([A-Za-z_]\w*)\s*,\s*([^:]+):\s*(\w+)$/u.exec(row)
        if (parsed !== null) {
          cases.push({ variable: parsed[1], value: parsed[2].trim(), script: parsed[3] })
        }
      }
      entries.push({ type: table[1], cases })
      continue
    }

    const named = /^([A-Z][A-Z0-9_]*)\s*:\s*(\w+)$/u.exec(line)
    if (named !== null) {
      entries.push({ type: named[1], script: named[2] })
      continue
    }

    // `TYPE {` — a body written in place. Skipped to its closing brace so the
    // lines inside are never read as entries of their own.
    const inline = /^([A-Z][A-Z0-9_]*)\s*\{$/u.exec(line)
    if (inline !== null) {
      let depth = 1
      for (index += 1; index < lines.length && depth > 0; index += 1) {
        depth += (lines[index].match(/\{/gu) ?? []).length
        depth -= (lines[index].match(/\}/gu) ?? []).length
        if (depth === 0) break
      }
      entries.push({ type: inline[1], script: '' })
    }
  }

  return entries
}
