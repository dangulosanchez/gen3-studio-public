import { describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { GbaAddressSpace, GBA_ROM_BASE, RomImage, type RomOffset } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace, type ClaimedSpan } from '@gen3/rom-alloc'
import {
  resolveStdScripts,
  walkScriptGraph,
  type ScriptBlockRecord,
  type ScriptGraph
} from '@gen3/rom-scripts'
import {
  discoverInteriorBlockOwner,
  planScriptBlockRecompile,
  type ScriptBlockRecompileContext
} from './script-structural-edit'

/**
 * A small synthetic script image, built the same way `script-operand-edit.
 * test.ts` builds one — this package boundary does not reach into
 * `rom-scripts`' own internal test fixtures.
 */
const ROM_SIZE = 0x1000

class SyntheticScriptImage {
  readonly bytes = new Uint8Array(ROM_SIZE)

  write(offset: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, offset)
    return this
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function u16le(value: number): readonly number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

const ENTRY_POINTER = (GBA_ROM_BASE + 0x100) >>> 0

/** setflag 0x900 (3 B); setvar 0x8000, 5 (5 B); end (1 B) — one block, 9 B. */
function romWithBlock(): RomImage {
  return new SyntheticScriptImage()
    .write(0x100, [
      0x29,
      ...u16le(0x900), // setflag 0x900
      0x16,
      ...u16le(0x8000),
      ...u16le(5), // setvar 0x8000, 5
      0x02 // end
    ])
    .build()
}

/** playfanfare 370 (3 B); return (1 B) — one block, 4 B, ending in a real terminator. */
function romWithTerminatedBlock(): RomImage {
  return new SyntheticScriptImage().write(0x100, [0x31, ...u16le(370), 0x03]).build()
}

describe('planScriptBlockRecompile', () => {
  it('reorders commands that keep the same total length', () => {
    const rom = romWithBlock()
    const plan = planScriptBlockRecompile(rom, {
      scriptPointer: ENTRY_POINTER,
      blockOffset: 0x100,
      commands: [
        { mnemonic: 'setvar', operands: [0x8000, 5] },
        { mnemonic: 'setflag', operands: [0x900] },
        { mnemonic: 'end', operands: [] }
      ]
    })

    expect(plan.observed.commands.map((c) => c.mnemonic)).toEqual(['setvar', 'setflag', 'end'])
    expect(plan.changeSet.patches[0]?.offset).toBe(0x100)
  })

  it('swaps one command for another of equal encoded size', () => {
    // checkflag has the same u16-flag shape as setflag: 3 bytes either way.
    const rom = romWithBlock()
    const plan = planScriptBlockRecompile(rom, {
      scriptPointer: ENTRY_POINTER,
      blockOffset: 0x100,
      commands: [
        { mnemonic: 'checkflag', operands: [0x900] },
        { mnemonic: 'setvar', operands: [0x8000, 5] },
        { mnemonic: 'end', operands: [] }
      ]
    })

    expect(plan.observed.commands[0]?.mnemonic).toBe('checkflag')
  })

  it('refuses when the new commands encode shorter than the block', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'end', operands: [] }
        ]
      })
    ).toThrow(/9 bytes.*take 4/su)
  })

  it('refuses when the new commands encode longer than the block', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'setvar', operands: [0x8000, 5] },
          { mnemonic: 'setvar', operands: [0x8001, 6] },
          { mnemonic: 'end', operands: [] }
        ]
      })
    ).toThrow(/9 bytes.*take 14/su)
  })

  it('refuses a command with a pointer operand', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'loadword', operands: [0, (GBA_ROM_BASE + 0x300) >>> 0] },
          { mnemonic: 'end', operands: [] }
        ]
      })
    ).toThrow(/is a pointer/u)
  })

  it('refuses an empty command list', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: []
      })
    ).toThrow(/at least one command/u)
  })

  it('refuses an unknown block offset', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x200,
        commands: [{ mnemonic: 'end', operands: [] }]
      })
    ).toThrow(/No block at/u)
  })

  it('refuses to move a non-continuing command out of last place', () => {
    // Reordering `return` before `playfanfare` would make the walker stop
    // decoding this block at `return` — the tail becomes orphaned bytes, not
    // commands. Found by testing against a real corpus block of exactly this
    // shape before this guard existed.
    const rom = romWithTerminatedBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'return', operands: [] },
          { mnemonic: 'playfanfare', operands: [370] }
        ]
      })
    ).toThrow(/does not continue/u)
  })

  it('allows a non-continuing command as the last line', () => {
    const rom = romWithTerminatedBlock()
    const plan = planScriptBlockRecompile(rom, {
      scriptPointer: ENTRY_POINTER,
      blockOffset: 0x100,
      commands: [
        { mnemonic: 'playfanfare', operands: [123] },
        { mnemonic: 'return', operands: [] }
      ]
    })

    expect(plan.observed.commands.map((c) => c.mnemonic)).toEqual(['playfanfare', 'return'])
  })

  it('names which line failed to build', () => {
    const rom = romWithBlock()
    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'not_a_real_command', operands: [] }
        ]
      })
    ).toThrow(/Line 2/u)
  })
})

