import React, { useId, useMemo, useRef, useState } from 'react'
import { filterSelectOptions, type FilterSelectOption } from './filter-select-model'

interface FilterSelectProps<T extends string | number> {
  readonly ariaLabel: string
  readonly disabled?: boolean
  readonly emptyLabel?: string
  readonly onChange: (value: T) => void
  readonly options: readonly FilterSelectOption<T>[]
  readonly placeholder?: string
  readonly value: T
}

export function FilterSelect<T extends string | number>({
  ariaLabel,
  disabled = false,
  emptyLabel = 'No matching options',
  onChange,
  options,
  placeholder = 'Filter options…',
  value
}: FilterSelectProps<T>): React.JSX.Element {
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const selected = options.find((option) => option.value === value) ?? null
  const filtered = useMemo(() => filterSelectOptions(options, query), [options, query])

  const close = (): void => {
    setOpen(false)
    setQuery('')
    setActiveIndex(0)
  }
  const choose = (option: FilterSelectOption<T>): void => {
    if (option.disabled) return
    onChange(option.value)
    close()
  }
  const move = (delta: number): void => {
    if (filtered.length === 0) return
    let next = activeIndex
    for (let attempts = 0; attempts < filtered.length; attempts += 1) {
      next = (next + delta + filtered.length) % filtered.length
      if (!filtered[next]?.disabled) break
    }
    setActiveIndex(next)
  }

  return (
    <div
      className="filter-select"
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget)) close()
      }}
      ref={rootRef}
    >
      <button
        aria-controls={open ? listboxId : undefined}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        className="filter-select__trigger"
        disabled={disabled}
        onClick={() => {
          setOpen((current) => !current)
          setQuery('')
          setActiveIndex(0)
        }}
        type="button"
      >
        <span>{selected?.label ?? 'Select…'}</span>
        <i aria-hidden="true">▾</i>
      </button>
      {open ? (
        <div className="filter-select__popover">
          <input
            aria-controls={listboxId}
            aria-label={`Filter ${ariaLabel}`}
            aria-autocomplete="list"
            autoFocus
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                move(1)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                move(-1)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                const option = filtered[activeIndex]
                if (option) choose(option)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                close()
              }
            }}
            placeholder={placeholder}
            role="combobox"
            value={query}
          />
          <div className="filter-select__list" id={listboxId} role="listbox">
            {filtered.map((option, index) => (
              <button
                aria-selected={option.value === value}
                className={
                  index === activeIndex
                    ? 'filter-select__option is-active'
                    : 'filter-select__option'
                }
                disabled={option.disabled}
                key={String(option.value)}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                role="option"
                type="button"
              >
                <span>{option.label}</span>
                {option.value === value ? <strong>Selected</strong> : null}
              </button>
            ))}
            {filtered.length === 0 ? <p>{emptyLabel}</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
