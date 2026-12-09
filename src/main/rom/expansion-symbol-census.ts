import {
  censusProjectSymbols,
  projectSymbolFreeRuns,
  type ProjectSymbolRecord
} from '@gen3/expansion'
import type { SymbolCensusView, SymbolRecordSummary } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project's flags and variables, in the shape the Flags & Variables
 * workspace already renders.
 *
 * `censusProjectSymbols` (`@gen3/expansion`) does the real work — reading
 * `include/constants/{flags,vars}.h` for names and walking every `.pory`/
 * `.inc` under `data/maps` and `data/scripts` for uses. This function only
 * reshapes that answer into the contract the ROM path already produces
 * (`readSymbolCensus` in `register-studio-handlers.ts`), capping each
 * record's transported uses at 25 exactly as the ROM path does — a flag the
 * story leans on can have hundreds, and the panel shows a sample beside the
 * true total either way.
 */
export function readSymbolCensusForProject(session: ExpansionDocumentSession): SymbolCensusView {
  const census = censusProjectSymbols(session.rootPath)

  const summarize = (record: ProjectSymbolRecord): SymbolRecordSummary => ({
    id: record.id,
    name: record.name,
    grade: record.grade,
    useCount: record.uses.length,
    uses: record.uses.slice(0, 25).map((use) => ({
      kind: use.kind,
      // No byte offset exists for a source line; the line number fills the
      // same "where" role the ROM path uses an offset for.
      offset: use.line,
      detail: use.detail,
      source: use.source
    }))
  })

  return {
    flags: census.flags.map(summarize),
    variables: census.variables.map(summarize),
    flagRuns: projectSymbolFreeRuns(census.flags, 4).slice(0, 40),
    variableRuns: projectSymbolFreeRuns(census.variables, 2).slice(0, 40),
    // A project has no script graph to count entry points or blocks from —
    // the closest honest analogue is how many source files actually fed the
    // census, which is what the panel's "Counted across..." sentence needs
    // to say the walk did something rather than nothing.
    scriptsWalked: census.filesWalked,
    blocksWalked: census.filesWalked,
    mapsRead: census.mapsRead
  }
}
