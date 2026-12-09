import {
  allCommandDefinitions,
  allMovementActionTokens,
  ComparisonOperator,
  isMsgboxStdScript,
  STD_SCRIPT_NAMES
} from '@gen3/rom-scripts'
import { LABEL_OPERAND_INDEX } from './command-rows'

/**
 * The catalog behind the script text editor's typeahead: every mnemonic a
 * person can type on a line, and what each of its operands is, so the
 * editor can help both while the mnemonic itself is being typed (a
 * filtering dropdown of matches) and afterward, while an operand is being
 * typed (what that specific slot is, and its valid options where there's a
 * small enough set to list).
 *
 * Raw commands (227 opcodes) are derived mechanically from
 * `allCommandDefinitions()`, the same source `buildCommand` itself uses, so
 * this can never drift from what the ROM actually accepts. `goto`/`call`/
 * `goto_if`/`call_if` are the one raw exception: their destination operand
 * is a real GBA pointer by opcode, but this app only ever accepts a block
 * label there (`command-rows.ts`), so their mechanical `destination`
 * operand is overridden to a `label` one for the same reason
 * `command-rows.ts` refuses a hand-typed numeric destination for them. Two
 * operand domains get their valid values listed, since both are small,
 * fixed sets sourced from the reference build rather than guessed:
 * `comparison` (the condition byte on `goto_if`/`call_if`/`gotostd_if`/
 * `callstd_if`) and `std-script` (the function index on `gotostd`/
 * `callstd`, and by extension `msgbox`'s type, below).
 *
 * Idioms (msgbox, giveitem/finditem, givedecoration, and the 16 flag/compare
 * branch mnemonics) have no equivalent structural source; their shape is
 * scattered across `idioms.ts`, `command-rows.ts`, and `idiom-expand.ts`,
 * none of which enumerate it in one place. Hand-authored here instead.
 * `command-suggestions.test.ts` checks each idiom's declared operand count
 * is internally consistent by family, so this table going stale relative to
 * `idiom-expand.ts` fails a test rather than misleading a person mid-type.
 */
export interface OperandOption {
  readonly value: number
  readonly name: string
}

export type OperandKind = 'text' | 'label' | 'numeric' | 'movement-list' | 'item-list'

export interface OperandInfo {
  readonly name: string
  readonly kind: OperandKind
  readonly description?: string
  /** Every valid value, when the domain is small and fixed enough to list. */
  readonly options?: readonly OperandOption[]
}

export interface CommandSuggestion {
  readonly mnemonic: string
  readonly operands: readonly OperandInfo[]
  /** How the line reads once finished, e.g. `<flag>, <label>` or `"text", <type>`. */
  readonly signature: string
  readonly description?: string
  readonly kind: 'raw' | 'idiom'
}

const COMPARISON_OPTIONS: readonly OperandOption[] = [
  { value: ComparisonOperator.LessThan, name: 'less than' },
  { value: ComparisonOperator.Equal, name: 'equal' },
  { value: ComparisonOperator.GreaterThan, name: 'greater than' },
  { value: ComparisonOperator.LessThanOrEqual, name: 'less than or equal' },
  { value: ComparisonOperator.GreaterThanOrEqual, name: 'greater than or equal' },
  { value: ComparisonOperator.NotEqual, name: 'not equal' }
]

const STD_SCRIPT_OPTIONS: readonly OperandOption[] = STD_SCRIPT_NAMES.map((name, value) => ({
  value,
  name
}))

const MSGBOX_TYPE_OPTIONS: readonly OperandOption[] = STD_SCRIPT_OPTIONS.filter((option) =>
  isMsgboxStdScript(option.value)
)

function placeholderFor(operand: OperandInfo): string {
  if (operand.kind === 'text') return '"text"'
  if (operand.kind === 'label') return '<label>'
  if (operand.kind === 'movement-list') return '[action action ...]'
  if (operand.kind === 'item-list') return '[item item ...]'
  return `<${operand.name}>`
}

/**
 * `message`/`braillemessage`/`messageautoscroll`/`loadhelp`/
 * `messageinstant`/`pokenavcall` are real raw opcodes (each just a
 * `ptr('text', 'text')` operand), authorable the same quoted-string way
 * `msgbox`'s own text is — so, like `applymovement` below, their operand is
 * relabeled on the existing mechanical entry rather than given a second,
 * hand-authored idiom entry, which would duplicate the mnemonic in the
 * dropdown. `bufferstring` shares the `'text'` domain on its own second
 * operand but is deliberately not in this set — its leading `stringVarId`
 * operand makes the row shape different, and this app can't parse that yet.
 */
const TEXT_PTR_RAW_MNEMONICS: ReadonlySet<string> = new Set([
  'message',
  'braillemessage',
  'messageautoscroll',
  'loadhelp',
  'messageinstant',
  'pokenavcall'
])

