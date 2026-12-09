import type {
  AuthoredRecipeList,
  AuthoredRecipePreview,
  AuthoredRecipeSummary,
  EventRecipeList,
  EventRecipePreview,
  EventRecipeSummary
} from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { ChoiceSearch } from './ChoiceSearch'
import { DialogueTextEditor } from '../dialogue-creator/DialogueTextEditor'
import { measureDialogue } from '../dialogue-creator/dialogue-fit'
import { dialogueProblem } from '../dialogue-creator/dialogue-problem'
import { ProjectDialogueEditor } from '../dialogue-creator/ProjectDialogueEditor'
import { useProjectTextMetrics } from '../dialogue-creator/use-project-text-metrics'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * Turning the selected person into a cut tree, a boulder, a breakable rock.
 *
 * The whole feature is one row of buttons because the operation genuinely is
 * that small: none of these are compiled. Every cut tree in the game shares one
 * script, so making one is four fields on a record that already exists —
 * graphics, movement, the script pointer, and a flag.
 *
 * What the panel is really for is the two things a mapper cannot see:
 *
 * - **Which flag it took.** Cut trees and boulders use the temporary flags
 *   (0x11–0x1F), cleared on every map change, and two objects on one map must
 *   never share one — cutting one tree would make the other vanish. There are
 *   fifteen, the count left is shown before anything is clicked, and the
 *   busiest map in a stock Emerald already uses fourteen.
 * - **Whether the recipe is generic or a copy.** Cut trees share a script and
 *   copying it is the intended use. A trainer's script names *that trainer*, so
 *   applying it makes a second of one particular trainer — and two objects
 *   sharing a trainer id share a defeat flag. Both are offered; only one is
 *   quiet about it.
 */
