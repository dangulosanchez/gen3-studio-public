import { describe, expect, it } from 'vitest'
import type { MapEventSummary } from '@gen3/contracts'
import {
  COORD_EVENT_FIELDS,
  OBJECT_EVENT_FIELDS,
  WARP_EVENT_FIELDS,
  bgEventFields
} from '@gen3/rom-maps'
import {
  eventMatches,
  freeCellNear,
  insideView,
  placementFor,
  sectionOfField
} from './event-workflow'

function event(overrides: Partial<MapEventSummary> = {}): MapEventSummary {
  return {
    kind: 'object',
    x: 5,
    y: 6,
    elevation: 3,
    label: 'Boy',
    detail: '',
    graphicsId: 7,
    facing: 'south',
    secondary: '',
    icon: '',
    archetype: null,
    index: 0,
    fields: [],
    destination: null,
    script: null,
    scriptKey: '',
    canRunScript: true,
    bgKindKey: '',
    ...overrides
  } as MapEventSummary
}

describe('which section of the form a field goes in', () => {
  it('places every field the ROM sends somewhere named, and only the local id in Advanced', () => {
    const keys = [
      ...OBJECT_EVENT_FIELDS,
      ...WARP_EVENT_FIELDS,
      ...COORD_EVENT_FIELDS,
      ...bgEventFields(0),
      ...bgEventFields(7),
      ...bgEventFields(8)
    ].map((field) => field.key)
    for (const key of keys) {
      if (key === 'localId') expect(sectionOfField(key)).toBe('advanced')
      else expect(sectionOfField(key), key).not.toBe('advanced')
    }
  })

  it('places the project’s keys the same way', () => {
    // `localIdField` and `projectEventFields` in expansion-map-render.ts.
    expect(sectionOfField('graphicsId')).toBe('appearance')
    expect(sectionOfField('x')).toBe('placement')
    expect(sectionOfField('elevation')).toBe('placement')
    expect(sectionOfField('movementType')).toBe('movement')
    expect(sectionOfField('movementRangeY')).toBe('movement')
    expect(sectionOfField('trainerType')).toBe('interaction')
    expect(sectionOfField('trainerRangeOrBerryTreeId')).toBe('interaction')
    expect(sectionOfField('flagId')).toBe('interaction')
    expect(sectionOfField('destinationWarpId')).toBe('interaction')
    expect(sectionOfField('triggerVariable')).toBe('interaction')
    expect(sectionOfField('itemId')).toBe('interaction')
    expect(sectionOfField('secretBaseId')).toBe('interaction')
    expect(sectionOfField('localId')).toBe('advanced')
  })

  it('never drops a key it has not heard of — it goes to Advanced', () => {
    expect(sectionOfField('somethingNew')).toBe('advanced')
  })
})

describe('the event filter', () => {
  const twin = event({
    label: 'Twin',
    secondary: 'Hi! I like your hat.',
    archetype: { id: 'conversation', label: 'Conversation', confidence: 'likely', detail: '' },
    scriptKey: 'LittlerootTown_EventScript_Twin',
    fields: [
      {
        key: 'localId',
        label: 'Local ID',
        value: 3,
        minimum: 3,
        maximum: 3,
        note: null
      },
      {
        key: 'graphicsId',
        label: 'Graphics',
        value: 7,
        minimum: 0,
        maximum: 255,
        note: 'OBJ_EVENT_GFX_TWIN',
        choices: [{ value: 7, label: 'Twin girl', symbol: 'OBJ_EVENT_GFX_TWIN' }]
      }
    ]
  })

  it('matches everything when empty', () => {
    expect(eventMatches(twin, '  ')).toBe(true)
  })

  it('matches the label, what the row says, the archetype, graphics, script and local id', () => {
    expect(eventMatches(twin, 'twin')).toBe(true)
    expect(eventMatches(twin, 'your hat')).toBe(true)
    expect(eventMatches(twin, 'conversation')).toBe(true)
    expect(eventMatches(twin, 'twin girl')).toBe(true)
    expect(eventMatches(twin, 'obj_event_gfx_twin')).toBe(true)
    expect(eventMatches(twin, 'EventScript_Twin')).toBe(true)
    expect(eventMatches(twin, '#3')).toBe(true)
  })

  it('needs every word, in any order', () => {
    expect(eventMatches(twin, 'hat twin')).toBe(true)
    expect(eventMatches(twin, 'hat zzz')).toBe(false)
  })

  it('finds a ROM script by the address the app prints', () => {
    const sign = event({ kind: 'background', script: 0x81f7f1c, scriptKey: String(0x81f7f1c) })
    expect(eventMatches(sign, '0x81f7f1c')).toBe(true)
    expect(eventMatches(sign, 'xyzzy')).toBe(false)
  })
})

describe('where a new event lands', () => {
  it('prefers the last cell pressed, then the middle of the view, then 0, 0', () => {
    const view = { left: 10, top: 4, right: 20, bottom: 12 }
    expect(placementFor({ x: 3, y: 4 }, view, 30, 30)).toEqual({ x: 3, y: 4 })
    expect(placementFor({ x: 40, y: 4 }, view, 30, 30)).toEqual({ x: 15, y: 8 })
    expect(placementFor(null, view, 30, 30)).toEqual({ x: 15, y: 8 })
    expect(placementFor(null, null, 30, 30)).toEqual({ x: 0, y: 0 })
  })

  it('steps off an occupied cell onto a free neighbour', () => {
    expect(freeCellNear({ x: 2, y: 2 }, [], 5, 5)).toEqual({ x: 2, y: 2 })
    const next = freeCellNear({ x: 2, y: 2 }, [{ x: 2, y: 2 }], 5, 5)
    expect(Math.max(Math.abs(next.x - 2), Math.abs(next.y - 2))).toBe(1)
  })

  it('stays on the map at the edge and still finds a free cell', () => {
    // A duplicate asks for the cell to the right; at the right edge that is
    // clamped back onto the original, which is taken.
    const cell = freeCellNear({ x: 5, y: 0 }, [{ x: 4, y: 0 }], 5, 1)
    expect(cell).toEqual({ x: 3, y: 0 })
  })

  it('says whether an event is on screen', () => {
    const view = { left: 0, top: 0, right: 9, bottom: 9 }
    expect(insideView({ x: 9, y: 0 }, view)).toBe(true)
    expect(insideView({ x: 10, y: 0 }, view)).toBe(false)
    expect(insideView({ x: 0, y: 0 }, null)).toBe(false)
  })
})
