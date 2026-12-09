import { lexPory, stringPieces, type PoryToken } from './pory-lex'

/**
 * Poryscript, parsed into steps that know where they are written.
 *
 * `indexPory` (`packages/expansion`) finds the top-level statements and
 * keeps everything inside their braces as text, which was enough to append a
 * script or splice one message. A structured editor needs the inside: that a
 * script is *lock, faceplayer, say this, if the flag is set then say that,
 * otherwise give an item*, and where each of those is written, so that
 * changing one of them rewrites those characters and nothing else. The file
 * stays the source of truth; this is a reading of it, never a replacement for
 * it, and nothing is ever re-printed that the edit did not touch.
 *
 * The grammar is poryscript 3.6.1's (`parser/parser.go`): commands with or
 * without parentheses and with no separator between statements, labels (with
 * an optional scope), `if`/`elif`/`else`, `while`, `do … while`, `switch` with
 * `case` and `default`, `break`, `continue`, conditions over `flag()`,
 * `var()`, `defeated()` and AutoVar commands joined by `!`, `&&`, `||` and
 * parentheses; and at the top, `script`, `text`, `movement`, `mart`,
 * `mapscripts`, `raw` and `const`. `poryswitch` is kept as one opaque step.
 *
 * It never throws. An editor reads a file on every keystroke, and a file
 * being typed is usually broken somewhere: a problem is recorded where it is,
 * the parser steps past it, and everything around it is still an outline.
 */

export interface PorySpan {
  readonly start: number
  readonly end: number
}

export type PoryConditionNode =
  | {
      readonly kind: 'flag' | 'defeated'
      readonly subject: string
      /** `== FALSE` and `!flag()` both read as negated. */
      readonly negated: boolean
      readonly span: PorySpan
    }
  | {
      readonly kind: 'var'
      readonly subject: string
      readonly operator: string | null
      readonly value: string | null
      readonly span: PorySpan
    }
  | {
      /** An AutoVar command used as a value: `checkitem(ITEM_POTION)`. */
      readonly kind: 'autovar'
      readonly command: string
      readonly args: readonly string[]
      readonly operator: string | null
      readonly value: string | null
      readonly span: PorySpan
    }
  | {
      readonly kind: 'and' | 'or'
      readonly left: PoryConditionNode
      readonly right: PoryConditionNode
      readonly span: PorySpan
    }
  | { readonly kind: 'not'; readonly inner: PoryConditionNode; readonly span: PorySpan }
  | { readonly kind: 'unknown'; readonly text: string; readonly span: PorySpan }

export interface PoryArgument {
  /**
   * `text` is a string literal (`kind` of the string in `stringType`),
   * `format` a `format(…)` call, `moves` an inline `moves(…)`, `value`
   * anything else — an identifier, a number, an expression.
   */
  readonly kind: 'text' | 'format' | 'moves' | 'value'
  /** The argument as written, trimmed. */
  readonly text: string
  readonly span: PorySpan
  /** For `text` and `format`: the quoted pieces of the words. */
  readonly pieces: readonly PorySpan[]
  readonly stringType: string | null
}

export type PoryStep =
  | {
      readonly kind: 'command'
      readonly name: string
      readonly args: readonly PoryArgument[]
      /** Whether it was written with parentheses — `lock` or `lock()`. */
      readonly parenthesised: boolean
      readonly span: PorySpan
    }
  | {
      readonly kind: 'label'
      readonly name: string
      readonly scope: 'global' | 'local' | null
      readonly span: PorySpan
    }
  | {
      readonly kind: 'if'
      readonly branches: readonly PoryBranch[]
      readonly span: PorySpan
    }
  | {
      readonly kind: 'while'
      /** Null for `while { … }`, which loops until something breaks out. */
      readonly condition: PoryConditionNode | null
      readonly body: PoryBlock
      readonly span: PorySpan
    }
  | {
      readonly kind: 'do-while'
      readonly condition: PoryConditionNode
      readonly body: PoryBlock
      readonly span: PorySpan
    }
  | {
      readonly kind: 'switch'
      /** What is switched on, as written: `var(VAR_RESULT)` or an AutoVar call. */
      readonly operand: string
      readonly cases: readonly PorySwitchCase[]
      readonly span: PorySpan
    }
  | { readonly kind: 'break' | 'continue'; readonly span: PorySpan }
  | { readonly kind: 'comment'; readonly text: string; readonly span: PorySpan }
  | { readonly kind: 'opaque'; readonly text: string; readonly span: PorySpan }

