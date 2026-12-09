import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, type GbaPointer, type RomImage } from '@gen3/rom-core'
import type { FreeSpaceReport } from '@gen3/rom-alloc'
import type { ScriptBlockSpec } from '@gen3/contracts'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import {
  recogniseScriptArchetype,
  resolveStdScripts,
  StdScript,
  walkScriptGraph,
  type ScriptCommand,
  type ScriptGraph
} from '@gen3/rom-scripts'
import { planScriptCreate } from './script-create'
import { censusSymbols, type SymbolCensus } from './flag-usage'

/**
 * Authoring an event's behaviour, rather than copying one.
 *
 * `event-recipes.ts` covers the things a ROM already contains — a cut tree is
 * one shared script and making one is four fields. This covers the things it
 * does not: an NPC who says a particular sentence, or hands over a particular
 * item, once. Those cannot be copied from anywhere, because the sentence and
 * the item *are* the script.
 *
 * Three parts, and only one of them is new work — the other two already exist
 * and are deliberately not reimplemented here:
 *
 * - `script-create.ts` assembles and allocates the script, including the
 *   dialogue text, with two-pass label resolution.
 * - `flag-usage.ts` grades every flag in the ROM. It never says "free"; it says
 *   how strong the evidence is, which is the only honest answer.
 * - This file writes the recipes, allocates a flag by that grading, and points
 *   the event at the result — as one `ChangeSet`, so a script can never be
 *   written without the pointer that reaches it.
 *
 * ## The flag is the whole risk
 *
 * A wrong script is visibly broken in thirty seconds. A wrong *permanent* flag
 * is a door that stops opening two hours into somebody's save, and nothing in
 * the ROM will complain at the moment it is written.
 *
 * So only **`declared-unused`** flags are taken — ids the reference build itself
 * names `FLAG_UNUSED_*`, which is the game's own source saying nothing uses
 * them. Not "no reference was found": `flag-usage.ts` is explicit that a flag
 * with no uses is unreferenced *by everything this tool can reach*, and flags
 * are also read from compiled code that no script walk will ever see. The
 * weaker grades are reported and never spent.
 */

export class AuthoredRecipeError extends Error {}

/** Where an object event's script pointer lives in its 24-byte record. */
const OBJECT_SCRIPT = 16

export type AuthoredParameterKind = 'text' | 'item' | 'quantity'

export interface AuthoredParameter {
  readonly key: string
  readonly label: string
  readonly kind: AuthoredParameterKind
  readonly note: string
}

export interface AuthoredRecipe {
  readonly id: string
  readonly label: string
  /** What the row will read as once this is applied, for the promise made. */
  readonly becomes: string
  readonly summary: string
  /** True when applying spends one of the ROM's permanent flags. */
  readonly usesPermanentFlag: boolean
  readonly parameters: readonly AuthoredParameter[]
}

const TEXT_NOTE = 'Shown in a message box. Keep it short; the box holds two lines.'

/**
 * What can be authored.
 *
 * Deliberately few. Each one is a shape that appears all over a real game and
 * that a mapper would otherwise write by hand in a script editor, and each ends
 * as something `archetypes.ts` recognises — which is what makes the result
 * verifiable rather than merely written.
 */
export const AUTHORED_RECIPES: readonly AuthoredRecipe[] = [
  {
    id: 'says-something',
    label: 'Says something',
    becomes: 'Conversation',
    summary: 'Talks to the player. Repeats every time, and spends no flag.',
    usesPermanentFlag: false,
    parameters: [{ key: 'text', label: 'What they say', kind: 'text', note: TEXT_NOTE }]
  },
  {
    id: 'says-something-once',
    label: 'Says something once',
    becomes: 'Happens once',
    summary: 'Says one thing the first time, something else forever after.',
    usesPermanentFlag: true,
    parameters: [
      { key: 'text', label: 'The first time', kind: 'text', note: TEXT_NOTE },
      { key: 'repeatText', label: 'Every time after', kind: 'text', note: TEXT_NOTE }
    ]
  },
  {
    id: 'gives-an-item-once',
    label: 'Gives an item',
    becomes: 'Gives an item',
    summary: 'Hands over an item the first time, and remembers having done it.',
    usesPermanentFlag: true,
    parameters: [
      { key: 'text', label: 'What they say', kind: 'text', note: TEXT_NOTE },
      { key: 'itemId', label: 'Item', kind: 'item', note: 'What the player receives.' },
      { key: 'quantity', label: 'How many', kind: 'quantity', note: 'Usually one.' },
      {
        key: 'repeatText',
        label: 'After giving it',
        kind: 'text',
        note: TEXT_NOTE
      }
    ]
  }
]