export function EventRecipes({
  mapRef,
  sessionId,
  index,
  kind,
  currentLabel,
  onSaved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  /**
   * Which array the index is in.
   *
   * A sign and a trigger run a script exactly as a person does, and the
   * commonest thing anybody wants of either is to say something — so they get
   * the offers that make sense for them. What does not: a cut tree is a person
   * with a tree for a sprite, so the copied recipes stay with people.
   */
  readonly kind: 'object' | 'coord' | 'background'
  /** Position in that array, which is how the write addresses it. */
  readonly index: number
  /** What it is now, so the offer to change it can be dropped when redundant. */
  readonly currentLabel: string
  readonly onSaved: () => void
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [list, setList] = useState<EventRecipeList | null>(null)
  const [preview, setPreview] = useState<EventRecipePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void api
      .listEventRecipes({ sessionId, group: mapRef.group, number: mapRef.number })
      .then((result) => {
        if (live) setList(result)
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
    }
  }, [api, sessionId, mapRef.group, mapRef.number])

  async function choose(recipe: EventRecipeSummary): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await api.previewEventRecipe({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          index,
          recipeId: recipe.id
        })
      )
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function apply(): Promise<void> {
    if (!preview) return
    setBusy(true)
    try {
      await api.applyChangeSet(sessionId, preview.id)
      setPreview(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!list && !error) return null
  if (!list) return <p className="map-note map-note--error">{error}</p>

  // Generic recipes lead: those are the ones that are simply what they say.
  const ordered = [...list.recipes].sort((a, b) =>
    a.reuse === b.reuse ? b.examples - a.examples : a.reuse === 'generic' ? -1 : 1
  )

  // A copied recipe is a person with a particular sprite — a cut tree, a berry
  // tree. There is no sign-shaped one, so a sign is offered the authored half
  // alone rather than a row of things that would be refused if clicked.
  if (kind !== 'object') {
    return (
      <div className="event-recipes">
        <AuthoredRecipes
          index={index}
          kind={kind}
          mapRef={mapRef}
          onSaved={onSaved}
          sessionId={sessionId}
        />
      </div>
    )
  }

  return (
    <div className="event-recipes">
      <span className="eyebrow">Make this a…</span>

      <div className="event-recipe-options">
        {ordered.map((recipe) => (
          <button
            className={
              recipe.reuse === 'generic' ? 'event-recipe' : 'event-recipe event-recipe--copies'
            }
            disabled={busy || recipe.label === currentLabel}
            key={recipe.id}
            onClick={() => void choose(recipe)}
            title={
              recipe.reuse === 'generic'
                ? `${recipe.examples} in this ROM, all sharing one script`
                : `Copies one particular ${recipe.label.toLowerCase()} — the one on map ${recipe.exampleMap}`
            }
            type="button"
          >
            {recipe.label}
            <span className="event-recipe-count">{recipe.examples}</span>
          </button>
        ))}
      </div>

      {/* The ceiling, before it is hit rather than after. */}
      <p className="crud-command-note">
        {list.temporaryFlagsFree} of {list.temporaryFlagsTotal} temporary flags free on this map.
        Cut trees, boulders and rocks each need one to remember they have been dealt with until the
        player leaves.
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <AuthoredRecipes
        index={index}
        kind={kind}
        mapRef={mapRef}
        onSaved={onSaved}
        sessionId={sessionId}
      />

      {preview ? (
        <div className="event-recipe-preview">
          <p>
            {preview.wasLabel ? <strong>{preview.wasLabel}</strong> : 'This'} becomes{' '}
            <strong>{preview.label}</strong>
            {preview.flagId === null
              ? ''
              : preview.flagId === 0
                ? ', always visible'
                : `, using flag 0x${preview.flagId.toString(16).toUpperCase()}`}
            .
          </p>
          {preview.caution ? <p className="event-recipe-caution">{preview.caution}</p> : null}
          <div className="event-editor-actions">
            <span className="overview-datum">{preview.changedByteCount} bytes ready</span>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="button button--primary"
              disabled={busy}
              onClick={() => void apply()}
              type="button"
            >
              Make it a {preview.label.toLowerCase()}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Behaviour that is written rather than copied.
 *
 * The copied recipes above answer "make this the thing that already exists".
 * These answer the other half — an NPC who says one particular sentence, or
 * hands over one particular item — which cannot be copied from anywhere,
 * because the sentence and the item *are* the script.
 *
 * The flag count is shown before anything is typed and not as a footnote.
 * These spend a **permanent** flag, and only ones the ROM's own source declares
 * unused: a wrong permanent flag is a door that stops opening hours into
 * somebody's save, and nothing in the ROM complains when it is written.
 */
function AuthoredRecipes({
  mapRef,
  sessionId,
  index,
  kind,
  onSaved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly kind: 'object' | 'coord' | 'background'
  readonly index: number
  readonly onSaved: () => void
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [list, setList] = useState<AuthoredRecipeList | null>(null)
  const [reading, setReading] = useState(true)
  const [chosen, setChosen] = useState<AuthoredRecipeSummary | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<AuthoredRecipePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // A project's recipe text is poryscript that the recipe wraps in `format()`;
  // a ROM's is `{XX}` escapes. The list says which, so the box matches it.
  const poryscript = list?.textForm === 'format'
  const metrics = useProjectTextMetrics(poryscript ? sessionId : null)

  useEffect(() => {
    let live = true
    void api
      .listAuthoredRecipes({ sessionId, group: mapRef.group, number: mapRef.number })
      .then((result) => {
        if (live) setList(result)
      })
      .catch(() => {
        // A ROM whose scripts cannot be walked simply offers no authoring.
      })
      .finally(() => {
        if (live) setReading(false)
      })
    return () => {
      live = false
    }
  }, [api, sessionId, mapRef.group, mapRef.number])

  async function describe(): Promise<void> {
    if (!chosen) return
    // Refused here rather than staged: the preview under each box already
    // marks the line, and a message that runs off the screen is a defect.
    for (const parameter of chosen.parameters) {
      const text = values[parameter.key]
      const problem =
        parameter.kind !== 'text' || typeof text !== 'string' || text.trim() === ''
          ? null
          : poryscript
            ? metrics === null
              ? null
              : measureDialogue(metrics.config, text, 'format').problem
            : dialogueProblem(text)
      if (problem !== null) {
        setPreview(null)
        setError(`${parameter.label}: ${problem}`)
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await api.previewAuthoredRecipe({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          kind,
          index,
          recipeId: chosen.id,
          values
        })
      )
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function apply(): Promise<void> {
    if (!preview) return
    setBusy(true)
    try {
      await api.applyChangeSet(sessionId, preview.id)
      setPreview(null)
      setChosen(null)
      setValues({})
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  // A project counts the flags nothing has claimed by reading its own source,
  // which takes about a second the first time. Rendering nothing meanwhile
  // made half the offers appear a beat late with no sign any were coming.
  if (!list) {
    return reading ? (
      <div className="authored-recipes">
        <span className="eyebrow">…or write what it does</span>
        <p className="crud-command-note">Reading…</p>
      </div>
    ) : null
  }

  const offers = list.recipes.filter((recipe) => (recipe.appliesTo ?? ['object']).includes(kind))
  // A ROM's recipes are all written into an object record, so a ROM sign has
  // none — and an empty heading over nothing is worse than no heading.
  if (offers.length === 0) return null

  return (
    <div className="authored-recipes">
      {/* "…or" only when there was something before it. */}
      <span className="eyebrow">{kind === 'object' ? '…or write what it does' : 'Make this…'}</span>

      <div className="event-recipe-options">
        {offers.map((recipe) => (
          <button
            className={
              chosen?.id === recipe.id
                ? 'event-recipe event-recipe--authored event-recipe--chosen'
                : 'event-recipe event-recipe--authored'
            }
            disabled={busy}
            key={recipe.id}
            onClick={() => {
              const next = chosen?.id === recipe.id ? null : recipe
              setChosen(next)
              // Seeded, not merely displayed. A quantity box showing 1 that
              // holds nothing is a trap: fill in the text, press Preview, and
              // be told a number is missing while looking at one.
              setValues(
                next
                  ? Object.fromEntries(
                      next.parameters
                        .filter((parameter) => parameter.kind === 'quantity')
                        .map((parameter) => [parameter.key, '1'])
                    )
                  : {}
              )
              setPreview(null)
              setError(null)
            }}
            title={recipe.summary}
            type="button"
          >
            {recipe.label}
          </button>
        ))}
      </div>

      {chosen ? (
        <div className="authored-form">
          <p className="crud-command-note">{chosen.summary}</p>
          {chosen.parameters.map((parameter) => {
            // A div for dialogue: a label forwards clicks on its blank space to
            // its first control, which there is the editor's "New line" button.
            const Field = parameter.kind === 'text' ? 'div' : 'label'
            return (
              <Field className="event-field" key={parameter.key}>
                <span className="field-label">{parameter.label}</span>
                {parameter.choices !== undefined && parameter.choices.length >= 40 ? (
                  // Long enough that scrolling is the wrong gesture — 860
                  // trainers, and 124 of them answer to a name their constant
                  // does not contain. Same search the song and species pickers
                  // use, so there is one way to find a thing by name.
                  <span className="event-choice">
                    <output className="event-choice-current">
                      {parameter.choices.find((choice) => choice.value === values[parameter.key])
                        ?.label ?? parameter.note}
                    </output>
                    <ChoiceSearch
                      choices={parameter.choices}
                      fieldKey={parameter.label.toLowerCase()}
                      onPick={(choice) => {
                        setPreview(null)
                        setValues((current) => ({ ...current, [parameter.key]: choice.value }))
                      }}
                    />
                  </span>
                ) : parameter.choices !== undefined ? (
                  // A short catalogue reads fine as a plain list.
                  <select
                    onChange={(change) => {
                      setPreview(null)
                      setValues((current) => ({ ...current, [parameter.key]: change.target.value }))
                    }}
                    value={values[parameter.key] ?? ''}
                  >
                    <option value="">{parameter.note}</option>
                    {parameter.choices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                ) : parameter.kind === 'text' && poryscript ? (
                  // Wrapped in `format()` by the recipe, so the build places
                  // the line breaks; the screens show where they will fall.
                  <ProjectDialogueEditor
                    disabled={busy}
                    form="format"
                    label={parameter.label}
                    metrics={metrics}
                    sessionId={sessionId}
                    onChange={(text) => {
                      setPreview(null)
                      setValues((current) => ({ ...current, [parameter.key]: text }))
                    }}
                    value={values[parameter.key] ?? ''}
                  />
                ) : parameter.kind === 'text' ? (
                  // A ROM's `{XX}` text, so it gets the editor every other
                  // dialogue box has — breaks, placeholders, and widths.
                  <DialogueTextEditor
                    busy={busy}
                    onChange={(text) => {
                      setPreview(null)
                      setValues((current) => ({ ...current, [parameter.key]: text }))
                    }}
                    value={values[parameter.key] ?? ''}
                  />
                ) : parameter.kind === 'paragraph' ? (
                  <textarea
                    onChange={(change) => {
                      setPreview(null)
                      setValues((current) => ({ ...current, [parameter.key]: change.target.value }))
                    }}
                    placeholder={parameter.note}
                    rows={2}
                    value={values[parameter.key] ?? ''}
                  />
                ) : (
                  <input
                    min={0}
                    onChange={(change) => {
                      setPreview(null)
                      setValues((current) => ({ ...current, [parameter.key]: change.target.value }))
                    }}
                    placeholder={parameter.note}
                    type="number"
                    value={values[parameter.key] ?? ''}
                  />
                )}
              </Field>
            )
          })}

          {chosen.usesPermanentFlag ? (
            <p className="crud-command-note">
              Spends one permanent flag. <strong>{list.spareFlags}</strong> remain that this ROM’s
              own source declares unused — the only ones taken automatically, because a flag that
              merely looks unreferenced may still be read by compiled code.
            </p>
          ) : null}

          {error ? <span className="map-head-problem">{error}</span> : null}

          {preview ? (
            <div className="event-recipe-preview">
              <p>
                Reads back as <strong>{preview.becameLabel}</strong>
                {preview.flagId === null
                  ? ''
                  : `, using ${preview.flagName || `flag 0x${preview.flagId.toString(16).toUpperCase()}`}`}
                . {preview.summary}
              </p>
              <div className="event-editor-actions">
                <span className="overview-datum">{preview.changedByteCount} bytes ready</span>
                <button
                  className="button button--quiet"
                  disabled={busy}
                  onClick={() => setPreview(null)}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="button button--primary"
                  disabled={busy}
                  onClick={() => void apply()}
                  type="button"
                >
                  Write it
                </button>
              </div>
            </div>
          ) : (
            <div className="event-editor-actions">
              <button
                className="button button--primary"
                disabled={busy}
                onClick={() => void describe()}
                type="button"
              >
                Preview
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
