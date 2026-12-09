import { describe, expect, it } from 'vitest'
import { encodeTrainerParty } from './trainer-party-edit'

const member = {
  iv: 31,
  level: 42,
  speciesId: 25,
  heldItemId: 13,
  moveIds: [1, 2, 3, 4] as const
}

describe('trainer party encoder', () => {
  it('encodes the compact default-moves format with required padding', () => {
    expect(
      Array.from(
        encodeTrainerParty({ hasCustomMoves: false, hasHeldItems: false, members: [member] })
      )
    ).toEqual([31, 0, 42, 0, 25, 0, 0, 0])
  })

  it('places held items and custom moves according to the selected format', () => {
    expect(
      Array.from(
        encodeTrainerParty({ hasCustomMoves: true, hasHeldItems: true, members: [member] })
      )
    ).toEqual([31, 0, 42, 0, 25, 0, 13, 0, 1, 0, 2, 0, 3, 0, 4, 0])
  })

  it('encodes the held-item/default-moves format at the compact stride', () => {
    expect(
      Array.from(
        encodeTrainerParty({ hasCustomMoves: false, hasHeldItems: true, members: [member] })
      )
    ).toEqual([31, 0, 42, 0, 25, 0, 13, 0])
  })

  it('uses the no-item move offset and preserves its trailing padding', () => {
    expect(
      Array.from(
        encodeTrainerParty({ hasCustomMoves: true, hasHeldItems: false, members: [member] })
      )
    ).toEqual([31, 0, 42, 0, 25, 0, 1, 0, 2, 0, 3, 0, 4, 0, 0, 0])
  })
})
