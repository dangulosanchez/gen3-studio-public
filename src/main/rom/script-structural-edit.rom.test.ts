import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { GbaAddressSpace, GBA_NULL_POINTER, type GbaPointer, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, mapKeyToString, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { resolveStdScripts, walkScriptGraph, type ScriptBlockRecord } from '@gen3/rom-scripts'
import { collectClaimedSpans } from './claimed-spans'
import { decodesAsScript } from './event-script-edit'
import { collectMapScriptRoots } from './script-roots'
import {
  planScriptBlockRecompile,
  type ScriptBlockRecompileContext,
  type ScriptBlockRecompilePlan
} from './script-structural-edit'

/** One full pointer scan is a few seconds over a 16 MB image; this test does
 *  two (the shared context's, plus the batched ownership lookup below). */
const SETUP_TIMEOUT_MS = 60_000

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Growing a real, already-shipped script's starting block — against a real
 * Emerald, the same "measure, don't guess" discipline every other
 * allocation-consuming write test in this lane uses.
 *
 * The candidate is found by searching the corpus for an object event whose
 * script is singly-owned and whose graph is one flat block — then *trying*
 * the grow, because whether a real block's commands are eligible (no
 * pointer operand, no variant-shaped command) is exactly what
 * `planScriptBlockRecompile` itself already decides; duplicating that rule
 * here would just be a second, possibly-drifting copy of it.
 *
 * Ownership is checked for every candidate in one batched pass
 * (`referrersIntoEach`), not one `referrersTo` scan per candidate — the
 * latter is a full 16 MB pass *per object event*, hundreds of scans instead
 * of one, and blew past the default hook timeout before this fix.
 */
describe.skipIf(!romPath)("growing a real event's starting block", () => {
  let rom: RomImage
  let plan: ScriptBlockRecompilePlan
  let label: string

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    const survey: FreeSpaceReport = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    const context: ScriptBlockRecompileContext = { claimed: claims, pointerScan, survey }

    const stdScripts = resolveStdScripts(rom)
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const space = new GbaAddressSpace(rom.size)

    const candidates: Array<{ pointer: GbaPointer; describedBy: string }> = []
    for (const map of index.maps) {
      const events = readMapEvents(rom, map.header)
      for (const object of events.objects) {
        if (object.script === GBA_NULL_POINTER) continue
        candidates.push({
          pointer: object.script,
          describedBy: `${mapKeyToString(map.key)} object ${object.localId}`
        })
      }
    }

    const { perSpan } = pointerScan.referrersIntoEach(
      candidates.map((candidate) => ({ start: space.toOffset(candidate.pointer), length: 1 }))
    )

    let resolved: { plan: ScriptBlockRecompilePlan; describedBy: string } | null = null
    for (const [index_, candidate] of candidates.entries()) {
      if (resolved !== null) break
      if (perSpan[index_]?.length !== 1) continue

      const graph = walkScriptGraph(
        rom,
        [{ pointer: candidate.pointer, source: { kind: 'manual' } }],
        {
          stdScripts
        }
      )
      // Keep the fixture simple: one flat block, no internal branches to
      // worry about — growing the script's own start is the thing under
      // test, not the walker's graph-shape handling.
      if (graph.blocks.size !== 1) continue
      const block: ScriptBlockRecord = [...graph.blocks.values()][0]!

      // Insert one harmless `nop` before the terminator — grows the block by
      // exactly one byte, which always exceeds the original span, so this is
      // deterministically the relocate path, never a lucky in-place fit.
      const commands = block.commands.map((command) => ({
        mnemonic: command.mnemonic,
        operands: command.operands.map((operand) => operand.value)
      }))
      commands.splice(commands.length - 1, 0, { mnemonic: 'nop', operands: [] })

      try {
        const attempt = planScriptBlockRecompile(
          rom,
          { scriptPointer: candidate.pointer, blockOffset: block.offset, commands },
          context
        )
        resolved = { plan: attempt, describedBy: candidate.describedBy }
      } catch {
        // Not every real block is eligible (a pointer operand, a variant
        // command) — planScriptBlockRecompile is the one source of truth for
        // that, so this just moves on to the next candidate instead of
        // re-deriving the rule.
        continue
      }
    }
    if (resolved === null) {
      throw new Error(
        'No singly-owned, single-block, eligible object-event script found in this ROM to grow.'
      )
    }

    plan = resolved.plan
    label = resolved.describedBy
  }, SETUP_TIMEOUT_MS)

  it('relocates and repoints the real owner', () => {
    expect(plan.strategy, `expected ${label}'s block to relocate after growing`).toBe('relocated')
    expect(plan.changeSet.patches.length).toBeGreaterThanOrEqual(2) // the block itself, plus its owner
  })

  it('the resulting pointer is exactly what previewEventScriptEdit already accepts', () => {
    // event-script-edit.ts validates a raw pointer by actually decoding it as
    // a script (`decodesAsScript`), not just bounds-checking — this proves
    // the two operations agree without either duplicating the other's check.
    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)
  })
})

