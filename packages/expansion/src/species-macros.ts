import { blankComments, readKeyedBlocks, splitTopLevel, type KeyedBlock } from './c-reader'

/**
 * Expanding the species entries that are a macro call rather than a braced
 * initialiser.
 *
 * 204 species in a real project are written
 *
 * ```c
 * #define UNOWN_MISC_INFO(letter, _noFlip, frontWidth, frontHeight, backWidth, backHeight, backYOffset)   \
 *     {                                                                                                   \
 *         .baseHP        = 48,                                                                            \
 *         ...                                                                                              \
 *         .frontPic = gMonFrontPic_Unown ##letter,                                                        \
 *         ...                                                                                              \
 *     }
 *
 *     [SPECIES_UNOWN_B] = UNOWN_MISC_INFO(B, TRUE, 24, 32, 40, 48, 9),
 * ```
 *
 * `species.ts`'s `readKeyedBlocks` finds `[KEY] = { ... }` blocks, and a macro
 * call is not one — it is a designator followed by a function-like invocation,
 * and the braces are a line above, inside a `#define` the reader never looks
 * at. So these 204 never became a `DataRecord`, `readEntityById` had nothing to
 * hand back, and the species that make heaviest use of expansion's form system
 * — Unown, Alcremie, Arceus, Silvally, Genesect, Minior, Furfrou, Ogerpon,
 * Scatterbug and Spewpa — were invisible to every catalog editor.
 *
 * The fix is textual, matching the rest of this package's approach to C: turn
 * each call site into the braced text it expands to, by the same substitution
 * and token-pasting the preprocessor would do, and hand that text to the
 * **same** `readKeyedBlocks`/`readFieldsIn` pipeline a literal entry already
 * goes through. Nothing downstream has to learn a second shape of species.
 *
 * What this does not do: evaluate `#if`, resolve nested macro calls inside a
 * substituted argument, or paste more than the `ident ## ident` shape these
 * files use. A macro this project defines some other way is left alone, the
 * same as an unrecognised syntax anywhere else in `c-reader.ts` — silently
 * absent rather than guessed at.
 */

interface MacroDefinition {
  /** Parameter names, in declaration order. */
  readonly params: readonly string[]
  /** The braced body, backslash line-continuations already joined. */
  readonly body: string
}

/**
 * `[SPECIES_KEY] = MACRO(args)` call sites, expanded into the ordinary
 * `[SPECIES_KEY] = { ... }` shape `readKeyedBlocks` already knows, so a
 * caller can pass the result straight to it.
 *
 * Only macros this same file defines as `#define NAME(params) { ... }` are
 * candidates — a call naming anything else (a real function, a macro defined
 * elsewhere) is left untouched, because there is no body here to expand it
 * with.
 */
export function readMacroExpandedSpecies(source: string): readonly KeyedBlock[] {
  const definitions = collectMacroDefinitions(source)
  if (definitions.size === 0) return []

  const blanked = blankComments(source)
  const callPattern = /\[\s*(SPECIES_\w*)\s*\]\s*=\s*([A-Za-z_]\w*)\s*\(/g
  const expanded: string[] = []

  for (const call of blanked.matchAll(callPattern)) {
    const definition = definitions.get(call[2])
    if (!definition) continue

    const open = call.index + call[0].length - 1
    const close = matchParen(blanked, open)
    if (close === null) continue

    // Sliced from `source`, not `blanked`: an argument keeps its own spelling,
    // the same reasoning `splitTopLevel` documents for `text` versus `scan`.
    const args = splitTopLevel(source.slice(open + 1, close)).map((part) => part.text)
    if (args.length !== definition.params.length) continue

    const substituted = substituteParams(definition.body, definition.params, args)
    expanded.push(`[${call[1]}] = ${resolveTokenPaste(substituted)},\n`)
  }

  if (expanded.length === 0) return []
  return readKeyedBlocks(expanded.join(''), 'SPECIES_')
}

/**
 * `#define NAME(p1, p2, ...) { ... }` definitions, joined from their
 * backslash-continued lines.
 *
 * Only definitions whose body is a single brace pair are kept — a species
 * macro's whole body is a struct initialiser, and a `#define` that expands to
 * something else (a helper like `MON_COORDS_SIZE`, declared in a shared
 * header this function never sees anyway) is not a species entry to expand.
 */
function collectMacroDefinitions(source: string): Map<string, MacroDefinition> {
  const definitions = new Map<string, MacroDefinition>()
  const lines = source.split('\n')
  const head = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)\(([^)]*)\)/
  const continues = /\\[ \t]*\r?$/

  for (let index = 0; index < lines.length; index += 1) {
    const match = head.exec(lines[index])
    if (!match) continue

    const bodyLines: string[] = []
    let cursor = index
    while (continues.test(lines[cursor])) {
      cursor += 1
      if (cursor >= lines.length) break
      bodyLines.push(lines[cursor].replace(continues, ''))
    }
    index = cursor

    const body = bodyLines.join('\n').trim()
    if (body.startsWith('{') && body.endsWith('}')) {
      const params = match[2]
        .split(',')
        .map((param) => param.trim())
        .filter((param) => param.length > 0)
      definitions.set(match[1], { params, body })
    }
  }

  return definitions
}

/**
 * Replaces every parameter with its argument, in one pass over the body.
 *
 * A single combined regex rather than one `.replace` per parameter: replacing
 * sequentially could feed one substitution's output back through a later
 * parameter's pattern, pasting an argument that happens to spell a parameter
 * name. Matched by whole token (`\b...\b`) so a parameter named `letter` only
 * ever replaces the token `letter`, never a run of the same letters inside a
 * longer identifier such as `gMonFrontPic_Unown`.
 */
function substituteParams(
  body: string,
  params: readonly string[],
  args: readonly string[]
): string {
  if (params.length === 0) return body

  const values = new Map(params.map((param, index) => [param, args[index]] as const))
  const pattern = new RegExp(`\\b(?:${params.map(escapeRegExp).join('|')})\\b`, 'g')
  return body.replace(pattern, (token) => values.get(token) ?? token)
}

/**
 * Resolves `ident ## ident` into one pasted identifier, repeatedly, so a
 * chain like `gMonPalette_Alcremie ##sweet##cream` collapses fully rather than
 * leaving one `##` behind.
 *
 * Runs after substitution, when a parameter such as `letter` has already
 * become its argument's text (`B`) — pasting only ever needs to join two
 * identifier tokens either side of `##`, never to know which side came from a
 * parameter.
 */
function resolveTokenPaste(text: string): string {
  let result = text
  let previous: string
  do {
    previous = result
    result = result.replace(/([A-Za-z_]\w*)[ \t]*##[ \t]*([A-Za-z_]\w*)/g, '$1$2')
  } while (result !== previous)
  return result
}

/** Index of the `)` matching the `(` at `open`, or null if unbalanced. */
function matchParen(text: string, open: number): number | null {
  let depth = 0
  let index = open

  while (index < text.length) {
    const character = text[index]
    if (character === '"') {
      index += 1
      while (index < text.length && text[index] !== '"') {
        index += text[index] === '\\' ? 2 : 1
      }
      index += 1
      continue
    }
    if (character === '(') depth += 1
    else if (character === ')') {
      depth -= 1
      if (depth === 0) return index
    }
    index += 1
  }

  return null
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
