import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ProjectScriptPlace,
  ProjectScriptSearchView,
  ProjectScriptUsesView
} from '@gen3/contracts'
import { listMapNames } from '@gen3/expansion'

/**
 * Where a script label is declared, and everywhere that names it.
 *
 * "Used by" and "go to" in the Scripts workspace, and the check a rename
 * makes before it touches anything: a label another file names cannot be
 * renamed from one map's file without breaking the build, so the rename is
 * refused with that list rather than discovered by the linker.
 *
 * The scan is textual and deliberately plain — a whole-word match on each
 * line of every script source a build reads — because a label is a name the
 * assembler links by, not a thing any one parser owns: it can be named from
 * poryscript, from hand-written assembly and from a map's events alike. A
 * map's generated `scripts.inc` is skipped when its `scripts.pory` is there,
 * so nothing is counted twice.
 */

/** Script sources outside the maps: shared scripts, and the file that includes them. */
const SHARED_ROOTS = ['data/scripts', 'data/text']
const SHARED_FILES = ['data/event_scripts.s']

function walk(root: string, directory: string, found: string[]): void {
  const absolute = join(root, directory)
  if (!existsSync(absolute)) return
  for (const entry of readdirSync(absolute)) {
    const path = join(directory, entry)
    const stat = statSync(join(root, path))
    if (stat.isDirectory()) walk(root, path, found)
    else if (/\.(inc|pory|s)$/u.test(entry)) found.push(path)
  }
}

/** Every file a build reads scripts from, project-relative, each with its map when it has one. */
function scriptFiles(root: string): { readonly file: string; readonly map: string | null }[] {
  const files: { file: string; map: string | null }[] = []
  for (const map of listMapNames(root)) {
    const pory = `data/maps/${map}/scripts.pory`
    const inc = `data/maps/${map}/scripts.inc`
    if (existsSync(join(root, pory))) files.push({ file: pory, map })
    else if (existsSync(join(root, inc))) files.push({ file: inc, map })
  }
  const shared: string[] = []
  for (const directory of SHARED_ROOTS) walk(root, directory, shared)
  for (const file of SHARED_FILES) if (existsSync(join(root, file))) shared.push(file)
  for (const file of shared) files.push({ file, map: null })
  return files
}

const DECLARATION = (label: string): RegExp =>
  new RegExp(
    `^\\s*(?:(?:script|text|movement|mart|mapscripts)(?:\\s*\\((?:global|local)\\))?\\s+${label}\\b|${label}::?)`,
    'u'
  )

export function findProjectScriptUses(root: string, label: string): ProjectScriptUsesView {
  const empty: ProjectScriptUsesView = { label, declared: null, uses: [] }
  if (!/^[A-Za-z_]\w*$/u.test(label)) return empty
  const word = new RegExp(`\\b${label}\\b`, 'u')
  const declares = DECLARATION(label)
  let declared: ProjectScriptPlace | null = null
  const uses: ProjectScriptPlace[] = []

  for (const { file, map } of scriptFiles(root)) {
    const text = readFileSync(join(root, file), 'utf8')
    if (!text.includes(label)) continue
    text.split('\n').forEach((line, index) => {
      if (!word.test(line)) return
      const place = { file, line: index + 1, text: line.trim(), map }
      if (declared === null && declares.test(line)) declared = place
      else uses.push(place)
    })
  }

  // The events that run it, from each map's own `map.json`.
  for (const map of listMapNames(root)) {
    const file = `data/maps/${map}/map.json`
    const absolute = join(root, file)
    if (!existsSync(absolute)) continue
    const text = readFileSync(absolute, 'utf8')
    if (!text.includes(label)) continue
    let document: Record<string, unknown>
    try {
      document = JSON.parse(text) as Record<string, unknown>
    } catch {
      continue
    }
    const events: readonly [string, string][] = [
      ['object_events', 'object'],
      ['coord_events', 'trigger'],
      ['bg_events', 'sign']
    ]
    for (const [key, kind] of events) {
      const list = document[key]
      if (!Array.isArray(list)) continue
      list.forEach((event: unknown, index) => {
        if (typeof event !== 'object' || event === null) return
        const record = event as Record<string, unknown>
        if (record.script !== label) return
        const localId = typeof record.local_id === 'string' ? ` (${record.local_id})` : ''
        uses.push({ file, line: 0, text: `${kind} ${index}${localId}`, map })
      })
    }
  }

  return { label, declared, uses }
}

/** A line that starts a script, text or movement: `script X {`, `text X {`, `X::`. */
const STARTS =
  /^\s*(?:(?:script|text|movement|mart|mapscripts)(?:\s*\((?:global|local)\))?\s+([A-Za-z_]\w*)|([A-Za-z_]\w*)::?\s*$)/u

/**
 * Every line of the project's scripts that contains `query`, case aside, with
 * the script it sits in: "which script says *Zorua*?" answered by the words
 * as written in the file, escapes and all.
 */
export function searchProjectScripts(
  root: string,
  query: string,
  limit = 200
): ProjectScriptSearchView {
  const needle = query.trim().toLowerCase()
  const places: ProjectScriptSearchView['places'] = []
  if (needle.length < 2) return { query, places, truncated: false }
  let truncated = false
  for (const { file, map } of scriptFiles(root)) {
    const text = readFileSync(join(root, file), 'utf8')
    if (!text.toLowerCase().includes(needle)) continue
    let script: string | null = null
    const lines = text.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      const start = STARTS.exec(line)
      if (start !== null) script = start[1] ?? start[2] ?? script
      if (!line.toLowerCase().includes(needle)) continue
      if (places.length >= limit) {
        truncated = true
        break
      }
      places.push({ file, line: index + 1, text: line.trim(), map, script })
    }
    if (truncated) break
  }
  return { query, places, truncated }
}
