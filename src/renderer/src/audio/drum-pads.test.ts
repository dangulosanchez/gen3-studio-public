import { describe, expect, it } from 'vitest'
import { drumPadBank } from './drum-pads'
describe('named drum pad banks', () => {
  it('puts common hits first while preserving actual kit note names and numbers', () => {
    const drums = [
      { key: 42, label: 'ROM hat' },
      { key: 36, label: 'ROM kick' },
      { key: 38, label: 'ROM snare' },
      { key: 24, label: 'Odd percussion' }
    ]
    expect(drumPadBank(drums, 0)).toEqual([
      { code: 'KeyA', key: 36, label: 'ROM kick' },
      { code: 'KeyS', key: 38, label: 'ROM snare' },
      { code: 'KeyD', key: 42, label: 'ROM hat' },
      { code: 'KeyF', key: 24, label: 'Odd percussion' }
    ])
  })
  it('keeps ROM filler slots behind real percussion even at a common GM key', () => {
    const pads = drumPadBank(
      [
        { key: 49, label: 'Square 1 (50% duty, filler slot)' },
        { key: 50, label: 'Tom drum' }
      ],
      0
    )
    expect(pads[0].key).toBe(50)
  })
  it('makes every available kit note reachable exactly once across banks', () => {
    const drums = Array.from({ length: 128 }, (_, key) => ({ key, label: `Drum ${key}` }))
    const pads = Array.from({ length: 8 }, (_, bank) => drumPadBank(drums, bank)).flat()
    expect(new Set(pads.map((p) => p.key)).size).toBe(128)
    expect(pads.every((p) => drums[p.key].label === p.label)).toBe(true)
    expect(drumPadBank(drums, 99)).toEqual(drumPadBank(drums, 7))
    expect(drumPadBank([], 0)).toEqual([])
  })
})
