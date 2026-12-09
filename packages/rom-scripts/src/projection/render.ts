import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { decodeGen3Text, decodeGen3TextForDisplay } from '@gen3/rom-text'
import type { SemanticDomain } from '../commands/operands'
import { trainerBattleTypeLabel } from '../commands/trainer-battle'
import type { ScriptBlockId } from '../cfg/identity'
import type { ScriptGraph } from '../cfg/walker'
import { recogniseIdioms, type ProjectedStatement } from '../idioms/idioms'
import { decodeMovementProgram } from '../movements/movement-program'
import { readMartList } from '../resources/mart-list'
import { stdScriptName } from '../registries/std-scripts'

/**
 * The structured-source projection: a script graph as something a person reads.
 *
 * It returns structure rather than text. Every argument keeps its numeric
 * value, its domain, and — where it points at another block — that block's id,
 * so the renderer can make each one clickable and the same model can drive the
 * flow view. `formatScript` turns it into a string for a terminal or a test.
 *
 * **Names arrive from outside.** This package cannot ask what item 13 is called
 * without depending on `rom-tables`, which is a sibling capability. So the
 * caller supplies a `ScriptLabelResolver`, exactly as claimed spans and script
 * operand offsets are supplied elsewhere. With no resolver the output is
 * complete and honest, just numeric — the shape a reader sees does not change,
 * only how much of it is legible.
 */

/** Looks up display names the ROM does not store as text. */
export interface ScriptLabelResolver {
  readonly item?: (id: number) => string | null
  readonly species?: (id: number) => string | null
  readonly move?: (id: number) => string | null
  readonly trainer?: (id: number) => string | null
  readonly song?: (id: number) => string | null
  /** Flags, vars and specials have no ROM table; these come from a registry or sidecar. */
  readonly flag?: (id: number) => string | null
  readonly variable?: (id: number) => string | null
  readonly special?: (id: number) => string | null
  readonly map?: (group: number, number: number) => string | null
  readonly decoration?: (id: number) => string | null
}

export interface RenderedArgument {
  readonly key: string
  readonly domain: SemanticDomain
  readonly value: number
  /** What to show: a resolved name, decoded text, or a formatted number. */
  readonly text: string
  /** True when a resolver supplied the text, so the UI can style it. */
  readonly resolved: boolean
  /** Set when this argument addresses a block in this graph. */
  readonly blockId?: ScriptBlockId
  /** Set when this argument addresses something in the ROM. */
  readonly targetOffset?: RomOffset
  /**
   * The one command this value can be written back to, and its operand key
   * there — present for every argument, idiom-collapsed or raw, since every
   * one traces to exactly one scalar operand. What a scalar edit addresses;
   * a pointer-shaped operand still carries these, refused by the write
   * itself rather than hidden here.
   */
  readonly commandOffset: RomOffset
  readonly operandKey: string
}

export interface RenderedStatement {
  readonly id: string
  readonly mnemonic: string
  readonly args: readonly RenderedArgument[]
  /** Offsets of the commands behind this line, for selection and highlighting. */
  readonly commandSpan: readonly number[]
  /** Set when an idiom collapsed several commands into this line. */
  readonly idiom?: ProjectedStatement['idiom']
  /**
   * This statement as Script Creator source — every token in a form the
   * authoring parser reads back, which the display `text` deliberately is
   * not (`obj:255`, `FLAG_0x…` fallbacks, `¶` line breaks, elided movement
   * lists). Built from the *unfiltered* argument list, so operands whose
   * display collapses to nothing (`map-number`) are still present. A
   * statement built on something unauthorable (an unwalked `goto` target, a
   * raw pointer operand) still gets its honest numeric spelling here — the
   * creator refuses it with its own message rather than this field hiding
   * the line.
   */
  readonly source: string
}

export interface RenderedBlock {
  readonly id: ScriptBlockId
  readonly label: string
  readonly offset: RomOffset
  readonly length: number
  /** How many references this walk found. Never a claim of how many exist. */
  readonly knownInbound: number
  readonly statements: readonly RenderedStatement[]
}

export interface RenderedScript {
  readonly blocks: readonly RenderedBlock[]
  readonly entryLabel: string | null
}

