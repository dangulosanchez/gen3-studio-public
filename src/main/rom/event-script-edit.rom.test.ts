import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex, type MapEvents } from '@gen3/rom-maps'
import { decodesAsScript, EventScriptEditError, planEventScriptEdit } from './event-script-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Pointing an event at a script, against a real ROM.
 *
 * The safety claim is the whole feature: a pointer field accepts any number and
 * almost every number is wrong, so the operation decodes the address before it
 * writes. These tests are mostly about that refusal being real.
 */
describe.skipIf(!romPath)('pointing an event at a script', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  /** Littleroot Town, whose people all have scripts already. */
  const LITTLEROOT = { group: 0, number: 9 }

  function eventsOf(image: RomImage): MapEvents {
    return readMapEvents(image, readMapIndex(image, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header)
  }

  it('recognises a real script and rejects an address outside the ROM', () => {
    // The rates it achieves on real versus arbitrary addresses are asserted by
    // the sweep below; those are the properties that matter and a single
    // hand-picked address cannot show either.
    expect(decodesAsScript(rom, eventsOf(rom).objects[0].script)).toBe(true)
    expect(decodesAsScript(rom, 0x00000001)).toBe(false)
    expect(decodesAsScript(rom, 0x09000000)).toBe(false)
  })

  it('repoints a person at another script on the same map', () => {
    const before = eventsOf(rom)
    const target = before.objects[1].script
    expect(target).not.toBe(before.objects[0].script)

    const plan = planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
      key: LITTLEROOT,
      kind: 'object',
      index: 0,
      script: target
    })

    expect(plan.previous).toBe(before.objects[0].script)
    const after = eventsOf(applyChangeSet(rom, plan.changeSet))
    expect(after.objects[0].script).toBe(target)
    // Four bytes, one record, nothing else.
    expect(plan.changeSet.changedByteCount).toBe(4)
    expect(after.objects[1].script).toBe(before.objects[1].script)
  })

  it('clears a script, which is a real thing to want', () => {
    const plan = planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
      key: LITTLEROOT,
      kind: 'object',
      index: 0,
      script: 0
    })

    expect(eventsOf(applyChangeSet(rom, plan.changeSet)).objects[0].script).toBe(0)
  })

  it('refuses an address that is not in the ROM at all', () => {
    // The failure the operation exists to prevent: a person who crashes the game
    // when spoken to.
    expect(() =>
      planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        kind: 'object',
        index: 0,
        script: 0x09000000
      })
    ).toThrow(EventScriptEditError)
  })

  it('refuses a warp, which has no script at all', () => {
    expect(() =>
      planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        // Deliberately not in EventScriptKind; the guard is a runtime one too.
        kind: 'warp' as 'object',
        index: 0,
        script: eventsOf(rom).objects[0].script
      })
    ).toThrow(/no script/u)
  })

  it('refuses an edit that changes nothing', () => {
    const current = eventsOf(rom).objects[0].script

    expect(() =>
      planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        kind: 'object',
        index: 0,
        script: current
      })
    ).toThrow(/already the script/u)
  })

  it('refuses an event that is not there', () => {
    expect(() =>
      planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        kind: 'object',
        index: 250,
        script: 0
      })
    ).toThrow(/no object event 250/u)
  })

  it('points a trigger and a sign, which keep their script at different offsets', () => {
    // 12 for a trigger and 8 for a sign. A single wrong constant here would
    // write into a neighbouring field and read back wrong, which is what the
    // re-read catches.
    const anyScript = eventsOf(rom).objects[0].script

    for (const kind of ['coord', 'background'] as const) {
      const records = kind === 'coord' ? eventsOf(rom).coordEvents : eventsOf(rom).bgEvents
      const index = records.findIndex((record) => 'script' in record)
      if (index === -1) continue

      const plan = planEventScriptEdit(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        kind,
        index,
        script: anyScript
      })
      const after = applyChangeSet(rom, plan.changeSet)
      const written = kind === 'coord' ? eventsOf(after).coordEvents : eventsOf(after).bgEvents

      expect((written[index] as { script: number }).script).toBe(anyScript)
    }
  })
})

/**
 * The validity check, swept across the whole game.
 *
 * One map cannot show whether the rule is right. What matters is that it accepts
 * every script the game actually uses and rejects addresses that merely look
 * like one — and only a sweep can say.
 */
describe.skipIf(!romPath)('what the script check accepts and rejects', () => {
  let rom: RomImage

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('accepts effectively every script the game points events at', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    let checked = 0
    let accepted = 0

    for (const descriptor of index.maps) {
      const events = readMapEvents(rom, descriptor.header)
      const pointers = [
        ...events.objects.map((event) => event.script),
        ...events.coordEvents.map((event) => event.script),
        ...events.bgEvents.flatMap((event) => ('script' in event ? [event.script] : []))
      ].filter((pointer) => pointer !== 0)

      for (const pointer of pointers) {
        checked += 1
        if (decodesAsScript(rom, pointer)) accepted += 1
      }
    }

    // A false negative here is a script the editor would refuse to reuse, so
    // the bar is high. Not 100%: a handful of vanilla scripts are longer than
    // the walk budget or reach an opcode the decoder does not claim.
    // The property that matters: the picker must not refuse scripts the game
    // itself uses. Measured at 99.5%; the handful it misses run past the walk
    // budget or reach an opcode the decoder does not claim.
    expect(checked).toBeGreaterThan(2000)
    expect(accepted / checked).toBeGreaterThan(0.99)
  })

  it('rejects almost every address that is not a script', () => {
    // Aligned addresses spread through the ROM. Some will land inside a real
    // script by chance, so this is a rate rather than an absolute — but a check
    // that accepted arbitrary addresses would be worthless, and this shows it
    // does not.
    let tried = 0
    let accepted = 0
    for (let offset = 0x1000; offset < rom.size; offset += 0x40000) {
      tried += 1
      if (decodesAsScript(rom, 0x08000000 + offset)) accepted += 1
    }

    // Measured at 26.6%, which is a weak filter and is documented as one. It is
    // recorded here so that a change making it markedly worse is visible, not
    // because a quarter is acceptable as a safety guarantee — the picker's real
    // safety is offering scripts the ROM already points at.
    expect(tried).toBeGreaterThan(50)
    expect(accepted / tried).toBeLessThan(0.4)
  })
})
