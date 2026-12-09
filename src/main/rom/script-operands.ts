import { GBA_NULL_POINTER, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  isConditionalScriptType,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import {
  OPERAND_WIDTHS,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptEntryRequest
} from '@gen3/rom-scripts'

/**
 * Where decoded scripts store their pointers, as raw ROM offsets.
 *
 * This is the argument `classifyUndeclared` needs and the one thing
 * `packages/rom-alloc` can never work out for itself: it depends on `rom-core`
 * alone, so it has no idea what a script command is. Composing `rom-maps` for
 * the roots with `rom-scripts` for the decode is exactly what those two sibling
 * packages must not do to each other, so it happens here — the same bargain
 * `claimed-spans.ts` next door strikes for claimed spans.
 *
 * The root walk duplicates the shape of `claimed-spans.ts` and
 * `script-corpus.rom.test.ts` rather than being shared with them. That is
 * deliberate for now: both of those files are owned elsewhere, and a third
 * copy of twenty lines is cheaper than a coordinated edit. If a fourth appears,
 * hoist it.
 */
export interface ScriptOperandSurvey {
  /** Every offset at which a decoded command stores a 4-byte pointer operand. */
  readonly offsets: ReadonlySet<RomOffset>
  /** Operands declared with pointer storage. */
  readonly pointerOperands: number
  /**
   * Operands declared as a plain 32-bit word.
   *
   * Included in `offsets` by default, and the reason is which way the mistake
   * costs something. Membership of this set makes the classifier *block*; being
   * absent from it is what lets an unaligned word be dismissed as coincidence.
   * A pointer we failed to list is therefore a real reference silently written
   * off, while a literal we listed by mistake is at worst a refusal the user
   * can read. `vgoto`, `vcall` and `vmessage` all carry addresses in word
   * operands, and a RAM pointer or a money value can never match a word the
   * scan resolved into the ROM anyway, so the over-inclusion is close to free.
   */
  readonly wordOperands: number
  readonly blocksWalked: number
  readonly rootsWalked: number
}

export interface ScriptOperandOptions {
  readonly mapProfile: MapProfileDefinition
  /** See `wordOperands`. Off only so a test can measure what it is worth. */
  readonly includeWordOperands?: boolean
  readonly maxBlocks?: number
}

/**
 * Every script entry point the map data exposes.
 *
 * Not a complete root set, and it must never be described as one (spec Q9):
 * scripts reachable only from `gStdScripts`, from code, or through a computed
 * branch are not here. The unaligned scan is what covers the difference.
 */
export function collectMapScriptRoots(
  rom: RomImage,
  profile: MapProfileDefinition
): ScriptEntryRequest[] {
  const index = readMapIndex(rom, profile)
  const roots: ScriptEntryRequest[] = []

  const push = (
    pointer: number,
    kind: ScriptEntryRequest['source']['kind'],
    label: string
  ): void => {
    // A zero script pointer means "this event has no script", which is ordinary
    // data rather than a dangling reference.
    if (pointer === GBA_NULL_POINTER) return
    roots.push({ pointer, source: { kind, label } })
  }

  for (const map of index.maps) {
    const name = mapKeyToString(map.key)
    const events = readMapEvents(rom, map.header)

    for (const object of events.objects) push(object.script, 'object-event', name)
    for (const coord of events.coordEvents) push(coord.script, 'coord-event', name)
    for (const bg of events.bgEvents) {
      if (bg.type === 'script') push(bg.script, 'bg-event', name)
    }

    for (const entry of readMapScripts(rom, map.header).entries) {
      if (isConditionalScriptType(entry.type)) {
        for (const condition of entry.conditions) {
          push(condition.script, 'map-script-condition', name)
        }
      } else if (entry.script !== null) {
        push(entry.script, 'map-script', name)
      }
    }
  }

  return roots
}

/**
 * The storage offset of every pointer-shaped operand in every decoded command.
 *
 * A command's payload starts one byte after its opcode and its operands are
 * packed end to end, so an operand's storage offset is the opcode plus one plus
 * the widths of everything before it. That is why §2.4 measures three quarters
 * of the ROM's script pointers landing off a 4-byte boundary, and it is why
 * this set has to be derived rather than scanned for.
 */
export function collectScriptOperandOffsets(
  rom: RomImage,
  options: ScriptOperandOptions
): ScriptOperandSurvey {
  const includeWords = options.includeWordOperands ?? true
  const roots = collectMapScriptRoots(rom, options.mapProfile)
  const graph = walkScriptGraph(rom, roots, {
    maxBlocks: options.maxBlocks ?? 65536,
    stdScripts: resolveStdScripts(rom)
  })

  const offsets = new Set<RomOffset>()
  let pointerOperands = 0
  let wordOperands = 0

  for (const block of graph.blocks.values()) {
    for (const command of block.commands) {
      let cursor = command.offset + 1
      for (const operand of command.operands) {
        if (operand.storage === 'pointer') {
          pointerOperands += 1
          offsets.add(cursor)
        } else if (operand.storage === 'u32') {
          wordOperands += 1
          if (includeWords) offsets.add(cursor)
        }
        cursor += OPERAND_WIDTHS[operand.storage]
      }
    }
  }

  return {
    offsets,
    pointerOperands,
    wordOperands,
    blocksWalked: graph.blocks.size,
    rootsWalked: roots.length
  }
}
