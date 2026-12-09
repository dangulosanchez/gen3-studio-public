import { describe, expect, it } from 'vitest'
import { toError } from './renderer-boot-state'

describe('renderer boot diagnostics', () => {
  it('preserves Error instances and gives thrown values readable messages', () => {
    const original = new Error('bridge failed')
    expect(toError(original)).toBe(original)
    expect(toError('load failed').message).toBe('load failed')
    expect(toError({ phase: 'preload', code: 7 }).message).toBe('{"phase":"preload","code":7}')
  })

  it('still describes values that cannot be serialized', () => {
    const circular: { self?: unknown } = {}
    circular.self = circular
    expect(toError(circular).message).toBe('[object Object]')
  })
})
