import type { MapEventSummary, MapRender } from '@gen3/contracts'
import { describe, expect, it } from 'vitest'
import { localIdOf, placementEvent, viewportAround } from './map-context'

const objectEvent = {
  kind: 'object',
  x: 6,
  y: 4,
  elevation: 0,
  label: '#9',
  detail: '',
  graphicsId: 7,
  facing: 'south',
  secondary: '',
  icon: '',
  index: 0,
  fields: [{ key: 'localId', label: 'Local ID', value: 9, minimum: 1, maximum: 255, note: null }],
  destination: null,
  script: null,
  scriptKey: '',
  canRunScript: true,
  bgKindKey: ''
} satisfies MapEventSummary

describe('overworld map context', () => {
  it('centres a placement while clamping at map edges', () => {
    expect(viewportAround(20, 15, 10, 7)).toEqual({ x: 6, y: 4, width: 9, height: 7 })
    expect(viewportAround(20, 15, 1, 1)).toEqual({ x: 0, y: 0, width: 9, height: 7 })
    expect(viewportAround(4, 3, 3, 2)).toEqual({ x: 0, y: 0, width: 4, height: 3 })
  })

  it('resolves the object by script-facing local id rather than array position', () => {
    expect(localIdOf(objectEvent)).toBe(9)
    const render = { events: [objectEvent] } as unknown as MapRender
    expect(placementEvent(render, { group: 0, number: 0, mapName: 'Test', localId: 9 })).toBe(
      objectEvent
    )
    expect(placementEvent(render, { group: 0, number: 0, mapName: 'Test', localId: 1 })).toBeNull()
  })
})
