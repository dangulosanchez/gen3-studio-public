import { expect, it } from 'vitest'
import { compositionChecks } from './composition-checks'
const note = { track: 0, key: 60, velocity: 90, ticks: 24, tick: 0, eventId: 'a' }
it('counts releases before attacks and locates duplicate and silent notes', () => {
  const check = compositionChecks(
    [note, { ...note, eventId: 'b', tick: 24 }, { ...note, eventId: 'c', tick: 48, velocity: 0 }],
    96
  )
  expect(check.peak).toBe(1)
  expect(check.findings).toHaveLength(1)
  expect(compositionChecks([note, { ...note, eventId: 'b' }], 12).findings).toHaveLength(2)
})
