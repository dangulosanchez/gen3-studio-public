import { describe, expect, it } from 'vitest'
import type { Facing, MapEventSummary } from '@gen3/contracts'
import { draftFacing, eventAsDrafted, eventsAsDrafted } from './event-draft'

/** Movement types 7–10 are FACE_UP, FACE_DOWN, FACE_LEFT, FACE_RIGHT. */
const TABLE: readonly Facing[] = [
  'south',
  'south',
  'south',
  'north',
  'south',
  'west',
  'east',
  'north',
  'south',
  'west',
  'east'
]

function person(overrides: Partial<MapEventSummary> = {}): MapEventSummary {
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
    index: 0,
    fields: [],
    destination: null,
    script: 0,
    ...overrides
  } as MapEventSummary
}

describe('reading an event as the form holds it', () => {
  it('turns a person when the movement type is drafted', () => {
    // The whole point: change the movement type and see them turn, rather than
    // applying an edit to find out which way they ended up facing.
    const drafted = eventAsDrafted(
      person(),
      { kind: 'object', index: 0, values: { movementType: 9 } },
      TABLE
    )
    expect(drafted.facing).toBe('west')
  })

  it('changes who somebody is when the graphics id is drafted', () => {
    const drafted = eventAsDrafted(
      person(),
      { kind: 'object', index: 0, values: { graphicsId: 12 } },
      TABLE
    )
    expect(drafted.graphicsId).toBe(12)
    // Untouched fields stay as the ROM has them.
    expect(drafted.facing).toBe('south')
    expect(drafted.x).toBe(5)
  })

  it('leaves every other event alone', () => {
    // A draft is about one person. This is what stops an open form redrawing
    // the whole town.
    const events = [person({ index: 0 }), person({ index: 1, graphicsId: 8 })]
    const [first, second] = eventsAsDrafted(
      events,
      { kind: 'object', index: 0, values: { graphicsId: 99 } },
      TABLE
    )
    expect(first.graphicsId).toBe(99)
    expect(second).toBe(events[1])
  })

  it('returns the very same object when a draft changes nothing it draws', () => {
    // Identity, not equality: the canvas memoises on these, so a draft that
    // only touches a script pointer must not invalidate anybody.
    const stored = person()
    const drafted = eventAsDrafted(
      stored,
      { kind: 'object', index: 0, values: { script: 0x1234 } },
      TABLE
    )
    expect(drafted).toBe(stored)
  })

  it('does not follow a draft belonging to another kind of event', () => {
    const stored = person()
    expect(eventAsDrafted(stored, { kind: 'warp', index: 0, values: { x: 1 } }, TABLE)).toBe(stored)
  })

  it('passes an empty draft through untouched', () => {
    const stored = person()
    expect(eventAsDrafted(stored, { kind: 'object', index: 0, values: {} }, TABLE)).toBe(stored)
    expect(eventAsDrafted(stored, null, TABLE)).toBe(stored)
  })

  describe('resolving a drafted movement type', () => {
    it('reads the ROM’s own table', () => {
      expect(draftFacing(TABLE, 7, 'south')).toBe('north')
      expect(draftFacing(TABLE, 10, 'south')).toBe('east')
    })

    it('keeps what the map said when nothing is drafted', () => {
      expect(draftFacing(TABLE, undefined, 'east')).toBe('east')
    })

    it('falls back to south past the end of the table', () => {
      // Five objects in the hack hold a movement type past it, all of them on
      // one corrupt header. The domain answers south; so does this.
      expect(draftFacing(TABLE, 255, 'north')).toBe('south')
    })

    it('answers south when the table never arrived', () => {
      expect(draftFacing([], 7, null)).toBe('south')
    })
  })
})
