import { describe, expect, it } from 'vitest'
import type { CutsceneDocumentPayload } from '@gen3/contracts'
import { RomImage } from '@gen3/rom-core'
import { renderScript, walkScriptGraph } from '@gen3/rom-scripts'
import { compileCutsceneBundle } from './cutscene-install'

const document: CutsceneDocumentPayload = {
  version: 1,
  title: 'Test scene',
  map: { group: 0, number: 1, name: 'Test' },
  duration: 6,
  actors: [
    {
      id: 'hero',
      label: 'Hero',
      graphicsId: 1,
      localId: 2,
      x: 4,
      y: 4,
      direction: 'south',
      visible: true
    }
  ],
  cues: [
    { id: 'move', kind: 'move', actorId: 'hero', at: 0, duration: 1, toX: 6, toY: 3 },
    { id: 'face', kind: 'face', actorId: 'hero', at: 1, direction: 'east' },
    {
      id: 'line',
      kind: 'dialogue',
      actorId: 'hero',
      at: 1,
      duration: 2,
      text: "Let's go!"
    },
    { id: 'music', kind: 'music', at: 3, songId: 42 },
    { id: 'flag', kind: 'flag', at: 3, flagId: 0x120, value: true },
    { id: 'wait', kind: 'wait', at: 3, duration: 1 }
  ]
}

describe('cutscene ROM compiler', () => {
  it('emits a decoded script graph plus terminated movement resources', () => {
    const start = 0x400
    const bytes = new Uint8Array(0x4000).fill(0xff)
    const bundle = compileCutsceneBundle(start, bytes.length, document)
    bytes.set(bundle.bytes, start)
    const rom = RomImage.from(bytes)
    const graph = walkScriptGraph(rom, [
      { pointer: 0x0800_0000 + start, source: { kind: 'object-event' } }
    ])
    const rendered = renderScript(rom, graph)
    const names = rendered.blocks[0]!.statements.map((statement) => statement.mnemonic)

    expect(graph.coverage.decodeFailures).toBe(0)
    expect(names[0]).toBe('lockall')
    expect(names).toContain('applymovement')
    expect(names).toContain('msgbox')
    expect(names).toContain('playbgm')
    expect(names).toContain('setflag')
    expect(names.slice(-2)).toEqual(['releaseall', 'end'])
    expect(bundle.resourceCount).toBe(3)
  })

  it('refuses movement assigned to a preview-only guest actor', () => {
    expect(() =>
      compileCutsceneBundle(0x400, 0x4000, {
        ...document,
        actors: [{ ...document.actors[0]!, localId: null }]
      })
    ).toThrow(/guest actor/u)
  })

  it('refuses numeric song and flag IDs that would index outside Emerald storage', () => {
    expect(() =>
      compileCutsceneBundle(0x400, 0x4000, {
        ...document,
        cues: [{ id: 'music', kind: 'music', at: 0, songId: 610 }]
      })
    ).toThrow(/song table/iu)
    expect(() =>
      compileCutsceneBundle(0x400, 0x4000, {
        ...document,
        cues: [{ id: 'flag', kind: 'flag', at: 0, flagId: 0x1000, value: true }]
      })
    ).toThrow(/flag storage/iu)
  })
})
