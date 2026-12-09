import type { RomImage } from '@gen3/rom-core'
import { findCommandDefinition, type CommandConfidence } from '../commands/definitions'
import { TRAINER_BATTLE_OPCODE } from '../commands/trainer-battle'
import { walkScriptGraph, type ScriptEntryRequest, type WalkOptions } from '../cfg/walker'
import { roundTripBlock, type BlockRoundTrip } from './round-trip'

/**
 * Corpus analysis: the structural oracle run at scale.
 *
 * Decoding one script correctly proves very little. What settles a command
 * table is decoding every script a ROM can reach and demanding the bytes back,
 * because a wrong operand width only shows up when some script actually uses
 * that command.
 *
 * Deliberately separated from the map traversal that supplies the entry points.
 * This takes a list of roots and knows nothing about where they came from, so
 * the same reporter serves the ROM fixture, a capability report in the app, and
 * any future root class — and `rom-scripts` gains no dependency on `rom-maps`.
 *
 * What this can and cannot establish is worth stating plainly. A clean run
 * proves the decoder and encoder agree about every byte they were shown. It
 * does not prove the root set was complete, and it says nothing about whether
 * an operand's semantic domain is right: `setflag` and `setvar` both store a
 * u16 and both round trip perfectly whichever label they carry.
 */
export interface UnknownOpcodeCount {
  readonly opcode: number
  readonly occurrences: number
}

export interface CommandUsage {
  readonly mnemonic: string
  readonly opcode: number
  readonly confidence: CommandConfidence
  readonly occurrences: number
}

export interface CorpusReport {
  /** Entry points supplied, and how many resolved to a decoded block. */
  readonly entryPointsSupplied: number
  readonly entryPointsResolved: number

  readonly blocksDecoded: number
  readonly commandsDecoded: number
  readonly bytesCovered: number

  /**
   * Blocks whose re-encoding did not reproduce the ROM bytes.
   *
   * Capped by `maximumReportedFailures` so a badly broken run stays readable.
   * Use `roundTripFailureCount` for the true total.
   */
  readonly roundTripFailures: readonly BlockRoundTrip[]
  readonly roundTripFailureCount: number

  /** Bytes the table has no definition for, by opcode. */
  readonly unknownOpcodes: readonly UnknownOpcodeCount[]
  /** `trainerbattle` types the variant table does not define. */
  readonly unknownVariants: number
  readonly outOfBounds: number

  /** Every command the corpus exercised, most frequent first. */
  readonly commandUsage: readonly CommandUsage[]
  /** Definitions still marked below `verified` that the corpus exercised. */
  readonly unverifiedCommandsExercised: readonly CommandUsage[]
  /** Definitions the corpus never exercised, so this run says nothing about them. */
  readonly commandsNeverExercised: readonly string[]

  /** `trainerbattle` battle types seen, by type value. */
  readonly trainerBattleTypes: ReadonlyMap<number, number>

  readonly pendingStdCalls: number
  readonly unresolvableBranches: number
  readonly brokenPointers: number
  readonly workRamPointers: number

  /** True when every decoded block reproduced its bytes exactly. */
  readonly roundTripClean: boolean
}

export interface CorpusOptions extends WalkOptions {
  /** Cap on reported round-trip failures, so a broken run stays readable. */
  readonly maximumReportedFailures?: number
}