/**
 * Growing or shrinking the *starting* block — the one address the script's
 * owner points at directly. A separate fixture from the same-length tests
 * above: this needs a real owner word in the image (`RomPointerScan.
 * referrersTo` finds owners by scanning for the exact pointer value, so one
 * has to actually be there) and a free-space survey to allocate into.
 */
const RESIZE_ROM_SIZE = 0x10000
const RESIZE_FILL = 0xff
/** Past this, the image is free space a relocation can land in. */
const RESIZE_CLAIMED_END = 0x200
const OWNER_OFFSET = 0x10
const RESIZE_ENTRY_POINTER = (GBA_ROM_BASE + 0x100) >>> 0

function u32le(value: number): readonly number[] {
  const v = value >>> 0
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
}

class SyntheticResizableImage {
  readonly bytes = new Uint8Array(RESIZE_ROM_SIZE).fill(RESIZE_FILL)

  constructor() {
    this.bytes.fill(0, 0, RESIZE_CLAIMED_END)
    this.bytes.set(u32le(RESIZE_ENTRY_POINTER), OWNER_OFFSET)
  }

  write(offset: RomOffset, values: readonly number[]): this {
    this.bytes.set(values, offset)
    return this
  }

  /** A second place naming the same script start, for the "shared" refusal. */
  addSecondOwner(offset: RomOffset): this {
    this.bytes.set(u32le(RESIZE_ENTRY_POINTER), offset)
    return this
  }

  build(): RomImage {
    return RomImage.from(this.bytes)
  }
}

function resizeContextFor(rom: RomImage): ScriptBlockRecompileContext {
  const claimed: ClaimedSpan[] = []
  const pointerScan = RomPointerScan.of(rom)
  const survey = surveyFreeSpace(rom, {
    fillByte: RESIZE_FILL,
    margin: 16,
    minimumRun: 32,
    pointerScan
  })
  return { claimed, pointerScan, survey }
}

describe('planScriptBlockRecompile — growing or shrinking the starting block', () => {
  it('grows the starting block by relocating it and repointing its owner', () => {
    const rom = new SyntheticResizableImage().write(0x100, [0x02]).build() // just `end`

    const plan = planScriptBlockRecompile(
      rom,
      {
        scriptPointer: RESIZE_ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'setvar', operands: [0x8000, 5] },
          { mnemonic: 'end', operands: [] }
        ]
      },
      resizeContextFor(rom)
    )

    expect(plan.strategy).toBe('relocated')
    expect(plan.observed.commands.map((c) => c.mnemonic)).toEqual(['setflag', 'setvar', 'end'])

    const candidate = applyChangeSet(rom, plan.changeSet)
    const space = new GbaAddressSpace(candidate.size)
    expect(space.toOffset(plan.pointer)).not.toBe(0x100)
    expect(candidate.readU32LE(OWNER_OFFSET) >>> 0).toBe(plan.pointer >>> 0)
  })

  it('shrinks the starting block in place, without relocating', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x29, ...u16le(0x900), 0x16, ...u16le(0x8000), ...u16le(5), 0x02])
      .build()

    const plan = planScriptBlockRecompile(
      rom,
      {
        scriptPointer: RESIZE_ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [{ mnemonic: 'end', operands: [] }]
      },
      resizeContextFor(rom)
    )

    expect(plan.strategy).toBe('in-place')
    expect(plan.pointer).toBe(RESIZE_ENTRY_POINTER)
    expect(plan.observed.commands.map((c) => c.mnemonic)).toEqual(['end'])
  })

  it('refuses to resize without allocator context', () => {
    const rom = new SyntheticResizableImage().write(0x100, [0x02]).build()

    expect(() =>
      planScriptBlockRecompile(rom, {
        scriptPointer: RESIZE_ENTRY_POINTER,
        blockOffset: 0x100,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'end', operands: [] }
        ]
      })
    ).toThrow(/needs allocator context/u)
  })

  it('refuses when more than one place points at the same script start', () => {
    const image = new SyntheticResizableImage().write(0x100, [0x02])
    image.addSecondOwner(0x14)
    const rom = image.build()

    expect(() =>
      planScriptBlockRecompile(
        rom,
        {
          scriptPointer: RESIZE_ENTRY_POINTER,
          blockOffset: 0x100,
          commands: [
            { mnemonic: 'setflag', operands: [0x900] },
            { mnemonic: 'end', operands: [] }
          ]
        },
        resizeContextFor(rom)
      )
    ).toThrow(/planned as exclusive/u)
  })
})