export interface RenderOptions {
  readonly resolver?: ScriptLabelResolver
  /**
   * Names for `source` lines, distinct from the display `resolver`: display
   * names come straight off the ROM's own tables (`ORAN BERRY`, with a
   * space) while a source token must be something the authoring parser
   * reads back (`ITEM_ORAN_BERRY`) — and must *only* be supplied where it
   * uniquely inverts, since a name that resolves to a different id than it
   * displayed from would corrupt a recompile. Absent lookups fall back to
   * the numeric spelling, which always round-trips.
   */
  readonly sourceResolver?: ScriptLabelResolver
  /** Characters before a decoded string is elided. Zero means never. */
  readonly textLimit?: number
}

const DEFAULT_TEXT_LIMIT = 90
/** A runaway string is a decode error, not a long line. */
const MAX_TEXT_BYTES = 1024

function readText(rom: RomImage, offset: RomOffset, limit: number): string {
  let end = offset
  while (end < rom.size && rom.readU8(end) !== 0xff && end - offset < MAX_TEXT_BYTES) end += 1

  const decoded = decodeGen3TextForDisplay(rom.readBytes(offset, end - offset)).replace(
    /\n/g,
    ' ¶ '
  )
  if (limit > 0 && decoded.length > limit) return `${decoded.slice(0, limit)}…`
  return decoded
}

function hex(value: number): string {
  return `0x${(value >>> 0).toString(16).toUpperCase()}`
}

/**
 * The same terminator scan as `readText`, but through the lossless codec —
 * `decodeGen3Text` keeps every control byte as its `{XX}` escape, where the
 * display decode collapses 0xFA/0xFB/0xFE into newlines it can never encode
 * back. Quote and backslash are escaped for the parser's quoted-string
 * grammar (neither is a real Gen III character today, so this is insurance,
 * not a live path).
 */
