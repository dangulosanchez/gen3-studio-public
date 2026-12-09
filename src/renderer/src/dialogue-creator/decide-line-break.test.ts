import { describe, expect, it } from 'vitest'
import { decideEnterEscape } from './decide-line-break'

describe('decideEnterEscape', () => {
  it('picks a free line break when the current page has no lines yet', () => {
    expect(decideEnterEscape('')).toBe('{FE}')
  })

  it('picks a free line break when the current page has fewer than 2 lines', () => {
    expect(decideEnterEscape('Hello there!')).toBe('{FE}')
  })

  it('picks a wait-then-clear break once the current page already has 2 lines', () => {
    expect(decideEnterEscape('Line one{FE}Line two')).toBe('{FB}')
  })

  it('knows a scroll leaves the caret on the bottom row', () => {
    // After {FA} the game scrolls and keeps printing on the bottom row; a
    // free line break here would print below the box.
    expect(decideEnterEscape('Line one{FE}Line two{FA}Line three')).toBe('{FB}')
  })

  it('starts counting again after a new box', () => {
    expect(decideEnterEscape('Line one{FE}Line two{FB}Line three')).toBe('{FE}')
  })

  it('falls back to a free line break for currently-invalid text mid-type', () => {
    expect(decideEnterEscape('An unclosed brace {')).toBe('{FE}')
  })
})
