import { describe, expect, it } from 'vitest'
import {
  DEFAULT_INSPECTOR_WIDTHS,
  defaultWorkspaceMemory,
  mapToReopen,
  parseWorkspaceMemory
} from './workspace-memory'

describe('remembering where the map editor was', () => {
  it('keeps what was stored', () => {
    const stored = {
      selectedKey: '24.78',
      mode: 'events',
      zoom: 4,
      tool: 'fill',
      selectedMetatile: 132,
      collisionValue: 0,
      elevationValue: 4,
      inspectorOpen: false,
      inspectorWidths: { paint: 480, permissions: 240, events: 250, tiles: 300 },
      treePinned: true,
      preferences: { paint: { showGrid: true } }
    }
    const memory = parseWorkspaceMemory(stored)
    expect(memory.selectedKey).toBe('24.78')
    expect(memory.mode).toBe('events')
    expect(memory.zoom).toBe(4)
    expect(memory.tool).toBe('fill')
    expect(memory.selectedMetatile).toBe(132)
    expect(memory.elevationValue).toBe(4)
    expect(memory.inspectorWidths).toEqual({
      paint: 480,
      permissions: 240,
      events: 250,
      tiles: 300
    })
    expect(memory.treePinned).toBe(true)
    expect(memory.preferences.paint.showGrid).toBe(true)
  })

  describe('what it refuses to believe', () => {
    it('rejects a mode or tool this build does not have', () => {
      // The store outlives the code that wrote it. A mode renamed or removed
      // must fall back, not put the editor in a state it cannot draw.
      const memory = parseWorkspaceMemory({ mode: 'sculpting', tool: 'airbrush' })
      expect(memory.mode).toBe('paint')
      expect(memory.tool).toBe('brush')
    })

    it('rejects a key that is not a map key', () => {
      expect(parseWorkspaceMemory({ selectedKey: 'Littleroot' }).selectedKey).toBeNull()
      expect(parseWorkspaceMemory({ selectedKey: 42 }).selectedKey).toBeNull()
      expect(parseWorkspaceMemory({ selectedKey: '24.78' }).selectedKey).toBe('24.78')
    })

    it('clamps numbers to what the controls can show', () => {
      const memory = parseWorkspaceMemory({
        zoom: 9000,
        elevationValue: 99,
        collisionValue: -3,
        inspectorWidths: { paint: 5, events: 5000 }
      })
      expect(memory.zoom).toBe(8)
      expect(memory.elevationValue).toBe(15)
      expect(memory.collisionValue).toBe(0)
      expect(memory.inspectorWidths.paint).toBe(220)
      expect(memory.inspectorWidths.events).toBe(900)
    })

    it('survives a blob that is not an object at all', () => {
      expect(parseWorkspaceMemory(null)).toEqual(defaultWorkspaceMemory())
      expect(parseWorkspaceMemory('nonsense')).toEqual(defaultWorkspaceMemory())
      expect(parseWorkspaceMemory([1, 2, 3])).toEqual(defaultWorkspaceMemory())
    })

    it('fills in a mode whose preferences were never written', () => {
      const memory = parseWorkspaceMemory({ preferences: { paint: { showGrid: true } } })
      expect(memory.preferences.paint.showGrid).toBe(true)
      expect(memory.preferences.tiles).toEqual(defaultWorkspaceMemory().preferences.tiles)
    })
  })

  describe('the side panel width, per mode', () => {
    it('starts wide for the palette and narrow for the lists', () => {
      const widths = defaultWorkspaceMemory().inspectorWidths
      expect(widths).toEqual(DEFAULT_INSPECTOR_WIDTHS)
      expect(widths.paint).toBeGreaterThan(widths.events)
      expect(widths.paint).toBeGreaterThan(widths.permissions)
    })

    it('carries a width someone dragged before widths were per mode into every mode', () => {
      // Nobody loses their setting to the upgrade: one width was chosen for
      // all four, so all four get it.
      const memory = parseWorkspaceMemory({ inspectorWidth: 420 })
      expect(memory.inspectorWidths).toEqual({
        paint: 420,
        permissions: 420,
        events: 420,
        tiles: 420
      })
    })

    it('treats the old default as no choice at all', () => {
      // The single width was written on every mount, dragged or not, so a
      // stored 300 cannot be told from never having touched the handle.
      expect(parseWorkspaceMemory({ inspectorWidth: 300 }).inspectorWidths).toEqual(
        DEFAULT_INSPECTOR_WIDTHS
      )
    })

    it('prefers per-mode widths over the old single one', () => {
      const memory = parseWorkspaceMemory({ inspectorWidth: 500, inspectorWidths: { events: 240 } })
      expect(memory.inspectorWidths.events).toBe(240)
      // A mode the new shape never wrote gets its default, not the old width:
      // the new shape existing means the migration already happened once.
      expect(memory.inspectorWidths.paint).toBe(DEFAULT_INSPECTOR_WIDTHS.paint)
    })

    it('rejects a width that is not a number', () => {
      const memory = parseWorkspaceMemory({ inspectorWidths: { paint: 'wide' } })
      expect(memory.inspectorWidths.paint).toBe(DEFAULT_INSPECTOR_WIDTHS.paint)
    })
  })

  it('paints permissions unless someone turned it off', () => {
    // Stores written before the toggle existed have no field: they get it on.
    expect(parseWorkspaceMemory({}).paintPermissions).toBe(true)
    expect(parseWorkspaceMemory({ paintPermissions: false }).paintPermissions).toBe(false)
  })

  it('keeps the overview open until told otherwise', () => {
    expect(parseWorkspaceMemory({}).minimapOpen).toBe(true)
    expect(parseWorkspaceMemory({ minimapOpen: false }).minimapOpen).toBe(false)
    expect(parseWorkspaceMemory({ minimapOpen: 'no' }).minimapOpen).toBe(true)
  })

  it('opens a remembered Heights view, now hidden, as Art', () => {
    const remembered = parseWorkspaceMemory({ preferences: { paint: { view: 'heights' } } })
    expect(remembered.preferences.paint.view).toBe('map')
  })

  describe('which map to reopen', () => {
    it('reopens one this ROM still has', () => {
      expect(mapToReopen('3.1', (key) => key === '3.1')).toBe('3.1')
    })

    it('opens nothing when the ROM does not have it', () => {
      // A different ROM, or a hack that removed the map. Reopening a key that
      // resolves to nothing would leave the editor blank with no explanation.
      expect(mapToReopen('24.78', () => false)).toBeNull()
      expect(mapToReopen(null, () => true)).toBeNull()
    })
  })
})
