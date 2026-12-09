import React, { useId, useState } from 'react'
import { matchingChoices } from './choice-values'

/**
 * A catalogue too long to scroll, searched by name.
 *
 * Extracted from `ChoiceField` so that a field whose value is a *constant*
 * rather than a number can have the same search. A project's trainer picker
 * offered 860 `TRAINER_` constants in a plain `<select>`, and 124 of them have
 * a display name the constant does not contain — "Alan" is
 * `TRAINER_GRUNT_SPACE_CENTER_1` — so scrolling was the only way to find
 * somebody whose name you already knew.
 *
 * The results are a sized `<select>` rather than a `<datalist>`: the browser's
 * own suggestion list is native chrome that no harness can read, so a control
 * people use every day would have had no check that it still works.
 */
export function ChoiceSearch<
  T extends { readonly value: number | string; readonly label: string }
>({
  choices,
  fieldKey,
  describe,
  onPick
}: {
  readonly choices: readonly T[]
  /** Names this field in the accessible labels, so a harness can find it. */
  readonly fieldKey: string
  /** How one result reads. Defaults to its label. */
  readonly describe?: (choice: T) => string
  readonly onPick: (choice: T) => void
}): React.JSX.Element {
  const instanceId = useId().replaceAll(':', '')
  const searchListId = `choices-${fieldKey}-${instanceId}-search-results`
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const results = matchingChoices(choices, search, choices.length)
  const read = describe ?? ((choice: T): string => choice.label)

  const pick = (choice: T): void => {
    onPick(choice)
    setSearch('')
    setOpen(false)
  }

  return (
    <span
      className="choice-search-box"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <input
        aria-autocomplete="list"
        aria-controls={searchListId}
        aria-expanded={open}
        aria-label={`Search ${fieldKey} names`}
        className="choice-search"
        onChange={(input) => {
          setSearch(input.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            return
          }
          if (event.key === 'Enter' && open && results.length > 0) {
            event.preventDefault()
            pick(results[0] as T)
          }
        }}
        placeholder={`Search or browse ${choices.length} names…`}
        role="combobox"
        type="search"
        value={search}
      />
      {open ? (
        <select
          aria-label={`Named ${fieldKey} results`}
          className="choice-results"
          id={searchListId}
          onChange={(event) => {
            const choice = choices.find(
              (candidate) => String(candidate.value) === event.target.value
            )
            if (choice) pick(choice)
          }}
          size={Math.min(Math.max(results.length, 1), 8)}
          value=""
        >
          <option hidden value="">
            Choose a named value
          </option>
          {results.length > 0 ? (
            results.map((choice) => (
              <option key={String(choice.value)} value={String(choice.value)}>
                {read(choice)}
              </option>
            ))
          ) : (
            <option disabled value="no-results">
              No named value matches “{search}”.
            </option>
          )}
        </select>
      ) : null}
    </span>
  )
}
