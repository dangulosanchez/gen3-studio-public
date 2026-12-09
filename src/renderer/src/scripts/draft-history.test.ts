import { describe, expect, it } from 'vitest'
import { FOLD_MS, record, redo, startHistory, undo } from './draft-history'

describe('draft history', () => {
  it('folds a run of typing into one entry, and starts a new one after a pause', () => {
    let history = startHistory('Hi')
    history = record(history, 'Hi t', 1000)
    history = record(history, 'Hi th', 1100)
    history = record(history, 'Hi the', 1200)
    expect(history.past).toEqual(['Hi'])
    history = record(history, 'Hi ther', 1200 + FOLD_MS + 1)
    expect(history.past).toEqual(['Hi', 'Hi the'])
    expect(undo(undo(history)).present).toBe('Hi')
  })

  it('keeps a large change, and anything marked not to fold, as its own entry', () => {
    let history = startHistory('lock\nend')
    history = record(history, 'lock\n    msgbox("Hello there, friend")\nend', 10)
    history = record(history, 'lock\n    msgbox("Hello there, friend!")\nend', 20)
    // A large change is not extended by the typing after it.
    expect(history.past.length).toBe(2)
    history = record(history, 'lock\n    msgbox("Hello there, friend?")\nend', 30, { fold: false })
    expect(history.past.length).toBe(3)
  })

  it('undoes and redoes, and a new edit drops what could be redone', () => {
    let history = startHistory('a')
    history = record(history, 'a long insertion', 0)
    history = record(history, 'a long insertion, and more', 5000)
    history = undo(history)
    expect(history.present).toBe('a long insertion')
    history = redo(history)
    expect(history.present).toBe('a long insertion, and more')
    history = undo(undo(history))
    expect(history.present).toBe('a')
    expect(redo(history).present).toBe('a long insertion')
    history = record(history, 'something else entirely', 9000)
    expect(history.future).toEqual([])
    expect(redo(history)).toBe(history)
  })

  it('ignores a change to the same text, and an undo with nothing to undo', () => {
    const history = startHistory('same')
    expect(record(history, 'same', 5)).toBe(history)
    expect(undo(history)).toBe(history)
  })

  it('never folds typing into the entry an undo returned to', () => {
    let history = startHistory('x')
    history = record(history, 'xy', 0)
    history = undo(history)
    history = record(history, 'xz', 10)
    expect(history.past).toEqual(['x'])
    expect(undo(history).present).toBe('x')
  })
})
