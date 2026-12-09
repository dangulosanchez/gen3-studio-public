import { describe, expect, it } from 'vitest'
import {
  defaultPreferences,
  MAP_MODES,
  modeDefinition,
  type MapViewPreferences,
  type ViewOption
} from './modes'

const OPTION_KEYS: Readonly<Record<ViewOption, keyof MapViewPreferences>> = {
  grid: 'showGrid',
  events: 'showEvents',
  connections: 'showConnections',
  neighbours: 'showNeighbours',
  values: 'showValues',
  marks: 'showMarks'
}

describe('map modes', () => {
  it('never turns on an overlay the mode gives no way to turn off', () => {
    // The whole point of modes is that the user can still tweak them. A default
    // that enables something absent from `options` would strand an overlay on
    // screen with no control for it.
    for (const mode of MAP_MODES) {
      const offered = new Set(mode.options.map((option) => OPTION_KEYS[option]))

      for (const [option, key] of Object.entries(OPTION_KEYS) as [
        ViewOption,
        keyof MapViewPreferences
      ][]) {
        if (!mode.defaults[key]) continue
        expect(offered.has(key), `${mode.id} defaults ${option} on but does not offer it`).toBe(
          true
        )
      }
    }
  })

  it('gives every mode a distinct id and label', () => {
    expect(new Set(MAP_MODES.map((mode) => mode.id)).size).toBe(MAP_MODES.length)
    expect(new Set(MAP_MODES.map((mode) => mode.label)).size).toBe(MAP_MODES.length)
  })

  it('offers no option twice in one mode', () => {
    for (const mode of MAP_MODES) {
      expect(new Set(mode.options).size).toBe(mode.options.length)
    }
  })

  it('holds no zoom, because zoom survives a mode change', () => {
    // Switching from Paint to Events and back must not throw away how closely
    // you were looking at the map. Keeping zoom out of the per-mode record is
    // what guarantees that; a `zoom` key here would silently reintroduce it.
    for (const mode of MAP_MODES) {
      expect(mode.defaults).not.toHaveProperty('zoom')
    }
  })

  it('colours the permissions and keeps the numbers one tick away', () => {
    // Permissions opens on a behavioural view, not the art. The number on
    // every cell used to be on by default too; it hid the art being diagnosed,
    // and the colour already says what a square is. So it is off, but it must
    // stay offered — elevation is 0-15 and the colour alone cannot say which.
    const permissions = modeDefinition('permissions')

    expect(permissions.defaults.view).not.toBe('map')
    expect(permissions.defaults.showValues).toBe(false)
    expect(permissions.options).toContain('values')
  })

  it('keeps the canvas in every mode, because every mode acts on it', () => {
    // The rule the modes were reduced to: a mode is something you do to the
    // canvas. A mode that hid the canvas — the old `data` — was a panel, and is
    // one now. See docs/architecture/map-editor-consolidation.md.
    for (const mode of MAP_MODES) {
      expect(mode.defaults.showStage, `${mode.id}`).toBe(true)
    }
  })

  it('never draws the canvas without a reason to look at it', () => {
    // Overlays and zoom are hidden with the canvas, so a mode that collapses it
    // must not also be asking for overlays nobody can see or switch off.
    for (const mode of MAP_MODES) {
      if (mode.defaults.showStage) continue

      expect(mode.defaults.showGrid).toBe(false)
      expect(mode.defaults.showEvents).toBe(false)
      expect(mode.defaults.showConnections).toBe(false)
      expect(mode.defaults.showNeighbours).toBe(false)
      expect(mode.defaults.showValues).toBe(false)
    }
  })

  it('starts every mode at its own defaults', () => {
    const preferences = defaultPreferences()

    for (const mode of MAP_MODES) expect(preferences[mode.id]).toEqual(mode.defaults)
  })

  it('falls back to the first mode rather than throwing on an unknown id', () => {
    expect(modeDefinition('nonsense' as never)).toBe(MAP_MODES[0])
  })
})
