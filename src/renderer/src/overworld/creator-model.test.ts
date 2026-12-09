import { describe, expect, it } from 'vitest'
import {
  addCustomComponent,
  componentPreviewPixels,
  composeCreatorFrames,
  createCreatorDocument,
  creatorFromRecipeState,
  creatorToExportState,
  editCreatorPixel,
  projectCreatorLinkedFrames,
  remapCreatorIndices,
  removeCreatorComponent,
  replaceZoneDonor,
  toggleCreatorComponent,
  zoneComponentId
} from './creator-model'

function frames(seed = 0): number[][] {
  return Array.from({ length: 9 }, (_, frame) =>
    Array.from({ length: 16 * 32 }, (_, offset) => (seed + frame + offset) % 16)
  )
}

describe('overworld creator model', () => {
  it('partitions a source into exact, explicit geometric starter cuts', () => {
    const source = frames()
    const document = createCreatorDocument(7, source)

    expect(document.components.map((component) => component.id)).toEqual([
      'zone.upper',
      'zone.middle',
      'zone.lower'
    ])
    expect(composeCreatorFrames(document)).toEqual(source)
    expect(document.residualFrames.flat().every((value) => value === 0)).toBe(true)
  })

  it('replaces a donor band including transparent pixels without source leakage', () => {
    const source = frames(1).map((frame) => frame.map(() => 8))
    const donor = frames(2).map((frame) => frame.map(() => 3))
    donor[0]![22 * 16 + 5] = 0

    const document = replaceZoneDonor(
      createCreatorDocument(7, source),
      'middle',
      13,
      'Boy 3',
      donor
    )
    const composed = composeCreatorFrames(document)
    expect(composed[0]?.[21 * 16 + 5]).toBe(8)
    expect(composed[0]?.[22 * 16 + 5]).toBe(0)
    expect(composed[0]?.[26 * 16 + 5]).toBe(3)
    expect(composed[0]?.[27 * 16 + 5]).toBe(8)
  })

  it('keeps no-contribution -1 distinct from an explicit transparent write', () => {
    let document = addCustomComponent(createCreatorDocument(7, frames()), 'Cape', 'accessory')
    const part = document.components.at(-1)!
    document = editCreatorPixel(document, part.id, [0], 10, 'clear', 4, frames())
    const wire = creatorToExportState(document)
    const pixels = wire.components.at(-1)?.layers?.[0]?.pixels ?? []

    expect(pixels[9]).toBe(-1)
    expect(pixels[10]).toBe(0)
    expect(componentPreviewPixels(document.components.at(-1)!, 0)[10]).toBe(0)
  })

  it('captures, paints, releases and propagates edits across linked poses', () => {
    const source = frames()
    let document = addCustomComponent(createCreatorDocument(7, source), 'Glasses', 'accessory')
    const part = document.components.at(-1)!
    document = editCreatorPixel(document, part.id, [2, 7], 44, 'capture', 0, source)
    document = editCreatorPixel(document, part.id, [0], 45, 'paint', 14, source)
    document = editCreatorPixel(document, part.id, [0], 45, 'release', 14, source)

    const edited = document.components.at(-1)!
    expect(edited.layers[2]?.[44]).toBe(source[2]?.[44])
    expect(edited.layers[7]?.[44]).toBe(source[7]?.[44])
    expect(edited.layers[0]?.[45]).toBe(-1)

    const projected = projectCreatorLinkedFrames(document, [[2, 7]])
    expect(projected.components.at(-1)?.layers[7]).toEqual(projected.components.at(-1)?.layers[2])
  })

  it('retains hidden custom parts and reveals the lower composition', () => {
    const source = frames()
    let document = addCustomComponent(createCreatorDocument(7, source), 'Hat', 'accessory')
    const part = document.components.at(-1)!
    document = editCreatorPixel(document, part.id, [0], 4, 'paint', 15, source)
    expect(composeCreatorFrames(document)[0]?.[4]).toBe(15)

    const hidden = toggleCreatorComponent(document, part.id, false)
    expect(composeCreatorFrames(hidden)[0]?.[4]).toBe(source[0]?.[4])
    expect(hidden.components.at(-1)?.visible).toBe(false)
    expect(
      removeCreatorComponent(hidden, part.id).components.some((item) => item.id === part.id)
    ).toBe(false)
    expect(() => removeCreatorComponent(hidden, zoneComponentId('upper'))).toThrow(
      /cannot be removed/u
    )
  })

  it('restores coherent recipe metadata and safely rebuilds inconsistent metadata', () => {
    const source = frames()
    let document = addCustomComponent(createCreatorDocument(7, source), 'Scarf', 'accessory')
    const part = document.components.at(-1)!
    document = editCreatorPixel(document, part.id, [0], 88, 'paint', 12, source)
    document = {
      ...document,
      components: document.components.map((component) =>
        component.id === part.id
          ? {
              ...component,
              palette: {
                paletteMode: 'raw',
                paletteRoles: new Array(16).fill(null),
                sourcePaletteTag: 0x1104,
                sourcePaletteColors: new Array(16).fill(0),
                grammarId: null,
                mappingSource: 'none'
              }
            }
          : component
      )
    }
    const authoritative = composeCreatorFrames(document)
    const exported = creatorToExportState(document)

    const restored = creatorFromRecipeState(
      authoritative,
      exported.residualFrames,
      exported.components,
      7
    )
    expect(restored.restoredComponents).toBe(true)
    expect(restored.document.components.at(-1)?.palette).toMatchObject({
      paletteMode: 'raw',
      sourcePaletteTag: 0x1104,
      mappingSource: 'none'
    })
    expect(composeCreatorFrames(restored.document)).toEqual(authoritative)

    exported.components.at(-1)!.layers![0]!.pixels[88] = 2
    const rebuilt = creatorFromRecipeState(
      authoritative,
      exported.residualFrames,
      exported.components,
      7
    )
    expect(rebuilt.restoredComponents).toBe(false)
    expect(rebuilt.warning).toMatch(/rebuilt/u)
    expect(composeCreatorFrames(rebuilt.document)).toEqual(authoritative)
  })

  it('projects all editable layers before serializing target pointer aliases', () => {
    const source = frames()
    const document = replaceZoneDonor(
      createCreatorDocument(7, source),
      'upper',
      8,
      'Girl 1',
      frames(5),
      [[2, 7, 8]]
    )
    const exported = creatorToExportState(document, [[2, 7, 8]])
    const upper = exported.components.find((component) => component.componentId === 'zone.upper')!
    expect(upper.layers?.[7]?.pixels).toEqual(upper.layers?.[2]?.pixels)
    expect(upper.layers?.[8]?.pixels).toEqual(upper.layers?.[2]?.pixels)
    expect(composeCreatorFrames(document, [[2, 7, 8]])[7]).toEqual(
      composeCreatorFrames(document, [[2, 7, 8]])[2]
    )
  })

  it('reroutes final palette indices simultaneously without changing ownership', () => {
    const source = frames()
    const document = createCreatorDocument(7, source)
    const indexMap = Array.from({ length: 16 }, (_, index) => index)
    indexMap[5] = 14
    indexMap[14] = 5

    const remapped = remapCreatorIndices(document, indexMap)
    const before = composeCreatorFrames(document)
    const after = composeCreatorFrames(remapped)

    expect(after[0]?.[5]).toBe(14)
    expect(after[0]?.[14]).toBe(5)
    expect(remapped.components[0]?.layers[0]?.some((value) => value === -1)).toBe(true)
    expect(before[0]?.[5]).toBe(5)
    expect(() => remapCreatorIndices(document, [1, ...indexMap.slice(1)])).toThrow(/transparent/u)
  })
})
