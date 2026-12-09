import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { decodeGen3Text, GEN3_TEXT_TERMINATOR } from '@gen3/rom-text'
import { resolveStdScripts, walkScriptGraph } from '@gen3/rom-scripts'
import { planScriptPointerRetarget } from './script-pointer-retarget'

const romPath = process.env['GEN3_EMERALD_ROM']

/** Independent of the planner path — the same kind of read `decodesAsText`'s caller does. */
function decodeAtPointer(rom: RomImage, pointer: number): string | null {
  const space = new GbaAddressSpace(rom.size)
  const offset = space.tryToOffset(pointer)
  if (offset === null) return null
  let cursor = offset
  while (cursor < rom.size && cursor - offset < 1024) {
    if (rom.readU8(cursor) === GEN3_TEXT_TERMINATOR) {
      return decodeGen3Text(rom.readBytes(offset, cursor - offset))
    }
    cursor += 1
  }
  return null
}

/**
 * Real msgboxes and real gotos, found by searching the corpus rather than
 * hardcoding a coordinate — the same discipline every other `.rom.test.ts`
 * in this directory uses. The "new" target in each case is another real,
 * already-valid pointer this same search found, so the test proves a
 * retarget against genuine ROM content, not a synthetic stand-in.
 */
describe.skipIf(!romPath)('retargeting script pointers in a clean Emerald', () => {
  let rom: RomImage
  let msgboxes: Array<{ scriptPointer: number; commandOffset: number; textPointer: number }>
  let gotos: Array<{ scriptPointer: number; commandOffset: number; destination: number }>

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const stdScripts = resolveStdScripts(rom)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

    msgboxes = []
    gotos = []

    outer: for (const descriptor of index.maps) {
      const events = readMapEvents(rom, descriptor.header)
      for (const object of events.objects) {
        if (object.script === 0) continue
        const graph = walkScriptGraph(
          rom,
          [{ pointer: object.script, source: { kind: 'manual' } }],
          { stdScripts }
        )
        for (const block of graph.blocks.values()) {
          for (const command of block.commands) {
            if (command.mnemonic === 'loadword' && msgboxes.length < 2) {
              const value = command.operands.find((op) => op.key === 'value')
              const destIndex = command.operands.find((op) => op.key === 'destIndex')
              if (value !== undefined && destIndex?.value === 0) {
                const already = msgboxes.some((entry) => entry.textPointer === value.value)
                if (!already) {
                  msgboxes.push({
                    scriptPointer: object.script,
                    commandOffset: command.offset,
                    textPointer: value.value
                  })
                }
              }
            }
            if (command.mnemonic === 'goto' && gotos.length < 2) {
              const destination = command.operands.find((op) => op.key === 'destination')
              if (destination !== undefined) {
                const already = gotos.some((entry) => entry.destination === destination.value)
                if (!already) {
                  gotos.push({
                    scriptPointer: object.script,
                    commandOffset: command.offset,
                    destination: destination.value
                  })
                }
              }
            }
          }
          if (msgboxes.length >= 2 && gotos.length >= 2) break outer
        }
      }
    }

    if (msgboxes.length < 2) throw new Error('Fewer than two distinct msgbox text pointers found')
    if (gotos.length < 2) throw new Error('Fewer than two distinct goto destinations found')
  })

  it('finds two distinct real msgboxes and two distinct real gotos', () => {
    expect(msgboxes[0]?.textPointer).not.toBe(msgboxes[1]?.textPointer)
    expect(gotos[0]?.destination).not.toBe(gotos[1]?.destination)
  })

  it('points a real msgbox at a different, already-existing real text block', () => {
    const [first, second] = msgboxes as [(typeof msgboxes)[0], (typeof msgboxes)[0]]

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: first.scriptPointer,
      commandOffset: first.commandOffset,
      operandKey: 'value',
      targetKind: 'text',
      newTarget: second.textPointer
    })

    expect(plan.target.kind).toBe('text')
    // Exactly the 4 pointer bytes, no allocation.
    expect(plan.changeSet.changedByteCount).toBe(4)
    expect(plan.changeSet.patches).toHaveLength(1)
    if (plan.target.kind !== 'text') throw new Error('unreachable')

    // Independently decode what the second msgbox's own text already reads
    // as, and confirm the retargeted msgbox now reports the same thing.
    const independentText = decodeAtPointer(rom, second.textPointer)
    expect(independentText).not.toBeNull()
    expect(plan.target.decoded).toBe(independentText)
  })

  it('redirects a real goto at a different, already-existing real block', () => {
    const [first, second] = gotos as [(typeof gotos)[0], (typeof gotos)[0]]

    const plan = planScriptPointerRetarget(rom, {
      scriptPointer: first.scriptPointer,
      commandOffset: first.commandOffset,
      operandKey: 'destination',
      targetKind: 'script',
      newTarget: second.destination
    })

    expect(plan.target.kind).toBe('script')
    expect(plan.changeSet.changedByteCount).toBe(4)
    expect(plan.changeSet.patches).toHaveLength(1)
  })
})
