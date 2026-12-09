import { describe, expect, it } from 'vitest'
import { filterSelectOptions, type FilterSelectOption } from './filter-select-model'

const options: readonly FilterSelectOption<number>[] = [
  { value: 135, label: '#135 · Wally', keywords: 'player style 0x87' },
  { value: 134, label: '#134 · Steven', keywords: 'leader 0x86' },
  { value: 0x1104, label: '0x1104 · NPC palette 2', keywords: 'slot 3 gray white' }
]

describe('filter select', () => {
  it('matches labels, values and supplemental keywords without reordering results', () => {
    expect(filterSelectOptions(options, 'wally').map((option) => option.value)).toEqual([135])
    expect(filterSelectOptions(options, '0x86').map((option) => option.value)).toEqual([134])
    expect(filterSelectOptions(options, 'gray white').map((option) => option.value)).toEqual([
      0x1104
    ])
  })
})
