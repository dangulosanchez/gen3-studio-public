import { GBA_ROM_BASE } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { TrainerBattleType } from '../commands/trainer-battle'
import { pointerTo, ScriptRomBuilder, u16le } from '../synthetic-script.fixture'
import type { ScriptEntryRequest } from '../cfg/walker'
import { analyseCorpus, formatCorpusReport } from './corpus'

const entry = (offset: number, label = 'fixture'): ScriptEntryRequest => ({
  pointer: (GBA_ROM_BASE + offset) >>> 0,
  source: { kind: 'object-event', label }
})

/**
 * Three scripts sharing one block, so the report has something to deduplicate.
 *
 *   0x100  lock; msgbox-ish loadword; callstd; goto @0x200
 *   0x180  lock; goto @0x200          <- reaches the same block
 *   0x200  release; end               <- shared
 */
function sharedFixture(): ReturnType<ScriptRomBuilder['build']> {
  return new ScriptRomBuilder()
    .write(0x100, [
      0x6a, // lock
      0x0f,
      0x00,
      ...pointerTo(0x300), // loadword 0, @text
      0x09,
      0x02, // callstd MSGBOX_NPC
      0x05,
      ...pointerTo(0x200) // goto @0x200
    ])
    .write(0x180, [
      0x6a, // lock
      0x05,
      ...pointerTo(0x200) // goto @0x200
    ])
    .write(0x200, [0x6c, 0x02]) // release; end
    .build()
}

describe('analyseCorpus', () => {
  it('decodes every root and counts shared blocks once', () => {
    const report = analyseCorpus(sharedFixture(), [entry(0x100), entry(0x180)])

    expect(report.entryPointsSupplied).toBe(2)
    expect(report.entryPointsResolved).toBe(2)
    // 0x100, 0x180, and the block they share.
    expect(report.blocksDecoded).toBe(3)
    expect(report.roundTripClean).toBe(true)
    expect(report.roundTripFailureCount).toBe(0)
  })

  it('counts command usage and keeps the frequent ones first', () => {
    const report = analyseCorpus(sharedFixture(), [entry(0x100), entry(0x180)])

    const usage = Object.fromEntries(
      report.commandUsage.map((command) => [command.mnemonic, command.occurrences])
    )
    expect(usage.lock).toBe(2)
    expect(usage.goto).toBe(2)
    expect(usage.end).toBe(1)
    expect(report.commandUsage[0].occurrences).toBeGreaterThanOrEqual(
      report.commandUsage[report.commandUsage.length - 1].occurrences
    )
  })

  it('lists definitions the corpus never exercised', () => {
    const report = analyseCorpus(sharedFixture(), [entry(0x100)])

    // A clean run says nothing about commands it never reached, and this is
    // what keeps that limit visible rather than implied.
    expect(report.commandsNeverExercised).toContain('trainerbattle')
    expect(report.commandsNeverExercised).not.toContain('lock')
  })

  it('reports an unknown opcode with its byte and occurrence count', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x6a, 0xf5]) // lock; not a command
      .write(0x180, [0x6a, 0xf5]) // the same gap, reached from a second root
      .build()

    const report = analyseCorpus(rom, [entry(0x100), entry(0x180)])

    expect(report.unknownOpcodes).toEqual([{ opcode: 0xf5, occurrences: 2 }])
  })

  it('records the trainerbattle types it saw and flags shapes it cannot size', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x5c,
        TrainerBattleType.Single,
        ...u16le(0x22),
        ...u16le(0x00),
        ...pointerTo(0x300),
        ...pointerTo(0x340),
        0x02
      ])
      .write(0x180, [0x5c, 0x63, ...u16le(0x23), ...u16le(0x00)]) // undefined type
      .build()

    const report = analyseCorpus(rom, [entry(0x100), entry(0x180)])

    expect(report.trainerBattleTypes.get(TrainerBattleType.Single)).toBe(1)
    expect(report.unknownVariants).toBe(1)
  })

  it('counts every round-trip failure while capping how many it reports', () => {
    const rom = sharedFixture()
    const report = analyseCorpus(rom, [entry(0x100), entry(0x180)], {
      maximumReportedFailures: 1
    })

    // Nothing fails here, but the cap and the count are separate fields and
    // must not be read off one another.
    expect(report.roundTripFailures.length).toBeLessThanOrEqual(1)
    expect(report.roundTripFailureCount).toBe(0)
  })

  it('separates a pending standard-script call from an unresolvable branch', () => {
    const report = analyseCorpus(sharedFixture(), [entry(0x100)])

    expect(report.pendingStdCalls).toBe(1)
    expect(report.unresolvableBranches).toBe(0)
  })
})

describe('formatCorpusReport', () => {
  it('states byte-identical when the corpus round trips', () => {
    const summary = formatCorpusReport(analyseCorpus(sharedFixture(), [entry(0x100)]))

    expect(summary).toContain('byte-identical')
    expect(summary).toContain('blocks decoded')
  })

  it('surfaces unknown opcodes in the summary', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x6a, 0xf5]).build()
    const summary = formatCorpusReport(analyseCorpus(rom, [entry(0x100)]))

    expect(summary).toContain('0xf5')
  })
})
