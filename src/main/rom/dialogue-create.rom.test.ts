import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { planDialogueCreate } from './dialogue-create'
import { decodesAsText } from './script-text-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Authoring dialogue text from nothing, against a real Emerald — allocated
 * into real free space rather than a synthetic image, the same
 * "measure, don't guess" discipline every other allocation-consuming write
 * test in this lane uses.
 */
describe.skipIf(!romPath)('creating dialogue text in a clean Emerald', () => {
  let rom: RomImage
  let survey: FreeSpaceReport

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
  })

  it('allocates real free space, writes, and verifies new dialogue text', () => {
    const plan = planDialogueCreate(rom, { text: 'A trainer stares you down!' }, { survey })

    expect(plan.decoded).toBe('A trainer stares you down!')
    expect(plan.changeSet.patches).toHaveLength(1)
  })

  it('the resulting pointer passes decodesAsText', () => {
    const plan = planDialogueCreate(rom, { text: 'Another line, elsewhere.' }, { survey })

    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsText(candidate, plan.pointer)).toBe(true)
  })

  it('the [.] ellipsis shorthand verifies against a real write, not just the literal typed text', () => {
    // decodeGen3Text(encodeGen3Text('[.]')) is '…', not '[.]' — this would
    // throw "Candidate verification failed" if the check ever regressed to
    // comparing the raw typed request text again.
    const plan = planDialogueCreate(rom, { text: 'Wait[.] What was that?' }, { survey })

    expect(plan.decoded).toBe('Wait… What was that?')
  })
})