export function analyseCorpus(
  rom: RomImage,
  entries: readonly ScriptEntryRequest[],
  options: CorpusOptions = {}
): CorpusReport {
  // One walk over every root rather than one per entry. Scripts are shared
  // heavily — a `callstd` target or a common branch has many callers — and
  // walking them together converges those onto one block instead of decoding
  // and re-checking the same bytes hundreds of times.
  const graph = walkScriptGraph(rom, entries, {
    ...options,
    maxBlocks: options.maxBlocks ?? 65536
  })

  const roundTripFailures: BlockRoundTrip[] = []
  const usage = new Map<number, number>()
  const trainerBattleTypes = new Map<number, number>()
  const limit = options.maximumReportedFailures ?? 50

  let commandsDecoded = 0
  let bytesCovered = 0
  let roundTripFailureCount = 0

  for (const block of graph.blocks.values()) {
    bytesCovered += block.length

    for (const command of block.commands) {
      commandsDecoded += 1
      usage.set(command.opcode, (usage.get(command.opcode) ?? 0) + 1)

      if (command.opcode === TRAINER_BATTLE_OPCODE) {
        const type = command.operands.find((operand) => operand.key === 'type')?.value
        if (type !== undefined) {
          trainerBattleTypes.set(type, (trainerBattleTypes.get(type) ?? 0) + 1)
        }
      }
    }

    const result = roundTripBlock(rom, block)
    if (!result.ok) {
      roundTripFailureCount += 1
      if (roundTripFailures.length < limit) roundTripFailures.push(result)
    }
  }

  const unknownCounts = new Map<number, number>()
  let unknownVariants = 0
  let outOfBounds = 0

  for (const issue of graph.issues) {
    if (issue.failure === 'unknown-opcode' && issue.opcode !== undefined) {
      unknownCounts.set(issue.opcode, (unknownCounts.get(issue.opcode) ?? 0) + 1)
    } else if (issue.failure === 'unknown-variant') {
      unknownVariants += 1
    } else if (issue.failure === 'out-of-bounds' || issue.kind === 'bounds') {
      outOfBounds += 1
    }
  }

  const commandUsage: CommandUsage[] = []
  for (const [opcode, occurrences] of usage) {
    const definition = findCommandDefinition(opcode)
    if (definition === undefined) continue
    commandUsage.push({
      mnemonic: definition.mnemonic,
      opcode,
      confidence: definition.confidence,
      occurrences
    })
  }
  commandUsage.sort((a, b) => b.occurrences - a.occurrences)

  const neverExercised: string[] = []
  for (let opcode = 0; opcode <= 0xff; opcode += 1) {
    const definition = findCommandDefinition(opcode)
    if (definition !== undefined && !usage.has(opcode)) neverExercised.push(definition.mnemonic)
  }

  return {
    entryPointsSupplied: entries.length,
    entryPointsResolved: graph.entryPoints.filter((entry) => entry.blockId !== null).length,
    blocksDecoded: graph.blocks.size,
    commandsDecoded,
    bytesCovered,
    roundTripFailures,
    roundTripFailureCount,
    unknownOpcodes: [...unknownCounts]
      .map(([opcode, occurrences]) => ({ opcode, occurrences }))
      .sort((a, b) => b.occurrences - a.occurrences),
    unknownVariants,
    outOfBounds,
    commandUsage,
    unverifiedCommandsExercised: commandUsage.filter((entry) => entry.confidence !== 'verified'),
    commandsNeverExercised: neverExercised,
    trainerBattleTypes,
    pendingStdCalls: graph.coverage.pendingStdCalls,
    unresolvableBranches: graph.coverage.unresolvableBranches,
    brokenPointers: graph.coverage.brokenPointers,
    workRamPointers: graph.coverage.workRamPointers,
    roundTripClean: roundTripFailureCount === 0
  }
}

/** A human-readable summary, for a test failure message or a capability report. */
export function formatCorpusReport(report: CorpusReport): string {
  const lines = [
    `entry points      ${report.entryPointsResolved} / ${report.entryPointsSupplied} resolved`,
    `blocks decoded    ${report.blocksDecoded}`,
    `commands decoded  ${report.commandsDecoded}`,
    `bytes covered     ${report.bytesCovered}`,
    `round trip        ${report.roundTripClean ? 'byte-identical' : `${report.roundTripFailureCount} FAILED`}`,
    `unknown opcodes   ${report.unknownOpcodes.length} distinct`,
    `unknown variants  ${report.unknownVariants}`,
    `out of bounds     ${report.outOfBounds}`,
    `distinct commands ${report.commandUsage.length} of ${report.commandUsage.length + report.commandsNeverExercised.length}`,
    `pending std calls ${report.pendingStdCalls}`,
    `unresolvable      ${report.unresolvableBranches}`,
    `broken pointers   ${report.brokenPointers}`,
    `work-RAM pointers ${report.workRamPointers}`
  ]

  if (report.unknownOpcodes.length > 0) {
    lines.push(
      'unknown opcodes: ' +
        report.unknownOpcodes
          .map((entry) => `0x${entry.opcode.toString(16).padStart(2, '0')}×${entry.occurrences}`)
          .join(' ')
    )
  }

  if (report.trainerBattleTypes.size > 0) {
    lines.push(
      'trainerbattle types: ' +
        [...report.trainerBattleTypes]
          .sort((a, b) => a[0] - b[0])
          .map(([type, count]) => `${type}×${count}`)
          .join(' ')
    )
  }

  for (const failure of report.roundTripFailures.slice(0, 10)) {
    lines.push(
      `round-trip failure at 0x${failure.offset.toString(16)} (+${failure.firstDifference})`
    )
  }

  return lines.join('\n')
}
