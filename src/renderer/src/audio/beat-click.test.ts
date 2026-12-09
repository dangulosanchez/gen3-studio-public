import { describe, expect, it } from 'vitest'
import { BeatClick } from './beat-click'

describe('audio-frame count-in', () => {
  it('ends after exactly four beats and accents each bar', () => {
    const click = new BeatClick(48000)
    click.startCount(8, 120, 4)
    const attacks: number[][] = []
    for (let frame = 0; frame < 192000; frame++) {
      expect(click.counting).toBe(true)
      const value = click.countSample()
      if (frame % 24000 === 1) attacks.push([value])
    }
    expect(click.counting).toBe(false)
    expect(attacks[0]).toEqual(attacks[4])
    expect(attacks[0]).not.toEqual(attacks[1])
    expect(attacks[1]).toEqual(attacks[2])
  })
  it('cancels immediately and restarts with a fresh downbeat', () => {
    const click = new BeatClick(44100)
    click.startCount(4, 196, 4)
    click.countSample()
    click.reset()
    expect(click.counting).toBe(false)
    expect(click.sample()).toBe(0)
    click.startCount(1, 196, 4)
    let frames = 0
    while (click.counting) {
      click.countSample()
      frames++
    }
    expect(frames).toBe(Math.round((44100 * 60) / 196))
  })
})
