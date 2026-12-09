import { describe, expect, it } from 'vitest'
import type { MapEventSummary, MapRender } from '@gen3/contracts'
import { emptyReason, eventScriptSources, isScriptableEvent } from './event-script-sources'

/** An object event as the ROM path builds one: the script is an address. */
function romObject(index: number, script: number): MapEventSummary {
  return {
    kind: 'object',
    index,
    x: index,
    y: 0,
    elevation: 3,
    label: `Youngster`,
    detail: `#${index + 1} · movement 0`,
    secondary: '',
    icon: '',
    graphicsId: 5,
    facing: 'south',
    archetype: null,
    destination: null,
    fields: [],
    script,
    scriptKey: script === 0 ? '' : String(script),
    canRunScript: true
  } as unknown as MapEventSummary
}

/** An object event as the project path builds one: the script is a name. */
function projectObject(index: number, label: string): MapEventSummary {
  return {
    ...romObject(index, 0),
    detail: 'OBJ_EVENT_GFX_YOUNGSTER',
    // What they say, not which script says it — see `projectScriptLabel`.
    secondary: 'Hi! I like shorts!',
    script: null,
    scriptKey: label
  } as unknown as MapEventSummary
}

function render(events: readonly MapEventSummary[]): MapRender {
  return { status: 'ready', events, scripts: [] } as unknown as MapRender
}

describe('which events can be opened as a script', () => {
  it('offers a ROM object whose script pointer is zero', () => {
    // Zero is a *value*, not an absence: an NPC with no script yet is exactly
    // the one somebody wants to give one to. A stock Emerald has 778 of them.
    expect(isScriptableEvent(romObject(0, 0))).toBe(true)
    expect(eventScriptSources(render([romObject(0, 0)]), true)).toHaveLength(1)
  })

  it('offers a project object, whose script is a name rather than an address', () => {
    // The defect this module exists for: the picker demanded a non-null
    // address, so every NPC in every project was filtered out and the list
    // said "No scripted NPCs on this map" — the opposite of true.
    const events = [projectObject(0, 'LittlerootTown_EventScript_Twin')]
    expect(isScriptableEvent(events[0]!)).toBe(true)

    const sources = eventScriptSources(render(events), true)
    expect(sources).toHaveLength(1)
    expect(sources[0]?.scriptLabel).toBe('LittlerootTown_EventScript_Twin')
    // The name is what identifies it on screen, not the graphics constant.
    expect(sources[0]?.label).toContain('LittlerootTown_EventScript_Twin')
    // And it reports no address, so nothing tries to decode one.
    expect(sources[0]?.pointer).toBe(0)
  })

  it('offers a project object that has no script yet', () => {
    // The Trainer Workspace exists to turn somebody into a trainer; hiding the
    // people with no script hid exactly the ones it is for.
    const sources = eventScriptSources(render([projectObject(0, '')]), true)
    expect(sources).toHaveLength(1)
    // Empty, not null: still a project, so nothing tries to decode address 0.
    expect(sources[0]?.scriptLabel).toBe('')
    expect(sources[0]?.label).toContain('no script yet')
  })

  it('skips an event that cannot run a script, like a hidden item', () => {
    const item = {
      ...projectObject(0, ''),
      kind: 'background',
      canRunScript: false
    } as MapEventSummary
    expect(isScriptableEvent(item)).toBe(false)
  })

  it('reports no label for a ROM object, so readers keep using the address', () => {
    expect(eventScriptSources(render([romObject(0, 0x8f01d48)]), true)[0]?.scriptLabel).toBeNull()
    expect(eventScriptSources(render([romObject(0, 0x8f01d48)]), true)[0]?.pointer).toBe(0x8f01d48)
  })

  it('identifies a selection by the event record, not its movable pointer', () => {
    // A safe repoint must refresh the same selection rather than making it
    // vanish from under the user.
    const before = eventScriptSources(render([romObject(2, 0x100)]), true)[0]?.value
    const after = eventScriptSources(render([romObject(2, 0x200)]), true)[0]?.value
    expect(before).toBe(after)
  })

  it('returns nothing until the render is ready', () => {
    expect(eventScriptSources(null, true)).toEqual([])
    expect(
      eventScriptSources(
        { status: 'loading', events: [], scripts: [] } as unknown as MapRender,
        true
      )
    ).toEqual([])
  })
})

describe('saying why the list is empty', () => {
  const ready = render([])

  it('distinguishes the four reasons, which were one sentence before', () => {
    expect(emptyReason(null, false, '', true)).toMatch(/Choose a map/u)
    expect(emptyReason(null, true, '', true)).toMatch(/Reading the map/u)
    expect(emptyReason(null, true, 'bad tileset', true)).toMatch(/could not be read: bad tileset/u)
    expect(emptyReason(ready, true, '', true)).toMatch(/no NPCs/u)
  })

  it('names what it is listing', () => {
    expect(emptyReason(ready, true, '', false)).toMatch(/no scripts/u)
  })
})