export interface PoryBranch {
  readonly keyword: 'if' | 'elif' | 'else'
  /** Null for `else`. */
  readonly condition: PoryConditionNode | null
  readonly body: PoryBlock
  readonly span: PorySpan
}

export interface PorySwitchCase {
  /** Null for `default`. */
  readonly value: string | null
  readonly steps: readonly PoryStep[]
  /** Offset of the `:` that ends `case X:` — where a case's steps begin. */
  readonly colon: number
  readonly span: PorySpan
}

/** The steps between a pair of braces, and where the braces are. */
export interface PoryBlock {
  readonly steps: readonly PoryStep[]
  /** Offset of `{` and of `}` (or the end of the file, if it never closes). */
  readonly open: number
  readonly close: number
}

export type PoryTopLevelNode =
  | {
      readonly kind: 'script'
      readonly name: string
      readonly scope: 'global' | 'local' | null
      readonly body: PoryBlock
      readonly span: PorySpan
    }
  | {
      readonly kind: 'text'
      readonly name: string
      readonly value: PoryArgument | null
      readonly span: PorySpan
    }
  | {
      readonly kind: 'movement'
      readonly name: string
      readonly steps: readonly PoryMovementStep[]
      readonly span: PorySpan
    }
  | {
      readonly kind: 'mart'
      readonly name: string
      readonly items: readonly { readonly name: string; readonly span: PorySpan }[]
      readonly span: PorySpan
    }
  | { readonly kind: 'mapscripts'; readonly name: string; readonly span: PorySpan }
  | { readonly kind: 'raw'; readonly body: string; readonly span: PorySpan }
  | {
      readonly kind: 'const'
      readonly name: string
      readonly value: string
      readonly span: PorySpan
    }
  | { readonly kind: 'comment'; readonly text: string; readonly span: PorySpan }

export interface PoryMovementStep {
  readonly name: string
  /** `walk_up * 3` — 1 when there is no count. */
  readonly count: number
  readonly span: PorySpan
}

export interface PoryParseProblem {
  readonly offset: number
  readonly message: string
}

export interface PoryFile {
  readonly statements: readonly PoryTopLevelNode[]
  readonly problems: readonly PoryParseProblem[]
}

const TOP_LEVEL = new Set(['script', 'text', 'movement', 'mart', 'mapscripts', 'raw', 'const'])

