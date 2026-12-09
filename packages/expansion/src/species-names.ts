import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * What a project calls each species, in its own words.
 *
 * `src/data/pokemon/species_info/*.h` states it: `[SPECIES_KRICKETOT] = { …
 * .speciesName = _("Kricketot") … }`. That field is the authority — it is what
 * the game prints and what `trainerproc` matches — and it carries the spellings
 * no rule recovers from a constant: `Mr. Mime`, `Farfetch'd`, `Ho-Oh`,
 * `Nidoran♀`. Deriving a name by title-casing `SPECIES_NIDORAN_F` would be a
 * guess, and a wrong one four times over.
 *
 * Read once per project and held: 1,025 names in the user's, across a few dozen
 * files, and every caller wants the same map.
 */
const DECLARATION = /\[(SPECIES_[A-Z0-9_]+)\]\s*=/gu
const NAME = /\.speciesName\s*=\s*_\("([^"]*)"\)/u

/** The placeholder every unused slot shares; a name, but not one worth showing. */
const UNUSED = new Set(['??????????', '-----', ''])

export function readSpeciesDisplayNames(rootPath: string): Map<string, string> {
  const directory = join(rootPath, 'src', 'data', 'pokemon', 'species_info')
  let files: string[]
  try {
    files = readdirSync(directory).filter((name) => name.endsWith('.h'))
  } catch {
    return new Map()
  }

  const names = new Map<string, string>()
  for (const file of files.sort()) {
    let source: string
    try {
      source = readFileSync(join(directory, file), 'utf8')
    } catch {
      continue
    }

    // Each `[SPECIES_X] =` opens a block; the name belongs to the most recent
    // one. Matching the two independently and pairing by order would mis-pair
    // every block that states no name — and the unused slots do exactly that.
    let previous: { constant: string; at: number } | null = null
    for (const match of source.matchAll(DECLARATION)) {
      if (previous !== null) {
        take(names, previous.constant, source.slice(previous.at, match.index))
      }
      previous = { constant: match[1] as string, at: match.index }
    }
    if (previous !== null) take(names, previous.constant, source.slice(previous.at))
  }
  return names
}

function take(into: Map<string, string>, constant: string, block: string): void {
  const found = NAME.exec(block)
  if (!found) return
  const name = (found[1] as string).trim()
  if (UNUSED.has(name)) return
  // First declaration wins. A form's block can restate a name, and the base
  // species is the one a list should show.
  if (!into.has(constant)) into.set(constant, name)
}

/**
 * The display name for one species symbol, or the symbol itself.
 *
 * Returning the symbol is deliberate where the name is unknown: `SPECIES_FOO`
 * on screen says "this project declares no name for this", which is a true
 * answer. An empty cell would say nothing at all.
 */
export function speciesDisplayName(names: ReadonlyMap<string, string>, symbol: string): string {
  return names.get(symbol) ?? symbol
}
