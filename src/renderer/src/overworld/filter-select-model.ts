export interface FilterSelectOption<T extends string | number> {
  readonly value: T
  readonly label: string
  readonly keywords?: string
  readonly disabled?: boolean
}

export function filterSelectOptions<T extends string | number>(
  options: readonly FilterSelectOption<T>[],
  query: string
): FilterSelectOption<T>[] {
  const needle = normalize(query)
  if (!needle) return [...options]
  return options.filter((option) =>
    normalize(`${option.label} ${option.keywords ?? ''} ${String(option.value)}`).includes(needle)
  )
}

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
}