export function parsePory(source: string): PoryFile {
  const tokens = lexPory(source)
  const problems: PoryParseProblem[] = []
  let at = 0

  const peek = (offset = 0): PoryToken => tokens[Math.min(at + offset, tokens.length - 1)]
  const next = (): PoryToken => {
    const token = peek()
    if (at < tokens.length - 1) at += 1
    return token
  }
  const is = (text: string, offset = 0): boolean => {
    const token = peek(offset)
    return token.type !== 'string' && token.type !== 'comment' && token.text === text
  }
  const problem = (token: PoryToken, message: string): void => {
    problems.push({ offset: token.start, message })
  }
  const expect = (text: string, what: string): PoryToken | null => {
    if (is(text)) return next()
    problem(peek(), `expected ${what}`)
    return null
  }
  /** Skips comments where the grammar has no room for them. */
  const skipComments = (): void => {
    while (peek().type === 'comment') next()
  }

  // ─── Top level ───────────────────────────────────────────────────────────

  const statements: PoryTopLevelNode[] = []
  while (peek().type !== 'eof') {
    const token = peek()
    if (token.type === 'comment') {
      next()
      statements.push({ kind: 'comment', text: token.text, span: token })
      continue
    }
    if (token.type === 'keyword' && TOP_LEVEL.has(token.text)) {
      const node = topLevel()
      if (node !== null) statements.push(node)
      continue
    }
    problem(token, `"${token.text}" cannot start a statement here`)
    next()
  }
  return { statements, problems }

  function scope(): 'global' | 'local' | null {
    if (is('(') && (is('global', 1) || is('local', 1)) && is(')', 2)) {
      next()
      const word = next().text as 'global' | 'local'
      next()
      return word
    }
    return null
  }

  function topLevel(): PoryTopLevelNode | null {
    const keyword = next()
    if (keyword.text === 'raw') {
      const body = peek()
      if (body.type !== 'raw') {
        problem(body, 'raw needs a `…` block')
        return null
      }
      next()
      return {
        kind: 'raw',
        body: body.text.slice(1, body.text.endsWith('`') ? -1 : undefined),
        span: { start: keyword.start, end: body.end }
      }
    }
    if (keyword.text === 'const') {
      const name = next()
      expect('=', '= after the constant’s name')
      const first = peek()
      let last = first
      // A constant's value runs until the next statement begins, over as
      // many lines as it takes: `FLAG_TEMP_1 + 3\n    - FLAG_BASE` is one value.
      while (
        peek().type !== 'eof' &&
        !(peek().type === 'keyword' && TOP_LEVEL.has(peek().text)) &&
        peek().type !== 'comment'
      ) {
        last = next()
      }
      return {
        kind: 'const',
        name: name.text,
        value: source.slice(first.start, last.end).trim(),
        span: { start: keyword.start, end: last.end }
      }
    }
    const declaredScope = scope()
    const name = next()
    if (name.type !== 'ident') problem(name, `expected a name after ${keyword.text}`)
    const open = peek()
    if (!is('{')) {
      problem(open, `expected { after ${name.text}`)
      return null
    }
    switch (keyword.text) {
      case 'script': {
        const body = block()
        return {
          kind: 'script',
          name: name.text,
          scope: declaredScope,
          body,
          span: { start: keyword.start, end: body.close + 1 }
        }
      }
      case 'text': {
        next()
        skipComments()
        const value = is('}') ? null : argument(new Set(['}']))
        const close = closeBrace()
        return {
          kind: 'text',
          name: name.text,
          value,
          span: { start: keyword.start, end: close + 1 }
        }
      }
      case 'movement': {
        next()
        const steps: PoryMovementStep[] = []
        while (!is('}') && peek().type !== 'eof') {
          const step = peek()
          if (step.type === 'comment') {
            next()
            continue
          }
          if (step.type !== 'ident') {
            problem(step, `"${step.text}" is not a movement`)
            next()
            continue
          }
          next()
          let count = 1
          let end = step.end
          if (is('*')) {
            next()
            const times = next()
            count = Number.parseInt(times.text, 10) || 1
            end = times.end
          }
          steps.push({ name: step.text, count, span: { start: step.start, end } })
        }
        const close = closeBrace()
        return {
          kind: 'movement',
          name: name.text,
          steps,
          span: { start: keyword.start, end: close + 1 }
        }
      }
      case 'mart': {
        next()
        const items: { name: string; span: PorySpan }[] = []
        while (!is('}') && peek().type !== 'eof') {
          const item = next()
          if (item.type === 'ident') items.push({ name: item.text, span: item })
        }
        const close = closeBrace()
        return {
          kind: 'mart',
          name: name.text,
          items,
          span: { start: keyword.start, end: close + 1 }
        }
      }
      default: {
        // mapscripts: kept whole; the map's own reader handles its tables.
        const close = skipBraces()
        return {
          kind: 'mapscripts',
          name: name.text,
          span: { start: keyword.start, end: close + 1 }
        }
      }
    }
  }

  /** Consumes a `}` and returns its offset, or the end of the file. */
  function closeBrace(): number {
    skipComments()
    if (is('}')) return next().start
    problem(peek(), 'expected }')
    return peek().start
  }

  /** From a `{` to its matching `}`, whatever is inside. */
  function skipBraces(): number {
    let depth = 0
    for (;;) {
      const token = next()
      if (token.type === 'eof') {
        problem(token, 'a { is never closed')
        return token.start
      }
      if (token.type === 'punct' && token.text === '{') depth += 1
      if (token.type === 'punct' && token.text === '}') {
        depth -= 1
        if (depth === 0) return token.start
      }
    }
  }

  // ─── Script bodies ───────────────────────────────────────────────────────

  function block(): PoryBlock {
    const open = next().start
    const steps = stepsUntil(new Set(['}']))
    const close = closeBrace()
    return { steps, open, close }
  }

  /** Steps up to (not including) one of `stops`, or the end of the file. */
  function stepsUntil(stops: ReadonlySet<string>): PoryStep[] {
    const steps: PoryStep[] = []
    while (peek().type !== 'eof' && !(stops.has(peek().text) && peek().type !== 'string')) {
      const before = at
      const step = statement()
      if (step !== null) steps.push(step)
      if (at === before) next()
    }
    return steps
  }

  function statement(): PoryStep | null {
    const token = peek()
    if (token.type === 'comment') {
      next()
      return { kind: 'comment', text: token.text, span: token }
    }
    if (token.type === 'keyword') {
      switch (token.text) {
        case 'if':
          return ifStatement()
        case 'while': {
          next()
          const condition = is('{') ? null : parenthesisedCondition()
          const body = is('{') ? block() : missingBlock()
          return {
            kind: 'while',
            condition,
            body,
            span: { start: token.start, end: body.close + 1 }
          }
        }
        case 'do': {
          next()
          const body = is('{') ? block() : missingBlock()
          const keyword = expect('while', 'while after do { … }')
          const condition = keyword === null ? unknownCondition() : parenthesisedCondition()
          return {
            kind: 'do-while',
            condition,
            body,
            span: { start: token.start, end: tokens[Math.max(0, at - 1)].end }
          }
        }
        case 'switch':
          return switchStatement()
        case 'break':
        case 'continue':
          next()
          return { kind: token.text, span: token }
        case 'poryswitch': {
          next()
          while (!is('{') && peek().type !== 'eof') next()
          const close = skipBraces()
          return {
            kind: 'opaque',
            text: source.slice(token.start, close + 1),
            span: { start: token.start, end: close + 1 }
          }
        }
        default:
          problem(token, `"${token.text}" cannot start a step`)
          next()
          return null
      }
    }
    if (token.type !== 'ident') {
      problem(token, `"${token.text}" cannot start a step`)
      next()
      return null
    }
    // A label: `Name:` or `Name(global):`.
    if (is(':', 1)) {
      next()
      const colon = next()
      return {
        kind: 'label',
        name: token.text,
        scope: null,
        span: { start: token.start, end: colon.end }
      }
    }
    if (is('(', 1) && (is('global', 2) || is('local', 2)) && is(')', 3) && is(':', 4)) {
      next()
      next()
      const word = next().text as 'global' | 'local'
      next()
      const colon = next()
      return {
        kind: 'label',
        name: token.text,
        scope: word,
        span: { start: token.start, end: colon.end }
      }
    }
    return command()
  }

  function command(): PoryStep {
    const name = next()
    if (!is('(')) {
      return { kind: 'command', name: name.text, args: [], parenthesised: false, span: name }
    }
    next()
    const args: PoryArgument[] = []
    skipComments()
    if (is(')')) {
      const close = next()
      return {
        kind: 'command',
        name: name.text,
        args,
        parenthesised: true,
        span: { start: name.start, end: close.end }
      }
    }
    for (;;) {
      args.push(argument(new Set([',', ')'])))
      skipComments()
      if (is(',')) {
        next()
        continue
      }
      break
    }
    const close = is(')')
      ? next().end
      : (problem(peek(), `missing ) for ${name.text}`), peek().start)
    return {
      kind: 'command',
      name: name.text,
      args,
      parenthesised: true,
      span: { start: name.start, end: close }
    }
  }

  /** One argument, up to a top-level token in `stops`. */
  function argument(stops: ReadonlySet<string>): PoryArgument {
    skipComments()
    const first = peek()
    if (first.type === 'string' || first.type === 'stringtype') {
      const stringType = first.type === 'stringtype' ? next().text : null
      const literal = peek().type === 'string' ? next() : first
      return {
        kind: 'text',
        text: source.slice(first.start, literal.end),
        span: { start: first.start, end: literal.end },
        pieces: stringPieces(source, literal),
        stringType
      }
    }
    if (
      (first.text === 'format' || first.text === 'moves') &&
      first.type === 'keyword' &&
      is('(', 1)
    ) {
      next()
      next()
      let depth = 1
      const pieces: PorySpan[] = []
      let stringType: string | null = null
      let wordsDone = false
      let last = first
      while (peek().type !== 'eof') {
        const token = next()
        last = token
        if (token.type === 'punct' && token.text === '(') depth += 1
        if (token.type === 'punct' && token.text === ')') {
          depth -= 1
          if (depth === 0) break
        }
        if (token.type === 'punct' && token.text === ',' && depth === 1) wordsDone = true
        if (token.type === 'stringtype' && !wordsDone) stringType = token.text
        if (token.type === 'string' && !wordsDone) pieces.push(...stringPieces(source, token))
      }
      return {
        kind: first.text === 'format' ? 'format' : 'moves',
        text: source.slice(first.start, last.end),
        span: { start: first.start, end: last.end },
        pieces,
        stringType
      }
    }
    let depth = 0
    let last: PoryToken | null = null
    while (peek().type !== 'eof') {
      const token = peek()
      if (depth === 0 && token.type === 'punct' && stops.has(token.text)) break
      if (token.type === 'punct' && (token.text === '(' || token.text === '[')) depth += 1
      if (token.type === 'punct' && (token.text === ')' || token.text === ']')) {
        if (depth === 0) break
        depth -= 1
      }
      last = next()
    }
    const span = { start: first.start, end: last === null ? first.start : last.end }
    return {
      kind: 'value',
      text: source.slice(span.start, span.end).trim(),
      span,
      pieces: [],
      stringType: null
    }
  }

  function ifStatement(): PoryStep {
    const start = peek().start
    const branches: PoryBranch[] = []
    let keyword: 'if' | 'elif' | 'else' = 'if'
    for (;;) {
      const word = next()
      const condition = keyword === 'else' ? null : parenthesisedCondition()
      const body = is('{') ? block() : missingBlock()
      branches.push({ keyword, condition, body, span: { start: word.start, end: body.close + 1 } })
      // A comment between `}` and `elif` is allowed and belongs to nothing.
      let look = 0
      while (peek(look).type === 'comment') look += 1
      if (keyword !== 'else' && (is('elif', look) || is('else', look))) {
        while (peek().type === 'comment') next()
        keyword = peek().text as 'elif' | 'else'
        continue
      }
      break
    }
    const end = branches[branches.length - 1].span.end
    return { kind: 'if', branches, span: { start, end } }
  }

  function switchStatement(): PoryStep {
    const keyword = next()
    const open = expect('(', '( after switch')
    let operandStart = peek().start
    let operandEnd = operandStart
    let depth = 0
    while (peek().type !== 'eof') {
      if (is('(')) depth += 1
      if (is(')')) {
        if (depth === 0) break
        depth -= 1
      }
      operandEnd = next().end
    }
    if (open === null) operandStart = operandEnd
    expect(')', ') after the switch operand')
    const cases: PorySwitchCase[] = []
    if (!is('{')) {
      problem(peek(), 'expected { after switch (…)')
      return {
        kind: 'switch',
        operand: source.slice(operandStart, operandEnd).trim(),
        cases,
        span: { start: keyword.start, end: operandEnd }
      }
    }
    next()
    for (;;) {
      skipComments()
      if (is('}') || peek().type === 'eof') break
      const head = next()
      if (head.text !== 'case' && head.text !== 'default') {
        problem(head, `"${head.text}" — a switch holds only case and default`)
        continue
      }
      let value: string | null = null
      if (head.text === 'case') {
        const first = peek()
        let last = first
        while (!is(':') && peek().type !== 'eof') last = next()
        value = source.slice(first.start, last.end).trim()
      }
      const colon = expect(':', `: after ${head.text}`)
      const steps = stepsUntil(new Set(['case', 'default', '}']))
      const end = steps.length > 0 ? steps[steps.length - 1].span.end : (colon?.end ?? head.end)
      cases.push({
        value,
        steps,
        colon: colon?.start ?? head.end,
        span: { start: head.start, end }
      })
    }
    const close = closeBrace()
    return {
      kind: 'switch',
      operand: source.slice(operandStart, operandEnd).trim(),
      cases,
      span: { start: keyword.start, end: close + 1 }
    }
  }

  function missingBlock(): PoryBlock {
    problem(peek(), 'expected {')
    return { steps: [], open: peek().start, close: peek().start }
  }

  // ─── Conditions ──────────────────────────────────────────────────────────

  function unknownCondition(): PoryConditionNode {
    const token = peek()
    return { kind: 'unknown', text: '', span: { start: token.start, end: token.start } }
  }

  function parenthesisedCondition(): PoryConditionNode {
    if (!is('(')) {
      problem(peek(), 'expected ( before the condition')
      return unknownCondition()
    }
    next()
    const condition = or()
    expect(')', ') after the condition')
    return condition
  }

  function or(): PoryConditionNode {
    let left = and()
    while (is('||')) {
      next()
      const right = and()
      left = { kind: 'or', left, right, span: { start: left.span.start, end: right.span.end } }
    }
    return left
  }

  function and(): PoryConditionNode {
    let left = unary()
    while (is('&&')) {
      next()
      const right = unary()
      left = { kind: 'and', left, right, span: { start: left.span.start, end: right.span.end } }
    }
    return left
  }

  function unary(): PoryConditionNode {
    skipComments()
    const token = peek()
    if (is('!')) {
      next()
      const inner = unary()
      if (inner.kind === 'flag' || inner.kind === 'defeated') {
        return {
          ...inner,
          negated: !inner.negated,
          span: { start: token.start, end: inner.span.end }
        }
      }
      return { kind: 'not', inner, span: { start: token.start, end: inner.span.end } }
    }
    if (is('(')) {
      next()
      const inner = or()
      const close = expect(')', ')')
      return { ...inner, span: { start: token.start, end: close?.end ?? inner.span.end } }
    }
    return leaf()
  }

  function leaf(): PoryConditionNode {
    const head = peek()
    if ((head.type === 'keyword' || head.type === 'ident') && is('(', 1)) {
      next()
      next()
      const args: string[] = []
      let current = peek().start
      let depth = 0
      let closeEnd = head.end
      while (peek().type !== 'eof') {
        const token = peek()
        if (is('(')) depth += 1
        if (is(')')) {
          if (depth === 0) {
            args.push(source.slice(current, token.start).trim())
            closeEnd = next().end
            break
          }
          depth -= 1
        }
        if (is(',') && depth === 0) {
          args.push(source.slice(current, token.start).trim())
          next()
          current = peek().start
          continue
        }
        next()
      }
      const { operator, value, end } = comparison(closeEnd)
      const span = { start: head.start, end }
      const subject = args[0] ?? ''
      if (head.text === 'flag' || head.text === 'defeated') {
        return {
          kind: head.text,
          subject,
          negated: operator !== null && isFalse(operator, value),
          span
        }
      }
      if (head.text === 'var') return { kind: 'var', subject, operator, value, span }
      return {
        kind: 'autovar',
        command: head.text,
        args: args.filter(Boolean),
        operator,
        value,
        span
      }
    }
    // Anything else, up to the next && || or ), kept as written.
    const start = head.start
    let end = head.start
    let depth = 0
    while (peek().type !== 'eof') {
      if (depth === 0 && (is('&&') || is('||') || is(')'))) break
      if (is('(')) depth += 1
      if (is(')')) depth -= 1
      end = next().end
    }
    if (end === start) problem(head, 'expected a condition')
    return { kind: 'unknown', text: source.slice(start, end), span: { start, end } }
  }

  /** `== 3`, `!= FALSE` … after a call in a condition. */
  function comparison(after: number): {
    operator: string | null
    value: string | null
    end: number
  } {
    const token = peek()
    if (!(token.type === 'punct' && ['==', '!=', '<', '>', '<=', '>='].includes(token.text))) {
      return { operator: null, value: null, end: after }
    }
    next()
    const first = peek()
    let end = first.start
    let depth = 0
    while (peek().type !== 'eof') {
      if (depth === 0 && (is('&&') || is('||') || is(')'))) break
      if (is('(')) depth += 1
      if (is(')')) depth -= 1
      end = next().end
    }
    return { operator: token.text, value: source.slice(first.start, end).trim(), end }
  }
}

function isFalse(operator: string, value: string | null): boolean {
  const falsy = value === 'FALSE' || value === 'false' || value === '0'
  return (operator === '==' && falsy) || (operator === '!=' && !falsy)
}