/**
 * Growing or shrinking an *interior* block — one reached from partway
 * through another block, rather than the script's own start. The owner is
 * discovered from the graph itself (`discoverInteriorBlockOwner`), not
 * `RomPointerScan` alone, so every context here also carries a
 * `corpusGraph` — in production the merged walk of every map-derived
 * script root; in these synthetic fixtures, a walk from the same single
 * entry point is sufficient, since the one edge under test is already
 * visible in it.
 */
function pointerTo(offset: RomOffset): number {
  return (GBA_ROM_BASE + offset) >>> 0
}

function corpusGraphFor(rom: RomImage, pointer: number): ScriptGraph {
  return walkScriptGraph(rom, [{ pointer, source: { kind: 'manual' } }], {
    stdScripts: resolveStdScripts(rom)
  })
}

function resizeContextWithCorpus(rom: RomImage): ScriptBlockRecompileContext {
  return { ...resizeContextFor(rom), corpusGraph: corpusGraphFor(rom, RESIZE_ENTRY_POINTER) }
}

describe('planScriptBlockRecompile — growing or shrinking an interior block', () => {
  it('grows an interior block reached by exactly one goto, repointing the goto', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x05, ...u32le(pointerTo(0x120))]) // goto @0x120
      .write(0x120, [0x02]) // end
      .build()

    const plan = planScriptBlockRecompile(
      rom,
      {
        scriptPointer: RESIZE_ENTRY_POINTER,
        blockOffset: 0x120,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'end', operands: [] }
        ]
      },
      resizeContextWithCorpus(rom)
    )

    expect(plan.strategy).toBe('relocated')
    expect(plan.observed.commands.map((c) => c.mnemonic)).toEqual(['setflag', 'end'])

    const candidate = applyChangeSet(rom, plan.changeSet)
    // The goto's own operand — not the script's entry pointer at all — now
    // holds the new address.
    expect(candidate.readU32LE(0x101) >>> 0).toBe(plan.pointer >>> 0)
    // Fork, not relocation: the old block's byte is left exactly alone.
    expect(candidate.readU8(0x120)).toBe(0x02)
  })

  it('grows an interior block reached by exactly one call, repointing the call', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x04, ...u32le(pointerTo(0x140)), 0x02]) // call @0x140; end
      .write(0x140, [0x03]) // return
      .build()

    const plan = planScriptBlockRecompile(
      rom,
      {
        scriptPointer: RESIZE_ENTRY_POINTER,
        blockOffset: 0x140,
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'return', operands: [] }
        ]
      },
      resizeContextWithCorpus(rom)
    )

    expect(plan.strategy).toBe('relocated')
    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(candidate.readU32LE(0x101) >>> 0).toBe(plan.pointer >>> 0)
  })

  it('refuses when two edges reach the same interior block', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [
        0x04,
        ...u32le(pointerTo(0x140)), // call @0x140
        0x05,
        ...u32le(pointerTo(0x140)) // goto @0x140
      ])
      .write(0x140, [0x03]) // return
      .build()

    expect(() =>
      planScriptBlockRecompile(
        rom,
        {
          scriptPointer: RESIZE_ENTRY_POINTER,
          blockOffset: 0x140,
          commands: [
            { mnemonic: 'setflag', operands: [0x900] },
            { mnemonic: 'return', operands: [] }
          ]
        },
        resizeContextWithCorpus(rom)
      )
    ).toThrow(/[Cc]hanges all of them/u)
  })

  it('refuses when something undeclared also holds this block’s address', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x05, ...u32le(pointerTo(0x120))]) // goto @0x120
      .write(0x120, [0x02]) // end
      // A stray copy of the same address, backed by no real command —
      // inert data in the zero-filled prefix, nowhere near the script.
      .write(0x50, u32le(pointerTo(0x120)))
      .build()

    expect(() =>
      planScriptBlockRecompile(
        rom,
        {
          scriptPointer: RESIZE_ENTRY_POINTER,
          blockOffset: 0x120,
          commands: [
            { mnemonic: 'setflag', operands: [0x900] },
            { mnemonic: 'end', operands: [] }
          ]
        },
        resizeContextWithCorpus(rom)
      )
    ).toThrow(/neither script graph resolved/u)
  })

  it('refuses without a corpus-wide script graph', () => {
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x05, ...u32le(pointerTo(0x120))])
      .write(0x120, [0x02])
      .build()

    expect(() =>
      planScriptBlockRecompile(
        rom,
        {
          scriptPointer: RESIZE_ENTRY_POINTER,
          blockOffset: 0x120,
          commands: [
            { mnemonic: 'setflag', operands: [0x900] },
            { mnemonic: 'end', operands: [] }
          ]
        },
        resizeContextFor(rom) // no corpusGraph
      )
    ).toThrow(/corpus-wide script graph/u)
  })
})

