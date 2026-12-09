import type { PoryConditionNode } from '@gen3/rom-scripts'
import React from 'react'
import {
  addClause,
  flattenCondition,
  NEW_CLAUSE,
  OPERATORS,
  removeClause,
  replaceClause,
  setJoin,
  type ClauseDraft
} from './pory-conditions'
import { familyListId } from './pory-lists'

/**
 * A condition as rows: *flag … is set*, *trainer … is beaten*, *variable …
 * is at least …* — joined by *all of these* or *any of these*. Every change
 * is written into the file where that clause is, and nowhere else; a clause
 * the rows cannot show (a group, a `checkitem(...)`) is listed as written,
 * and edited in Source.
 */

type Choice = 'flag-set' | 'flag-unset' | 'var' | 'beaten' | 'unbeaten'

const CHOICES: readonly { readonly value: Choice; readonly label: string }[] = [
  { value: 'flag-set', label: 'flag is set' },
  { value: 'flag-unset', label: 'flag is not set' },
  { value: 'var', label: 'variable' },
  { value: 'beaten', label: 'trainer is beaten' },
  { value: 'unbeaten', label: 'trainer is not beaten' }
]

const OPERATOR_WORDS: Readonly<Record<string, string>> = {
  '==': 'is',
  '!=': 'is not',
  '<': 'is below',
  '>': 'is above',
  '<=': 'is at most',
  '>=': 'is at least'
}

const PREFIX: Readonly<Record<ClauseDraft['kind'], string>> = {
  flag: 'FLAG_',
  var: 'VAR_',
  defeated: 'TRAINER_'
}

function choiceOf(draft: ClauseDraft): Choice {
  if (draft.kind === 'var') return 'var'
  if (draft.kind === 'flag') return draft.negated ? 'flag-unset' : 'flag-set'
  return draft.negated ? 'unbeaten' : 'beaten'
}

/** A clause turned into another kind, keeping its name when it still fits. */
function withChoice(draft: ClauseDraft, choice: Choice): ClauseDraft {
  const kind: ClauseDraft['kind'] =
    choice === 'var'
      ? 'var'
      : choice === 'flag-set' || choice === 'flag-unset'
        ? 'flag'
        : 'defeated'
  const subject = draft.subject.startsWith(PREFIX[kind]) ? draft.subject : PREFIX[kind]
  return {
    ...draft,
    kind,
    subject,
    negated: choice === 'flag-unset' || choice === 'unbeaten',
    operator: draft.operator || '==',
    value: kind === 'var' ? draft.value || '0' : ''
  }
}

export function ConditionEditor({
  condition,
  source,
  families,
  onChange
}: {
  readonly condition: PoryConditionNode
  readonly source: string
  /** The project's constants by family, to say when a name is not declared. */
  readonly families: ReadonlyMap<string, ReadonlySet<string>>
  readonly onChange: (next: string) => void
}): React.JSX.Element {
  const flat = flattenCondition(condition)
  return (
    <div className="pory-condition">
      {flat.clauses.length > 1 ? (
        <div className="pory-condition__join" role="radiogroup" aria-label="How the rows combine">
          {(['&&', '||'] as const).map((join) => (
            <button
              aria-checked={flat.join === join}
              className={flat.join === join ? 'is-active' : undefined}
              key={join}
              onClick={() => flat.join !== join && onChange(setJoin(source, flat, join))}
              role="radio"
              type="button"
            >
              {join === '&&' ? 'All of these' : 'Any of these'}
            </button>
          ))}
        </div>
      ) : null}
      <ol className="pory-condition__rows">
        {flat.clauses.map((clause, index) => {
          const draft = clause.draft
          const remove =
            flat.clauses.length > 1 ? (
              <button
                aria-label="Remove this row"
                className="pory-condition__remove"
                onClick={() => onChange(removeClause(source, flat, index))}
                type="button"
              >
                ✕
              </button>
            ) : null
          if (draft === null) {
            return (
              <li className="pory-condition__row is-written" key={index}>
                <code>{source.slice(clause.span.start, clause.span.end)}</code>
                <span className="pory-condition__note">edited in Source</span>
                {remove}
              </li>
            )
          }
          const set = (next: ClauseDraft): void => onChange(replaceClause(source, clause, next))
          const family = families.get(PREFIX[draft.kind])
          const unknown =
            family !== undefined &&
            draft.subject.startsWith(PREFIX[draft.kind]) &&
            draft.subject.length > PREFIX[draft.kind].length &&
            !family.has(draft.subject)
          return (
            <li className="pory-condition__row" key={index}>
              <select
                aria-label="What to check"
                onChange={(event) => set(withChoice(draft, event.target.value as Choice))}
                value={choiceOf(draft)}
              >
                {CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </select>
              <input
                aria-label="Which"
                list={familyListId(PREFIX[draft.kind])}
                onChange={(event) => set({ ...draft, subject: event.target.value })}
                spellCheck={false}
                value={draft.subject}
              />
              {draft.kind === 'var' ? (
                <>
                  <select
                    aria-label="Compared how"
                    onChange={(event) => set({ ...draft, operator: event.target.value })}
                    value={draft.operator}
                  >
                    {OPERATORS.map((operator) => (
                      <option key={operator} value={operator}>
                        {OPERATOR_WORDS[operator]}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Value"
                    className="pory-condition__value"
                    onChange={(event) => set({ ...draft, value: event.target.value })}
                    spellCheck={false}
                    value={draft.value}
                  />
                </>
              ) : null}
              {unknown ? (
                <span className="pory-step__unknown">not declared in this project</span>
              ) : null}
              {remove}
            </li>
          )
        })}
      </ol>
      <button
        className="pory-condition__add"
        onClick={() => onChange(addClause(source, flat, NEW_CLAUSE))}
        type="button"
      >
        + Add a condition
      </button>
    </div>
  )
}
