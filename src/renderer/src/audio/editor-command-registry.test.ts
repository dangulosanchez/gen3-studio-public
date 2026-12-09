import { describe, expect, it, vi } from 'vitest'
import { EditorCommandRegistry } from './editor-command-registry'

describe('editor command registry', () => {
  it('routes every trigger through the same executable command', () => {
    const execute = vi.fn()
    const registry = new EditorCommandRegistry([
      { id: 'notes.duplicate', label: 'Duplicate', canExecute: () => true, execute }
    ])

    expect(registry.execute('notes.duplicate')).toBe(true)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('refuses disabled commands and duplicate identities', () => {
    const execute = vi.fn()
    const command = { id: 'notes.paste', label: 'Paste', canExecute: () => false, execute }
    const registry = new EditorCommandRegistry([command])

    expect(registry.execute('notes.paste')).toBe(false)
    expect(execute).not.toHaveBeenCalled()
    expect(() => new EditorCommandRegistry([command, command])).toThrow('duplicate editor command')
  })
})