/**
 * `discoverInteriorBlockOwner` directly, for the two refusal shapes a
 * single-root production graph can never actually construct: a block whose
 * *only* recognized boundary comes from a fallthrough, or one with no known
 * predecessor of any kind. Both require a second, independent root sharing
 * the same graph — exactly what the real corpus-wide graph is — so these
 * build one directly with `walkScriptGraph` rather than going through
 * `planScriptBlockRecompile`'s single-root entry point.
 */
describe('discoverInteriorBlockOwner', () => {
  function findBlockAt(graph: ScriptGraph, offset: RomOffset): ScriptBlockRecord {
    const found = [...graph.blocks.values()].find((block) => block.offset === offset)
    if (found === undefined) throw new Error(`No block at 0x${offset.toString(16)} in this graph`)
    return found
  }

  it('refuses a block reached only by falling through from the one before it', () => {
    // setflag 0x900 (continues, 3 B: 0x100-0x102) falls straight into 0x103,
    // which is independently a block only because it is *also* supplied as
    // its own root here — nothing else, of any kind, targets it.
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x29, ...u16le(0x900)])
      .write(0x103, [0x02]) // end
      .build()

    const graph = walkScriptGraph(
      rom,
      [
        { pointer: pointerTo(0x100), source: { kind: 'manual' } },
        { pointer: pointerTo(0x103), source: { kind: 'manual' } }
      ],
      { stdScripts: resolveStdScripts(rom) }
    )
    const block = findBlockAt(graph, 0x103)
    const scan = RomPointerScan.of(rom)

    const outcome = discoverInteriorBlockOwner(rom, graph, block, scan, graph)

    expect('refusal' in outcome && outcome.refusal.reason).toBe('fallthrough-only')
  })

  it('refuses a block nothing is found to reach at all', () => {
    // Both blocks terminate cleanly — no fallthrough — and nothing else
    // names 0x101. It only exists here because it too is supplied as its
    // own root.
    const rom = new SyntheticResizableImage()
      .write(0x100, [0x02]) // end
      .write(0x101, [0x02]) // end
      .build()

    const graph = walkScriptGraph(
      rom,
      [
        { pointer: pointerTo(0x100), source: { kind: 'manual' } },
        { pointer: pointerTo(0x101), source: { kind: 'manual' } }
      ],
      { stdScripts: resolveStdScripts(rom) }
    )
    const block = findBlockAt(graph, 0x101)
    const scan = RomPointerScan.of(rom)

    const outcome = discoverInteriorBlockOwner(rom, graph, block, scan, graph)

    expect('refusal' in outcome && outcome.refusal.reason).toBe('none-found')
  })
})
