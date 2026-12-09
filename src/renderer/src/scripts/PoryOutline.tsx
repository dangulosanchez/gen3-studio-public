import type { ProjectScriptVocabularyView } from '@gen3/contracts'
import {
  parsePory,
  type PoryBlock,
  type PoryConditionNode,
  type PoryStep,
  type PoryTopLevelNode
} from '@gen3/rom-scripts'
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ProjectDialogueEditor } from '../dialogue-creator/ProjectDialogueEditor'
import { MovementEditor } from './MovementEditor'
import { ScriptPlayer } from './ScriptPlayer'
import { ConditionEditor } from './ConditionEditor'
import { MapScriptsEditor } from './MapScriptsEditor'
import { familyListId } from './pory-lists'
import { fileLabels } from './pory-names'
import { useProjectScriptLabels } from './use-project-script-labels'
import { parseMoves, replaceMovementBlock, replaceMoves } from './pory-movement'
import type { ProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import {
  describeCondition,
  describeStep,
  insertInCase,
  insertStep,
  labelsOf,
  moveStep,
  removeStep,
  STEP_TEMPLATES,
  parameterKind,
  replaceArgument,
  replaceStepText,
  stepTexts,
  textBlockWords,
  textBlocksOf,
  type ParameterKind,
  type StepTemplate,
  type StepText
} from './pory-outline'

/**
 * A map's scripts as the steps they take.
 *
 * The same draft the Source view edits, read by `parsePory` and shown as what
 * each step does — *Says …*, *If FLAG_X is set*, *Gives 2 × ITEM_POTION*,
 * *Moves the player: walk up ×2* — with branches nested under the condition
 * that chooses them. It is a view and an editor over the text, never a
 * second copy: every change made here is a splice of the characters one step
 * occupies, so the Source view, the compiler check and `git diff` see exactly
 * what was changed and nothing else.
 *
 * What a person does most is change what somebody says, so a step that shows
 * words opens into the dialogue editor — box, row and width beside each line,
 * Enter choosing the break — wherever those words are written: inline, in
 * `format()`, or in a `text` block the step names.
 *
 * A file being typed in Source is often broken somewhere; the outline shows
 * everything it can still read and says where it stopped understanding.
 */
export function PoryOutline({
  value,
  onChange,
  metrics,
  sessionId,
  focusLabel = null,
  only = null,
  onShowSource,
  onGoTo = null,
  vocabulary = null
}: {
  readonly value: string
  readonly onChange: (next: string) => void
  readonly metrics: ProjectTextMetrics | null
  readonly sessionId: string | null
  /** The script the workspace was opened on, scrolled to and marked. */
  readonly focusLabel?: string | null
  /**
   * The one declaration chosen in the navigator: only it is shown — a
   * script with the movements it applies, a text's words, a movement's path.
   * Null shows the whole file.
   */
  readonly only?: string | null
  /** Switch to Source with the caret at this offset. */
  readonly onShowSource: (offset: number) => void
  /** Open what a step goes to or applies, wherever it is declared. */
  readonly onGoTo?: ((label: string) => void) | null
  /** The project's names and command signatures, for the step forms. */
  readonly vocabulary?: ProjectScriptVocabularyView | null
}): React.JSX.Element {
  const file = useMemo(() => parsePory(value), [value])
  const blocks = useMemo(() => textBlocksOf(file), [file])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  /** The script being played, if any: one at a time, under its own name. */
  const [playing, setPlaying] = useState<string | null>(null)
  // Scrolled to once per label, when its section first exists: the draft
  // arrives after the workspace opens, so an effect keyed on the label alone
  // ran while there was nothing yet to scroll to.
  const scrolledTo = useRef<string | null>(null)
  const focusRef = useCallback(
    (node: HTMLElement | null): void => {
      if (node === null || focusLabel === null || scrolledTo.current === focusLabel) return
      scrolledTo.current = focusLabel
      node.scrollIntoView({ block: 'start' })
    },
    [focusLabel]
  )

  const chosen =
    only === null
      ? null
      : (file.statements.find(
          (statement) =>
            statement.kind !== 'raw' &&
            statement.kind !== 'const' &&
            statement.kind !== 'comment' &&
            statement.name === only
        ) ?? null)
  const scripts = file.statements.filter(
    (statement): statement is Extract<PoryTopLevelNode, { kind: 'script' }> =>
      statement.kind === 'script' && (only === null || statement.name === only)
  )
  // Script labels inside `raw` blocks — not data labels (`_Text_`, `_Movement_`),
  // which are what those scripts name rather than things a person runs.
  const rawLabels = useMemo(() => {
    const found: { name: string; offset: number }[] = []
    for (const statement of file.statements) {
      if (statement.kind !== 'raw') continue
      const body = value.slice(statement.span.start, statement.span.end)
      for (const match of body.matchAll(/^([A-Za-z_]\w*)::?[ \t]*$/gmu)) {
        if (/_(?:Text|Movement|Mart|Items?)_/u.test(match[1])) continue
        found.push({ name: match[1], offset: statement.span.start + (match.index ?? 0) })
      }
    }
    return found
  }, [file, value])
  const reveal = (key: string): void => setExpanded(new Set([key]))
  const toggle = (key: string): void =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const labels = useMemo(() => labelsOf(file), [file])
  const projectLabels = useProjectScriptLabels(sessionId)
  const knownLabels = useMemo(() => {
    const known = new Set(fileLabels(value))
    for (const label of projectLabels ?? []) known.add(label)
    return projectLabels === null ? null : known
  }, [projectLabels, value])
  const movements = useMemo(
    () =>
      new Map(
        file.statements
          .filter(
            (statement): statement is Extract<PoryTopLevelNode, { kind: 'movement' }> =>
              statement.kind === 'movement'
          )
          .map((statement) => [statement.name, statement])
      ),
    [file]
  )
  // With one script chosen, the movements it applies come with it: editing
  // where somebody walks is part of editing the scene.
  const shownMovements = useMemo(() => {
    if (only === null) return [...movements.values()]
    if (chosen?.kind === 'movement') return [chosen]
    if (chosen?.kind !== 'script') return []
    const applied = new Set<string>()
    const walk = (steps: readonly PoryStep[]): void => {
      for (const step of steps) {
        if (step.kind === 'command' && step.name === 'applymovement') {
          const target = step.args[1]
          if (target?.kind === 'value') applied.add(target.text)
        }
        if (step.kind === 'if') step.branches.forEach((branch) => walk(branch.body.steps))
        if (step.kind === 'while' || step.kind === 'do-while') walk(step.body.steps)
        if (step.kind === 'switch') step.cases.forEach((entry) => walk(entry.steps))
      }
    }
    walk(chosen.body.steps)
    return [...movements.values()].filter((block) => applied.has(block.name))
  }, [only, chosen, movements])
  const signatures = useMemo(
    () => new Map((vocabulary?.signatures ?? []).map((entry) => [entry.command, entry])),
    [vocabulary]
  )
  const families = useMemo(
    () =>
      new Map((vocabulary?.constants ?? []).map((entry) => [entry.prefix, new Set(entry.names)])),
    [vocabulary]
  )
  // Twenty-odd thousand options: built once per list of labels, and the same
  // element handed back on every keystroke, so React does not walk them again.
  const fileScripts = labels.scripts.join('\n')
  const scriptLabelList = useMemo(
    () => (
      <datalist id="pory-outline-script-labels">
        {[...new Set([...fileScripts.split('\n'), ...(projectLabels ?? [])])]
          .filter(Boolean)
          .map((name) => (
            <option key={name} value={name} />
          ))}
      </datalist>
    ),
    [fileScripts, projectLabels]
  )
  const context: StepContext = {
    source: value,
    blocks,
    expanded,
    toggle,
    reveal,
    onChange,
    metrics,
    sessionId,
    onShowSource,
    signatures,
    families,
    labels,
    movements,
    movementActions: vocabulary?.movementActions ?? [],
    knownLabels,
    onGoTo
  }

  return (
    <div className="pory-outline">
      {/* One list per family, shared by every field that picks from it. */}
      {(vocabulary?.constants ?? []).map((family) => (
        <datalist id={familyListId(family.prefix)} key={family.prefix}>
          {family.names.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ))}
      {scriptLabelList}
      <datalist id="pory-outline-movement-labels">
        {labels.movements.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {file.problems.length > 0 ? (
        <p className="pory-outline__problem">
          {file.problems.length === 1 ? 'One place' : `${file.problems.length} places`} in this file
          could not be read as poryscript, so the outline stops short there.{' '}
          <button
            className="button button--quiet"
            onClick={() => onShowSource(file.problems[0].offset)}
            type="button"
          >
            Show it: {file.problems[0].message}
          </button>
        </p>
      ) : null}
      {only === null && scripts.length === 0 ? (
        <p className="crud-command-note">This map declares no scripts yet.</p>
      ) : null}
      {only !== null && chosen === null ? (
        <p className="crud-command-note">
          {rawLabels.some((label) => label.name === only) ? (
            <>
              {only} is still the assembly a conversion carried over, so it has no steps here yet.{' '}
              <button
                className="button button--quiet"
                onClick={() =>
                  onShowSource(rawLabels.find((label) => label.name === only)?.offset ?? 0)
                }
                type="button"
              >
                Edit it in Source
              </button>
            </>
          ) : (
            `${only} is not in this file any more.`
          )}
        </p>
      ) : null}
      {chosen?.kind === 'text' ? <TextSection block={chosen} context={context} /> : null}
      {chosen?.kind === 'mapscripts' ? (
        <MapScriptsEditor
          onChange={onChange}
          onGoTo={onGoTo}
          onShowSource={onShowSource}
          source={value}
          span={chosen.span}
          types={families.has('MAP_SCRIPT_') ? [...(families.get('MAP_SCRIPT_') ?? [])] : []}
        />
      ) : null}
      {chosen?.kind === 'mart' ? (
        <p className="crud-command-note">
          A mart’s item list is edited in Source.{' '}
          <button
            className="button button--quiet"
            onClick={() => onShowSource(chosen.span.start)}
            type="button"
          >
            Edit it in Source
          </button>
        </p>
      ) : null}
      {scripts.map((script) => {
        const isFocus = script.name === focusLabel
        return (
          <section
            className={isFocus ? 'pory-outline__script is-focus' : 'pory-outline__script'}
            data-script={script.name}
            key={script.name}
            ref={isFocus ? focusRef : undefined}
          >
            <header className="pory-outline__script-head">
              {/* Chosen on its own, its name is already the heading above. */}
              {only === null ? (
                <span className="pory-outline__script-name">{script.name}</span>
              ) : (
                <span className="pory-outline__script-role">Steps</span>
              )}
              {script.scope === 'local' ? <span className="pory-outline__chip">local</span> : null}
              <button
                aria-pressed={playing === script.name}
                className="button button--quiet pory-outline__play"
                onClick={() => setPlaying(playing === script.name ? null : script.name)}
                title="Play this script here: its boxes, its questions and what it does"
                type="button"
              >
                ▶ Play
              </button>
              <button
                className="button button--quiet pory-outline__source"
                onClick={() => onShowSource(script.span.start)}
                title="Show this script in Source"
                type="button"
              >
                Source
              </button>
            </header>
            {playing === script.name ? (
              <ScriptPlayer
                entry={script.name}
                metrics={metrics}
                onClose={() => setPlaying(null)}
                onShowSource={onShowSource}
                sessionId={sessionId}
                source={value}
              />
            ) : null}
            <Steps block={script.body} context={context} path={script.name} />
          </section>
        )
      })}
      {shownMovements.length > 0 ? (
        <section className="pory-outline__script pory-outline__movements">
          <header className="pory-outline__script-head">
            <span className="pory-outline__script-name">
              {chosen?.kind === 'script' ? 'Movements it applies' : 'Movements'}
            </span>
            <span className="pory-outline__chip">{shownMovements.length}</span>
          </header>
          {shownMovements.map((block) => (
            <div className="pory-outline__movement" key={block.name}>
              <div className="pory-step__line">
                <code className="pory-step__subject">{block.name}</code>
                <SourceButton onClick={() => onShowSource(block.span.start)} />
              </div>
              <MovementEditor
                actions={vocabulary?.movementActions ?? []}
                onChange={(next) => onChange(replaceMovementBlock(value, block, next))}
                steps={block.steps.map((entry) => ({ name: entry.name, count: entry.count }))}
              />
            </div>
          ))}
        </section>
      ) : null}
      {only === null && rawLabels.length > 0 ? (
        <section className="pory-outline__script pory-outline__raw">
          <header className="pory-outline__script-head">
            <span className="pory-outline__script-name">Still in assembly</span>
            <span className="pory-outline__chip">raw</span>
          </header>
          <p className="crud-command-note">
            These are kept as the assembly a conversion carried over, so they have no steps here
            yet; what they say is edited from the map, and each opens in Source.
          </p>
          <div className="pory-outline__raw-labels">
            {rawLabels.map((label) => (
              <button
                className="button button--quiet"
                key={label.offset}
                onClick={() => onShowSource(label.offset)}
                type="button"
              >
                {label.name}
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}

interface StepContext {
  readonly source: string
  readonly blocks: ReturnType<typeof textBlocksOf>
  readonly expanded: ReadonlySet<string>
  readonly toggle: (key: string) => void
  /** Opens one step and closes the rest: indices move when steps are added. */
  readonly reveal: (key: string) => void
  readonly onChange: (next: string) => void
  readonly metrics: ProjectTextMetrics | null
  readonly sessionId: string | null
  readonly onShowSource: (offset: number) => void
  readonly signatures: ReadonlyMap<string, Signature>
  /** Every constant the project declares, by family, for pickers and checks. */
  readonly families: ReadonlyMap<string, ReadonlySet<string>>
  readonly labels: ReturnType<typeof labelsOf>
  /** The file's `movement` blocks, by name, for a step that applies one. */
  readonly movements: ReadonlyMap<string, Extract<PoryTopLevelNode, { kind: 'movement' }>>
  readonly movementActions: readonly string[]
  /** Every label the file and project declare; null until the project's arrive. */
  readonly knownLabels: ReadonlySet<string> | null
  readonly onGoTo: ((label: string) => void) | null
}

/** What each kind of message box does, in the words a form offers it with. */
const MSGBOX_WORDS: Readonly<Record<string, string>> = {
  MSGBOX_NPC: 'A person talks (faces you, then lets go)',
  MSGBOX_SIGN: 'A sign',
  MSGBOX_DEFAULT: 'Just the box',
  MSGBOX_YESNO: 'Asks yes or no',
  MSGBOX_AUTOCLOSE: 'Closes by itself',
  MSGBOX_GETPOINTS: 'Points (Battle Frontier)'
}

/** The label a step goes to or applies, when it names one: what go-to opens. */
function stepTarget(step: PoryStep): string | null {
  if (step.kind !== 'command') return null
  const last = step.args[step.args.length - 1]
  if (/^(goto|call)(_if_\w+)?$/u.test(step.name))
    return last?.kind === 'value' && /^[A-Za-z_]\w*$/u.test(last.text) ? last.text : null
  if (step.name === 'applymovement') {
    const block = step.args[1]
    return block?.kind === 'value' && /^[A-Za-z_]\w*$/u.test(block.text) ? block.text : null
  }
  return null
}

type Signature = NonNullable<ProjectScriptVocabularyView['signatures']>[number]

function Steps({
  block,
  context,
  path,
  empty = 'Nothing happens here.'
}: {
  /** A braced block, or a `switch` case (which has a colon where the brace would be). */
  readonly block: PoryBlock | { readonly steps: readonly PoryStep[]; readonly colon: number }
  readonly context: StepContext
  readonly path: string
  /** What an empty block says: a case with no steps falls through. */
  readonly empty?: string
}): React.JSX.Element {
  const add = (template: StepTemplate): void => {
    const at = insertionPoint(block.steps)
    const { source } =
      'colon' in block
        ? insertInCase(context.source, block, at, template.text)
        : insertStep(context.source, block, at, template.text)
    context.onChange(source)
    // The new step opens, so its placeholders are the first thing changed.
    context.reveal(`${path}/${at}`)
  }
  return (
    <>
      {block.steps.length === 0 ? (
        <p className="pory-outline__empty">{empty}</p>
      ) : (
        <ol className="pory-outline__steps">
          {block.steps.map((step, index) => (
            <Step
              context={context}
              index={index}
              key={`${path}/${index}`}
              path={`${path}/${index}`}
              siblings={block.steps}
              step={step}
            />
          ))}
        </ol>
      )}
      <AddStep onAdd={add} />
    </>
  )
}

/** Steps that finish a script: nothing written after them runs. */
const FINISHING = new Set(['end', 'return', 'release', 'releaseall', 'goto'])

/**
 * Where "Add a step" puts it: before the steps that finish the block, since
 * a step after `release` and `end` is a step nobody will ever see run.
 */
function insertionPoint(steps: readonly PoryStep[]): number {
  let at = steps.length
  while (at > 0) {
    const step = steps[at - 1]
    if (step.kind !== 'command' || !FINISHING.has(step.name)) break
    at -= 1
  }
  return at
}

/** "Add a step": what a person reaches for, as a short menu. */
function AddStep({
  onAdd
}: {
  readonly onAdd: (template: StepTemplate) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="pory-add">
      <button
        aria-expanded={open}
        className="pory-add__button"
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        + Add a step
      </button>
      {open ? (
        <ul className="pory-add__menu" role="menu">
          {STEP_TEMPLATES.map((template) => (
            <li key={template.id} role="none">
              <button
                onClick={() => {
                  setOpen(false)
                  onAdd(template)
                }}
                role="menuitem"
                type="button"
              >
                <span className="pory-add__label">{template.label}</span>
                <span className="pory-add__description">{template.description}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Step({
  step,
  context,
  path,
  index,
  siblings
}: {
  readonly step: PoryStep
  readonly context: StepContext
  readonly path: string
  readonly index: number
  /** The steps of its block, when it can be moved and removed. */
  readonly siblings: readonly PoryStep[] | null
}): React.JSX.Element {
  const actions =
    siblings === null ? null : (
      <StepActions
        canDown={index < siblings.length - 1}
        canUp={index > 0}
        onDown={() => context.onChange(moveStep(context.source, siblings, index, 1))}
        onRemove={() => context.onChange(removeStep(context.source, step))}
        onUp={() => context.onChange(moveStep(context.source, siblings, index, -1))}
      />
    )
  const description = describeStep(step)
  const texts = stepTexts(context.source, step, context.blocks)
  const open = context.expanded.has(path)
  const showSource = (event: React.MouseEvent): void => {
    event.stopPropagation()
    context.onShowSource(step.span.start)
  }

  if (step.kind === 'if') {
    return (
      <li className="pory-step is-flow">
        {step.branches.map((branch, index) => (
          <div className="pory-step__branch" key={index}>
            <ConditionLine
              condition={branch.condition}
              context={context}
              openKey={`${path}/${index}/when`}
              tail={
                <>
                  <SourceButton onClick={showSource} />
                  {index === 0 ? actions : null}
                </>
              }
              verb={
                branch.keyword === 'if'
                  ? 'If'
                  : branch.keyword === 'elif'
                    ? 'Otherwise, if'
                    : 'Otherwise'
              }
            />
            <Steps block={branch.body} context={context} path={`${path}/${index}`} />
          </div>
        ))}
      </li>
    )
  }
  if (step.kind === 'switch') {
    return (
      <li className="pory-step is-flow">
        <div className="pory-step__line">
          <span className="pory-step__verb">{description.verb}</span>
          <code className="pory-step__subject">{description.subject}</code>
          <SourceButton onClick={showSource} />
          {actions}
        </div>
        {step.cases.map((entry, index) => (
          <div className="pory-step__branch" key={index}>
            <div className="pory-step__line">
              <span className="pory-step__verb">
                {entry.value === null ? 'Otherwise' : 'When it is'}
              </span>
              {entry.value === null ? null : (
                <code className="pory-step__subject">{entry.value}</code>
              )}
            </div>
            <Steps
              block={entry}
              context={context}
              empty={
                index < step.cases.length - 1
                  ? 'Falls through to the next.'
                  : 'Nothing happens here.'
              }
              path={`${path}/${index}`}
            />
          </div>
        ))}
      </li>
    )
  }
  if (step.kind === 'while' || step.kind === 'do-while') {
    return (
      <li className="pory-step is-flow">
        <ConditionLine
          condition={step.condition}
          context={context}
          fallback={description.subject}
          openKey={`${path}/when`}
          tail={
            <>
              <SourceButton onClick={showSource} />
              {actions}
            </>
          }
          verb={description.verb}
        />
        <Steps block={step.body} context={context} path={path} />
      </li>
    )
  }

  const signature = step.kind === 'command' ? context.signatures.get(step.name) : undefined
  const formFields =
    step.kind === 'command' && signature !== undefined
      ? signature.parameters
          .map((parameter, index) => ({
            parameter,
            index,
            kind: parameterKind(step.name, parameter)
          }))
          .filter((field) => field.kind.kind !== 'text')
      : []
  const hasWords = texts.length > 0 || formFields.length > 0
  return (
    <li className={`pory-step is-${description.tone}${open ? ' is-open' : ''}`}>
      <div
        className={hasWords ? 'pory-step__line is-clickable' : 'pory-step__line'}
        onClick={hasWords ? () => context.toggle(path) : undefined}
        onKeyDown={
          hasWords
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  context.toggle(path)
                }
              }
            : undefined
        }
        role={hasWords ? 'button' : undefined}
        tabIndex={hasWords ? 0 : undefined}
        title={
          hasWords
            ? open
              ? 'Close'
              : texts.length > 0
                ? 'Edit what is said'
                : 'Edit this step'
            : undefined
        }
      >
        {description.verb ? <span className="pory-step__verb">{description.verb}</span> : null}
        {description.subject ? (
          step.kind === 'comment' ? (
            <span className="pory-step__comment">{description.subject}</span>
          ) : stepTarget(step) !== null &&
            stepTarget(step) === description.subject &&
            context.onGoTo !== null ? (
            <button
              className="pory-step__subject pory-step__goto"
              onClick={(event) => {
                event.stopPropagation()
                context.onGoTo?.(description.subject)
              }}
              title={`Open ${description.subject}`}
              type="button"
            >
              {description.subject}
            </button>
          ) : (
            <code className="pory-step__subject">{description.subject}</code>
          )
        ) : null}
        {stepTarget(step) !== null &&
        stepTarget(step) !== description.subject &&
        context.onGoTo !== null ? (
          <button
            className="pory-step__goto is-detail"
            onClick={(event) => {
              event.stopPropagation()
              context.onGoTo?.(stepTarget(step) as string)
            }}
            title={`Open ${stepTarget(step) ?? ''}`}
            type="button"
          >
            {stepTarget(step)} ↗
          </button>
        ) : null}
        {texts.length > 0 && !open ? (
          <span className="pory-step__words">{firstWords(texts[0].value)}</span>
        ) : null}
        {description.detail &&
        !(context.onGoTo !== null && stepTarget(step) === description.detail) ? (
          <span className="pory-step__detail">{description.detail}</span>
        ) : null}
        <SourceButton onClick={showSource} />
        {actions}
      </div>
      {open
        ? texts.map((text, index) => <StepWords context={context} key={index} text={text} />)
        : null}
      {open && step.kind === 'command' && signature !== undefined && formFields.length > 0 ? (
        <StepForm context={context} fields={formFields} signature={signature} step={step} />
      ) : null}
    </li>
  )
}

/** One step's words, in the dialogue editor, written back where they live. */
/**
 * The line of an `if`, `elif` or loop: its condition in words, and — clicked —
 * the condition as rows to edit. An `else`, or a loop with no condition, has
 * nothing to edit and is just the line.
 */
function ConditionLine({
  verb,
  condition,
  fallback,
  openKey,
  context,
  tail
}: {
  readonly verb: string
  readonly condition: PoryConditionNode | null
  /** What to say when there is no condition: a loop's "until something breaks out". */
  readonly fallback?: string
  readonly openKey: string
  readonly context: StepContext
  readonly tail: React.ReactNode
}): React.JSX.Element {
  const open = condition !== null && context.expanded.has(openKey)
  return (
    <>
      <div
        className={condition === null ? 'pory-step__line' : 'pory-step__line is-clickable'}
        onClick={condition === null ? undefined : () => context.toggle(openKey)}
        onKeyDown={
          condition === null
            ? undefined
            : (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  context.toggle(openKey)
                }
              }
        }
        role={condition === null ? undefined : 'button'}
        tabIndex={condition === null ? undefined : 0}
        title={condition === null ? undefined : open ? 'Close' : 'Edit the condition'}
      >
        <span className="pory-step__verb">{verb}</span>
        <span className="pory-step__subject">
          {condition === null ? (fallback ?? '') : describeCondition(condition)}
        </span>
        {tail}
      </div>
      {open && condition !== null ? (
        <ConditionEditor
          condition={condition}
          families={context.families}
          onChange={context.onChange}
          source={context.source}
        />
      ) : null}
    </>
  )
}

/** A `text` block chosen on its own: its words in the dialogue editor. */
function TextSection({
  block,
  context
}: {
  readonly block: Extract<PoryTopLevelNode, { kind: 'text' }>
  readonly context: StepContext
}): React.JSX.Element {
  const words = textBlockWords(context.source, block)
  return (
    <section className="pory-outline__script">
      <header className="pory-outline__script-head">
        <span className="pory-outline__script-role">The words</span>
        <button
          className="button button--quiet pory-outline__source"
          onClick={() => context.onShowSource(block.span.start)}
          title="Show this text in Source"
          type="button"
        >
          Source
        </button>
      </header>
      {words === null ? (
        <p className="crud-command-note">This text has no words yet.</p>
      ) : (
        <StepWords context={context} text={words} />
      )}
    </section>
  )
}

function StepWords({
  text,
  context
}: {
  readonly text: StepText
  readonly context: StepContext
}): React.JSX.Element {
  return (
    <div className="pory-step__words-editor">
      <span className="pory-step__role">
        {text.role}
        {text.block !== null ? ` · in ${text.block.name}, shared by everything that names it` : ''}
      </span>
      <ProjectDialogueEditor
        form={text.form}
        label={text.role}
        metrics={context.metrics}
        onChange={(next) => context.onChange(replaceStepText(context.source, text, next))}
        sessionId={context.sessionId}
        value={text.value}
      />
    </div>
  )
}

/**
 * A command's arguments as fields, from its macro's own parameters: a picker
 * over the project's constants where the parameter names a family, the file's
 * labels where it goes somewhere, a switch for TRUE/FALSE. Each change is a
 * splice of that one argument. A name the project does not declare is said so
 * here, rather than by the linker later.
 */
function StepForm({
  step,
  signature,
  fields,
  context
}: {
  readonly step: Extract<PoryStep, { kind: 'command' }>
  readonly signature: Signature
  readonly fields: readonly {
    parameter: Signature['parameters'][number]
    index: number
    kind: ParameterKind
  }[]
  readonly context: StepContext
}): React.JSX.Element {
  const set = (index: number, next: string): void =>
    context.onChange(replaceArgument(context.source, step, index, next, signature.parameters))
  return (
    <div className="pory-step__form">
      {signature.help ? <p className="pory-step__help">{signature.help}</p> : null}
      {fields.map(({ parameter, index, kind }) => {
        const argument = step.args[index]
        const current = argument?.text ?? ''
        const family = kind.kind === 'constant' ? context.families.get(kind.prefix) : undefined
        const isLabel = kind.kind === 'script-label' || kind.kind === 'movement-label'
        // A family only speaks for names in its own spelling: an object's
        // local id can be `OBJ_EVENT_ID_PLAYER` or a map's `LOCALID_`, and
        // neither is the family's to judge.
        const unknown =
          current !== '' &&
          !/^-?(?:0x[0-9a-f]+|\d+)$/iu.test(current) &&
          !/[()+\-*/ ]/u.test(current) &&
          ((family !== undefined &&
            kind.kind === 'constant' &&
            kind.prefix !== 'LOCALID_' &&
            current.startsWith(kind.prefix) &&
            !family.has(current)) ||
            (isLabel &&
              argument?.kind === 'value' &&
              context.knownLabels !== null &&
              !context.knownLabels.has(current)))
        // An inline moves() is edited below as a path; a field of its source
        // would only say so. A named block keeps its field: which block to
        // apply is still a choice.
        if (argument?.kind === 'moves') return null
        return (
          <label className="pory-step__field" key={parameter.name}>
            <span className="pory-step__field-name">
              {parameter.name}
              {parameter.required ? '' : ' (optional)'}
            </span>
            {kind.kind === 'constant' && kind.prefix === 'MSGBOX_' ? (
              <select
                onChange={(event) => set(index, event.target.value)}
                value={current || (parameter.defaultValue ?? 'MSGBOX_DEFAULT')}
              >
                {[
                  ...new Set([
                    ...Object.keys(MSGBOX_WORDS),
                    ...(context.families.get('MSGBOX_') ?? []),
                    ...(current ? [current] : [])
                  ])
                ].map((name) => (
                  <option key={name} value={name}>
                    {MSGBOX_WORDS[name] ?? name}
                  </option>
                ))}
              </select>
            ) : kind.kind === 'boolean' ? (
              <select
                onChange={(event) => set(index, event.target.value)}
                value={current || (parameter.defaultValue ?? 'FALSE')}
              >
                <option value="TRUE">TRUE</option>
                <option value="FALSE">FALSE</option>
              </select>
            ) : (
              <input
                list={
                  kind.kind === 'constant'
                    ? familyListId(kind.prefix)
                    : kind.kind === 'script-label'
                      ? 'pory-outline-script-labels'
                      : kind.kind === 'movement-label'
                        ? 'pory-outline-movement-labels'
                        : undefined
                }
                onChange={(event) => set(index, event.target.value)}
                placeholder={parameter.defaultValue ?? (parameter.required ? 'required' : '')}
                spellCheck={false}
                value={current}
              />
            )}
            {unknown ? (
              <span className="pory-step__unknown">not declared in this project</span>
            ) : null}
          </label>
        )
      })}
      {fields.map(({ parameter, index, kind }) => {
        if (kind.kind !== 'movement-label') return null
        const argument = step.args[index]
        if (argument === undefined) return null
        if (argument.kind === 'moves') {
          return (
            <div className="pory-step__movement" key={`${parameter.name}-moves`}>
              <MovementEditor
                actions={context.movementActions}
                onChange={(next) => context.onChange(replaceMoves(context.source, argument, next))}
                steps={parseMoves(argument.text)}
              />
            </div>
          )
        }
        const block = context.movements.get(argument.text)
        if (block === undefined) return null
        return (
          <div className="pory-step__movement" key={`${parameter.name}-block`}>
            <span className="pory-step__role">
              {block.name} · shared by everything that applies it
            </span>
            <MovementEditor
              actions={context.movementActions}
              onChange={(next) =>
                context.onChange(replaceMovementBlock(context.source, block, next))
              }
              steps={block.steps.map((entry) => ({ name: entry.name, count: entry.count }))}
            />
          </div>
        )
      })}
    </div>
  )
}

function StepActions({
  canUp,
  canDown,
  onUp,
  onDown,
  onRemove
}: {
  readonly canUp: boolean
  readonly canDown: boolean
  readonly onUp: () => void
  readonly onDown: () => void
  readonly onRemove: () => void
}): React.JSX.Element {
  const stop =
    (action: () => void) =>
    (event: React.MouseEvent): void => {
      event.stopPropagation()
      action()
    }
  return (
    <span className="pory-step__actions">
      <button disabled={!canUp} onClick={stop(onUp)} title="Move up" type="button">
        ↑
      </button>
      <button disabled={!canDown} onClick={stop(onDown)} title="Move down" type="button">
        ↓
      </button>
      <button onClick={stop(onRemove)} title="Remove this step" type="button">
        ✕
      </button>
    </span>
  )
}

function SourceButton({
  onClick
}: {
  readonly onClick: (event: React.MouseEvent) => void
}): React.JSX.Element {
  return (
    <button
      aria-label="Show in Source"
      className="pory-step__to-source"
      onClick={onClick}
      title="Show in Source"
      type="button"
    >
      ⟨⟩
    </button>
  )
}

/** The first line or so of what is said, as it reads. */
function firstWords(value: string): string {
  const plain = value
    .replace(/\\[nlpN]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return plain.length > 72 ? `“${plain.slice(0, 71)}…”` : `“${plain}”`
}