function readTextSource(rom: RomImage, offset: RomOffset): string {
  let end = offset
  while (end < rom.size && rom.readU8(end) !== 0xff && end - offset < MAX_TEXT_BYTES) end += 1
  return decodeGen3Text(rom.readBytes(offset, end - offset))
    .replace(/\\/gu, '\\\\')
    .replace(/"/gu, '\\"')
}

/**
 * The mnemonics whose script-domain operand the authoring parser accepts as
 * a block label — `LABEL_OPERAND_INDEX`'s keys, restated here because that
 * table lives renderer-side. Any other mnemonic's script operand (a raw
 * `trainerbattle` continuation, say) sources as its numeric pointer, which
 * the parser reads and the compiler then refuses by name.
 */
const LABEL_ACCEPTING_MNEMONICS: ReadonlySet<string> = new Set([
  'goto',
  'call',
  'goto_if',
  'call_if',
  'goto_if_set',
  'goto_if_unset',
  'call_if_set',
  'call_if_unset',
  'goto_if_lt',
  'goto_if_eq',
  'goto_if_gt',
  'goto_if_le',
  'goto_if_ge',
  'goto_if_ne',
  'call_if_lt',
  'call_if_eq',
  'call_if_gt',
  'call_if_le',
  'call_if_ge',
  'call_if_ne'
])

/** Assigns each block a stable label. The entry keeps its name; others number. */
function labelBlocks(graph: ScriptGraph): Map<ScriptBlockId, string> {
  const entry = graph.entryPoints.find((point) => point.blockId !== null)?.blockId
  const ordered = [...graph.blocks.values()].sort((a, b) => a.offset - b.offset)
  const labels = new Map<ScriptBlockId, string>()

  let index = 0
  for (const block of ordered) {
    labels.set(block.id, block.id === entry ? 'start' : `loc_${(index += 1)}`)
  }

  return labels
}

export function renderScript(
  rom: RomImage,
  graph: ScriptGraph,
  options: RenderOptions = {}
): RenderedScript {
  const space = new GbaAddressSpace(rom.size)
  const resolver = options.resolver ?? {}
  const sourceResolver = options.sourceResolver ?? {}
  const limit = options.textLimit ?? DEFAULT_TEXT_LIMIT
  const labels = labelBlocks(graph)
  const byOffset = new Map<RomOffset, ScriptBlockId>()
  for (const block of graph.blocks.values()) byOffset.set(block.offset, block.id)

  const named = (
    value: number,
    lookup: ((id: number) => string | null) | undefined,
    fallback: string
  ): { text: string; resolved: boolean } => {
    const name = lookup?.(value) ?? null
    return name === null ? { text: fallback, resolved: false } : { text: name, resolved: true }
  }

  const renderArgument = (
    argument: ProjectedStatement['args'][number],
    statement: ProjectedStatement
  ): RenderedArgument => {
    const value = argument.value >>> 0
    const base = {
      key: argument.key,
      domain: argument.domain,
      value,
      commandOffset: statement.commandSpan[argument.source.commandIndex],
      operandKey: argument.source.operandKey
    }
    const target = space.tryToOffset(value)

    switch (argument.domain) {
      case 'text':
        return target === null
          ? { ...base, text: hex(value), resolved: false }
          : {
              ...base,
              text: `"${readText(rom, target, limit)}"`,
              resolved: true,
              targetOffset: target
            }

      case 'script': {
        const id = target === null ? undefined : byOffset.get(target)
        return {
          ...base,
          text: id === undefined ? hex(value) : `@${labels.get(id)}`,
          resolved: id !== undefined,
          blockId: id,
          targetOffset: target ?? undefined
        }
      }

      case 'movement': {
        if (target === null) return { ...base, text: hex(value), resolved: false }
        const program = decodeMovementProgram(rom, target)
        const names = program.actions.map((action) => action.name ?? hex(action.value))
        const shown = names.slice(0, 6).join(' ')
        const more = names.length > 6 ? ` …+${names.length - 6}` : ''
        return { ...base, text: `[${shown}${more}]`, resolved: true, targetOffset: target }
      }

      case 'mart': {
        if (target === null) return { ...base, text: hex(value), resolved: false }
        const list = readMartList(rom, target)
        const names = list.items.map((item) => resolver.item?.(item) ?? `ITEM#${item}`)
        return { ...base, text: `{ ${names.join(', ')} }`, resolved: true, targetOffset: target }
      }

      case 'trainer-battle-type':
        return { ...base, text: trainerBattleTypeLabel(value), resolved: true }

      case 'std-script': {
        const name = stdScriptName(value)
        return { ...base, text: name ?? String(value), resolved: name !== null }
      }

      case 'special':
        return { ...base, ...named(value, resolver.special, String(value)) }

      case 'item':
        return { ...base, ...named(value, resolver.item, `ITEM#${value}`) }
      case 'species':
        return { ...base, ...named(value, resolver.species, `SPECIES#${value}`) }
      case 'move':
        return { ...base, ...named(value, resolver.move, `MOVE#${value}`) }
      case 'trainer':
        return { ...base, ...named(value, resolver.trainer, `TRAINER#${value}`) }
      case 'song':
        return { ...base, ...named(value, resolver.song, `SONG#${value}`) }
      case 'decoration':
        return { ...base, ...named(value, resolver.decoration, `DECOR#${value}`) }
      case 'flag':
        return { ...base, ...named(value, resolver.flag, `FLAG_${hex(value)}`) }
      case 'variable':
      case 'var-or-literal':
        return { ...base, ...named(value, resolver.variable, `VAR_${hex(value)}`) }

      case 'map-group': {
        // A map is two operands. The group carries the pair; the number that
        // follows renders as nothing rather than as a stray integer.
        const number = statement.args.find((entry) => entry.domain === 'map-number')
        const name = number === undefined ? null : (resolver.map?.(value, number.value) ?? null)
        return {
          ...base,
          text: name ?? `MAP ${value}.${number?.value ?? '?'}`,
          resolved: name !== null
        }
      }
      case 'map-number':
        return { ...base, text: '', resolved: false }

      case 'local-object':
        return { ...base, text: `obj:${value}`, resolved: false }
      case 'literal':
      case 'coordinate':
        return { ...base, text: String(value), resolved: false }
      default:
        return { ...base, text: hex(value), resolved: false }
    }
  }

  const blocks: RenderedBlock[] = []
  /** One argument as a token the authoring parser reads back. */
  const sourceToken = (
    argument: ProjectedStatement['args'][number],
    statementMnemonic: string
  ): string => {
    const value = argument.value >>> 0
    const target = space.tryToOffset(value)
    const numeric = `0x${value.toString(16)}`

    switch (argument.domain) {
      case 'text':
        return target === null ? numeric : `"${readTextSource(rom, target)}"`
      case 'script': {
        const id = target === null ? undefined : byOffset.get(target)
        return id !== undefined && LABEL_ACCEPTING_MNEMONICS.has(statementMnemonic)
          ? labels.get(id)!
          : numeric
      }
      case 'movement': {
        if (target === null) return numeric
        const program = decodeMovementProgram(rom, target)
        // An action the reference build doesn't name sources as its byte —
        // the parser refuses it by name, same as any other unauthorable form.
        const names = program.actions.map(
          (action) => action.name ?? `0x${action.value.toString(16)}`
        )
        return `[${names.join(' ')}]`
      }
      case 'mart': {
        if (target === null) return numeric
        const list = readMartList(rom, target)
        // Names and hex mix freely — each item independently takes its
        // identifier when one uniquely exists, its number when not.
        const tokens = list.items.map(
          (item) => sourceResolver.item?.(item) ?? `0x${item.toString(16)}`
        )
        return `[${tokens.join(' ')}]`
      }
      case 'std-script':
        // Only msgbox's type position accepts a std-script name; a raw
        // callstd/gotostd operand is numeric-only in the parser.
        return statementMnemonic === 'msgbox' ? (stdScriptName(value) ?? String(value)) : numeric
      case 'flag':
        return resolver.flag?.(value) ?? numeric
      case 'variable':
        return resolver.variable?.(value) ?? numeric
      case 'item':
        return sourceResolver.item?.(value) ?? numeric
      case 'species':
        return sourceResolver.species?.(value) ?? numeric
      case 'move':
        return sourceResolver.move?.(value) ?? numeric
      case 'trainer':
        return sourceResolver.trainer?.(value) ?? numeric
      case 'special':
        return sourceResolver.special?.(value) ?? numeric
      case 'literal':
      case 'coordinate':
        return String(value)
      default:
        return numeric
    }
  }

  /**
   * The whole statement as authoring source. One special case: the
   * `compare_var_to_var` flavour of a compare branch has no idiom spelling
   * the creator can write back — its `goto_if_eq VAR, VAR` form would
   * recompile as `compare_var_to_value`, silently turning the second
   * variable's *id* into a literal — so it sources as its exact raw pair
   * instead, which the parser reads and recompiles faithfully.
   */
  const sourceOf = (statement: ProjectedStatement): string => {
    if (statement.idiom?.variant.startsWith('compare_var_to_var') === true) {
      const [left, right, destination] = statement.args
      const condition = Number(statement.idiom.variant.split(':')[1])
      const branch = statement.mnemonic.startsWith('goto_if_') ? 'goto_if' : 'call_if'
      return [
        `compare_var_to_var ${sourceToken(left, 'compare_var_to_var')}, ${sourceToken(right, 'compare_var_to_var')}`,
        `${branch} 0x${condition.toString(16)}, ${sourceToken(destination, branch)}`
      ].join('\n')
    }
    const tokens = statement.args.map((argument) => sourceToken(argument, statement.mnemonic))
    return tokens.length > 0 ? `${statement.mnemonic} ${tokens.join(', ')}` : statement.mnemonic
  }

  for (const block of [...graph.blocks.values()].sort((a, b) => a.offset - b.offset)) {
    const statements = recogniseIdioms(block.commands).map((statement, index) => ({
      id: `${labels.get(block.id)}-${index + 1}`,
      mnemonic: statement.mnemonic,
      args: statement.args
        .map((argument) => renderArgument(argument, statement))
        .filter((argument) => argument.text !== ''),
      commandSpan: statement.commandSpan,
      idiom: statement.idiom,
      source: sourceOf(statement)
    }))

    blocks.push({
      id: block.id,
      label: labels.get(block.id)!,
      offset: block.offset,
      length: block.length,
      knownInbound: graph.knownInbound.get(block.id) ?? 0,
      statements
    })
  }

  const entry = graph.entryPoints.find((point) => point.blockId !== null)?.blockId ?? null
  return { blocks, entryLabel: entry === null ? null : (labels.get(entry) ?? null) }
}

/** Flattens a rendered script to text, for a terminal or a fixture. */
export function formatScript(script: RenderedScript): string {
  const lines: string[] = []

  for (const block of script.blocks) {
    const shared = block.knownInbound > 1 ? `   ← ${block.knownInbound} referrers` : ''
    lines.push(`@${block.label}:${shared}`)
    for (const statement of block.statements) {
      const args = statement.args.map((argument) => argument.text).join(', ')
      lines.push(`  ${statement.mnemonic.padEnd(18)} ${args}`.trimEnd())
    }
    lines.push('')
  }

  return lines.join('\n').trimEnd()
}
