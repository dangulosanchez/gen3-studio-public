import { describe, expect, it } from 'vitest'
import {
  OVERWORLD_COMPONENT_FRAME_COUNT,
  OVERWORLD_COMPONENT_PIXEL_COUNT,
  OVERWORLD_PALETTE_ROLES,
  STOCK_OVERWORLD_PALETTE_GRAMMAR,
  analyzeComponentPaletteUsage,
  applyPaletteRemapPlan,
  buildPaletteRemapPlan,
  createRawPaletteMetadata,
  createSemanticPaletteMetadata,
  createStockSemanticPaletteMetadata,
  formatPaletteRemapReport,
  parseComponentPaletteMetadata,
  type ComponentPaletteMetadata,
  type OverworldPaletteRole
} from './palette-grammar'

function layers(value = -1): number[][] {
  return Array.from({ length: OVERWORLD_COMPONENT_FRAME_COUNT }, () =>
    new Array<number>(OVERWORLD_COMPONENT_PIXEL_COUNT).fill(value)
  )
}

function gray5(value: number): number {
  return value | (value << 5) | (value << 10)
}

const BRIGHTNESS_BY_ROLE: Readonly<Record<OverworldPaletteRole, number>> = {
  transparent: 0,
  'skin-highlight': 31,
  'skin-light': 26,
  'skin-mid': 18,
  'skin-shadow': 10,
  'material-a-light': 29,
  'material-a-mid': 19,
  'material-a-shadow': 8,
  'material-b-light': 27,
  'material-b-mid': 17,
  'material-b-shadow': 7,
  'material-c-light': 25,
  'material-c-mid': 15,
  'material-c-shadow': 5,
  'neutral-light': 22,
  outline: 1
}

function colorsFor(roles: readonly (OverworldPaletteRole | null)[]): number[] {
  return roles.map((role) => gray5(role === null ? 0 : BRIGHTNESS_BY_ROLE[role]))
}

function reorderedMaterialRoles(): (OverworldPaletteRole | null)[] {
  const roles: (OverworldPaletteRole | null)[] = [...OVERWORLD_PALETTE_ROLES]
  for (let offset = 0; offset < 3; offset += 1) {
    roles[5 + offset] = OVERWORLD_PALETTE_ROLES[8 + offset]
    roles[8 + offset] = OVERWORLD_PALETTE_ROLES[5 + offset]
  }
  return roles
}

