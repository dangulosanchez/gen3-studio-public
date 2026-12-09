import { GBA_ROM_BASE } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { TrainerBattleType } from '../commands/trainer-battle'
import { pointerTo, ScriptRomBuilder, u16le } from '../synthetic-script.fixture'
import { roundTripBlock, roundTripGraph } from '../verification/round-trip'
import { walkScriptGraph, type ScriptEntryRequest } from './walker'

const entry = (offset: number): ScriptEntryRequest => ({
  pointer: (GBA_ROM_BASE + offset) >>> 0,
  source: { kind: 'object-event', label: 'fixture' }
})

/**
 * A script whose branch target lands inside the run the walker already decoded.
 *
 *   0x100  lock
 *   0x101  goto_if 1, @0x108
 *   0x107  faceplayer
 *   0x108  release          <- also the branch target
 *   0x109  end
 */
function splitFixture(): ReturnType<ScriptRomBuilder['build']> {
  return new ScriptRomBuilder()
    .write(0x100, [
      0x6a, // lock
      0x06,
      0x01,
      ...pointerTo(0x108), // goto_if 1, @0x108
      0x5a, // faceplayer
      0x6c, // release
      0x02 // end
    ])
    .build()
}

describe('walkScriptGraph', () => {
  it('splits a run when a branch targets the middle of it', () => {
    const graph = walkScriptGraph(splitFixture(), [entry(0x100)])

    // Two blocks over five commands, cut at the branch target rather than left
    // as two overlapping blocks covering the same bytes.
    expect(graph.blocks.size).toBe(2)

    const blocks = [...graph.blocks.values()].sort((a, b) => a.offset - b.offset)
    expect(blocks[0].offset).toBe(0x100)
    expect(blocks[0].length).toBe(8)
    expect(blocks[0].terminated).toBe(false)
    expect(blocks[0].commands.map((command) => command.mnemonic)).toEqual([
      'lock',
      'goto_if',
      'faceplayer'
    ])

    expect(blocks[1].offset).toBe(0x108)
    expect(blocks[1].length).toBe(2)
    expect(blocks[1].terminated).toBe(true)
    expect(blocks[1].commands.map((command) => command.mnemonic)).toEqual(['release', 'end'])
  })

  it('records both the conditional branch and the fall-through as edges', () => {
    const graph = walkScriptGraph(splitFixture(), [entry(0x100)])
    const blocks = [...graph.blocks.values()].sort((a, b) => a.offset - b.offset)

    const kinds = graph.edges
      .filter((edge) => edge.from === blocks[0].id && edge.to === blocks[1].id)
      .map((edge) => edge.kind)
      .sort()

    expect(kinds).toEqual(['conditional', 'fallthrough'])
  })

  it('counts known inbound references without claiming they are the only ones', () => {
    const graph = walkScriptGraph(splitFixture(), [entry(0x100)])
    const blocks = [...graph.blocks.values()].sort((a, b) => a.offset - b.offset)

    expect(graph.knownInbound.get(blocks[0].id)).toBe(1) // the entry point
    expect(graph.knownInbound.get(blocks[1].id)).toBe(2) // branch + fall-through

    // A walk finds what its roots reach. It never proves the absence of other
    // references, so it must not report complete coverage.
    expect(graph.coverage.level).not.toBe('complete')
  })

  it('converges two entry points on one block rather than duplicating it', () => {
    const graph = walkScriptGraph(splitFixture(), [entry(0x100), entry(0x100)])

    expect(graph.entryPoints).toHaveLength(2)
    expect(graph.entryPoints[0].blockId).toBe(graph.entryPoints[1].blockId)
    expect(graph.blocks.size).toBe(2)
  })

  it('follows a trainerbattle continuation pointer as a script edge', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x5c,
        TrainerBattleType.ContinueScript,
        ...u16le(0x0022),
        ...u16le(0x0001),
        ...pointerTo(0x300), // intro text
        ...pointerTo(0x340), // defeat text
        ...pointerTo(0x200), // continuation script
        0x02 // end
      ])
      .write(0x200, [0x6c, 0x02]) // release; end
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    const continuation = graph.edges.find((edge) => edge.kind === 'continuation')
    expect(continuation).toBeDefined()
    expect(continuation?.to).not.toBeNull()

    const target = graph.blocks.get(continuation!.to!)
    expect(target?.offset).toBe(0x200)
  })

  it('treats text pointers as resources rather than as script edges', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x67,
        ...pointerTo(0x300), // message @0x300
        0x02 // end
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    expect(graph.edges).toHaveLength(0)
    expect(graph.resources).toHaveLength(1)
    expect(graph.resources[0].domain).toBe('text')
    expect(graph.resources[0].offset).toBe(0x300)
  })

  it('reports dynamic coverage when a branch target is computed at runtime', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0xb8,
        ...pointerTo(0x400), // setvaddress
        0xb9,
        ...pointerTo(0x420) // vgoto
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    expect(graph.coverage.level).toBe('dynamic')
    expect(graph.edges.filter((edge) => edge.kind === 'dynamic').length).toBeGreaterThan(0)
    // A dynamic destination is never resolved to a block.
    for (const edge of graph.edges.filter((e) => e.kind === 'dynamic')) {
      expect(edge.to).toBeNull()
    }
  })

  it('records a standard-script call as an unresolved edge carrying its index', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x09,
        0x04, // callstd 4
        0x02 // end
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])
    const std = graph.edges.find((edge) => edge.kind === 'std')

    expect(std).toBeDefined()
    expect(std?.stdIndex).toBe(4)
    // Unresolvable until the gStdScripts registry is loaded, and honest about it.
    expect(std?.to).toBeNull()
  })

  it('reports an undecodable command instead of walking into the following data', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x6a, // lock
        0xf5 // not a command
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    expect(graph.issues.some((issue) => issue.kind === 'decode')).toBe(true)
    expect(graph.coverage.level).toBe('partial')
    expect(graph.coverage.decodeFailures).toBe(1)
  })

  it('does not downgrade an ordinary script for calling a standard script', () => {
    // msgbox compiles to loadword + callstd, so this is what most scripts in
    // the game look like. A standard-script edge has a known destination behind
    // a registry this walk has not loaded, which is not the same as a
    // destination that cannot be known. Treating them alike would mark almost
    // every script in the ROM as degraded and train users to ignore the signal.
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x6a, // lock
        0x5a, // faceplayer
        0x0f,
        0x00,
        ...pointerTo(0x300), // loadword 0, @text
        0x09,
        0x04, // callstd 4
        0x6c, // release
        0x02 // end
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    expect(graph.coverage.level).toBe('known-roots')
    expect(graph.coverage.pendingStdCalls).toBe(1)
    expect(graph.coverage.unresolvableBranches).toBe(0)
  })

  it('resolves a trainer return to the continuation the battle registered', () => {
    // gotobeatenscript carries no destination of its own. The pointer lives in
    // the trainerbattle a few commands earlier, so the graph can recover it
    // rather than reporting a script it fully understands as unresolvable.
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x5c,
        TrainerBattleType.ContinueScript,
        ...u16le(0x0022),
        ...u16le(0x0000),
        ...pointerTo(0x300), // intro text
        ...pointerTo(0x340), // defeat text
        ...pointerTo(0x200), // continuation script
        0x5f // gotobeatenscript
      ])
      .write(0x200, [0x6c, 0x02]) // release; end
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])
    const back = graph.edges.find((edge) => edge.kind === 'trainer-return')

    expect(back).toBeDefined()
    expect(back?.to).not.toBeNull()
    expect(graph.blocks.get(back!.to!)?.offset).toBe(0x200)

    expect(graph.coverage.level).toBe('known-roots')
    expect(graph.coverage.unresolvableBranches).toBe(0)
  })

  it('still reports a trainer return with no registering battle as unresolvable', () => {
    // The warning has to keep working where it is earned. Without a preceding
    // trainerbattle there is nothing to recover, and guessing an edge would put
    // a fabricated destination into a graph whose whole value is being trusted.
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x6a, // lock
        0x5f // gotobeatenscript, with nothing registering a return
      ])
      .build()

    const graph = walkScriptGraph(rom, [entry(0x100)])

    expect(graph.edges.some((edge) => edge.kind === 'trainer-return')).toBe(false)
    expect(graph.coverage.level).toBe('dynamic')
    expect(graph.coverage.unresolvableBranches).toBe(1)
  })

  it('reports an entry point that does not address this ROM', () => {
    const rom = new ScriptRomBuilder().build()
    const graph = walkScriptGraph(rom, [{ pointer: 0x00000000, source: { kind: 'manual' } }])

    expect(graph.entryPoints[0].blockId).toBeNull()
    expect(graph.issues.some((issue) => issue.kind === 'unresolved-target')).toBe(true)
  })
})

describe('structural oracle', () => {
  it('re-encodes every decoded block back to the original bytes', () => {
    const result = roundTripGraph(splitFixture(), walkScriptGraph(splitFixture(), [entry(0x100)]))

    expect(result.failures).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.blocksChecked).toBe(2)
  })

  it('detects a block whose re-encoding diverges from the ROM', () => {
    const rom = splitFixture()
    const graph = walkScriptGraph(rom, [entry(0x100)])
    const block = [...graph.blocks.values()][0]

    // Corrupt one operand to prove the comparison is byte-level rather than
    // structural: the shape and length are untouched.
    const tampered = {
      ...block,
      commands: block.commands.map((command) =>
        command.mnemonic === 'goto_if'
          ? {
              ...command,
              operands: command.operands.map((operand) =>
                operand.key === 'condition' ? { ...operand, value: 0x02 } : operand
              )
            }
          : command
      )
    }

    const result = roundTripBlock(rom, tampered)

    expect(result.ok).toBe(false)
    expect(result.firstDifference).toBe(2)
  })
})
