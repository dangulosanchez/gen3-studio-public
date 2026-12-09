import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { renderScript, walkScriptGraph } from '@gen3/rom-scripts'
import { compileTrainerEventBundle } from './event-logic-install'

describe('trainer event logic compiler', () => {
  it('emits a self-contained script whose text pointers decode through the ordinary graph', () => {
    const start = 0x400
    const bytes = new Uint8Array(0x2000).fill(0xff)
    const bundle = compileTrainerEventBundle(start, bytes.length, {
      trainerId: 42,
      introText: 'Ready?',
      defeatText: 'I lost!',
      afterText: "I'll train hard.",
      sightRange: 3
    })
    bytes.set(bundle, start)
    const rom = RomImage.from(bytes)
    const graph = walkScriptGraph(rom, [
      { pointer: 0x08000000 + start, source: { kind: 'object-event' } }
    ])
    const rendered = renderScript(rom, graph)

    expect(graph.coverage.decodeFailures).toBe(0)
    expect(rendered.blocks[0].statements.map((statement) => statement.mnemonic)).toEqual([
      'lock',
      'faceplayer',
      'trainerbattle',
      'msgbox',
      'release',
      'end'
    ])
    expect(
      rendered.blocks[0].statements
        .flatMap((statement) => statement.args)
        .some((arg) => arg.domain === 'trainer' && arg.value === 42)
    ).toBe(true)
    expect(
      rendered.blocks[0].statements
        .flatMap((statement) => statement.args)
        .some((arg) => arg.text.includes('I’ll train hard.'))
    ).toBe(true)
  })
})