export interface AuthoredRecipeRequest {
  readonly key: MapKey
  readonly index: number
  readonly recipeId: string
  readonly values: Readonly<Record<string, string | number>>
}

export interface AuthoredRecipeContext {
  readonly survey: FreeSpaceReport
  /** The corpus graph the flag census reads. Built once per image upstream. */
  readonly corpus: ScriptGraph
  readonly flagOverrides?: ReadonlyMap<number, string>
}

export interface PlannedAuthoredRecipe {
  readonly changeSet: ChangeSet
  readonly recipe: AuthoredRecipe
  readonly scriptPointer: GbaPointer
  /** The permanent flag spent, or null when the recipe needs none. */
  readonly flagId: number | null
  readonly flagName: string | null
  /** How many equally-strong candidates remain, so scarcity is visible. */
  readonly flagsRemaining: number
  /** What the recogniser calls the result — the promise, kept or not. */
  readonly becameLabel: string
}

function text(values: AuthoredRecipeRequest['values'], key: string, label: string): string {
  const value = values[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AuthoredRecipeError(
      `"${label}" is empty, and a message box with nothing in it is a bug rather than a scene.`
    )
  }
  return value
}

/**
 * A whole number, with a fallback used only when the field was never filled in.
 *
 * The fallback covers *absent*, never *wrong*. "How many" showing 1 and meaning
 * nothing is a trap the form should not lay, but "lots" is still a refusal —
 * silently reading a typo as 1 would hand somebody an item they did not choose.
 */
function number(
  values: AuthoredRecipeRequest['values'],
  key: string,
  label: string,
  whenAbsent?: number
): number {
  const value = values[key]
  if ((value === undefined || value === '') && whenAbsent !== undefined) return whenAbsent
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new AuthoredRecipeError(`"${label}" needs a whole number.`)
  }
  return parsed
}

/**
 * The flags this ROM's own source says nothing uses.
 *
 * Sorted, so allocation is deterministic and repeated use fills the range in
 * order rather than scattering — which is what makes "how many are left" a
 * number somebody can act on.
 */
export function spareFlags(census: SymbolCensus): readonly SymbolRecordLike[] {
  return census.flags
    .filter((flag) => flag.grade === 'declared-unused')
    .sort((left, right) => left.id - right.id)
}

interface SymbolRecordLike {
  readonly id: number
  readonly name: string | null
}

