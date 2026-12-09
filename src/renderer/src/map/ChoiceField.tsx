import React, { useEffect, useId, useRef, useState } from 'react'
import { parseChoiceNumber, searchableChoiceLabel } from './choice-values'
import { ChoiceSearch } from './ChoiceSearch'

const SEARCHABLE_CHOICE_THRESHOLD = 40
/**
 * A number field that knows what its numbers are called.
 *
 * Small catalogues are a dropdown of names: weather, map type, movement type
 * are picked by what they are called, and the number follows. Large catalogues
 * get a visible, keyboard-navigable result list: typing part of a song or
 * species name must be enough to choose it, without knowing its numeric id.
 *
 * The small case was a `<datalist>`, which only ever showed its names after a
 * click and a keystroke, so a project's Data panel led with "2" and said
 * `WEATHER_SUNNY` in small print underneath — the number first, on a document
 * where nobody thinks in numbers.
 *
 * **The number stays editable.** A hack may hold a value no catalogue names, and
 * the moment a picker cannot represent what is in the ROM it is lying about the
 * ROM. So this is a combo box, not a `<select>`: unknown values are kept, shown,
 * and labelled as unnamed rather than silently rewritten to the nearest option.
 */
export function ChoiceField({
  choices,
  fieldKey,
  minimum,
  maximum,
  value,
  commit = 'keystroke',
  onChange
}: {
  readonly choices: readonly { readonly value: number; readonly label: string }[]
  readonly fieldKey: string
  readonly minimum: number
  readonly maximum: number
  readonly value: number
  /**
   * When the typed number counts as an answer.
   *
   * `keystroke` reports every valid value as it is typed, which is right for a
   * field that stages a draft — the caller decides when to write. `settled`
   * waits for Enter or for the field to lose focus, which is what a control
   * that writes immediately needs: typing `12` otherwise means "1", then "12",
   * two writes and two undo entries for one intent.
   *
   * Picking from the list always counts immediately, either way. That gesture
   * is complete when it is made.
   */
  readonly commit?: 'keystroke' | 'settled'
  readonly onChange: (value: number) => void
}): React.JSX.Element {
  const instanceId = useId().replaceAll(':', '')
  const listId = `choices-${fieldKey}-${instanceId}`
  const named = choices.find((choice) => choice.value === value)
  const [rawValue, setRawValue] = useState(String(value))
  const emittedValue = useRef<number | null>(null)
  const searchable = choices.length >= SEARCHABLE_CHOICE_THRESHOLD

  useEffect(() => {
    if (emittedValue.current === value) {
      emittedValue.current = null
      return
    }
    setRawValue(String(value))
  }, [value])

  const emitRaw = (input: string): void => {
    setRawValue(input)
    if (commit === 'settled') return
    settle(input)
  }

  /** Report the typed number, if it is one this field can hold. */
  const settle = (input: string): void => {
    const parsed = parseChoiceNumber(input)
    if (parsed === null || parsed < minimum || parsed > maximum || parsed === value) return
    emittedValue.current = parsed
    onChange(parsed)
  }

  // Clearing and closing the search is `ChoiceSearch`'s own business now.
  const choose = (choice: (typeof choices)[number]): void => {
    setRawValue(String(choice.value))
    emittedValue.current = choice.value
    onChange(choice.value)
  }

  return (
    <span className="choice-field">
      {searchable ? (
        <ChoiceSearch
          choices={choices}
          describe={searchableChoiceLabel}
          fieldKey={fieldKey}
          onPick={choose}
        />
      ) : (
        <select
          aria-label={`${fieldKey} name`}
          onChange={(event) => {
            const picked = choices.find((choice) => String(choice.value) === event.target.value)
            if (picked) choose(picked)
          }}
          value={named ? String(value) : ''}
        >
          {/* A value no name covers stays representable: it is listed as
              itself rather than snapped to the nearest option. */}
          {named ? null : <option value="">{value} · unknown/custom</option>}
          {choices.map((choice) => (
            <option key={choice.value} value={String(choice.value)}>
              {choice.label}
            </option>
          ))}
        </select>
      )}
      <input
        aria-label={`${fieldKey} numeric value`}
        list={listId}
        onBlur={(input) => {
          if (commit === 'settled') settle(input.target.value)
          setRawValue(String(value))
        }}
        onChange={(input) => emitRaw(input.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && commit === 'settled') {
            settle((event.target as HTMLInputElement).value)
          }
        }}
        spellCheck={false}
        type="text"
        value={rawValue}
      />
      <datalist id={listId}>
        {choices.map((choice) => (
          <option key={choice.value} label={choice.label} value={String(choice.value)} />
        ))}
      </datalist>
      {/* The dropdown already says the name; repeating it under the number was
          three lines for one field. The line stays where it adds something:
          beside a search, or for a value no name covers. */}
      {named && !searchable ? null : (
        <span className={named ? 'choice-name' : 'choice-name choice-name--unknown'}>
          {named
            ? `${named.label} · ${value} · 0x${value.toString(16).toUpperCase()}`
            : `${value} · 0x${value.toString(16).toUpperCase()} · unknown/custom`}
        </span>
      )}
    </span>
  )
}
