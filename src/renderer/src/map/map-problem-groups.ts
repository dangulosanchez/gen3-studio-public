import type { MapProblem } from '@gen3/contracts'

export interface MapProblemGroup {
  readonly id: string
  readonly primary: MapProblem
  readonly occurrences: readonly MapProblem[]
}

/**
 * One damaged payload can have many map-header owners.
 *
 * Most findings remain independent even when their prose happens to match.
 * These codes explicitly describe payload roots and include the stored address
 * in their detail, so an exact match is evidence of shared ownership rather
 * than a merely similar symptom.
 */
const SHARED_PAYLOAD_CODES = new Set(['script-table-malformed'])

export function groupMapProblems(problems: readonly MapProblem[]): readonly MapProblemGroup[] {
  const groups = new Map<string, MapProblem[]>()

  for (const problem of problems) {
    const key = SHARED_PAYLOAD_CODES.has(problem.code)
      ? `${problem.severity}\u0000${problem.code}\u0000${problem.title}\u0000${problem.detail}`
      : problem.id
    const group = groups.get(key) ?? []
    group.push(problem)
    groups.set(key, group)
  }

  return [...groups.entries()].map(([id, occurrences]) => ({
    id,
    primary: occurrences[0]!,
    occurrences
  }))
}

export function problemMatchesQuery(problem: MapProblem, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase()
  if (needle.length === 0) return true
  const map = problem.map
    ? `${problem.map.name} ${problem.map.group}.${problem.map.number}`
    : 'rom-wide structure'
  return `${problem.title} ${problem.detail} ${problem.code} ${problem.subject} ${map}`
    .toLocaleLowerCase()
    .includes(needle)
}