/** The blocks each recipe compiles to. */
function blocksFor(
  recipe: AuthoredRecipe,
  values: AuthoredRecipeRequest['values'],
  flagId: number | null
): readonly ScriptBlockSpec[] {
  if (recipe.id === 'says-something') {
    // No flag, no branch, one block. The simplest thing that is a real NPC.
    return [
      {
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          {
            mnemonic: 'msgbox',
            operands: [StdScript.MsgboxNpc],
            text: text(values, 'text', 'What they say')
          },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      }
    ]
  }

  if (flagId === null) {
    throw new AuthoredRecipeError(`${recipe.label} needs a flag and none was allocated.`)
  }

  if (recipe.id === 'says-something-once') {
    return [
      {
        label: 'start',
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          // The trailing zero is the label's placeholder slot, which the
          // branch idioms share with goto/call.
          { mnemonic: 'goto_if_set', operands: [flagId, 0], labelRef: 'after' },
          {
            mnemonic: 'msgbox',
            operands: [StdScript.MsgboxNpc],
            text: text(values, 'text', 'The first time')
          },
          { mnemonic: 'setflag', operands: [flagId] },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      },
      {
        label: 'after',
        commands: [
          {
            mnemonic: 'msgbox',
            operands: [StdScript.MsgboxNpc],
            text: text(values, 'repeatText', 'Every time after')
          },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      }
    ]
  }

  if (recipe.id === 'gives-an-item-once') {
    return [
      {
        label: 'start',
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          { mnemonic: 'goto_if_set', operands: [flagId, 0], labelRef: 'after' },
          {
            mnemonic: 'msgbox',
            operands: [StdScript.MsgboxNpc],
            text: text(values, 'text', 'What they say')
          },
          // `giveitem` is the standard macro: it shows the "obtained" fanfare
          // and handles a full bag, which hand-written `additem` does not.
          {
            mnemonic: 'giveitem',
            operands: [
              number(values, 'itemId', 'Item'),
              Math.max(1, number(values, 'quantity', 'How many', 1))
            ]
          },
          { mnemonic: 'setflag', operands: [flagId] },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      },
      {
        label: 'after',
        commands: [
          {
            mnemonic: 'msgbox',
            operands: [StdScript.MsgboxNpc],
            text: text(values, 'repeatText', 'After giving it')
          },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      }
    ]
  }

  throw new AuthoredRecipeError(`There is no "${recipe.id}" recipe.`)
}

export function planAuthoredRecipe(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: AuthoredRecipeRequest,
  context: AuthoredRecipeContext
): PlannedAuthoredRecipe {
  const recipe = AUTHORED_RECIPES.find((candidate) => candidate.id === request.recipeId)
  if (!recipe) throw new AuthoredRecipeError(`There is no "${request.recipeId}" recipe.`)

  const descriptor = readMapIndex(rom, profile).get(request.key)
  if (!descriptor) {
    throw new AuthoredRecipeError(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }
  const object = readMapEvents(rom, descriptor.header).objects[request.index]
  if (!object) {
    throw new AuthoredRecipeError(
      `Map ${mapKeyToString(request.key)} has no person ${request.index}.`
    )
  }

  let flagId: number | null = null
  let flagName: string | null = null
  let flagsRemaining = 0

  if (recipe.usesPermanentFlag) {
    const census = censusSymbols(rom, profile, context.corpus, {
      flagOverrides: context.flagOverrides
    })
    const spare = spareFlags(census)
    if (spare.length === 0) {
      throw new AuthoredRecipeError(
        'This ROM has no flag left that its own source declares unused, and a flag chosen on ' +
          'weaker evidence is how two events end up sharing one. Free one in Flags & Variables, ' +
          'or point this event at a script you have written yourself.'
      )
    }
    flagId = spare[0].id
    flagName = spare[0].name
    flagsRemaining = spare.length - 1
  }

  const created = planScriptCreate(
    rom,
    { blocks: blocksFor(recipe, request.values, flagId) },
    { survey: context.survey }
  )

  // One ChangeSet: the script and the pointer that reaches it can never be
  // applied apart, so there is no state where allocated bytes exist that
  // nothing points at.
  const builder = new ChangeSetBuilder(
    rom,
    `Make ${mapKeyToString(request.key)} person ${request.index} ${recipe.label.toLowerCase()}`
  )
  for (const patch of created.changeSet.patches) {
    builder.patch(patch.offset, patch.after, patch.reason)
  }
  builder.patch(
    object.recordOffset + OBJECT_SCRIPT,
    new BinaryWriter(4).pointer(created.pointer).toBytes(),
    'Point the event at its new script'
  )
  const changeSet = builder.build()

  // Verified through the recogniser, like the copied recipes: the claim is
  // "this person now gives an item", and the only honest check is to ask the
  // thing that decides what giving an item looks like.
  const applied = applyChangeSet(rom, changeSet)
  const after = readMapEvents(applied, descriptor.header).objects[request.index]
  if (!after || after.script !== created.pointer) {
    throw new AuthoredRecipeError(
      'Verification failed: the event does not point at the new script.'
    )
  }

  const graph = walkScriptGraph(
    applied,
    [{ pointer: after.script, source: { kind: 'object-event' } }],
    {
      stdScripts: resolveStdScripts(applied)
    }
  )
  const commands: ScriptCommand[] = []
  for (const block of graph.blocks.values()) commands.push(...block.commands)
  const became = recogniseScriptArchetype(commands)
  if (became?.label !== recipe.becomes) {
    throw new AuthoredRecipeError(
      `Verification failed: the script was written but reads back as ` +
        `${became?.label ?? 'nothing recognisable'} rather than ${recipe.becomes}.`
    )
  }

  return {
    changeSet,
    recipe,
    scriptPointer: created.pointer,
    flagId,
    flagName,
    flagsRemaining,
    becameLabel: became.label
  }
}
