import { describe, expect, it } from 'vitest'
import { encodeGen3Text } from './gen3-text'
import { describePacingChange, trailingControl } from './text-pacing'

const bytes = (text: string): Uint8Array => encodeGen3Text(text, { terminate: true })

describe('trailingControl', () => {
  it('sees the wait that renders as nothing', () => {
    expect(trailingControl(bytes('Come on, we are late!{FB}'))).toBe('wait-and-clear')
    expect(trailingControl(bytes('Come on, we are late!{FA}'))).toBe('wait-and-scroll')
    expect(trailingControl(bytes('Come on, we are late!'))).toBe('none')
  })

  it('is not fooled by a control byte that is not the last one', () => {
    // {FB} in the middle is paging, not a hand-off.
    expect(trailingControl(bytes('One.{FB}Two.'))).toBe('none')
  })

  it('treats a newline as no wait, because it is not one', () => {
    expect(trailingControl(bytes('One.{FE}Two.'))).toBe('none')
  })

  it('handles an empty string', () => {
    expect(trailingControl(bytes(''))).toBe('none')
  })
})

describe('describePacingChange', () => {
  it('says nothing when the hand-off is unchanged', () => {
    expect(describePacingChange(bytes('Old text.{FB}'), bytes('New text.{FB}'))).toBeNull()
    expect(describePacingChange(bytes('Old text.'), bytes('New text.'))).toBeNull()
  })

  it('catches the opening-speech mistake: a dropped trailing wait', () => {
    const change = describePacingChange(
      bytes('Hi! Sorry to keep you waiting!{FB}'),
      bytes('Ah. One moment.{FE}Let me get this squared away.')
    )
    expect(change).not.toBeNull()
    expect(change?.before).toBe('wait-and-clear')
    expect(change?.after).toBe('none')
    expect(change?.detail).toContain('never cleared')
  })

  it('catches a wait added where there was none', () => {
    const change = describePacingChange(bytes('And you are?'), bytes('Now. You.{FB}'))
    expect(change?.before).toBe('none')
    expect(change?.after).toBe('wait-and-clear')
    expect(change?.detail).toContain('stops for a button press')
  })
})