describe('overworld semantic palette grammar', () => {
  it('is explicit, serializable and opt-in instead of claiming every NPC is stock', () => {
    const colors = colorsFor(OVERWORLD_PALETTE_ROLES)
    const metadata = createStockSemanticPaletteMetadata({
      sourcePaletteTag: 0x1104,
      sourcePaletteColors: colors
    })

    expect(OVERWORLD_PALETTE_ROLES).toHaveLength(16)
    expect(STOCK_OVERWORLD_PALETTE_GRAMMAR.universal).toBe(false)
    expect(metadata).toEqual({
      paletteMode: 'semantic',
      paletteRoles: [...OVERWORLD_PALETTE_ROLES],
      sourcePaletteTag: 0x1104,
      sourcePaletteColors: colors,
      grammarId: 'emerald-stock-overworld-v1',
      mappingSource: 'stock-opt-in'
    })

    const raw = createRawPaletteMetadata({ sourcePaletteTag: 0x11ff })
    expect(raw.paletteMode).toBe('raw')
    expect(raw.paletteRoles.every((role) => role === null)).toBe(true)
  })

  it('counts component indices per pose and keeps explicit zero distinct from -1', () => {
    const component = layers()
    component[0][5] = 0
    component[1][6] = 5
    component[8][7] = 15

    const usage = analyzeComponentPaletteUsage(component)

    expect(usage.usedIndices).toEqual([0, 5, 15])
    expect(usage.opaqueIndices).toEqual([5, 15])
    expect(usage.explicitTransparentWriteCount).toBe(1)
    expect(usage.unownedPixelCount).toBe(9 * 512 - 3)
    expect(usage.frames[0]).toMatchObject({
      usedIndices: [0],
      opaqueIndices: [],
      explicitTransparentWriteCount: 1,
      unownedPixelCount: 511
    })
    expect(usage.frames[8]?.usedIndices).toEqual([15])
    expect(usage.pixelCountsByIndex[0]).toBe(1)
    expect(usage.pixelCountsByIndex[5]).toBe(1)
  })

  it('deterministically remaps a donor across reordered semantic palette slots', () => {
    const component = layers()
    component[0][0] = -1
    component[0][1] = 0
    component[0][2] = 5
    component[0][3] = 6
    component[0][4] = 7
    component[0][5] = 8
    component[8][7] = 5
    const sourceColors = colorsFor(OVERWORLD_PALETTE_ROLES)
    const targetRoles = reorderedMaterialRoles()
    const source = createStockSemanticPaletteMetadata({
      sourcePaletteTag: 0x1103,
      sourcePaletteColors: sourceColors
    })
    const target = createSemanticPaletteMetadata({
      paletteRoles: targetRoles,
      sourcePaletteTag: 0x1106,
      sourcePaletteColors: colorsFor(targetRoles)
    })

    const before = component.map((frame) => [...frame])
    const plan = buildPaletteRemapPlan({ layers: component, source, target })
    const result = applyPaletteRemapPlan(component, plan)

    expect(plan.canApply).toBe(true)
    expect(plan.semantic).toBe(true)
    expect(plan.noOp).toBe(false)
    expect(plan.changedPixelCount).toBe(5)
    // Only used slots are materialized into the plan; unused slots stay identity mapped.
    expect(plan.indexMap.slice(5, 11)).toEqual([8, 9, 10, 5, 9, 10])
    expect(result[0].slice(0, 6)).toEqual([-1, 0, 8, 9, 10, 5])
    expect(result[8][7]).toBe(8)
    expect(component).toEqual(before)
    expect(formatPaletteRemapReport(plan)).toContain('Index 5 (material-a-light) -> 8')
  })

  it('refuses to invent semantic meaning for an unknown raw donor', () => {
    const component = layers()
    component[0][0] = 0
    component[0][1] = 5
    const source = createRawPaletteMetadata({ sourcePaletteTag: 0x11ff })
    const target = createStockSemanticPaletteMetadata({ sourcePaletteTag: 0x1103 })

    const plan = buildPaletteRemapPlan({ layers: component, source, target })

    expect(plan.canApply).toBe(false)
    expect(plan.noOp).toBe(true)
    expect(plan.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'raw-mode' }),
        expect.objectContaining({ code: 'unclassified-index', sourceIndices: [5] })
      ])
    )
    expect(formatPaletteRemapReport(plan)).toMatch(/^Blocked/u)
    expect(() => applyPaletteRemapPlan(component, plan)).toThrow(/blocking diagnostics/u)

    const keepRaw = buildPaletteRemapPlan({
      layers: component,
      source,
      target: createRawPaletteMetadata({ sourcePaletteTag: 0x1103 })
    })
    expect(keepRaw.canApply).toBe(true)
    expect(applyPaletteRemapPlan(component, keepRaw)).toEqual(component)
  })

  it('reports role conflicts and a deterministic many-to-one merge before applying', () => {
    const component = layers()
    component[0][0] = 5
    component[0][1] = 6
    const conflictingRoles: (OverworldPaletteRole | null)[] = [...OVERWORLD_PALETTE_ROLES]
    conflictingRoles[6] = 'material-a-light'
    const source: ComponentPaletteMetadata = {
      paletteMode: 'semantic',
      paletteRoles: conflictingRoles,
      sourcePaletteTag: 0x1103,
      sourcePaletteColors: null,
      grammarId: null,
      mappingSource: 'explicit'
    }
    const plan = buildPaletteRemapPlan({
      layers: component,
      source,
      target: createStockSemanticPaletteMetadata()
    })

    expect(plan.indexMap[5]).toBe(5)
    expect(plan.indexMap[6]).toBe(5)
    expect(plan.canApply).toBe(false)
    expect(plan.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'role-conflict', side: 'source' }),
        expect.objectContaining({
          code: 'merged-roles',
          sourceIndices: [5, 6],
          targetIndices: [5]
        })
      ])
    )
  })

  it('diagnoses missing roles, transparency violations and excessive logical swatches', () => {
    const component = layers()
    component[0][0] = 5
    const missingRoles: (OverworldPaletteRole | null)[] = [...OVERWORLD_PALETTE_ROLES]
    missingRoles[5] = null
    const missingPlan = buildPaletteRemapPlan({
      layers: component,
      source: createStockSemanticPaletteMetadata(),
      target: createSemanticPaletteMetadata({ paletteRoles: missingRoles })
    })
    expect(missingPlan.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'missing-role', role: 'material-a-light' })
    )

    const malformed: ComponentPaletteMetadata = {
      paletteMode: 'semantic',
      paletteRoles: [...OVERWORLD_PALETTE_ROLES, 'outline'],
      sourcePaletteTag: null,
      sourcePaletteColors: null,
      grammarId: null,
      mappingSource: 'explicit'
    }
    const malformedPlan = buildPaletteRemapPlan({
      layers: component,
      source: malformed,
      target: createStockSemanticPaletteMetadata()
    })
    expect(malformedPlan.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'invalid-metadata' }),
        expect.objectContaining({ code: 'opaque-swatches' }),
        expect.objectContaining({ code: 'role-conflict' })
      ])
    )

    const transparentAtOne: ComponentPaletteMetadata = {
      ...createStockSemanticPaletteMetadata(),
      paletteRoles: [null, 'transparent', ...OVERWORLD_PALETTE_ROLES.slice(2)]
    }
    const transparentPlan = buildPaletteRemapPlan({
      layers: component,
      source: transparentAtOne,
      target: createStockSemanticPaletteMetadata()
    })
    expect(transparentPlan.diagnostics.filter((item) => item.code === 'transparency')).toHaveLength(
      2
    )
  })

  it('warns when semantic light-to-shadow ramps have reversed or negligible contrast', () => {
    const colors = colorsFor(OVERWORLD_PALETTE_ROLES)
    colors[5] = gray5(4)
    colors[6] = gray5(20)
    colors[8] = gray5(20)
    colors[9] = gray5(20)
    const target = createStockSemanticPaletteMetadata({ sourcePaletteColors: colors })
    const component = layers()
    component[0][0] = 5
    component[0][1] = 8

    const plan = buildPaletteRemapPlan({
      layers: component,
      source: createStockSemanticPaletteMetadata(),
      target
    })

    expect(plan.canApply).toBe(true)
    expect(plan.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'ramp-order', side: 'target' }),
        expect.objectContaining({ code: 'low-contrast', side: 'target' })
      ])
    )
  })

  it('keeps an exact semantic no-op exact while still returning owned immutable layers', () => {
    const component = layers()
    component[0][0] = -1
    component[0][1] = 0
    component[0][2] = 15
    const source = createStockSemanticPaletteMetadata()
    const plan = buildPaletteRemapPlan({ layers: component, source, target: source })
    const result = applyPaletteRemapPlan(component, plan)

    expect(plan.canApply).toBe(true)
    expect(plan.noOp).toBe(true)
    expect(plan.changedPixelCount).toBe(0)
    expect(result).toEqual(component)
    expect(result).not.toBe(component)
    expect(result[0]).not.toBe(component[0])
    expect(result[0].slice(0, 3)).toEqual([-1, 0, 15])
  })

  it('parses persisted metadata into a deep copy and rejects implicit semantics', () => {
    const roles: (OverworldPaletteRole | null)[] = [...OVERWORLD_PALETTE_ROLES]
    const colors = colorsFor(roles)
    const parsed = parseComponentPaletteMetadata({
      paletteMode: 'semantic',
      paletteRoles: roles,
      sourcePaletteTag: 0x1105,
      sourcePaletteColors: colors,
      grammarId: 'curated.test-v1',
      mappingSource: 'explicit'
    })
    roles[5] = null
    colors[5] = 0

    expect(parsed.paletteRoles[5]).toBe('material-a-light')
    expect(parsed.sourcePaletteColors?.[5]).not.toBe(0)
    expect(() =>
      parseComponentPaletteMetadata({
        ...parsed,
        paletteMode: 'raw',
        mappingSource: 'none',
        grammarId: null
      })
    ).toThrow(/Raw palette metadata cannot claim semantic roles/u)
  })
})
