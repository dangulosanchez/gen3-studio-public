import { describe, expect, it } from 'vitest'
import type { PlayFromHereResult } from '@gen3/contracts'
import { playAfterApply } from './play-after-apply'

const launched: PlayFromHereResult = {
  launched: true,
  message: 'Playing',
  romPath: '/tmp/playtest.gba',
  pid: 1,
  elapsedMs: 1,
  logTail: '',
  notes: []
}

describe('Apply and play', () => {
  it('plays only after the apply has returned', async () => {
    const order: string[] = []
    let finishApply!: (applied: boolean) => void
    const result = playAfterApply(
      () => {
        order.push('apply started')
        return new Promise<boolean>((resolve) => {
          finishApply = (applied) => {
            order.push('apply returned')
            resolve(applied)
          }
        })
      },
      async () => {
        order.push('play')
        return launched
      }
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(order).toEqual(['apply started'])
    finishApply(true)
    expect(await result).toBe(launched)
    expect(order).toEqual(['apply started', 'apply returned', 'play'])
  })

  it('plays nothing when the apply did not happen or threw', async () => {
    let played = 0
    const play = async (): Promise<PlayFromHereResult> => {
      played++
      return launched
    }
    expect((await playAfterApply(async () => false, play)).launched).toBe(false)
    const thrown = await playAfterApply(async () => {
      throw new Error('owned by build')
    }, play)
    expect(thrown).toMatchObject({ launched: false, message: 'owned by build' })
    expect(played).toBe(0)
  })

  it('plays the saved version straight away when there is nothing to apply', async () => {
    expect(await playAfterApply(undefined, async () => launched)).toBe(launched)
  })
})
