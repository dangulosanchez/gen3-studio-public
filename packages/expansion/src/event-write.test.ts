import { describe, expect, it } from 'vitest'
import { addEvent } from './event-write'

describe('duplicating an event in a map.json', () => {
  const registry = { values: new Map<string, number>(), names: new Map<number, string>() }

  it('copies the record as written, drops its local_id name, and moves it', () => {
    const twin = {
      graphics_id: 'OBJ_EVENT_GFX_TWIN',
      x: 4,
      y: 5,
      local_id: 'LOCALID_TWIN',
      script: 'Town_EventScript_Twin',
      flag: 'FLAG_HIDE_TWIN'
    }
    const document: Record<string, unknown> = { object_events: [twin] }

    addEvent(registry, 'object', { x: 5 }, undefined, 0).apply(document)

    const [original, copy] = document.object_events as Record<string, unknown>[]
    expect(original).toEqual(twin)
    expect(copy).toEqual({
      graphics_id: 'OBJ_EVENT_GFX_TWIN',
      x: 5,
      y: 5,
      script: 'Town_EventScript_Twin',
      flag: 'FLAG_HIDE_TWIN'
    })
    // A copy, not the same object: editing one must not edit both.
    expect(copy).not.toBe(original)
  })

  it('refuses to copy an event that is not there', () => {
    expect(() => addEvent(registry, 'warp', {}, undefined, 2).apply({ warp_events: [] })).toThrow(
      /no warp event at index 2/u
    )
  })
})
