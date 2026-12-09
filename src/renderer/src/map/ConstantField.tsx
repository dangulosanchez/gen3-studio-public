import React, { useId, useMemo } from 'react'
import { ChoiceSearch } from './ChoiceSearch'

/** Above this many, scrolling a list is the wrong gesture. Matches `ChoiceField`. */
const SEARCHABLE = 40

/**
 * A box that takes one constant out of a project's own vocabulary.
 *
 * The same arrangement `ChoiceField` uses for numbers — a search above, the
 * raw value still editable below — for the fields whose value is a symbol:
 * which species, which map, which heal location.
 *
 * These were `<input list>` with a `<datalist>`, which does filter as you
 * type. It is replaced because the suggestion list a `<datalist>` opens is
 * native browser chrome that nothing in a harness can read, so the one part
 * people use every day was the one part no check could see. The list here is
 * ordinary DOM, ranked by the same matcher as every other search in the app.
 *
 * Still an input, never a `<select>`: a project may name something this list
 * has not caught up with, and a picker that cannot express what is in the
 * file is lying about the file.
 */
export function ConstantField({
  choices,
  fieldKey,
  value,
  onChange,
  placeholder,
  disabled = false,
  onCommit
}: {
  readonly choices: readonly string[]
  /** Names the field in the accessible labels, so a harness can find it. */
  readonly fieldKey: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly placeholder?: string
  readonly disabled?: boolean
  /** Enter, where the field belongs to something that loads on demand. */
  readonly onCommit?: (value: string) => void
}): React.JSX.Element {
  const listId = `constants-${useId().replaceAll(':', '')}`
  const options = useMemo(
    () => choices.map((constant) => ({ value: constant, label: constant })),
    [choices]
  )

  // Above the threshold a visible ranked list; below it the browser's own
  // compact suggestions, exactly as `ChoiceField` splits them. Dropping the
  // small case entirely is what this first did, and it quietly took the four
  // difficulties and the one named warp id away from the person typing.
  const searchable = options.length >= SEARCHABLE && !disabled

  return (
    <span className="choice-field">
      {searchable ? (
        <ChoiceSearch
          choices={options}
          fieldKey={fieldKey}
          onPick={(choice) => {
            onChange(choice.value)
            // Picking from a list is a finished gesture; it should not also
            // need the button beside it pressed.
            onCommit?.(choice.value)
          }}
        />
      ) : null}
      <input
        aria-label={fieldKey}
        disabled={disabled}
        list={searchable ? undefined : listId}
        onChange={(input) => onChange(input.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onCommit?.(value)
        }}
        placeholder={placeholder}
        type="text"
        value={value}
      />
      {searchable ? null : (
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option.value} value={option.value} />
          ))}
        </datalist>
      )}
    </span>
  )
}
