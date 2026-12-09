import { parsePory } from '@gen3/rom-scripts'
import { describe, expect, it } from 'vitest'
import {
  appendMovement,
  directional,
  directionOf,
  parseMoves,
  renderMoves,
  replaceMovementBlock,
  replaceMoves
} from './pory-movement'

describe('inline moves()', () => {
  it('reads commas, spaces and counts alike', () => {
    expect(parseMoves('moves(walk_up * 2, face_left)')).toEqual([
      { name: 'walk_up', count: 2 },
      { name: 'face_left', count: 1 }
    ])
    expect(parseMoves('moves(walk_up*3 face_down)')).toEqual(
      parseMoves('moves(walk_up * 3, face_down)')
    )
  })

  it('writes back in the spelling it read', () => {
    const text = 'moves(walk_up * 2, face_left)'
    expect(renderMoves(parseMoves(text))).toBe(text)
  })

  it('replaces only the argument', () => {
    const source = 'script S {\n    applymovement(OBJ_EVENT_ID_PLAYER, moves(walk_up))\n}\n'
    const file = parsePory(source)
    const script = file.statements[0]
    if (script.kind !== 'script') throw new Error('no script')
    const step = script.body.steps[0]
    if (step.kind !== 'command') throw new Error('no command')
    expect(replaceMoves(source, step.args[1], [{ name: 'walk_up', count: 3 }])).toBe(
      source.replace('moves(walk_up)', 'moves(walk_up * 3)')
    )
  })
})

describe('movement blocks', () => {
  it('rewrites the body one macro per line at its own indent, braces kept', () => {
    const source = 'movement M_Leave {\n\twalk_down * 3\n\tface_up\n}\n\nscript S {\n}\n'
    const block = parsePory(source).statements[0]
    if (block.kind !== 'movement') throw new Error('no movement')
    expect(
      replaceMovementBlock(source, block, [
        { name: 'face_up', count: 1 },
        { name: 'walk_down', count: 4 }
      ])
    ).toBe('movement M_Leave {\n\tface_up\n\twalk_down * 4\n}\n\nscript S {\n}\n')
  })

  it('fills an empty block', () => {
    const source = 'movement M {}\n'
    const block = parsePory(source).statements[0]
    if (block.kind !== 'movement') throw new Error('no movement')
    expect(replaceMovementBlock(source, block, [{ name: 'walk_up', count: 1 }])).toBe(
      'movement M {\n    walk_up\n}\n'
    )
  })
})

describe('authoring', () => {
  it('folds a repeated step into a count', () => {
    let steps = appendMovement([], 'walk_up')
    steps = appendMovement(steps, 'walk_up')
    steps = appendMovement(steps, 'face_left')
    expect(steps).toEqual([
      { name: 'walk_up', count: 2 },
      { name: 'face_left', count: 1 }
    ])
  })

  it('knows which way a step goes, and finds the D-pad in the project’s names', () => {
    expect(directionOf('walk_fast_left')).toBe('left')
    expect(directionOf('delay_16')).toBeNull()
    expect(directional(['walk_up', 'walk_down', 'face_up'], 'walk')).toEqual({
      up: 'walk_up',
      down: 'walk_down'
    })
  })
})
