import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import {
  BROKEN_SCRIPT,
  hasNoScript,
  NO_SCRIPT,
  recogniseScriptArchetype,
  walkScriptGraph,
  type ScriptArchetype,
  type ScriptCommand
} from '@gen3/rom-scripts'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Recognising what every object event in a real ROM is.
 *
 * The unit tests for the rules live beside the classifier. What only a whole
 * ROM can answer is the question the feature exists for: *does this actually
 * name most of what a mapper is looking at?* A recogniser that is correct on
 * six synthetic scripts and silent on nine hundred real ones is not useful.
 *
 * So this pins coverage, not just correctness — and it pins the shape of the
 * corpus too, because a large swing in the mix is worth being told about.
 */
describe.skipIf(!romPath)('recognising object scripts across a whole ROM', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

  /** Every object event's archetype, decoded once per distinct pointer. */
  const census = ((): {
    total: number
    named: number
    counts: Map<string, number>
    absent: number
  } => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const byPointer = new Map<number, ScriptArchetype | null>()
    const counts = new Map<string, number>()
    let total = 0
    let named = 0
    let absent = 0

    for (const descriptor of index.maps) {
      for (const object of readMapEvents(rom, descriptor.header).objects) {
        total += 1
        const pointer = object.script

        if (hasNoScript(pointer)) {
          absent += 1
          named += 1
          counts.set(NO_SCRIPT.id, (counts.get(NO_SCRIPT.id) ?? 0) + 1)
          continue
        }

        let archetype = byPointer.get(pointer)
        if (archetype === undefined) {
          const graph = walkScriptGraph(rom, [
            { pointer, source: { kind: 'object-event' as const } }
          ])
          const commands: ScriptCommand[] = []
          for (const block of graph.blocks.values()) commands.push(...block.commands)
          // A non-null pointer that decodes to nothing is a dangling pointer,
          // which is a different answer from "no script" and a worse one.
          archetype = commands.length === 0 ? BROKEN_SCRIPT : recogniseScriptArchetype(commands)
          byPointer.set(pointer, archetype)
        }

        if (archetype) {
          named += 1
          counts.set(archetype.id, (counts.get(archetype.id) ?? 0) + 1)
        }
      }
    }

    return { total, named, counts, absent }
  })()

  it('names the great majority of what a mapper sees', () => {
    // Measured at 99.5% when written. The bar is deliberately below that: this
    // is a floor the feature must keep clearing, not a number to re-pin every
    // time a script is edited.
    const share = census.named / census.total
    expect(census.total).toBeGreaterThan(2000)
    expect(share, `named ${census.named} of ${census.total}`).toBeGreaterThan(0.9)
  })

  it('finds every archetype the corpus is known to contain', () => {
    // Each of these was measured in a real ROM before the rules were written.
    // A rule that stops matching its own evidence is the failure this catches.
    for (const id of [
      'trainer-battle',
      'field-move-obstacle',
      'conversation',
      'one-time-conversation',
      'gives-item'
    ]) {
      expect(census.counts.get(id) ?? 0, `no ${id} recognised`).toBeGreaterThan(0)
    }
  })

  it('separates having no script from having a broken one', () => {
    // Measured: a stock Emerald has 778 object events with no script and none
    // of them are a mistake — wandering townspeople, decorations. So "no
    // script" must not read as a defect. A pointer that is not null and does
    // not resolve is a different matter: the player interacting with it sends
    // the interpreter somewhere that is not a script.
    expect(hasNoScript(0)).toBe(true)
    expect(hasNoScript(0xffffffff)).toBe(false)
    expect(hasNoScript(0x08160000)).toBe(false)
    expect(NO_SCRIPT.id).not.toBe(BROKEN_SCRIPT.id)

    const withoutScript = census.counts.get(NO_SCRIPT.id) ?? 0
    expect(withoutScript).toBeGreaterThan(500)
  })

  it('never claims certainty about a shape it only inferred', () => {
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const seen = new Set<number>()

    for (const descriptor of index.maps) {
      for (const object of readMapEvents(rom, descriptor.header).objects) {
        if (hasNoScript(object.script) || seen.has(object.script)) continue
        seen.add(object.script)

        const graph = walkScriptGraph(rom, [
          { pointer: object.script, source: { kind: 'object-event' as const } }
        ])
        const commands: ScriptCommand[] = []
        for (const block of graph.blocks.values()) commands.push(...block.commands)
        const archetype = recogniseScriptArchetype(commands)
        if (!archetype || archetype.confidence !== 'certain') continue

        // A `certain` verdict must be traceable to one unambiguous command.
        const mnemonics = new Set(commands.map((command) => command.mnemonic))
        const decisive: Readonly<Record<string, readonly string[]>> = {
          'trainer-battle': ['trainerbattle', 'dotrainerbattle'],
          'field-move-obstacle': ['checkpartymove'],
          shop: ['pokemart', 'pokemartdecoration', 'pokemartdecoration2'],
          'gift-pokemon': ['givemon', 'giveegg'],
          'static-encounter': ['setwildbattle', 'dowildbattle'],
          'gives-item': ['additem', 'checkitemspace', 'addpcitem'],
          'no-script': [],
          'broken-script': []
        }
        const required = decisive[archetype.id]
        expect(required, `${archetype.id} claims certainty with no decisive command`).toBeDefined()
        if (!required || required.length === 0) continue
        expect(
          required.some((mnemonic) => mnemonics.has(mnemonic)),
          `0x${object.script.toString(16)} was called ${archetype.id} without any of ${required.join('/')}`
        ).toBe(true)
      }
    }
  })
})