/** `pokemart`/`pokemartdecoration`/`pokemartdecoration2` — each just a `ptr('products', 'mart')` operand. */
const SHOP_MART_RAW_MNEMONICS: ReadonlySet<string> = new Set([
  'pokemart',
  'pokemartdecoration',
  'pokemartdecoration2'
])

function signatureFrom(operands: readonly OperandInfo[]): string {
  return operands.map(placeholderFor).join(', ')
}

function rawOperands(
  mnemonic: string,
  operands: readonly { readonly key: string; readonly domain: string }[]
): readonly OperandInfo[] {
  const labelIndex = LABEL_OPERAND_INDEX[mnemonic]
  return operands.map((operand, index) => {
    if (index === labelIndex) return { name: 'label', kind: 'label' }
    if (operand.domain === 'comparison') {
      return { name: operand.key, kind: 'numeric', options: COMPARISON_OPTIONS }
    }
    if (operand.domain === 'std-script') {
      return { name: operand.key, kind: 'numeric', options: STD_SCRIPT_OPTIONS }
    }
    // Scoped to the mnemonic, not just the domain: `applymovementat` has
    // the identical `movement` domain on its own `movements` operand, but
    // doesn't support this bracket-list authoring syntax yet (its trailing
    // mapRef operands make the syntax ambiguous) — labeling its operand
    // the same way would promise a typeahead experience the parser can't
    // back up.
    if (mnemonic === 'applymovement' && operand.domain === 'movement') {
      return {
        name: operand.key,
        kind: 'movement-list',
        description: 'the movement actions to run, in order'
      }
    }
    if (TEXT_PTR_RAW_MNEMONICS.has(mnemonic) && operand.domain === 'text') {
      return { name: operand.key, kind: 'text', description: 'the text to show' }
    }
    if (SHOP_MART_RAW_MNEMONICS.has(mnemonic) && operand.domain === 'mart') {
      return {
        name: operand.key,
        kind: 'item-list',
        description: 'the items this shop sells, in order'
      }
    }
    return { name: operand.key, kind: 'numeric' }
  })
}

const RAW_SUGGESTIONS: readonly CommandSuggestion[] = allCommandDefinitions().map((definition) => {
  const operands = rawOperands(definition.mnemonic, definition.operands)
  return {
    mnemonic: definition.mnemonic,
    operands,
    signature: signatureFrom(operands),
    kind: 'raw'
  }
})

/** A branch idiom's trailing operand, shared across every flag/compare variant. */
function labelOperand(description: string): OperandInfo {
  return { name: 'label', kind: 'label', description }
}

function idiom(
  mnemonic: string,
  operands: readonly OperandInfo[],
  description: string
): CommandSuggestion {
  return { mnemonic, operands, signature: signatureFrom(operands), description, kind: 'idiom' }
}

const BRANCHES_TO = 'the block to branch to'
const CALLS_THEN_RETURNS = 'the block to call; execution returns here afterward'

const IDIOM_SUGGESTIONS: CommandSuggestion[] = [
  idiom(
    'msgbox',
    [
      { name: 'text', kind: 'text', description: 'the dialogue to show' },
      {
        name: 'type',
        kind: 'numeric',
        description: 'which kind of message box to show',
        options: MSGBOX_TYPE_OPTIONS
      }
    ],
    'show dialogue, writing the text and the message-box call together'
  ),
  idiom(
    'giveitem',
    [
      { name: 'item', kind: 'numeric', description: 'the item id to give' },
      { name: 'amount', kind: 'numeric', description: 'how many to give' }
    ],
    'give the player an item'
  ),
  idiom(
    'finditem',
    [
      { name: 'item', kind: 'numeric', description: 'the item id to give' },
      { name: 'amount', kind: 'numeric', description: 'how many to give' }
    ],
    'give the player an item via the found-item message'
  ),
  idiom(
    'givedecoration',
    [{ name: 'decoration', kind: 'numeric', description: 'the decoration id to give' }],
    'give the player a decoration'
  ),
  idiom(
    'trainerbattle_single',
    [
      { name: 'trainerId', kind: 'numeric', description: 'the trainer to battle' },
      { name: 'introText', kind: 'text', description: 'shown before the battle starts' },
      { name: 'defeatText', kind: 'text', description: 'shown when the trainer is defeated' }
    ],
    'start a single trainer battle'
  ),
  idiom(
    'trainerbattle_no_intro',
    [
      { name: 'trainerId', kind: 'numeric', description: 'the trainer to battle' },
      { name: 'defeatText', kind: 'text', description: 'shown when the trainer is defeated' }
    ],
    'start a single trainer battle with no intro text'
  ),
  idiom(
    'trainerbattle_double',
    [
      { name: 'trainerId', kind: 'numeric', description: 'the trainer to battle' },
      { name: 'introText', kind: 'text', description: 'shown before the battle starts' },
      { name: 'defeatText', kind: 'text', description: 'shown when the trainer is defeated' },
      {
        name: 'notEnoughMonsText',
        kind: 'text',
        description: 'shown if the player has fewer than 2 healthy Pokémon'
      }
    ],
    'start a double trainer battle'
  ),
  idiom(
    'trainerbattle_rematch',
    [
      { name: 'trainerId', kind: 'numeric', description: 'the trainer to battle' },
      { name: 'introText', kind: 'text', description: 'shown before the battle starts' },
      { name: 'defeatText', kind: 'text', description: 'shown when the trainer is defeated' }
    ],
    'start a single trainer rematch battle'
  ),
  idiom(
    'trainerbattle_rematch_double',
    [
      { name: 'trainerId', kind: 'numeric', description: 'the trainer to battle' },
      { name: 'introText', kind: 'text', description: 'shown before the battle starts' },
      { name: 'defeatText', kind: 'text', description: 'shown when the trainer is defeated' },
      {
        name: 'notEnoughMonsText',
        kind: 'text',
        description: 'shown if the player has fewer than 2 healthy Pokémon'
      }
    ],
    'start a double trainer rematch battle'
  ),
  idiom(
    'goto_if_set',
    [
      { name: 'flag', kind: 'numeric', description: 'the flag to check' },
      labelOperand(BRANCHES_TO)
    ],
    'branch to label if flag is set'
  ),
  idiom(
    'goto_if_unset',
    [
      { name: 'flag', kind: 'numeric', description: 'the flag to check' },
      labelOperand(BRANCHES_TO)
    ],
    'branch to label if flag is not set'
  ),
  idiom(
    'call_if_set',
    [
      { name: 'flag', kind: 'numeric', description: 'the flag to check' },
      labelOperand(CALLS_THEN_RETURNS)
    ],
    'call label if flag is set, returning here'
  ),
  idiom(
    'call_if_unset',
    [
      { name: 'flag', kind: 'numeric', description: 'the flag to check' },
      labelOperand(CALLS_THEN_RETURNS)
    ],
    'call label if flag is not set, returning here'
  )
]

