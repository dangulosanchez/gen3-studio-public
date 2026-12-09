import { describe, expect, it } from 'vitest'
import {
  bgr555ToCss,
  bgr555ToHex,
  CHANNEL_MAX,
  encodeBgr555,
  formatBgr555,
  hexToBgr555,
  packBgr555,
  quantizeChannel,
  unpackBgr555
} from './color'
import { scaleFiveBit } from './tiles'

/**
 * Encoding colour back to BGR555.
 *
 * The property that matters is that widening and narrowing are exact inverses.
 * A picker hands back eight-bit channels, and if narrowing them drifts, every
 * colour a user merely *looks at* and re-saves comes out slightly darker.
 */

describe('quantizeChannel', () => {
  it('inverts scaleFiveBit for every value the hardware can store', () => {
    for (let five = 0; five <= CHANNEL_MAX; five += 1) {
      expect(quantizeChannel(scaleFiveBit(five)), `channel ${five}`).toBe(five)
    }
  })

  it('rounds rather than truncating', () => {
    // 132 is 16.05 in five-bit terms. Truncating gives 16 as well, but 250 is
    // 30.4 and truncating (>> 3) gives 31 — the two disagree across the range.
    expect(quantizeChannel(132)).toBe(16)
    expect(quantizeChannel(4)).toBe(0)
    expect(quantizeChannel(5)).toBe(1)
  })

  it('clamps rather than wrapping', () => {
    expect(quantizeChannel(-20)).toBe(0)
    expect(quantizeChannel(999)).toBe(CHANNEL_MAX)
  })

  it('answers zero for a value that is not a number', () => {
    expect(quantizeChannel(Number.NaN)).toBe(0)
  })
})

describe('encodeBgr555', () => {
  it('puts red in the low bits and blue in the high ones', () => {
    expect(encodeBgr555(255, 0, 0)).toBe(0x001f)
    expect(encodeBgr555(0, 255, 0)).toBe(0x03e0)
    expect(encodeBgr555(0, 0, 255)).toBe(0x7c00)
    expect(encodeBgr555(255, 255, 255)).toBe(0x7fff)
    expect(encodeBgr555(0, 0, 0)).toBe(0x0000)
  })

  it('never sets bit 15, which the hardware ignores', () => {
    for (let value = 0; value <= 255; value += 17) {
      expect(encodeBgr555(value, value, value) & 0x8000).toBe(0)
    }
  })
})

describe('packBgr555 and unpackBgr555', () => {
  it('round-trips every channel combination a slider can produce', () => {
    for (let red = 0; red <= CHANNEL_MAX; red += 7) {
      for (let green = 0; green <= CHANNEL_MAX; green += 5) {
        for (let blue = 0; blue <= CHANNEL_MAX; blue += 3) {
          expect(unpackBgr555(packBgr555(red, green, blue))).toEqual({ red, green, blue })
        }
      }
    }
  })

  it('clamps a channel past five bits instead of bleeding into the next', () => {
    expect(unpackBgr555(packBgr555(99, 0, 0))).toEqual({ red: 31, green: 0, blue: 0 })
  })

  it('ignores bit 15 when unpacking, since the hardware does', () => {
    expect(unpackBgr555(0xffff)).toEqual({ red: 31, green: 31, blue: 31 })
  })
})

describe('hex round trips', () => {
  it('survives hex and back for every storable colour channel', () => {
    for (let five = 0; five <= CHANNEL_MAX; five += 1) {
      const color = packBgr555(five, CHANNEL_MAX - five, five)
      expect(hexToBgr555(bgr555ToHex(color)), `channel ${five}`).toBe(color)
    }
  })

  it('quantizes a colour the hardware cannot store', () => {
    // #010101 is below the first five-bit step, so it stores as black.
    expect(hexToBgr555('#010101')).toBe(0x0000)
  })

  it('accepts a hex string with or without its hash', () => {
    expect(hexToBgr555('ff0000')).toBe(0x001f)
    expect(hexToBgr555('#FF0000')).toBe(0x001f)
  })

  it('refuses anything that is not six hex digits', () => {
    expect(hexToBgr555('#fff')).toBeNull()
    expect(hexToBgr555('rebeccapurple')).toBeNull()
    expect(hexToBgr555('')).toBeNull()
  })
})

describe('display helpers', () => {
  it('widens with the same rule the compositor uses', () => {
    expect(bgr555ToCss(0x001f)).toBe('rgb(255, 0, 0)')
    expect(bgr555ToCss(0x7fff)).toBe('rgb(255, 255, 255)')
  })

  it('formats the stored word the way a hex editor shows it', () => {
    expect(formatBgr555(0x001f)).toBe('0x001F')
    expect(formatBgr555(0)).toBe('0x0000')
  })
})
