import { describe, expect, it } from 'vitest'
import {
  addCustomComponent,
  composeCreatorFrames,
  createCreatorDocument,
  editCreatorPixel,
  type CreatorDocument
} from './creator-model'
import {
  applyCreatorRectangle,
  beginCreatorHistoryTransaction,
  cancelCreatorHistoryTransaction,
  commitCreatorHistoryTransaction,
  compareCreatorFrames,
  copyCreatorPose,
  createCreatorHistory,
  creatorHistoryCanRedo,
  creatorHistoryCanUndo,
  creatorHistoryIsDirty,
  CREATOR_COMPARE_CURRENT_ONLY,
  CREATOR_COMPARE_DIFFERENT_INDEX,
  CREATOR_COMPARE_REFERENCE_ONLY,
  deriveCreatorMaskOverlay,
  diagnoseCreatorDocument,
  fillCreatorLayer,
  markCreatorHistorySaved,
  mirrorCreatorLayer,
  recordCreatorHistory,
  redoCreatorHistory,
  undoCreatorHistory,
  type CreatorAuthoringSnapshot
} from './creator-history'

const PIXELS = 16 * 32

function silhouetteFrames(): number[][] {
  return Array.from({ length: 9 }, () => {
    const frame = new Array<number>(PIXELS).fill(0)
    for (let y = 5; y < 32; y += 1) {
      for (let x = 5; x <= 10; x += 1) frame[y * 16 + x] = 1
    }
    return frame
  })
}

function snapshot(
  document: CreatorDocument,
  paletteTag = 0x1103,
  paletteColors: readonly number[] = Array.from({ length: 16 }, (_, index) => index)
): CreatorAuthoringSnapshot {
  return { document, paletteTag, paletteColors }
}

function paint(
  document: CreatorDocument,
  frameIndex: number,
  offset: number,
  value: number
): CreatorDocument {
  return editCreatorPixel(
    document,
    'zone.upper',
    [frameIndex],
    offset,
    'paint',
    value,
    composeCreatorFrames(document)
  )
}

