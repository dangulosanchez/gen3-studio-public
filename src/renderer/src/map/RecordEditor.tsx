import type { ChangeSetPreview, EventFieldSummary, MapRecordTarget } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { ChoiceField } from './ChoiceField'
import { SpeciesPicker } from '../species/SpeciesPicker'

interface RecordEditorProps {
  readonly fields: readonly EventFieldSummary[]
  readonly sessionId: string
  readonly mapKeyValue: { readonly group: number; readonly number: number }
  readonly target: MapRecordTarget
  readonly onSaved: () => void
  /** Lets a richer panel preview the candidate while this generic form writes it. */
  readonly onDraftChange?: (draft: Readonly<Record<string, number>>) => void
}

/**
 * A form over one fixed-width record.
 *
 * Shared by map properties, connections, and encounter slots. All of them are
 * records that cannot grow, so all of them stage and apply the same way: build
 * a ChangeSet, show what it touches, then commit it.
 */
export function RecordEditor({
  fields,
  sessionId,
  mapKeyValue,
  target,
  onSaved,
  onDraftChange
}: RecordEditorProps): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, number>>({})
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const changes = Object.entries(draft).filter(
    ([key, value]) => fields.find((field) => field.key === key)?.value !== value
  )

  useEffect(() => onDraftChange?.(draft), [draft, onDraftChange])

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setStaged(
        await requireStudioApi().previewMapRecordEdit({
          sessionId,
          group: mapKeyValue.group,
          number: mapKeyValue.number,
          target,
          changes: Object.fromEntries(changes)
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!staged) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setDraft({})
      setStaged(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the edit failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="record-editor">
      <div className="record-editor-fields">
        {fields.map((field) => {
          const value = draft[field.key] ?? field.value
          // A field that only holds 0 or 1 is a switch, not a number box.
          // Some bytes are switches the game reads as one while the ROM lets
          // them hold anything: `Requires Flash` is a u8 whose two readers
          // disagree about 2 — dark, and unlightable. A value the switch
          // cannot say is shown as itself, never rounded into one it can.
          const beyondSwitch = field.presentation === 'flag' && value > 1
          const isFlag =
            (field.minimum === 0 && field.maximum === 1) ||
            (field.presentation === 'flag' && !beyondSwitch)

          return (
            <label className="event-field" key={field.key} title={field.note ?? undefined}>
              <span className="field-label">{field.label}</span>
              {isFlag ? (
                <input
                  checked={value === 1}
                  onChange={(input) => {
                    setStaged(null)
                    setDraft((current) => ({
                      ...current,
                      [field.key]: input.target.checked ? 1 : 0
                    }))
                  }}
                  type="checkbox"
                />
              ) : field.key === 'species' ? (
                <SpeciesPicker
                  ariaLabel={field.label}
                  onChange={(species) => {
                    setStaged(null)
                    setDraft((current) => ({ ...current, [field.key]: species.id }))
                  }}
                  sessionId={sessionId}
                  value={value}
                />
              ) : field.choices && field.choices.length > 0 ? (
                <ChoiceField
                  choices={field.choices}
                  fieldKey={field.key}
                  maximum={field.maximum}
                  minimum={field.minimum}
                  onChange={(next) => {
                    setStaged(null)
                    setDraft((current) => ({ ...current, [field.key]: next }))
                  }}
                  value={value}
                />
              ) : (
                <input
                  max={field.maximum}
                  min={field.minimum}
                  onChange={(input) => {
                    setStaged(null)
                    setDraft((current) => ({ ...current, [field.key]: Number(input.target.value) }))
                  }}
                  type="number"
                  value={value}
                />
              )}
              {beyondSwitch ? (
                <span className="crud-command-note">
                  This map holds {value}, which no switch can say: any non-zero value starts the map
                  dark, but only 1 lets the player use Flash. Kept as it is — set it to 0 or 1 to
                  get the switch back.
                </span>
              ) : null}
            </label>
          )
        })}
      </div>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged
            ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : `${changes.length} ${changes.length === 1 ? 'field' : 'fields'} changed`}
        </span>
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || changes.length === 0}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
      </div>
    </div>
  )
}
