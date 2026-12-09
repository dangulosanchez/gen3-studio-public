import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { flagName, resolveStdScripts, walkScriptGraph } from '@gen3/rom-scripts'
import { createDocumentSession } from './document-sessions'
import { planScriptOperandEdit, type ScriptOperandEditRequest } from './script-operand-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The first script write after text editing, against a real command a real
 * NPC uses. Finding a genuine `setflag` by searching rather than hardcoding
 * one map's coordinates — the same "measure, don't guess" discipline the
 * layout-resize and learnset suites use for their fixtures.
 */
describe.skipIf(!romPath)('editing a scalar script operand in a clean Emerald', () => {
  let rom: RomImage
  let target: { scriptPointer: number; commandOffset: number; originalFlag: number }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const stdScripts = resolveStdScripts(rom)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    for (const descriptor of index.maps) {
      const events = readMapEvents(rom, descriptor.header)
      for (const object of events.objects) {
        if (object.script === 0) continue
        const graph = walkScriptGraph(
          rom,
          [{ pointer: object.script, source: { kind: 'manual' } }],
          {
            stdScripts
          }
        )
        for (const block of graph.blocks.values()) {
          for (const command of block.commands) {
            if (command.mnemonic !== 'setflag') continue
            const flag = command.operands.find((op) => op.key === 'flag')
            if (flag === undefined) continue
            target = {
              scriptPointer: object.script,
              commandOffset: command.offset,
              originalFlag: flag.value
            }
            return
          }
        }
      }
    }
    throw new Error('No setflag command found across the map data')
  })

  const request = (value: number): ScriptOperandEditRequest => ({
    scriptPointer: target.scriptPointer,
    commandOffset: target.commandOffset,
    operandKey: 'flag',
    value
  })

  it('finds a real setflag to edit', () => {
    expect(target.originalFlag).toBeGreaterThanOrEqual(0)
    expect(flagName(target.originalFlag)).not.toBeNull()
  })

  it('changes the flag and reads back a name for the new value too', () => {
    // A flag comfortably clear of any real story flag, so the edit is
    // unambiguous regardless of which NPC search happened to find.
    const newFlag = 0x900
    const plan = planScriptOperandEdit(rom, request(newFlag))

    expect(plan.observed.operands.find((op) => op.key === 'flag')?.value).toBe(newFlag)
    expect(flagName(newFlag)).not.toBeNull()
  })

  it('changes nothing outside the two operand bytes', () => {
    const plan = planScriptOperandEdit(rom, request(0x901))

    expect(plan.changeSet.changedByteCount).toBe(2)
    expect(plan.changeSet.patches).toHaveLength(1)
    expect(plan.changeSet.patches[0]?.offset).toBe(target.commandOffset + 1)
  })

  it('leaves the original bytes in the session image until applied, and undo restores exactly', () => {
    const plan = planScriptOperandEdit(rom, request(0x902))
    const session = createDocumentSession(romPath as string, rom.exportBytes())
    const digest = (): string =>
      createHash('sha1').update(session.image.exportBytes()).digest('hex')
    const original = digest()

    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(plan.changeSet.id)
    expect(digest()).not.toBe(original)

    session.undo()
    expect(digest()).toBe(original)
  })
})