describe('creator authoring history', () => {
  it('bounds undo snapshots and clears redo when a new branch is recorded', () => {
    let history = createCreatorHistory(snapshot(createCreatorDocument(7, silhouetteFrames())), 2)
    for (let offset = 0; offset < 3; offset += 1) {
      history = recordCreatorHistory(
        history,
        snapshot(paint(history.present.snapshot.document, 0, offset, offset + 2))
      )
    }

    expect(history.past).toHaveLength(2)
    history = undoCreatorHistory(history)
    history = undoCreatorHistory(history)
    const oldestAvailable = history.present.snapshot
    expect(creatorHistoryCanUndo(history)).toBe(false)
    expect(creatorHistoryCanRedo(history)).toBe(true)

    history = recordCreatorHistory(history, snapshot(paint(oldestAvailable.document, 0, 20, 9)))
    expect(creatorHistoryCanRedo(history)).toBe(false)
  })

  it('coalesces a pointer stroke transaction into one undo/redo step', () => {
    const original = createCreatorDocument(7, silhouetteFrames())
    let history = beginCreatorHistoryTransaction(createCreatorHistory(snapshot(original)), 'paint')
    for (const offset of [2, 3, 4, 5]) {
      history = recordCreatorHistory(
        history,
        snapshot(paint(history.present.snapshot.document, 0, offset, 14))
      )
    }
    const painted = composeCreatorFrames(history.present.snapshot.document)[0]
    history = commitCreatorHistoryTransaction(history)

    expect(history.past).toHaveLength(1)
    expect(painted.slice(2, 6)).toEqual([14, 14, 14, 14])
    history = undoCreatorHistory(history)
    expect(composeCreatorFrames(history.present.snapshot.document)).toEqual(
      composeCreatorFrames(original)
    )
    history = redoCreatorHistory(history)
    expect(composeCreatorFrames(history.present.snapshot.document)[0]?.slice(2, 6)).toEqual([
      14, 14, 14, 14
    ])
  })

  it('cancels a transaction without losing the pre-existing redo branch', () => {
    const original = createCreatorDocument(7, silhouetteFrames())
    let history = createCreatorHistory(snapshot(original))
    history = recordCreatorHistory(history, snapshot(paint(original, 0, 1, 2)))
    history = undoCreatorHistory(history)
    expect(creatorHistoryCanRedo(history)).toBe(true)

    history = beginCreatorHistoryTransaction(history, 'temporary-stroke')
    history = recordCreatorHistory(
      history,
      snapshot(paint(history.present.snapshot.document, 0, 2, 3))
    )
    history = cancelCreatorHistoryTransaction(history)
    expect(composeCreatorFrames(history.present.snapshot.document)).toEqual(
      composeCreatorFrames(original)
    )
    expect(creatorHistoryCanRedo(history)).toBe(true)
  })

  it('tracks a content checkpoint, including palette tag and colors', () => {
    const document = createCreatorDocument(7, silhouetteFrames())
    let history = createCreatorHistory(snapshot(document))
    expect(creatorHistoryIsDirty(history)).toBe(false)

    const recolored = [...history.present.snapshot.paletteColors]
    recolored[4] = 0x1234
    history = recordCreatorHistory(history, snapshot(document, 0x1104, recolored))
    expect(creatorHistoryIsDirty(history)).toBe(true)

    history = markCreatorHistorySaved(history)
    expect(creatorHistoryIsDirty(history)).toBe(false)
    history = recordCreatorHistory(history, snapshot(paint(document, 0, 7, 8), 0x1104, recolored))
    expect(creatorHistoryIsDirty(history)).toBe(true)
    history = undoCreatorHistory(history)
    expect(creatorHistoryIsDirty(history)).toBe(false)
  })

  it('treats structured component palette semantics as authored history', () => {
    const document = createCreatorDocument(7, silhouetteFrames())
    let history = createCreatorHistory(snapshot(document))
    const semantic: CreatorDocument = {
      ...document,
      components: document.components.map((component, index) =>
        index === 0
          ? {
              ...component,
              palette: {
                paletteMode: 'semantic',
                paletteRoles: [
                  'transparent',
                  'skin-highlight',
                  'skin-light',
                  'skin-mid',
                  'skin-shadow',
                  'material-a-light',
                  'material-a-mid',
                  'material-a-shadow',
                  'material-b-light',
                  'material-b-mid',
                  'material-b-shadow',
                  'material-c-light',
                  'material-c-mid',
                  'material-c-shadow',
                  'neutral-light',
                  'outline'
                ],
                sourcePaletteTag: 0x1103,
                sourcePaletteColors: new Array(16).fill(0),
                grammarId: 'emerald-stock-overworld-v1',
                mappingSource: 'stock-opt-in'
              }
            }
          : component
      )
    }

    history = recordCreatorHistory(history, snapshot(semantic))
    expect(creatorHistoryIsDirty(history)).toBe(true)
    history = undoCreatorHistory(history)
    expect(creatorHistoryIsDirty(history)).toBe(false)
    history = redoCreatorHistory(history)
    expect(history.present.snapshot.document.components[0]?.palette?.grammarId).toBe(
      'emerald-stock-overworld-v1'
    )
  })

  it('takes owned copies of mutable input arrays', () => {
    const document = createCreatorDocument(7, silhouetteFrames())
    const colors = Array.from({ length: 16 }, (_, index) => index)
    const history = createCreatorHistory(snapshot(document, 0x1103, colors))

    colors[3] = 0x7fff
    ;(document.components[0]?.layers[0] as number[])[5] = 15
    expect(history.present.snapshot.paletteColors[3]).toBe(3)
    expect(history.present.snapshot.document.components[0]?.layers[0]?.[5]).not.toBe(15)
  })

  it('rejects unbounded or malformed history payloads', () => {
    const valid = snapshot(createCreatorDocument(7, silhouetteFrames()))
    expect(() => createCreatorHistory(valid, 0)).toThrow(/capacity/u)
    expect(() => createCreatorHistory({ ...valid, paletteTag: 0x1_0000 })).toThrow(/Palette tag/u)
    expect(() => createCreatorHistory({ ...valid, paletteColors: [0] })).toThrow(/16 colors/u)
  })
})

