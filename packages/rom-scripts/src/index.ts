export {
  isPointerDomain,
  isWorkRamPointer,
  operandByteLength,
  OPERAND_WIDTHS,
  type OperandStorage,
  type ScriptOperand,
  type SemanticDomain,
  type SemanticOperandDefinition
} from './commands/operands'
export {
  producesStaticEdge,
  type ControlFlowKind,
  type ControlFlowSemantics
} from './commands/control-flow'
export {
  allCommandDefinitions,
  findCommandDefinition,
  fixedCommandLength,
  MAX_DEFINED_OPCODE,
  type CommandConfidence,
  type ScriptCommandDefinition
} from './commands/definitions'
export {
  TRAINER_BATTLE_LEADING,
  TRAINER_BATTLE_OPCODE,
  trainerBattleOperands,
  trainerBattleTypeLabel,
  TrainerBattleType
} from './commands/trainer-battle'
export {
  decodeCommand,
  operandOffset,
  operandValue,
  type CommandDecodeFailure,
  type CommandDecodeResult,
  type ScriptCommand
} from './commands/decoder'
export {
  encodeCommand,
  encodeCommands,
  encodedCommandLength,
  ScriptOperandRangeError
} from './commands/encoder'
export {
  buildCommand,
  buildCommandSequence,
  commandSequenceMatches,
  type CommandBuildFailure,
  type CommandBuildOptions,
  type CommandBuildResult,
  type CommandSequenceResult,
  type ScriptCommandSpec
} from './commands/build'
export {
  ScriptIdentityAllocator,
  type ScriptBlockId,
  type ScriptEntryPointId
} from './cfg/identity'
export {
  walkScriptGraph,
  type ReferenceCoverage,
  type ScriptCoverage,
  type ScriptBlockRecord,
  type ScriptEdge,
  type ScriptEdgeKind,
  type ScriptEntryKind,
  type ScriptEntryPoint,
  type ScriptEntryRequest,
  type ScriptEntrySource,
  type ScriptGraph,
  type ScriptGraphIssue,
  type ScriptResourceReference,
  type WalkOptions
} from './cfg/walker'
export {
  roundTripBlock,
  roundTripGraph,
  type BlockRoundTrip,
  type GraphRoundTrip
} from './verification/round-trip'
export {
  isMsgboxStdScript,
  resolveStdScripts,
  StandardScriptRegistry,
  StdScript,
  STD_SCRIPT_COUNT,
  STD_SCRIPT_ENTRY_SIZE,
  STD_SCRIPT_NAMES,
  STD_SCRIPTS_ANCHOR,
  stdScriptIndex,
  stdScriptName
} from './registries/std-scripts'
export { flagId, flagName, FLAG_NAMES } from './registries/flags'
export { variableId, variableName, VARIABLE_NAMES } from './registries/variables'
export {
  specialName,
  specialWaitstates,
  SPECIAL_NAMES,
  SPECIAL_NAME_MAP,
  SPECIAL_WAITSTATE_INDICES
} from './registries/specials'
export {
  allMovementActionTokens,
  decodeMovementProgram,
  encodeMovementProgram,
  MAX_MOVEMENT_ACTION,
  movementActionName,
  MOVEMENT_ACTION_ALIASES,
  MOVEMENT_STEP_END,
  resolveMovementActionToken,
  type MovementAction,
  type MovementProgram
} from './movements/movement-program'
export {
  ComparisonOperator,
  comparisonCondition,
  comparisonName,
  expandStatements,
  recogniseIdioms,
  synthesiseCompareBranchCommands,
  synthesiseFlagBranchCommands,
  synthesiseGiveDecorationCommands,
  synthesiseGiveItemCommands,
  synthesiseMsgboxCommands,
  VAR_0x8000,
  VAR_0x8001,
  type CompareBranchMnemonic,
  type FlagBranchMnemonic,
  type ProjectedArgument,
  type ProjectedStatement
} from './idioms/idioms'
export {
  analyseCorpus,
  formatCorpusReport,
  type CommandUsage,
  type CorpusOptions,
  type CorpusReport,
  type UnknownOpcodeCount
} from './verification/corpus'
export { encodeMartList, MART_TERMINATOR, readMartList, type MartList } from './resources/mart-list'
export {
  formatScript,
  renderScript,
  type RenderedArgument,
  type RenderedBlock,
  type RenderedScript,
  type RenderedStatement,
  type RenderOptions,
  type ScriptLabelResolver
} from './projection/render'

export {
  BROKEN_SCRIPT,
  hasNoScript,
  NO_SCRIPT,
  recogniseScriptArchetype,
  type ScriptArchetype,
  type ScriptArchetypeId
} from './archetypes/archetypes'
export {
  lexPory,
  PORY_KEYWORDS,
  stringPieces,
  type PoryToken,
  type PoryTokenType
} from './poryscript/pory-lex'
export {
  parsePory,
  type PoryArgument,
  type PoryBlock,
  type PoryBranch,
  type PoryConditionNode,
  type PoryFile,
  type PoryMovementStep,
  type PoryParseProblem,
  type PorySpan,
  type PoryStep,
  type PorySwitchCase,
  type PoryTopLevelNode
} from './poryscript/pory-parse'
