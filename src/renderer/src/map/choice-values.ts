/** Accepts the two numeric forms used throughout ROM documentation and tools. */
export function parseChoiceNumber(input: string): number | null {
  const trimmed = input.trim()
  if (!/^(?:0x[0-9a-f]+|\d+)$/iu.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) ? value : null
}

export function searchableChoiceLabel(choice: {
  readonly value: number
  readonly label: string
}): string {
  return `${choice.label} · ${choice.value} · 0x${choice.value.toString(16).toUpperCase()}`
}

/**
 * Small, ranked result set for the visible choice menu.
 *
 * A value is a number on a ROM and a constant like `TRAINER_AARON` in a
 * project, and both are searched the same way: by label first, then by however
 * the value itself is written. Only a numeric value gets the hexadecimal form,
 * because only a numeric value has one.
 */
export function matchingChoices<
  T extends {
    readonly value: number | string
    readonly label: string
    readonly symbol?: string | undefined
  }
>(choices: readonly T[], query: string, limit = 10): readonly T[] {
  const term = query.trim().toLocaleLowerCase()
  if (term === '') return choices.slice(0, limit)

  const starts: T[] = []
  const contains: T[] = []
  for (const choice of choices) {
    const label = choice.label.toLocaleLowerCase()
    const written = String(choice.value).toLocaleLowerCase()
    // What the file calls it, when that is not what the label says.
    const symbol = choice.symbol?.toLocaleLowerCase() ?? ''
    const hexadecimal = typeof choice.value === 'number' ? `0x${choice.value.toString(16)}` : null
    if (
      label.startsWith(term) ||
      symbol.startsWith(term) ||
      written === term ||
      hexadecimal === term
    ) {
      starts.push(choice)
    } else if (
      label.includes(term) ||
      symbol.includes(term) ||
      written.includes(term) ||
      hexadecimal?.includes(term)
    ) {
      contains.push(choice)
    }
  }
  return [...starts, ...contains].slice(0, limit)
}