describe('creator mask and pose tools', () => {
  it('fills only the four-connected literal value and keeps -1 distinct from 0', () => {
    const layer = [-1, -1, 4, 0, -1, 4, 4, 4, 4]
    const filled = fillCreatorLayer(layer, 0, 0, 3, 3)
    expect(filled).toEqual([0, 0, 4, 0, 0, 4, 4, 4, 4])
    expect(layer).toEqual([-1, -1, 4, 0, -1, 4, 4, 4, 4])

    const released = fillCreatorLayer(filled, 0, -1, 3, 3)
    // The pre-existing explicit zero at row one is connected and is released too.
    expect(released).toEqual([-1, -1, 4, -1, -1, 4, 4, 4, 4])
  })

  it('applies exact rectangles without clipping out-of-range input', () => {
    const layer = new Array<number>(12).fill(-1)
    const cleared = applyCreatorRectangle(layer, { x: 1, y: 1, width: 2, height: 2 }, 0, 4, 3)
    expect(cleared).toEqual([-1, -1, -1, -1, -1, 0, 0, -1, -1, 0, 0, -1])
    expect(layer.every((value) => value === -1)).toBe(true)
    expect(() =>
      applyCreatorRectangle(layer, { x: 3, y: 1, width: 2, height: 1 }, 1, 4, 3)
    ).toThrow(/outside/u)
    expect(() => fillCreatorLayer(layer, 12, 1, 4, 3)).toThrow(/offset/u)
    expect(() => fillCreatorLayer(layer, 0, 16, 4, 3)).toThrow(/outside -1 through 15/u)
  })

  it('mirrors layers and copies every residual/component layer without mutation', () => {
    expect(mirrorCreatorLayer([-1, 0, 1, 2, 3, 4, 5, 6], 4, 2)).toEqual([2, 1, 0, -1, 6, 5, 4, 3])

    let document = addCustomComponent(createCreatorDocument(7, silhouetteFrames()), 'Glasses')
    const componentId = document.components.at(-1)!.id
    document = editCreatorPixel(
      document,
      componentId,
      [0],
      2 * 16 + 1,
      'clear',
      0,
      composeCreatorFrames(document)
    )
    const before = document.components.at(-1)!.layers[0]!
    const copied = copyCreatorPose(document, 0, [1], true)

    expect(copied.components.at(-1)?.layers[1]?.[2 * 16 + 14]).toBe(0)
    expect(copied.components.at(-1)?.layers[1]?.[2 * 16 + 1]).toBe(-1)
    expect(document.components.at(-1)?.layers[1]?.every((value) => value === -1)).toBe(true)
    expect(document.components.at(-1)?.layers[0]).toEqual(before)
    expect(() => copyCreatorPose(document, 9, [0])).toThrow(/outside 0-8/u)
  })

  it('derives a mask overlay that explicitly identifies transparent writes', () => {
    const layer = new Array<number>(PIXELS).fill(-1)
    layer[4] = 0
    layer[5] = 7
    const overlay = deriveCreatorMaskOverlay(layer)
    expect(overlay.owned[3]).toBe(0)
    expect(overlay.owned[4]).toBe(1)
    expect(overlay.explicitTransparency[4]).toBe(1)
    expect(overlay.explicitTransparency[5]).toBe(0)
    expect(overlay.indices[5]).toBe(7)
    expect(overlay.ownedOffsets).toEqual([4, 5])
  })

  it('produces deterministic onion and comparison classes', () => {
    const current = new Array<number>(PIXELS).fill(0)
    const reference = new Array<number>(PIXELS).fill(0)
    current[1] = 4
    reference[2] = 5
    current[3] = 6
    reference[3] = 7
    const comparison = compareCreatorFrames(current, reference)

    expect(comparison.kinds[0]).toBe(0)
    expect(comparison.kinds[1]).toBe(CREATOR_COMPARE_CURRENT_ONLY)
    expect(comparison.kinds[2]).toBe(CREATOR_COMPARE_REFERENCE_ONLY)
    expect(comparison.kinds[3]).toBe(CREATOR_COMPARE_DIFFERENT_INDEX)
    expect(comparison.changedOffsets).toEqual([1, 2, 3])
    expect(comparison.onionReference[2]).toBe(5)
  })
})