const COMPARISON_SUFFIX_DESCRIPTIONS: readonly (readonly [string, string])[] = [
  ['lt', 'less than'],
  ['eq', 'equal to'],
  ['gt', 'greater than'],
  ['le', 'less than or equal to'],
  ['ge', 'greater than or equal to'],
  ['ne', 'not equal to']
]

for (const [suffix, comparedAs] of COMPARISON_SUFFIX_DESCRIPTIONS) {
  const compareOperands = (label: OperandInfo): readonly OperandInfo[] => [
    { name: 'variable', kind: 'numeric', description: 'the script variable to compare' },
    { name: 'value', kind: 'numeric', description: 'the value to compare it against' },
    label
  ]
  IDIOM_SUGGESTIONS.push(
    idiom(
      `goto_if_${suffix}`,
      compareOperands(labelOperand(BRANCHES_TO)),
      `branch to label if variable is ${comparedAs} value`
    ),
    idiom(
      `call_if_${suffix}`,
      compareOperands(labelOperand(CALLS_THEN_RETURNS)),
      `call label if variable is ${comparedAs} value, returning here`
    )
  )
}

export const COMMAND_SUGGESTIONS: readonly CommandSuggestion[] = [
  ...RAW_SUGGESTIONS,
  ...IDIOM_SUGGESTIONS
].sort((a, b) => a.mnemonic.localeCompare(b.mnemonic))

const COMMAND_SUGGESTIONS_BY_MNEMONIC: ReadonlyMap<string, CommandSuggestion> = new Map(
  COMMAND_SUGGESTIONS.map((entry) => [entry.mnemonic, entry])
)

/** The catalog entry for an exact mnemonic, if it's a recognized one. */
export function commandSuggestionFor(mnemonic: string): CommandSuggestion | null {
  return COMMAND_SUGGESTIONS_BY_MNEMONIC.get(mnemonic) ?? null
}

/** Case-insensitive prefix match, stable alphabetical order. Never returns
 *  the full list; an empty prefix means nothing has been typed yet. */
export function filterCommandSuggestions(prefix: string): readonly CommandSuggestion[] {
  if (prefix.length === 0) return []
  const lower = prefix.toLowerCase()
  return COMMAND_SUGGESTIONS.filter((entry) => entry.mnemonic.toLowerCase().startsWith(lower))
}

/** Every XSE-style alias plus every real action name — the movement-list
 *  typeahead's own candidate source, kept in sync with the codec by
 *  importing it rather than duplicating it. */
const MOVEMENT_ACTION_TOKENS: readonly string[] = allMovementActionTokens()

/** Same case-insensitive-prefix, empty-means-nothing convention as
 *  `filterCommandSuggestions`, applied to movement action names instead of
 *  mnemonics — one filtering rule, not two independently maintained ones. */
export function filterMovementActionNames(prefix: string): readonly string[] {
  if (prefix.length === 0) return []
  const lower = prefix.toLowerCase()
  return MOVEMENT_ACTION_TOKENS.filter((name) => name.toLowerCase().startsWith(lower))
}
