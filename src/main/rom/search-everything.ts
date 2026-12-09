import type { FoundThing, SearchEverythingResult } from '@gen3/contracts'
import { listMapNames, PROJECT_TABLE_EDITOR_IDS } from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Finding a thing by name, wherever it lives.
 *
 * The command palette has always ranked the app's thirty destinations, which
 * means "flyd" reaches Fly Destinations and "Route 18" reaches nothing — in a
 * document holding 976 maps and 861 trainers. Every one of them is already
 * readable through a catalogue reader or the map index. Nobody was asking.
 *
 * Two rules keep the list worth reading:
 *
 * - **Nothing floods it.** Six of anything, at most, so typing a common word
 *   does not bury the map you wanted under two hundred move names.
 * - **A better match wins, whatever kind it is.** An exact name beats a name
 *   that starts with what you typed, which beats one that merely contains it.
 *   Kind is a tie-breaker and never a sort key, because somebody typing
 *   "Calvin" does not care that trainers are the fourth catalogue.
 */

/** At most this many of any one kind, so no catalogue can crowd out the rest. */
const PER_KIND = 6

interface Candidate extends FoundThing {
  readonly score: number
}

export function searchEverythingInProject(
  session: ExpansionDocumentSession,
  query: string,
  limit: number
): SearchEverythingResult {
  const wanted = query.trim().toLowerCase()
  if (wanted.length < 2) return { things: [], truncated: false }

  const found: Candidate[] = []

  // Maps, by the name their directory has — which is what a project's own
  // files call them and what anybody working in one types.
  for (const name of listMapNames(session.rootPath)) {
    const score = scoreOf(name, wanted)
    if (score === 0) continue
    const at = session.groups.positions.get(name)
    if (!at) continue
    found.push({
      kind: 'map',
      label: name,
      detail: `Map ${at.group}.${at.number}`,
      destinationId: 'maps',
      search: '',
      mapKey: `${at.group}.${at.number}`,
      score
    })
  }

  return assemble(found, limit)
}

/**
 * The catalogues, searched through the readers the editors themselves use.
 *
 * Handed in as a function rather than imported, because which reader answers
 * for a given session is a question `register-studio-handlers` already knows
 * how to ask of both kinds of document, and asking it twice in two ways is how
 * the two answers drift.
 */
export function searchCatalogues(
  list: (
    editorId: string,
    search: string
  ) => { items: readonly { id: string; label: string; description?: string | null }[] },
  query: string
): readonly FoundThing[] {
  const wanted = query.trim().toLowerCase()
  if (wanted.length < 2) return []

  const found: Candidate[] = []
  for (const editorId of PROJECT_TABLE_EDITOR_IDS) {
    let items: readonly { id: string; label: string; description?: string | null }[]
    try {
      // The reader does the matching; a catalogue knows its own names better
      // than a substring test does, and a ROM's and a project's differ.
      items = list(editorId, wanted).items
    } catch {
      // A catalogue this document does not have is not an error here: the
      // palette offers what can be read and says nothing about the rest.
      continue
    }
    for (const item of items.slice(0, PER_KIND * 2)) {
      const score = scoreOf(item.label, wanted)
      if (score === 0) continue
      const what = EDITOR_LABEL[editorId] ?? editorId
      // A game has six trainers called CALVIN. The constant is what tells them
      // apart, and it is what the editor's own search can actually match.
      const constant = item.id.includes(':') ? item.id.slice(item.id.indexOf(':') + 1) : item.id
      found.push({
        kind: KIND_OF[editorId] ?? 'item',
        label: item.label,
        // What it is, not which one it is: several entries can share a name,
        // and they fold into one row that says how many. A description naming
        // the first of them would be a fact about a row that is not shown.
        detail: what,
        // The catalogue editor, which is a destination in its own right and
        // takes an opening search — the Trainer Workspace does not.
        destinationId: editorId,
        // The constant where there is one, because it is unique and the label
        // is not — six trainers are called CALVIN. Where the id is a number,
        // the label is the only thing the editor's own search can match, so
        // picking one lands on the first of its name rather than on nothing.
        search: /[A-Za-z]/u.test(constant) ? constant : item.label,
        mapKey: '',
        score
      })
    }
  }
  return assemble(found, found.length).things
}

