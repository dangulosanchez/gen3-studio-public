import { GBA_ROM_BASE } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { walkScriptGraph, type ScriptEntryRequest } from '../cfg/walker'
import { pointerTo, ScriptRomBuilder } from '../synthetic-script.fixture'
import {
  isMsgboxStdScript,
  resolveStdScripts,
  StandardScriptRegistry,
  StdScript,
  STD_SCRIPT_COUNT,
  STD_SCRIPTS_ANCHOR,
  stdScriptIndex,
  stdScriptName
} from './std-scripts'

const entry = (offset: number): ScriptEntryRequest => ({
  pointer: (GBA_ROM_BASE + offset) >>> 0,
  source: { kind: 'object-event' }
})

/** A ROM whose standard-script table at 0x900 points MSGBOX_NPC at 0x200. */
function romWithStdTable(): ReturnType<ScriptRomBuilder['build']> {
  const table: number[] = []
  for (let index = 0; index < STD_SCRIPT_COUNT; index += 1) {
    table.push(...pointerTo(index === StdScript.MsgboxNpc ? 0x200 : 0x280))
  }

  return new ScriptRomBuilder()
    .write(0x100, [
      0x09,
      StdScript.MsgboxNpc, // callstd MSGBOX_NPC
      0x02 // end
    ])
    .write(0x200, [0x6c, 0x02]) // release; end
    .write(0x280, [0x02]) // end
    .write(0x900, table)
    .build()
}

describe('standard script table', () => {
  it('uses the reference build table order, not the constant listing order', () => {
    // MSGBOX_NPC sits at index 2 in gStdScripts. Assuming the order the
    // constants are usually written in puts it at 4 and mislabels every
    // message in the game.
    expect(stdScriptName(0)).toBe('STD_OBTAIN_ITEM')
    expect(stdScriptName(1)).toBe('STD_FIND_ITEM')
    expect(stdScriptName(2)).toBe('MSGBOX_NPC')
    expect(stdScriptName(7)).toBe('STD_OBTAIN_DECORATION')
    expect(stdScriptName(10)).toBe('MSGBOX_POKENAV')
    expect(STD_SCRIPT_COUNT).toBe(11)
  })

  it('reports an out-of-range index as unnamed rather than guessing', () => {
    expect(stdScriptName(11)).toBeNull()
    expect(stdScriptName(-1)).toBeNull()
  })

  it('knows which indices msgbox may use', () => {
    expect(isMsgboxStdScript(StdScript.MsgboxNpc)).toBe(true)
    expect(isMsgboxStdScript(StdScript.MsgboxPokenav)).toBe(true)
    expect(isMsgboxStdScript(StdScript.ObtainItem)).toBe(false)
    expect(isMsgboxStdScript(StdScript.RegisterMatchCall)).toBe(false)
  })

  it('stdScriptIndex is the exact reverse of stdScriptName, for every index', () => {
    for (let index = 0; index < STD_SCRIPT_COUNT; index += 1) {
      expect(stdScriptIndex(stdScriptName(index) as string)).toBe(index)
    }
  })

  it('reports an unrecognized name as unresolvable rather than guessing', () => {
    expect(stdScriptIndex('NOT_A_REAL_NAME')).toBeNull()
  })
})

describe('StandardScriptRegistry', () => {
  it('names indices without a root, and resolves nothing', () => {
    const registry = StandardScriptRegistry.namesOnly()

    expect(registry.canResolve).toBe(false)
    expect(registry.nameFor(StdScript.MsgboxSign)).toBe('MSGBOX_SIGN')
    expect(registry.pointerFor(romWithStdTable(), StdScript.MsgboxNpc)).toBeNull()
  })

  it('resolves an index to its pointer when the root is known', () => {
    const registry = StandardScriptRegistry.atRoot(0x900)

    expect(registry.canResolve).toBe(true)
    expect(registry.pointerFor(romWithStdTable(), StdScript.MsgboxNpc)).toBe(
      (GBA_ROM_BASE + 0x200) >>> 0
    )
  })

  it('refuses an index past the end of the table', () => {
    const registry = StandardScriptRegistry.atRoot(0x900)
    expect(registry.pointerFor(romWithStdTable(), STD_SCRIPT_COUNT)).toBeNull()
  })
})

describe('resolveStdScripts', () => {
  const TABLE_OFFSET = 0xa0000

  it('resolves the root when the reference sites agree', () => {
    const rom = new ScriptRomBuilder(0xa1000)
    for (const site of STD_SCRIPTS_ANCHOR.referenceSites) {
      rom.write(site, pointerTo(TABLE_OFFSET))
    }

    const registry = resolveStdScripts(rom.build())

    expect(registry.canResolve).toBe(true)
    expect(registry.rootOffset).toBe(TABLE_OFFSET)
  })

  it('falls back to names-only rather than throwing when the sites are absent', () => {
    // An ordinary small fixture ROM has nothing at gStdScripts's real-ROM
    // reference-site offsets — they are simply out of bounds.
    const registry = resolveStdScripts(romWithStdTable())

    expect(registry.canResolve).toBe(false)
    expect(registry.nameFor(StdScript.MsgboxNpc)).toBe('MSGBOX_NPC')
  })

  it('does not agree when the sites split evenly', () => {
    const rom = new ScriptRomBuilder(0xa1000)
    const sites = STD_SCRIPTS_ANCHOR.referenceSites
    sites.slice(0, 2).forEach((site) => rom.write(site, pointerTo(TABLE_OFFSET)))
    sites.slice(2).forEach((site) => rom.write(site, pointerTo(TABLE_OFFSET + 4)))

    const registry = resolveStdScripts(rom.build())

    // A 2-2 split among four sites: neither address holds a majority.
    expect(registry.canResolve).toBe(false)
  })
})

describe('walker integration', () => {
  it('labels a callstd edge by name even with no table root', () => {
    const graph = walkScriptGraph(romWithStdTable(), [entry(0x100)])
    const std = graph.edges.find((edge) => edge.kind === 'std')

    expect(std?.stdName).toBe('MSGBOX_NPC')
    expect(std?.to).toBeNull()
    expect(graph.coverage.pendingStdCalls).toBe(1)
  })

  it('follows a callstd to its standard script once the root is supplied', () => {
    const rom = romWithStdTable()
    const graph = walkScriptGraph(rom, [entry(0x100)], {
      stdScripts: StandardScriptRegistry.atRoot(0x900)
    })

    const std = graph.edges.find((edge) => edge.kind === 'std')

    expect(std?.stdName).toBe('MSGBOX_NPC')
    expect(std?.targetPointer).toBe((GBA_ROM_BASE + 0x200) >>> 0)

    // The gap closes: nothing is pending, and coverage stops being qualified.
    expect(graph.coverage.pendingStdCalls).toBe(0)
    expect(graph.coverage.level).toBe('known-roots')
  })
})
