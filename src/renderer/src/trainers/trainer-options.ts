import type { EntityPageResult } from '@gen3/contracts'

/**
 * Picker options built from an entity list.
 *
 * Shared so the Trainers editor and the Trainer Workspace label the same id the
 * same way. Every option keeps its `· #id` suffix: a hack may point a slot at
 * something the catalogue does not name, and a picker that cannot show the
 * number is lying about what the ROM holds.
 */

export interface PickerOption {
  readonly value: number
  readonly label: string
  readonly keywords: string
}

/**
 * The number a picker option stands for.
 *
 * A ROM summary's id is `editorId:index`, which is the number. A project
 * summary's id names a constant, and the reader that resolved that constant
 * states the value in `numericId` -- parsing `items:ITEM_POTION` gives NaN,
 * and the entry's position in the file is not its value either.
 */
export function idOf(summary: EntityPageResult['items'][number]): number {
  return summary.numericId ?? Number(summary.id.split(':')[1])
}

/** The bare name behind a picker option, without its `· #id` suffix. */
export function nameOf(options: readonly { value: number; label: string }[], id: number): string {
  const label = options.find((option) => option.value === id)?.label
  return label ? label.replace(/\s*·\s*#\d+$/u, '') : `#${id}`
}

export function optionsOf(
  items: EntityPageResult['items'],
  includeZeroLabel?: string
): readonly PickerOption[] {
  const mapped = items.map((item) => {
    const value = idOf(item)
    return {
      value,
      label: value === 0 && includeZeroLabel ? includeZeroLabel : `${item.label} · #${value}`,
      keywords: `${value === 0 && includeZeroLabel ? includeZeroLabel : ''} ${item.description ?? ''} ${(item.badges ?? []).join(' ')} ${value}`
    }
  })
  if (!includeZeroLabel || mapped.some((option) => option.value === 0)) return mapped
  return [{ value: 0, label: includeZeroLabel, keywords: 'none default empty' }, ...mapped]
}
