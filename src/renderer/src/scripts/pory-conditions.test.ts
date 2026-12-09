import { parsePory, type PoryConditionNode } from '@gen3/rom-scripts'
import { describe, expect, it } from 'vitest'
import {
  addClause,
  clauseText,
  flattenCondition,
  NEW_CLAUSE,
  removeClause,
  replaceClause,
  setJoin
} from './pory-conditions'

const conditionOf = (source: string): PoryConditionNode => {
  const script = parsePory(source).statements[0]
  if (script.kind !== 'script') throw new Error('no script')
  const step = script.body.steps[0]
  if (step.kind !== 'if' || step.branches[0].condition === null) throw new Error('no if')
  return step.branches[0].condition
}

const SOURCE = `script S {
    if (!flag(FLAG_A) && var(VAR_B) >= 3 && flag(FLAG_D) == FALSE) {
        end
    }
}
`

describe('flattenCondition', () => {
  it('reads an && chain as clauses, keeping each one as written', () => {
    const flat = flattenCondition(conditionOf(SOURCE))
    expect(flat.join).toBe('&&')
    expect(flat.clauses.map((clause) => SOURCE.slice(clause.span.start, clause.span.end))).toEqual([
      '!flag(FLAG_A)',
      'var(VAR_B) >= 3',
      'flag(FLAG_D) == FALSE'
    ])
    expect(flat.clauses[0].draft).toMatchObject({ kind: 'flag', subject: 'FLAG_A', negated: true })
    expect(flat.clauses[1].draft).toMatchObject({ kind: 'var', operator: '>=', value: '3' })
  })

  it('keeps a parenthesised group of the other kind, and what it has no row for, whole', () => {
    const source =
      'script S {\n    if (var(VAR_X) < 2 || (flag(A) && flag(B)) || checkitem(ITEM_X)) {\n    }\n}\n'
    const flat = flattenCondition(conditionOf(source))
    expect(flat.join).toBe('||')
    expect(flat.clauses.map((clause) => clause.draft?.kind ?? null)).toEqual(['var', null, null])
  })
})

describe('condition edits', () => {
  const flat = flattenCondition(conditionOf(SOURCE))

  it('changes one clause and leaves the others exactly as written', () => {
    const edited = replaceClause(SOURCE, flat.clauses[1], {
      kind: 'var',
      subject: 'VAR_B',
      negated: false,
      operator: '==',
      value: '4'
    })
    expect(edited).toContain('if (!flag(FLAG_A) && var(VAR_B) == 4 && flag(FLAG_D) == FALSE)')
  })

  it('adds and removes a clause with its joiner', () => {
    const added = addClause(SOURCE, flat, { ...NEW_CLAUSE, kind: 'defeated', subject: 'TRAINER_C' })
    expect(added).toContain('flag(FLAG_D) == FALSE && defeated(TRAINER_C))')
    expect(removeClause(SOURCE, flat, 0)).toContain('if (var(VAR_B) >= 3 && flag(FLAG_D) == FALSE)')
    expect(removeClause(SOURCE, flat, 2)).toContain('if (!flag(FLAG_A) && var(VAR_B) >= 3)')
  })

  it('switches all of these to any of these', () => {
    expect(setJoin(SOURCE, flat, '||')).toContain(
      'if (!flag(FLAG_A) || var(VAR_B) >= 3 || flag(FLAG_D) == FALSE)'
    )
  })

  it('writes what poryscript reads', () => {
    expect(clauseText({ ...NEW_CLAUSE, subject: 'FLAG_X', negated: true })).toBe('!flag(FLAG_X)')
    const edited = addClause(SOURCE, flat, { ...NEW_CLAUSE, subject: 'FLAG_E' })
    // Parsed back, the edit is one more clause of the same chain.
    expect(flattenCondition(conditionOf(edited)).clauses).toHaveLength(4)
  })
})
