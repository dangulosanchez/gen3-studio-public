import type { PoryConditionNode, PorySpan } from '@gen3/rom-scripts'

/**
 * A condition as clauses a form can edit, and the edits as splices.
 *
 * Almost every condition a person writes is a list: *this flag is set, and
 * that trainer is not beaten*, or *either of these*. So a condition is read
 * as the clauses of one `&&` or one `||` chain; a clause that is itself a
 * group of the other kind — `a || (b && c)` — or something the form has no
 * row for (`checkitem(...)`) is kept whole and shown as written.
 *
 * Every edit replaces only the characters it has to: one clause's span, or
 * the joiner between two. `flag(FLAG_X) == FALSE` stays spelled that way
 * until that clause is the one being changed.
 */

export type ClauseKind = 'flag' | 'defeated' | 'var'

export interface ClauseDraft {
  readonly kind: ClauseKind
  readonly subject: string
  /** For a flag or a trainer: that it is *not* set, or *not* beaten. */
  readonly negated: boolean
  /** For a variable: `==`, `!=`, `<`, `>`, `<=`, `>=`. */
  readonly operator: string
  readonly value: string
}

export interface Clause {
  readonly span: PorySpan
  /** Null when the form cannot edit it: a group, or something without a row. */
  readonly draft: ClauseDraft | null
  readonly node: PoryConditionNode
}

export interface FlatCondition {
  /** Null with a single clause. */
  readonly join: '&&' | '||' | null
  readonly clauses: readonly Clause[]
}

export const OPERATORS = ['==', '!=', '<', '>', '<=', '>='] as const

function draftOf(node: PoryConditionNode): ClauseDraft | null {
  if (node.kind === 'flag' || node.kind === 'defeated')
    return {
      kind: node.kind,
      subject: node.subject,
      negated: node.negated,
      operator: '==',
      value: ''
    }
  if (node.kind === 'var')
    return {
      kind: 'var',
      subject: node.subject,
      negated: false,
      operator: node.operator ?? '!=',
      value: node.operator === null ? '0' : (node.value ?? '')
    }
  return null
}

export function flattenCondition(condition: PoryConditionNode): FlatCondition {
  if (condition.kind !== 'and' && condition.kind !== 'or')
    return {
      join: null,
      clauses: [{ span: condition.span, draft: draftOf(condition), node: condition }]
    }
  const kind = condition.kind
  const leaves: PoryConditionNode[] = []
  const walk = (node: PoryConditionNode): void => {
    // A group written in parentheses is one clause, even of the same kind.
    if (node.kind === kind && !(node !== condition && isParenthesised(node))) {
      walk(node.left)
      walk(node.right)
    } else leaves.push(node)
  }
  walk(condition)
  return {
    join: kind === 'and' ? '&&' : '||',
    clauses: leaves.map((node) => ({ span: node.span, draft: draftOf(node), node }))
  }
}

// The parser gives a parenthesised group the span of its parentheses; the
// source is not at hand here, so that is read off the spans of its parts.
function isParenthesised(node: Extract<PoryConditionNode, { kind: 'and' | 'or' }>): boolean {
  return node.span.start < node.left.span.start || node.span.end > node.right.span.end
}

export function clauseText(draft: ClauseDraft): string {
  const subject = draft.subject.trim() || '0'
  if (draft.kind === 'var') return `var(${subject}) ${draft.operator} ${draft.value.trim() || '0'}`
  return `${draft.negated ? '!' : ''}${draft.kind}(${subject})`
}

export function replaceClause(source: string, clause: Clause, draft: ClauseDraft): string {
  return source.slice(0, clause.span.start) + clauseText(draft) + source.slice(clause.span.end)
}

/** A clause added at the end, joined as the others are (`&&` for the second). */
export function addClause(source: string, flat: FlatCondition, draft: ClauseDraft): string {
  const last = flat.clauses[flat.clauses.length - 1]
  const join = flat.join ?? '&&'
  return (
    source.slice(0, last.span.end) + ` ${join} ${clauseText(draft)}` + source.slice(last.span.end)
  )
}

/** A clause taken out with the joiner that tied it to its neighbour. */
export function removeClause(source: string, flat: FlatCondition, index: number): string {
  if (flat.clauses.length < 2) return source
  const clause = flat.clauses[index]
  if (index === 0)
    return source.slice(0, clause.span.start) + source.slice(flat.clauses[1].span.start)
  return source.slice(0, flat.clauses[index - 1].span.end) + source.slice(clause.span.end)
}

/** Every joiner between the clauses switched to `join`, and nothing else. */
export function setJoin(source: string, flat: FlatCondition, join: '&&' | '||'): string {
  let written = source
  for (let index = flat.clauses.length - 1; index > 0; index -= 1) {
    const from = flat.clauses[index - 1].span.end
    const to = flat.clauses[index].span.start
    written =
      written.slice(0, from) + written.slice(from, to).replace(/&&|\|\|/u, join) + written.slice(to)
  }
  return written
}

/** What a new clause starts as. */
export const NEW_CLAUSE: ClauseDraft = {
  kind: 'flag',
  subject: 'FLAG_',
  negated: false,
  operator: '==',
  value: ''
}
