import { describe, expect, it } from 'vitest'
import { decodeMapCell, encodeMapCell } from '@gen3/rom-maps'
import { visibleCells } from './payload'
import { patternFromRegion } from './tools'

/**
 * What the tools read.
 *
 * The canvas draws an unapplied stroke immediately and stages it separately, so
 * between painting and applying there are two versions of the map. Every tool
 * that reads cells — select, fill, the eyedropper — was reading the ROM's, not
 * the one on screen, which is why lifting a region you had just painted gave
 * back the blocks that were there before.
 */
describe('visible cells', () => {
  const cells = (values: readonly number[]): Uint16Array =>
    Uint16Array.from(
      values.map((metatileId) => encodeMapCell({ metatileId, collision: 0, elevation: 3 }))
    )

  it('is the ROM itself when nothing is pending', () => {
    // The common case, and it must not copy the array for nothing.
    const rom = cells([1, 2, 3, 4])

    expect(visibleCells(rom, new Map())).toBe(rom)
  })

  it('shows an unapplied stroke over the cell it covers', () => {
    const rom = cells([1, 2, 3, 4])

    const shown = visibleCells(rom, new Map([[2, { metatileId: 99 }]]))

    expect(decodeMapCell(shown[2]).metatileId).toBe(99)
    expect(decodeMapCell(rom[2]).metatileId).toBe(3)
  })

  it('keeps the fields a stroke did not touch', () => {
    // Painting art leaves collision and elevation alone, and so must this:
    // a partial edit is not a whole cell.
    const rom = Uint16Array.from([encodeMapCell({ metatileId: 7, collision: 1, elevation: 5 })])

    const shown = visibleCells(rom, new Map([[0, { metatileId: 8 }]]))

    expect(decodeMapCell(shown[0])).toEqual({ metatileId: 8, collision: 1, elevation: 5 })
  })

  it('composes a permission edit without disturbing the art', () => {
    const rom = Uint16Array.from([encodeMapCell({ metatileId: 7, collision: 0, elevation: 3 })])

    const shown = visibleCells(rom, new Map([[0, { collision: 1, elevation: 9 }]]))

    expect(decodeMapCell(shown[0])).toEqual({ metatileId: 7, collision: 1, elevation: 9 })
  })

  it('ignores an edit outside the map rather than growing it', () => {
    const rom = cells([1, 2])

    const shown = visibleCells(rom, new Map([[9, { metatileId: 5 }]]))

    expect(shown.length).toBe(2)
  })

  it('never writes through to the ROM cells it was given', () => {
    // The applied image is what a refusal and an undo are measured against.
    const rom = cells([1, 2, 3, 4])

    visibleCells(rom, new Map([[0, { metatileId: 42 }]]))

    expect(decodeMapCell(rom[0]).metatileId).toBe(1)
  })

  it('lifts a region containing unapplied paint, which is the reported bug', () => {
    // Expand a map, paint into it, select what you painted: the selection used
    // to come back as whatever was underneath.
    const rom = cells([1, 1, 1, 1, 1, 1, 1, 1, 1])
    const pending = new Map([
      [4, { metatileId: 50 }],
      [5, { metatileId: 51 }]
    ])

    const lifted = patternFromRegion(visibleCells(rom, pending), 3, 3, 1, 1, 2, 1)

    expect(lifted).not.toBeNull()
    expect(lifted?.cells.map((cell) => cell.metatileId)).toEqual([50, 51])
  })
})

/**
 * What counts as a pending change.
 *
 * Pending edits are the *difference* from the ROM, not a log of strokes. When
 * they were a log, painting a block onto a cell that already had it marked the
 * map dirty, and painting a cell back to what it was left a change behind that
 * changed nothing — the map claimed edits right up until saving found none.
 */
describe('a stroke that changes nothing', () => {
  /** The rule paintCells applies per covered cell. */
  const differs = (
    merged: { metatileId?: number; collision?: number; elevation?: number },
    was: { metatileId: number; collision: number; elevation: number }
  ): boolean =>
    (merged.metatileId !== undefined && merged.metatileId !== was.metatileId) ||
    (merged.collision !== undefined && merged.collision !== was.collision) ||
    (merged.elevation !== undefined && merged.elevation !== was.elevation)

  const was = { metatileId: 7, collision: 1, elevation: 3 }

  it('is not a change when the block is already there', () => {
    expect(differs({ metatileId: 7 }, was)).toBe(false)
  })

  it('is a change when the block is different', () => {
    expect(differs({ metatileId: 8 }, was)).toBe(true)
  })

  it('judges only the fields the stroke set', () => {
    // Painting art says nothing about collision, so a matching metatile is a
    // no-op even though the other fields differ from a default.
    expect(differs({ metatileId: 7 }, was)).toBe(false)
    expect(differs({ collision: 1 }, was)).toBe(false)
    expect(differs({ collision: 0 }, was)).toBe(true)
  })

  it('is a change when any one field moved', () => {
    expect(differs({ metatileId: 7, collision: 1, elevation: 9 }, was)).toBe(true)
  })

  it('treats painting a cell back to its original as no change at all', () => {
    // The stroke that used to leave a phantom edit behind.
    const afterPaintingSomethingElse = { metatileId: 8 }
    const afterPaintingItBack = { ...afterPaintingSomethingElse, metatileId: 7 }

    expect(differs(afterPaintingSomethingElse, was)).toBe(true)
    expect(differs(afterPaintingItBack, was)).toBe(false)
  })
})