describe('creator diagnostics', () => {
  it('reports enclosed transparent holes, but not exterior background', () => {
    const source = silhouetteFrames()
    source[0]![12 * 16 + 7] = 0
    const diagnostics = diagnoseCreatorDocument(createCreatorDocument(7, source))
    const hole = diagnostics.find(
      (diagnostic) => diagnostic.code === 'transparent-hole' && diagnostic.frameIndices[0] === 0
    )
    expect(hole?.offsets).toContain(12 * 16 + 7)
    expect(hole?.offsets).not.toContain(0)
  })

  it('flags sharp geometric donor seams without calling them semantics', () => {
    const source = silhouetteFrames()
    for (let x = 0; x < 16; x += 1) source[0]![22 * 16 + x] = 0
    for (let x = 9; x <= 10; x += 1) source[0]![22 * 16 + x] = 1
    const seams = diagnoseCreatorDocument(createCreatorDocument(7, source)).filter(
      (diagnostic) => diagnostic.code === 'zone-seam'
    )
    expect(seams.some((diagnostic) => diagnostic.frameIndices[0] === 0)).toBe(true)
    expect(seams[0]?.message).toMatch(/not a semantic assertion/u)
  })

  it('checks walk frames against their direction-facing foot anchor', () => {
    const source = silhouetteFrames()
    source[3] = new Array<number>(PIXELS).fill(0)
    for (let y = 5; y < 27; y += 1) {
      for (let x = 5; x <= 10; x += 1) source[3]![y * 16 + x] = 1
    }
    const anchors = diagnoseCreatorDocument(createCreatorDocument(7, source)).filter(
      (diagnostic) => diagnostic.code === 'anchor-drift'
    )
    expect(anchors.some((diagnostic) => diagnostic.frameIndices.join(',') === '0,3')).toBe(true)
  })

  it('treats explicit transparent writes as coverage while reporting truly absent poses', () => {
    let document = addCustomComponent(createCreatorDocument(7, silhouetteFrames()), 'Cape')
    const part = document.components.at(-1)!
    document = editCreatorPixel(
      document,
      part.id,
      [0],
      10,
      'clear',
      0,
      composeCreatorFrames(document)
    )
    const coverage = diagnoseCreatorDocument(document).find(
      (diagnostic) =>
        diagnostic.code === 'component-pose-coverage' && diagnostic.componentId === part.id
    )
    expect(coverage?.frameIndices).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('finds raw linked-pose conflicts before writer projection and validates group bounds', () => {
    const source = silhouetteFrames()
    source[7]![8 * 16 + 6] = 9
    const document = createCreatorDocument(7, source)
    const conflict = diagnoseCreatorDocument(document, [[2, 7]]).find(
      (diagnostic) => diagnostic.code === 'linked-frame-divergence'
    )
    expect(conflict?.severity).toBe('error')
    expect(conflict?.offsets).toContain(8 * 16 + 6)
    expect(() => diagnoseCreatorDocument(document, [[2, 9]])).toThrow(/outside 0-8/u)
  })
})
