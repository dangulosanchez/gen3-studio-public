import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSpecies } from './species'
import { loadSymbolRegistry, resolve } from './symbols'

/** One species as a picker filters it; the contract's `SpeciesRosterEntry`. */
export interface ProjectSpeciesRosterRow {
  readonly id: number
  readonly name: string
  readonly constant: string
  readonly types: readonly string[]
  readonly abilities: readonly string[]
  readonly stats: readonly (number | null)[]
  readonly evolvesFrom: boolean
  readonly evolvesInto: boolean
}

const STAT_FIELDS = [
  'baseHP',
  'baseAttack',
  'baseDefense',
  'baseSpAttack',
  'baseSpDefense',
  'baseSpeed'
] as const

/**
 * Every species the listing names, with its types, abilities, stats and
 * evolution stage, read from `species_info/*.h` in one pass.
 *
 * `listed` is the species reader's own listing, so a row's name (form suffix
 * included) and number are exactly what every other picker shows.
 *
 * ponytail: a config ternary (`P_UPDATED_STATS >= GEN_7 ? 60 : 50`) takes its
 * first branch and a family macro (`CLEFAIRY_FAMILY_TYPES`) its first
 * `#define` -- both the updated values, which is what a default config builds.
 * Evaluating the project's own config is the upgrade if a hack pins old stats.
 */
export function readProjectSpeciesRoster(
  rootPath: string,
  listed: readonly { readonly key: string; readonly label: string; readonly id: number }[]
): ProjectSpeciesRosterRow[] {
  const table = readSpecies(rootPath)
  const defines = new Map<string, string>()
  // Each species' block of source, for fields the record parser drops because
  // they sit inside `#if P_UPDATED_ABILITIES` -- the first spelling is the
  // updated one, as with the ternaries.
  const blocks = new Map<string, string>()
  for (const relative of table.sources) {
    const source = readFileSync(join(rootPath, relative), 'utf8')
    for (const match of source.matchAll(/^\s*#define\s+(\w+)\s+(.+)$/gmu)) {
      if (!defines.has(match[1]!)) defines.set(match[1]!, match[2]!)
    }
    // `VIVILLON_MISC_INFO(IcySnow, ...)` states a form's stats in a macro
    // body, so a block that calls one gets the body appended.
    const macroBodies = new Map<string, string>()
    for (const match of source.matchAll(/^\s*#define\s+(\w+)\([^)]*\)((?:.*\\\n)*.*)$/gmu)) {
      macroBodies.set(match[1]!, match[2]!)
    }
    const starts = [...source.matchAll(/\[(SPECIES_\w+)\]\s*=/gu)]
    starts.forEach((start, index) => {
      let block = source.slice(start.index, starts[index + 1]?.index ?? source.length)
      // Nested: MINIOR_METEOR_SPECIES_INFO calls MINIOR_MISC_INFO.
      const expanded = new Set<string>()
      for (let depth = 0; depth < 3; depth += 1) {
        for (const call of block.matchAll(/\b(\w+)\(/gu)) {
          const body = macroBodies.get(call[1]!)
          if (body === undefined || expanded.has(call[1]!)) continue
          expanded.add(call[1]!)
          block += `\n${body}`
        }
      }
      blocks.set(start[1]!, block)
    })
  }
  const text = (key: string, field: string): string => {
    const raw =
      table.byKey.get(key)?.fields.get(field) ??
      new RegExp(`\\.${field}\\s*=\\s*([^\\n]*)`, 'u').exec(blocks.get(key) ?? '')?.[1] ??
      ''
    // A macro body's line keeps its `,` and continuation `\`.
    const value = raw.replace(/[\s,\\]+$/u, '').trim()
    // `MON_TYPES(TOGEPI_FAMILY_TYPE1)`: one level of the file's own defines.
    const expanded = value.replace(/\b[A-Z_][A-Z0-9_]*\b/gu, (name) => defines.get(name) ?? name)
    return latestBranch(expanded).trim()
  }

  // By number, not name: a target may be an alias -- Burmy evolves into
  // `SPECIES_MOTHIM`, which species.h defines as `SPECIES_MOTHIM_PLANT`.
  const symbols = loadSymbolRegistry(rootPath, { headers: ['species.h'] })
  const evolvesFrom = new Set<number | null>()
  const evolvesInto = new Set<string>()
  // The whole block, not the parsed field: Exeggcute states its evolutions
  // inside `#if`, where the field parser does not look.
  for (const [key, block] of blocks) {
    // {EVO_METHOD, parameter, SPECIES_TARGET, ...}: the third member is the target.
    for (const match of block.matchAll(/\{\s*EVO_\w+\s*,\s*[^,{}]+,\s*(SPECIES_\w+)/gu)) {
      evolvesInto.add(key)
      evolvesFrom.add(resolve(symbols, match[1]!))
    }
  }

  const rows = listed
    .filter((entry) => entry.id > 0)
    .map((entry) => ({
      id: entry.id,
      name: entry.label,
      constant: entry.key,
      types: symbolsIn(text(entry.key, 'types'), 'TYPE_'),
      abilities: symbolsIn(text(entry.key, 'abilities'), 'ABILITY_'),
      stats: STAT_FIELDS.map((field) => {
        const value = text(entry.key, field)
        return /^\d+$/u.test(value) ? Number(value) : null
      }),
      evolvesFrom: evolvesFrom.has(entry.id),
      evolvesInto: evolvesInto.has(entry.key)
    }))

  // Alcremie's 63 forms are keyed by token pasting, so no block names them.
  // A form states what its same-named sibling does; borrow the first one's.
  const complete = new Map<string, ProjectSpeciesRosterRow>()
  for (const row of rows) {
    const base = row.name.split(' · ')[0]!
    if (row.types.length > 0 && !complete.has(base)) complete.set(base, row)
  }
  return rows.map((row) => {
    const sibling = complete.get(row.name.split(' · ')[0]!)
    return row.types.length > 0 || !sibling
      ? row
      : { ...row, types: sibling.types, abilities: sibling.abilities, stats: sibling.stats }
  })
}

/** `A ? x : y` to `x`; anything without a `?` unchanged. */
export function latestBranch(text: string): string {
  const question = text.indexOf('?')
  if (question < 0) return text
  const colon = text.lastIndexOf(':')
  return colon > question ? text.slice(question + 1, colon) : text.slice(question + 1)
}

function symbolsIn(text: string, prefix: string): string[] {
  const found = text.match(new RegExp(`\\b${prefix}\\w+`, 'gu')) ?? []
  return [...new Set(found)].filter((symbol) => symbol !== `${prefix}NONE`)
}
