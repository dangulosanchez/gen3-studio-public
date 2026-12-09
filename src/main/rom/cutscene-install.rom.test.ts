import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { CutsceneDocumentPayload } from '@gen3/contracts'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { GBA_NULL_POINTER, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { walkScriptGraph } from '@gen3/rom-scripts'
import { collectClaimedSpans } from './claimed-spans'
import { planCutsceneInstall } from './cutscene-install'
import { createDocumentSession } from './document-sessions'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('installing a Director scene in clean Emerald', () => {
  let bytes: Uint8Array
  let rom: RomImage
  let target: {
    group: number
    number: number
    eventIndex: number
    expectedScriptPointer: number
    localId: number
    x: number
    y: number
    recordOffset: number
  }
  let document: CutsceneDocumentPayload
  let context: {
    claims: ReturnType<typeof collectClaimedSpans>['claims']
    pointerScan: RomPointerScan
    survey: ReturnType<typeof surveyFreeSpace>
  }

  beforeAll(() => {
    bytes = new Uint8Array(readFileSync(romPath as string))
    rom = RomImage.from(bytes)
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
        localId: object.localId,
        x: object.x,
        y: object.y,
        recordOffset: object.recordOffset
      }
      break
    }
    if (!target!) throw new Error('No ordinary scripted object was found')
    document = {
      version: 1,
      title: 'Installed test scene',
      map: { group: target.group, number: target.number, name: 'Fixture map' },
      duration: 4,
      actors: [
        {
          id: 'trigger',
          label: 'Trigger actor',
          graphicsId: 1,
          localId: target.localId,
          x: target.x,
          y: target.y,
          direction: 'south',
          visible: true
        }
      ],
      cues: [
        { id: 'face', kind: 'face', actorId: 'trigger', at: 0, direction: 'east' },
        {
          id: 'text',
          kind: 'dialogue',
          actorId: 'trigger',
          at: 0,
          duration: 2,
          text: 'A scene installed from the Director.'
        },
        { id: 'flag', kind: 'flag', at: 2, flagId: 0x120, value: true }
      ]
    }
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
  })

  const plan = (): ReturnType<typeof planCutsceneInstall> =>
    planCutsceneInstall(rom, EMERALD_US_MAP_PROFILE, target, document, context)

  it('allocates, repoints one trigger, and decodes the installed graph', () => {
    const outcome = plan()
    expect(outcome.changeSet.patches).toHaveLength(2)
    expect(outcome.changeSet.patches.map((patch) => patch.offset)).toContain(
      target.recordOffset + 16
    )
    expect(
      rom.readBytes(outcome.allocation.start, outcome.allocation.length).every((v) => v === 0xff)
    ).toBe(true)

    const session = createDocumentSession(romPath as string, bytes)
    session.stageChangeSet(outcome.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(outcome.changeSet.id)
    const descriptor = readMapIndex(session.image, EMERALD_US_MAP_PROFILE).get(target)!
    const event = readMapEvents(session.image, descriptor.header).objects[target.eventIndex]!
    expect(event.script).toBe(outcome.scriptPointer)
    const graph = walkScriptGraph(session.image, [
      { pointer: event.script, source: { kind: 'object-event' } }
    ])
    expect(graph.coverage.decodeFailures).toBe(0)
  })

  it('preserves the old script and undoes byte-exactly', () => {
    const outcome = plan()
    const session = createDocumentSession(romPath as string, bytes)
    const digest = (): string =>
      createHash('sha256').update(session.image.exportBytes()).digest('hex')
    const before = digest()
    const oldOffset = target.expectedScriptPointer - 0x0800_0000
    const oldPrefix = session.image.readBytes(oldOffset, 16)

    session.stageChangeSet(outcome.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(outcome.changeSet.id)
    expect(session.image.readBytes(oldOffset, oldPrefix.length)).toEqual(oldPrefix)
    session.undo()
    expect(digest()).toBe(before)
  })
})