/**
 * Growing a real *interior* block — one reached by a `goto`/`call` from
 * elsewhere in the same script, not the script's own start. Searches for a
 * genuine multi-block object-event script where exactly one such edge
 * reaches a non-entry block and nothing else does (no fallthrough, no
 * second edge) — the one shape `discoverInteriorBlockOwner` accepts.
 */
describe.skipIf(!romPath)('growing a real interior block reached by goto or call', () => {
  let rom: RomImage
  let plan: ScriptBlockRecompilePlan
  let label: string
  let originalBytes: Uint8Array
  let originalOffset: number

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    const survey: FreeSpaceReport = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    const stdScripts = resolveStdScripts(rom)
    const corpusGraph = walkScriptGraph(rom, collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts
    })
    const context: ScriptBlockRecompileContext = {
      claimed: claims,
      pointerScan,
      survey,
      corpusGraph
    }

    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const candidates: Array<{ pointer: GbaPointer; describedBy: string }> = []
    for (const map of index.maps) {
      const events = readMapEvents(rom, map.header)
      for (const object of events.objects) {
        if (object.script === GBA_NULL_POINTER) continue
        candidates.push({
          pointer: object.script,
          describedBy: `${mapKeyToString(map.key)} object ${object.localId}`
        })
      }
    }

    let resolved: {
      plan: ScriptBlockRecompilePlan
      describedBy: string
      originalBytes: Uint8Array
      originalOffset: number
    } | null = null

    for (const candidate of candidates) {
      if (resolved !== null) break

      const graph = walkScriptGraph(
        rom,
        [{ pointer: candidate.pointer, source: { kind: 'manual' } }],
        { stdScripts }
      )
      if (graph.blocks.size < 2) continue

      for (const block of graph.blocks.values()) {
        if (graph.entryPoints.some((entry) => entry.blockId === block.id)) continue

        const inbound = graph.edges.filter((edge) => edge.to === block.id)
        if (inbound.length !== 1) continue
        if (inbound[0]?.kind !== 'goto' && inbound[0]?.kind !== 'call') continue

        const before = rom.readBytes(block.offset, block.length)
        const commands = block.commands.map((command) => ({
          mnemonic: command.mnemonic,
          operands: command.operands.map((operand) => operand.value)
        }))
        // A non-continuing command must stay last, so insert the growing
        // `nop` immediately before it — deterministically the relocate
        // path, same trick the starting-block fixture above uses.
        commands.splice(commands.length - 1, 0, { mnemonic: 'nop', operands: [] })

        try {
          const attempt = planScriptBlockRecompile(
            rom,
            { scriptPointer: candidate.pointer, blockOffset: block.offset, commands },
            context
          )
          resolved = {
            plan: attempt,
            describedBy: `${candidate.describedBy}, block at 0x${block.offset.toString(16)}`,
            originalBytes: before,
            originalOffset: block.offset
          }
          break
        } catch {
          // Not every candidate block is eligible (a pointer operand, a
          // variant command, or the write itself refuses for some other
          // reason) — move on rather than re-deriving the rule here.
          continue
        }
      }
    }

    if (resolved === null) {
      throw new Error(
        'No interior block reached by exactly one goto/call, with nothing else reaching it, was found to grow.'
      )
    }

    plan = resolved.plan
    label = resolved.describedBy
    originalBytes = resolved.originalBytes
    originalOffset = resolved.originalOffset
  }, SETUP_TIMEOUT_MS)

  it('relocates and repoints the predecessor, not an event or table field', () => {
    expect(plan.strategy, `expected ${label}'s block to relocate after growing`).toBe('relocated')
    // Exactly the block's own new bytes, plus the one predecessor operand —
    // never touches an event/table field, since nothing outside the script
    // graph is involved in an interior block's ownership.
    expect(plan.changeSet.patches.length).toBe(2)
  })

  it('leaves the original block bytes exactly alone', () => {
    // Fork, not relocation: the old span is never blanked or reused, so a
    // reference this tool failed to find still reads what it always read.
    const candidate = applyChangeSet(rom, plan.changeSet)
    const after = candidate.readBytes(originalOffset, originalBytes.length)
    expect(after).toEqual(originalBytes)
  })

  it('the resulting pointer decodes as a script, the same check a retarget would use', () => {
    const candidate = applyChangeSet(rom, plan.changeSet)
    expect(decodesAsScript(candidate, plan.pointer)).toBe(true)
  })
})
