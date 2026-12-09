import { describe, expect, it } from 'vitest'
import { resolveMovementActionToken } from '@gen3/rom-scripts'
import { MOVEMENT_TOOLBAR_GROUPS } from './movement-tokens'

const allButtons = MOVEMENT_TOOLBAR_GROUPS.flatMap((group) => group.buttons)

describe('MOVEMENT_TOOLBAR_GROUPS', () => {
  it('every token resolves — a click can never insert something Preview refuses', () => {
    for (const button of allButtons) {
      expect(resolveMovementActionToken(button.token), button.token).not.toBeNull()
    }
  })

  it('has no duplicate tokens across the whole toolbar', () => {
    const tokens = allButtons.map((button) => button.token)
    expect(new Set(tokens).size).toBe(tokens.length)
  })

  it('every button carries a nonempty description for its tooltip', () => {
    for (const button of allButtons) {
      expect(button.description.trim(), button.token).not.toBe('')
    }
  })

  it('every button and group carries a nonempty label', () => {
    for (const group of MOVEMENT_TOOLBAR_GROUPS) {
      expect(group.label.trim()).not.toBe('')
      for (const button of group.buttons) {
        expect(button.label.trim(), button.token).not.toBe('')
      }
    }
  })
})
