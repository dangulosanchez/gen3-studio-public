import { expect, it } from 'vitest'
import { createSectionHistory } from './section-history'
const section = { id: 'a', name: 'Verse', startTick: 0, endTick: 96 }
it('shares multi-step history and discards redo after a new edit', () => {
  let value: string | null = null
  const history = createSectionHistory(
    {
      getItem: () => value,
      setItem: (_, next) => {
        value = next
      }
    },
    'song'
  )
  history.save([section])
  history.save([{ ...section, name: 'Chorus' }])
  history.save([{ ...section, startTick: 96, endTick: 192 }])
  history.undo()
  history.undo()
  expect(history.snapshot().sections[0]).toEqual(section)
  history.redo()
  expect(history.snapshot().sections[0].name).toBe('Chorus')
  history.save([{ ...section, name: 'Bridge' }])
  expect(history.snapshot().canRedo).toBe(false)
  expect(
    createSectionHistory({ getItem: () => value, setItem: () => {} }, 'song').snapshot().sections[0]
      .name
  ).toBe('Bridge')
})
it('does not lose state or history when persistence fails', () => {
  let fail = false
  const history = createSectionHistory(
    {
      getItem: () => null,
      setItem: () => {
        if (fail) throw Error('quota')
      }
    },
    'song'
  )
  history.save([section])
  fail = true
  expect(history.save([])).toBe(false)
  history.undo()
  expect(history.snapshot().sections).toEqual([section])
  expect(history.snapshot().canUndo).toBe(true)
})
