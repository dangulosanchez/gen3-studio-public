import { describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { surveyFreeSpace } from '@gen3/rom-alloc'
import { decodesAsText } from './script-text-edit'
import { planDialogueCreate, type DialogueCreateContext } from './dialogue-create'

/**
 * A small synthetic ROM, the same local convention every other `src/main/rom`
 * write test uses — this package boundary does not reach into `rom-alloc`'s
 * own internal fixtures.
 */
const FILL = 0xff
const ROM_SIZE = 0x10000
/** Past this, the image is free space text can be allocated into. */
const CLAIMED_END = 0x1000

class SyntheticImage {
  readonly bytes = new Uint8Array(ROM_SIZE).fill(FILL)

  constructor() {
    this.bytes.fill(0, 0, CLAIMED_END)
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function contextFor(rom: RomImage): DialogueCreateContext {
  const survey = surveyFreeSpace(rom, { fillByte: FILL, margin: 16, minimumRun: 32 })
  return { survey }
}

/**
 * A survey with nothing offered — no byte in this image matches the fill
 * byte being searched for, so every proposal against it refuses.
 */
function emptyContext(rom: RomImage): DialogueCreateContext {
  return { survey: surveyFreeSpace(rom, { fillByte: 0x01, margin: 16, minimumRun: 32 }) }
}

describe('planDialogueCreate', () => {
  it('allocates, writes, and verifies new dialogue text', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'Hello there!' }, contextFor(rom))

    expect(plan.decoded).toBe('Hello there!')
    expect(plan.changeSet.patches).toHaveLength(1)

    const space = new GbaAddressSpace(rom.size)
    const offset = space.toOffset(plan.pointer)
    expect(offset).toBeGreaterThanOrEqual(CLAIMED_END)
  })

  it('the pointer passes decodesAsText once applied', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'A short line.' }, contextFor(rom))

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsText(candidate, plan.pointer)).toBe(true)
  })

  it('allows an empty string — a single terminator byte', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: '' }, contextFor(rom))

    expect(plan.decoded).toBe('')
    expect(plan.changeSet.patches[0]?.after).toHaveLength(1)
  })

  it('refuses text with a character the Gen III set has no code for', () => {
    const rom = new SyntheticImage().build()
    expect(() => planDialogueCreate(rom, { text: '日本語' }, contextFor(rom))).toThrow()
  })

  it('refuses when the survey has no room to offer', () => {
    const rom = new SyntheticImage().build()
    expect(() => planDialogueCreate(rom, { text: 'Hello' }, emptyContext(rom))).toThrow(
      /Largest available is 0 bytes/u
    )
  })

  // Regression: verification used to compare the typed {XX} escape text
  // against the *display* decode, which collapses {FA}/{FB}/{FE} into real
  // newline characters — guaranteeing a mismatch for any text that actually
  // used a line-break control code. Each of these would have thrown
  // "Candidate verification failed" before the fix.
  it('accepts a free line break ({FE}) without a verification mismatch', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'Line one{FE}Line two' }, contextFor(rom))
    expect(plan.decoded).toBe('Line one\nLine two')
  })

  it('accepts a wait-then-scroll break ({FA}) without a verification mismatch', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'Page one{FA}Page two' }, contextFor(rom))
    expect(plan.decoded).toBe('Page one\nPage two')
  })

  it('accepts a wait-then-clear break ({FB}) without a verification mismatch', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'Page one{FB}Page two' }, contextFor(rom))
    expect(plan.decoded).toBe('Page one\n\nPage two')
  })

  it('accepts a player-name placeholder ({FD}{01})', () => {
    const rom = new SyntheticImage().build()
    const plan = planDialogueCreate(rom, { text: 'Hi, {FD}{01}!' }, contextFor(rom))
    expect(plan.decoded).toBe('Hi, {FD}{01}!')
  })
})