/** Merge, fold the indistinguishable together, cap per kind, order by match. */
function assemble(found: readonly Candidate[], limit: number): SearchEverythingResult {
  const ordered = [...found].sort(
    (left, right) => right.score - left.score || left.label.localeCompare(right.label)
  )

  // A game holds six trainers called CALVIN. Six rows reading "CALVIN" that
  // all open the same filtered list are six rows nobody can choose between, so
  // they become one row that says there are six. The palette is for getting
  // somewhere; choosing between them is the list's job, once you are there.
  const folded = new Map<string, Candidate & { readonly same: number }>()
  for (const candidate of ordered) {
    const key = `${candidate.kind}\u0000${candidate.label}\u0000${candidate.search}`
    const held = folded.get(key)
    if (held === undefined) {
      folded.set(key, { ...candidate, same: 1 })
      continue
    }
    folded.set(key, { ...held, same: held.same + 1 })
  }

  const taken = new Map<string, number>()
  const things: FoundThing[] = []
  for (const candidate of folded.values()) {
    const count = taken.get(candidate.kind) ?? 0
    if (count >= PER_KIND) continue
    taken.set(candidate.kind, count + 1)
    things.push({
      kind: candidate.kind,
      label: candidate.label,
      detail:
        candidate.same > 1
          ? `${candidate.detail} · ${candidate.same} with this name`
          : candidate.detail,
      destinationId: candidate.destinationId,
      search: candidate.search,
      mapKey: candidate.mapKey
    })
    if (things.length >= limit) return { things, truncated: folded.size > things.length }
  }
  return { things, truncated: false }
}

/**
 * How well a name answers what was typed.
 *
 * Exact, then starts-with, then a word inside it starts with it, then anywhere.
 * Zero means no. Deliberately not fuzzy: a palette that matches `rt18` to
 * `Route18` also matches it to forty other things, and a list you have to read
 * carefully is slower than typing three more letters.
 */
export function scoreOf(name: string, wanted: string): number {
  // Twice: once as written, once with the separators taken out of both. A map
  // is called `Route18_2` in the files and "Route 18" by the person looking for
  // it, and neither spelling is the wrong one to type.
  return Math.max(rank(name.toLowerCase(), wanted), rank(squash(name), squash(wanted)))
}

/** Separators out, so `Route18_2`, `route 18` and `ROUTE_18` are one word. */
function squash(text: string): string {
  return text.toLowerCase().replace(/[\s_.-]+/gu, '')
}

function rank(lower: string, wanted: string): number {
  if (wanted === '') return 0
  if (lower === wanted) return 100
  if (lower.startsWith(wanted)) return 80 - Math.min(20, lower.length - wanted.length)
  // A word boundary, counting an underscore and a digit run as boundaries,
  // which is what map names are made of: `Route18_2`, `MauvilleCity_Gym`.
  if (new RegExp(`(?:^|[^a-z])${escaped(wanted)}`, 'u').test(lower)) return 50
  if (lower.includes(wanted)) return 25
  return 0
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

const KIND_OF: Readonly<Record<string, FoundThing['kind']>> = {
  species: 'species',
  items: 'item',
  moves: 'move',
  trainers: 'trainer',
  abilities: 'ability',
  types: 'type'
}

const EDITOR_LABEL: Readonly<Record<string, string>> = {
  species: 'Species',
  items: 'Item',
  moves: 'Move',
  trainers: 'Trainer',
  abilities: 'Ability',
  types: 'Type'
}
