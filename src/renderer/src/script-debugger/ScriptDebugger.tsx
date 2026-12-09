import type { ScriptView } from '@gen3/contracts'
import React from 'react'
import { requireStudioApi } from '@renderer/studio-api'
import { EventContextPreview } from './EventContextPreview'
import { EventSourcePicker, type EventScriptSource } from './EventSourcePicker'
import { mapLabel } from '../map/map-identity'
import {
  collectStateReferences,
  debugScript,
  type DebuggerState,
  type ScriptStateReference
} from './script-debugger-model'

interface StateFact {
  readonly id: number
  readonly value: number
}

function numberFrom(text: string): number | null {
  const trimmed = text.trim()
  if (!/^(?:0x[0-9a-f]+|\d+)$/iu.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) && value >= 0 && value <= 0xffff ? value : null
}

function statementText(statement: ScriptView['blocks'][number]['statements'][number]): string {
  return `${statement.mnemonic}${statement.args.length ? ` ${statement.args.map((arg) => arg.text).join(', ')}` : ''}`
}

export function ScriptDebugger({
  sessionId,
  documentVersion
}: {
  readonly sessionId: string | null
  readonly documentVersion: number
}): React.JSX.Element {
  const [source, setSource] = React.useState<EventScriptSource | null>(null)
  const [answer, setAnswer] = React.useState<{
    readonly pointer: number
    readonly view: ScriptView | null
    readonly error: string
  } | null>(null)
  const [flags, setFlags] = React.useState<StateFact[]>([])
  const [variables, setVariables] = React.useState<StateFact[]>([])

  React.useEffect(() => {
    if (!sessionId || !source) return
    let live = true
    requireStudioApi()
      .readScript(sessionId, source.pointer)
      .then((view) => {
        if (live) setAnswer({ pointer: source.pointer, view, error: '' })
      })
      .catch((cause: unknown) => {
        if (live)
          setAnswer({
            pointer: source.pointer,
            view: null,
            error: cause instanceof Error ? cause.message : String(cause)
          })
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId, source])

  const view = answer !== null && answer.pointer === source?.pointer ? answer.view : null
  const state: DebuggerState = {
    flags: Object.fromEntries(flags.map((fact) => [fact.id, fact.value !== 0])),
    variables: Object.fromEntries(variables.map((fact) => [fact.id, fact.value]))
  }
  const result = view ? debugScript(view, state) : null
  const references = view ? collectStateReferences(view) : { flags: [], variables: [] }
  const byLabel = new Map(view?.blocks.map((block) => [block.label, block]) ?? [])

  return (
    <div className="event-workbench script-debugger">
      <header className="event-workbench-hero">
        <div>
          <span className="overview-kicker">State-aware execution</span>
          <h1>Script Debugger</h1>
        </div>
        <p>
          Choose a real event, supply only the game state you care about, and see which path is
          proven, impossible, or still genuinely unknown.
        </p>
      </header>
      <EventSourcePicker
        documentVersion={documentVersion}
        onChange={setSource}
        sessionId={sessionId}
      />
      {!source ? (
        <section className="workbench-welcome">
          <strong>Start with an event.</strong>
          <p>
            The debugger reads its complete reachable script graph; it never executes native
            specials or guesses their results.
          </p>
        </section>
      ) : null}
      {source ? (
        <div className="debugger-layout">
          <aside className="debugger-state-panel">
            <EventContextPreview source={source} />
            <span className="overview-kicker">Hypothetical state</span>
            <h2>What is true?</h2>
            <ReferencedState
              flags={flags}
              onFlagsChange={setFlags}
              onVariablesChange={setVariables}
              references={references}
              variables={variables}
            />
            <FactEditor
              facts={flags}
              hiddenIds={references.flags.map((reference) => reference.id)}
              kind="flag"
              onChange={setFlags}
            />
            <FactEditor
              facts={variables}
              hiddenIds={references.variables.map((reference) => reference.id)}
              kind="variable"
              onChange={setVariables}
            />
            <p className="workbench-note">
              Omitted facts stay unknown. Script mutations such as setflag and setvar are carried
              forward automatically.
            </p>
          </aside>
          <main className="debugger-flow">
            <div className="workbench-section-head">
              <div>
                <span className="overview-kicker">
                  {mapLabel(source.map)} · {source.title}
                </span>
                <h2>Reachable flow</h2>
              </div>
              <span className="debugger-legend">
                <i className="is-taken" /> proven <i className="is-possible" /> possible{' '}
                <i className="is-unreached" /> excluded
              </span>
            </div>
            {answer?.pointer === source.pointer && answer.error ? (
              <p className="workbench-error">{answer.error}</p>
            ) : null}
            {!view ? <p className="workbench-note">Decoding script graph…</p> : null}
            {view?.status === 'unavailable' ? (
              <p className="workbench-error">{view.reason}</p>
            ) : null}
            {result?.missingFacts.length ? (
              <div className="debugger-missing">
                <strong>Why paths are still possible</strong>
                {result.missingFacts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </div>
            ) : null}
            <div className="debugger-blocks">
              {result?.blocks.map((block) => {
                const sourceBlock = byLabel.get(block.label)
                return (
                  <article
                    className={`debugger-block debugger-block--${block.certainty}`}
                    key={block.label}
                  >
                    <header>
                      <strong>@{block.label}</strong>
                      <span>{block.certainty}</span>
                    </header>
                    <small>{block.explanation}</small>
                    {sourceBlock?.statements.map((statement) => (
                      <code key={statement.id}>{statementText(statement)}</code>
                    ))}
                    {result.edges
                      .filter((edge) => edge.from === block.label)
                      .map((edge, index) => (
                        <div
                          className={`debugger-edge debugger-edge--${edge.certainty}`}
                          key={`${edge.kind}:${edge.to}:${index}`}
                        >
                          <span>{edge.kind}</span>
                          <b>→ {edge.to ? `@${edge.to}` : 'outside graph'}</b>
                          <small>{edge.explanation}</small>
                        </div>
                      ))}
                  </article>
                )
              })}
            </div>
          </main>
        </div>
      ) : null}
    </div>
  )
}

function ReferencedState({
  references,
  flags,
  variables,
  onFlagsChange,
  onVariablesChange
}: {
  readonly references: {
    readonly flags: readonly ScriptStateReference[]
    readonly variables: readonly ScriptStateReference[]
  }
  readonly flags: readonly StateFact[]
  readonly variables: readonly StateFact[]
  readonly onFlagsChange: (facts: StateFact[]) => void
  readonly onVariablesChange: (facts: StateFact[]) => void
}): React.JSX.Element | null {
  if (references.flags.length === 0 && references.variables.length === 0) return null
  const setFlag = (id: number, value: boolean | null): void =>
    onFlagsChange([
      ...flags.filter((fact) => fact.id !== id),
      ...(value === null ? [] : [{ id, value: Number(value) }])
    ])
  return (
    <section className="debugger-referenced-state">
      <h3>Used by this script</h3>
      {references.flags.map((reference) => {
        const known = flags.find((fact) => fact.id === reference.id)?.value
        return (
          <div className="debugger-reference" key={`flag:${reference.id}`}>
            <code>{reference.label}</code>
            <div aria-label={`${reference.label} value`} role="group">
              <button
                className={known === undefined ? 'is-active' : ''}
                onClick={() => setFlag(reference.id, null)}
                type="button"
              >
                ?
              </button>
              <button
                className={known === 0 ? 'is-active' : ''}
                onClick={() => setFlag(reference.id, false)}
                type="button"
              >
                Clear
              </button>
              <button
                className={known === 1 ? 'is-active' : ''}
                onClick={() => setFlag(reference.id, true)}
                type="button"
              >
                Set
              </button>
            </div>
          </div>
        )
      })}
      {references.variables.map((reference) => {
        const known = variables.find((fact) => fact.id === reference.id)?.value
        return (
          <div className="debugger-reference" key={`variable:${reference.id}`}>
            <code>{reference.label}</code>
            <input
              aria-label={`${reference.label} hypothetical value`}
              max={0xffff}
              min={0}
              onChange={(event) => {
                const next = event.target.value === '' ? null : Number(event.target.value)
                onVariablesChange([
                  ...variables.filter((fact) => fact.id !== reference.id),
                  ...(next === null || !Number.isInteger(next) || next < 0 || next > 0xffff
                    ? []
                    : [{ id: reference.id, value: next }])
                ])
              }}
              placeholder="Unknown"
              type="number"
              value={known ?? ''}
            />
          </div>
        )
      })}
    </section>
  )
}

function FactEditor({
  kind,
  facts,
  hiddenIds,
  onChange
}: {
  readonly kind: 'flag' | 'variable'
  readonly facts: readonly StateFact[]
  readonly hiddenIds: readonly number[]
  readonly onChange: (facts: StateFact[]) => void
}): React.JSX.Element {
  const [idText, setIdText] = React.useState('')
  const [valueText, setValueText] = React.useState(kind === 'flag' ? '1' : '0')
  const add = (): void => {
    const id = numberFrom(idText)
    const value = numberFrom(valueText)
    if (id === null || value === null) return
    onChange([
      ...facts.filter((fact) => fact.id !== id),
      { id, value: kind === 'flag' ? Number(value !== 0) : value }
    ])
    setIdText('')
  }
  return (
    <section className="debugger-facts">
      <h3>Add another {kind}</h3>
      {facts
        .filter((fact) => !hiddenIds.includes(fact.id))
        .map((fact) => (
          <div className="debugger-fact" key={fact.id}>
            <code>0x{fact.id.toString(16).toUpperCase()}</code>
            {kind === 'flag' ? (
              <button
                onClick={() =>
                  onChange(
                    facts.map((entry) =>
                      entry.id === fact.id ? { ...entry, value: entry.value ? 0 : 1 } : entry
                    )
                  )
                }
                type="button"
              >
                {fact.value ? 'Set' : 'Clear'}
              </button>
            ) : (
              <input
                aria-label={`Variable ${fact.id} value`}
                onChange={(event) => {
                  const value = numberFrom(event.target.value)
                  if (value !== null)
                    onChange(
                      facts.map((entry) => (entry.id === fact.id ? { ...entry, value } : entry))
                    )
                }}
                value={fact.value}
              />
            )}
            <button
              aria-label={`Remove ${kind}`}
              onClick={() => onChange(facts.filter((entry) => entry.id !== fact.id))}
              type="button"
            >
              ×
            </button>
          </div>
        ))}
      <div className="debugger-fact-add">
        <input
          aria-label={`${kind} id`}
          onChange={(event) => setIdText(event.target.value)}
          placeholder="0x4001"
          value={idText}
        />
        {kind === 'variable' ? (
          <input
            aria-label="variable value"
            onChange={(event) => setValueText(event.target.value)}
            placeholder="value"
            value={valueText}
          />
        ) : null}
        <button onClick={add} type="button">
          Add
        </button>
      </div>
    </section>
  )
}
