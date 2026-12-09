import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { GBA_NULL_POINTER, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { collectClaimedSpans } from './claimed-spans'
import { createDocumentSession } from './document-sessions'
import { planTrainerEventLogicInstall } from './event-logic-install'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('installing trainer event logic in a clean Emerald', () => {
  let sourceBytes: Uint8Array
  let rom: RomImage
  let target: {
    readonly group: number
    readonly number: number
    readonly eventIndex: number
    readonly expectedScriptPointer: number
    readonly recordOffset: number
  }
  let context: {
    readonly claims: ReturnType<typeof collectClaimedSpans>['claims']
    readonly pointerScan: RomPointerScan
    readonly survey: ReturnType<typeof surveyFreeSpace>
  }

  beforeAll(() => {
    sourceBytes = new Uint8Array(readFileSync(romPath as string))
    rom = RomImage.from(sourceBytes)
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    context = {
      claims,
      pointerScan,
      survey: surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    }

    for (const map of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
      const events = readMapEvents(rom, map.header)
      const eventIndex = events.objects.findIndex(
        (object) =>
          object.script !== GBA_NULL_POINTER && object.kind === 0 && object.trainerType === 0
      )
      if (eventIndex < 0) continue
      const object = events.objects[eventIndex]!
      target = {
        group: map.key.group,
        number: map.key.number,
        eventIndex,
        expectedScriptPointer: object.script,
        recordOffset: object.recordOffset
      }
      return
    }
    throw new Error('No ordinary scripted NPC was found in the clean image')
  })

  const makePlan = (): ReturnType<typeof planTrainerEventLogicInstall> =>
    planTrainerEventLogicInstall(
      rom,
      EMERALD_US_MAP_PROFILE,
      target,
      {
        trainerId: 265,
        introText: 'I challenge you!',
        defeatText: 'You won fair and square.',
        afterText: 'We should battle again someday.',
        sightRange: 4
      },
      context
    )

  it('allocates only in verified fill and patches one object owner', () => {
    const plan = makePlan()

    expect(plan.changeSet.patches).toHaveLength(3)
    expect(plan.changeSet.patches.map((patch) => patch.offset)).toContain(target.recordOffset + 12)
    expect(plan.changeSet.patches.map((patch) => patch.offset)).toContain(target.recordOffset + 16)
    expect(
      rom.readBytes(plan.allocation.start, plan.allocation.length).every((byte) => byte === 0xff)
    ).toBe(true)
  })

  it('applies and undoes byte-exactly without touching the fixture file', () => {
    const plan = makePlan()
    const session = createDocumentSession(romPath as string, sourceBytes)
    const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
    const originalMemory = digest(session.image.exportBytes())
    const originalFile = digest(new Uint8Array(readFileSync(romPath as string)))

    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(plan.changeSet.id)
    expect(digest(session.image.exportBytes())).not.toBe(originalMemory)

    const map = readMapIndex(session.image, EMERALD_US_MAP_PROFILE).get(target)!
    const installed = readMapEvents(session.image, map.header).objects[target.eventIndex]!
    expect(installed.script).toBe(plan.scriptPointer)
    expect(installed.trainerType).toBe(1)
    expect(installed.trainerRangeOrBerryTreeId).toBe(4)

    session.undo()
    expect(digest(session.image.exportBytes())).toBe(originalMemory)
    expect(digest(new Uint8Array(readFileSync(romPath as string)))).toBe(originalFile)
  })
})
