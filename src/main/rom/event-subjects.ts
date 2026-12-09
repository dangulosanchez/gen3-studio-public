import type { RomImage } from '@gen3/rom-core'
import {
  BROKEN_SCRIPT,
  hasNoScript,
  NO_SCRIPT,
  recogniseScriptArchetype,
  renderScript,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptArchetype,
  type ScriptCommand
} from '@gen3/rom-scripts'

/**
 * What an event is *about*, for the row that lists it.
 *
 * The events list already says what kind of thing each row is — a warp, a
 * sign, a hidden item. What somebody scanning it wants to know is *which* one:
 * where the warp goes, what the sign says, which item is buried. All three
 * answers exist in the ROM and none of them were reaching the row.
 *
 * Everything here is display text. It is deliberately short, cached per read,
 * and gives up quietly: a sign whose script does not decode simply says
 * nothing, because a list is not the place to report that.
 */

/** Roughly what fits a row before the ellipsis does the rest. */
const SUMMARY_LIMIT = 44

/** One line, no control codes, no runaway length. */
export function condense(text: string, limit = SUMMARY_LIMIT): string {
  const flat = text
    .replace(/\{[^}]*\}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if (flat.length <= limit) return flat
  return `${flat.slice(0, limit - 1).trimEnd()}…`
}

export interface ScriptTextReader {
  /** The first thing a script says, or an empty string. */
  readonly firstText: (pointer: number) => string
}

/**
 * The first line of dialogue a script shows.
 *
 * A sign is a script whose whole purpose is to say one thing, so its first text
 * argument is almost always the thing itself. Walking the graph per sign is not
 * free, which is why results are cached by pointer: a town's signs frequently
 * share one script, and a map is re-read on every edit.
 */
export function createScriptTextReader(rom: RomImage): ScriptTextReader {
  const cache = new Map<number, string>()
  let stdScripts: ReturnType<typeof resolveStdScripts> | undefined

  return {
    firstText: (pointer) => {
      if (pointer === 0) return ''
      const cached = cache.get(pointer)
      if (cached !== undefined) return cached

      let text = ''
      try {
        stdScripts ??= resolveStdScripts(rom)
        const graph = walkScriptGraph(
          rom,
          [{ pointer, source: { kind: 'manual', label: 'sign' } }],
          { stdScripts }
        )
        if (graph.blocks.size > 0) {
          const rendered = renderScript(rom, graph, { textLimit: 0 })
          for (const block of rendered.blocks) {
            const found = block.statements
              .flatMap((statement) => statement.args)
              .find((argument) => argument.domain === 'text' && argument.text.length > 0)
            if (found) {
              text = condense(found.text)
              break
            }
          }
        }
      } catch {
        // A script that does not decode is not a reason to fail a map read.
        text = ''
      }

      cache.set(pointer, text)
      return text
    }
  }
}

export interface ArchetypeReader {
  /** What kind of thing this script is, or null when nothing is claimed. */
  readonly of: (pointer: number) => ScriptArchetype | null
}

/**
 * What kind of thing each event is, for the row that lists it.
 *
 * Companion to `createScriptTextReader`, and cached the same way and for the
 * same reason: a town's people frequently share one script, and the map is
 * re-read on every edit. Measured on a real hack, 2991 object events resolve
 * to 1690 distinct scripts, so the cache does most of the work.
 *
 * Three answers, and the difference between the last two matters:
 *
 * - a recognised archetype — "Cut tree", "Trainer battle"
 * - **no script**, which 778 of a stock Emerald's object events have on purpose
 * - **a pointer that goes nowhere**, which is a bug: the player interacting
 *   with it sends the interpreter into whatever those bytes happen to be
 */
export function createArchetypeReader(rom: RomImage): ArchetypeReader {
  const cache = new Map<number, ScriptArchetype | null>()
  let stdScripts: ReturnType<typeof resolveStdScripts> | undefined

  return {
    of: (pointer) => {
      if (hasNoScript(pointer)) return NO_SCRIPT

      const cached = cache.get(pointer)
      if (cached !== undefined) return cached

      let archetype: ScriptArchetype | null = null
      try {
        stdScripts ??= resolveStdScripts(rom)
        const graph = walkScriptGraph(
          rom,
          [{ pointer, source: { kind: 'manual', label: 'event' } }],
          { stdScripts }
        )
        const commands: ScriptCommand[] = []
        for (const block of graph.blocks.values()) commands.push(...block.commands)
        archetype = commands.length === 0 ? BROKEN_SCRIPT : recogniseScriptArchetype(commands)
      } catch {
        // A pointer that throws on the way in is a pointer that goes nowhere,
        // which is exactly what the row should say.
        archetype = BROKEN_SCRIPT
      }

      cache.set(pointer, archetype)
      return archetype
    }
  }
}

export interface ItemReader {
  readonly name: (itemId: number) => string
  /** A PNG data URL, or an empty string when this ROM cannot supply one. */
  readonly icon: (itemId: number) => string
}

/**
 * Item names and icons, for the hidden items buried around a map.
 *
 * Read through the same table reader the Items editor uses, so a hack that has
 * relocated its item or icon tables resolves them once rather than twice and
 * differently.
 */
export function createItemReader(
  readEntity: (id: string) => { readonly values: Record<string, unknown> }
): ItemReader {
  const names = new Map<number, string>()
  const icons = new Map<number, string>()

  const read = (itemId: number): Record<string, unknown> | null => {
    try {
      return readEntity(`items:${itemId}`).values
    } catch {
      return null
    }
  }

  return {
    name: (itemId) => {
      const cached = names.get(itemId)
      if (cached !== undefined) return cached
      const values = read(itemId)
      const name = typeof values?.['name'] === 'string' ? (values['name'] as string) : ''
      names.set(itemId, name)
      return name
    },
    icon: (itemId) => {
      const cached = icons.get(itemId)
      if (cached !== undefined) return cached
      const values = read(itemId)
      const icon = typeof values?.['icon'] === 'string' ? (values['icon'] as string) : ''
      icons.set(itemId, icon)
      return icon
    }
  }
}
