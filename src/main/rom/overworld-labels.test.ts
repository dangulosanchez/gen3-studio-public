import { describe, expect, it } from 'vitest'
import { emeraldOverworldLabel, EMERALD_OBJECT_GRAPHICS_LABEL_COUNT } from './overworld-labels'

describe('Emerald overworld labels', () => {
  it('covers every static vanilla graphics id without shifting the catalogue', () => {
    expect(EMERALD_OBJECT_GRAPHICS_LABEL_COUNT).toBe(239)
    expect(emeraldOverworldLabel(0)).toBe('Brendan Normal')
    expect(emeraldOverworldLabel(89)).toBe('May Normal')
    expect(emeraldOverworldLabel(238)).toBe('Ho-Oh')
  })

  it('keeps expanded ids honest when no source label is known', () => {
    expect(emeraldOverworldLabel(250)).toBe('Graphics 250')
  })
})
