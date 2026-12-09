import { ptr, u8, u16, type SemanticOperandDefinition } from './operands'

/**
 * `trainerbattle` payload layouts, selected by the command's own first byte.
 *
 * This is the primary correctness hazard in Gen III script decoding. Every
 * variant shares a leading `type`, `trainer`, and `localId`, but the number of
 * pointers that follow depends on `type`. A tool that hardcodes one shape — as
 * the legacy editor in this repository does, with a fixed two-pointer
 * signature — reads the wrong length for most battles.
 *
 * The consequence is not a single mis-rendered command. The walker resumes at
 * the wrong byte, and every command after it decodes as garbage.
 *
 * Unknown types therefore resolve to `null` and fail the decode with a reported
 * issue. Guessing a length here is strictly worse than admitting ignorance.
 *
 * Source: pret/pokeemerald `asm/macros/event.inc`, `trainerbattle` macro, whose
 * `.if` chain branches on the `TRAINER_BATTLE_*` constant. Corroborated by the
 * legacy `Script Editor` command table only as far as opcode 0x5C and the three
 * leading operands; its fixed pointer list is one of the defects noted above.
 */
export const TRAINER_BATTLE_OPCODE = 0x5c

export enum TrainerBattleType {
  Single = 0,
  ContinueScriptNoMusic = 1,
  ContinueScript = 2,
  SingleNoIntroText = 3,
  Double = 4,
  Rematch = 5,
  ContinueScriptDouble = 6,
  RematchDouble = 7,
  ContinueScriptDoubleNoMusic = 8,
  Pyramid = 9,
  SetTrainerA = 10,
  SetTrainerB = 11,
  Hill = 12
}

/** Operands every variant begins with, read before the type is known. */
export const TRAINER_BATTLE_LEADING: readonly SemanticOperandDefinition[] = [
  u8('type', 'trainer-battle-type'),
  u16('trainer', 'trainer'),
  u16('localId', 'local-object')
]

const INTRO = ptr('introText', 'text')
const DEFEAT = ptr('defeatText', 'text')
const NOT_ENOUGH = ptr('notEnoughMonsText', 'text')
const CONTINUE = ptr('continueScript', 'script')

/**
 * Trailing operands per type.
 *
 * `continueScript` carries a real script pointer, so it becomes a graph edge
 * even though `trainerbattle` is not itself a branch instruction.
 */
const TRAILING: Readonly<Record<number, readonly SemanticOperandDefinition[]>> = {
  [TrainerBattleType.Single]: [INTRO, DEFEAT],
  [TrainerBattleType.ContinueScriptNoMusic]: [INTRO, DEFEAT, CONTINUE],
  [TrainerBattleType.ContinueScript]: [INTRO, DEFEAT, CONTINUE],
  [TrainerBattleType.SingleNoIntroText]: [DEFEAT],
  [TrainerBattleType.Double]: [INTRO, DEFEAT, NOT_ENOUGH],
  [TrainerBattleType.Rematch]: [INTRO, DEFEAT],
  [TrainerBattleType.ContinueScriptDouble]: [INTRO, DEFEAT, NOT_ENOUGH, CONTINUE],
  [TrainerBattleType.RematchDouble]: [INTRO, DEFEAT, NOT_ENOUGH],
  [TrainerBattleType.ContinueScriptDoubleNoMusic]: [INTRO, DEFEAT, NOT_ENOUGH, CONTINUE],
  [TrainerBattleType.Pyramid]: [INTRO, DEFEAT],
  [TrainerBattleType.SetTrainerA]: [INTRO, DEFEAT],
  [TrainerBattleType.SetTrainerB]: [INTRO, DEFEAT],
  [TrainerBattleType.Hill]: [INTRO, DEFEAT]
}

/**
 * Resolves the complete operand list for a `trainerbattle`.
 *
 * Returns null for an unrecognised type so the caller can report an
 * undecodable command rather than continue at an unknown offset.
 */
export function trainerBattleOperands(
  leading: Readonly<Record<string, number>>
): readonly SemanticOperandDefinition[] | null {
  const trailing = TRAILING[leading.type]
  if (trailing === undefined) return null
  return [...TRAINER_BATTLE_LEADING, ...trailing]
}

export function trainerBattleTypeLabel(type: number): string {
  return TrainerBattleType[type] ?? `Unknown type ${type}`
}
