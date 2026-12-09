import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RomImage } from '@gen3/rom-core'
import { inspectGbaHeader } from '@gen3/rom-profiles'
import {
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  readMapIndex,
  readMapLayoutTable,
  readRegionMapSections,
  sectionNameForMap
} from '@gen3/rom-maps'
import {
  PATHS,
  checkProject,
  listMapNames,
  normalizeMapJson,
  readLegacyMap,
  unusedTilesets,
  type LegacyMap
} from '@gen3/expansion'
import type {
  MapImportPlanView,
  MapImportResult,
  MigrationSource,
  MigrationSourceMap,
  ProjectCheckView,
  ProjectNormalizeView
} from '@gen3/contracts'
import { commitMapImport, planMapImport } from './expansion-import'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The migration commands, with a surface on them.
 *
 * `map:import`, `project:check` and `project:normalize` were harness commands,
 * which meant the only way to move a map out of a hack was a terminal and an
 * exact `--map=0.9`. This is the same three operations behind the app's usual
 * plan-then-confirm shape, and it is deliberately a thin layer: the judgement
 * these commands need — read the notes, look at what it would write, decide
 * whether a collision is a mistake or an intended replacement — is judgement a
 * person makes, so the surface's job is to show it, not to make it.
 *
 * **A ROM here is a file, not a document.** `openMigrationSource` reads an
 * image and returns what it holds; it does not create a session. The session
 * throughout is the project's, so there is never a question of which of two
 * open documents an edit lands in. That is why the panel can sit beside the map
 * editor without the app needing two active documents.
 */

/** Reads a ROM from disk, every time rather than caching. */
function romAt(romPath: string): RomImage {
  return RomImage.from(new Uint8Array(readFileSync(romPath)))
}

function sha1Of(romPath: string): string {
  return createHash('sha1').update(readFileSync(romPath)).digest('hex')
}

/**
 * A ROM's maps, and which of them this project already holds.
 *
 * The `importedAs` column is the reason this reads the ledger rather than just
 * the ROM. Without it the list is 500 identical-looking rows and no way to tell
 * the ones already brought across — so the obvious mistake, importing the same
 * map twice under two names, is the one the list would invite.
 */
export function openMigrationSource(romPath: string): MigrationSource {
  const rom = romAt(romPath)
  const header = inspectGbaHeader(rom)
  const romSha1 = sha1Of(romPath)

  // A ledger written against a different image throws rather than merging, so a
  // mismatch here is reported as a source with no history rather than a failure
  // to open: the maps are still listed, and nothing claims to know their names.
  let ledger: LegacyMap | null = null
  try {
    ledger = readLegacyMap(romPath, romSha1)
  } catch {
    ledger = null
  }

  const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
  const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
  const sections = readRegionMapSections(rom, EMERALD_US_MAP_PROFILE)

  const maps: MigrationSourceMap[] = index.maps.map((descriptor) => {
    const layout = layoutForMap(layouts, descriptor.header)
    const key = `${descriptor.key.group}.${descriptor.key.number}`
    return {
      group: descriptor.key.group,
      number: descriptor.key.number,
      name: sectionNameForMap(sections, descriptor.header) ?? '',
      width: layout?.width ?? 0,
      height: layout?.height ?? 0,
      importedAs: ledger?.maps[key]?.directory ?? null
    }
  })

  return {
    romPath,
    romSha1,
    title: header.gameTitle,
    maps,
    warnings: index.warnings.map((warning) => `${warning.root}: ${warning.detail}`)
  }
}

/**
 * What an import would write, with each file's fate on disk beside it.
 *
 * `exists` is computed here rather than in the panel because the panel has no
 * filesystem, and it is the field that turns a list of paths into a decision:
 * a plan with no collisions is safe to apply, and one with collisions is a
 * question about whether the earlier import's work should be replaced.
 */
export function planProjectMapImport(
  session: ExpansionDocumentSession,
  romPath: string,
  group: number,
  number: number
): MapImportPlanView {
  const plan = planMapImport(romAt(romPath), romPath, session, group, number)

  const files = plan.files.map((file) => {
    const mode = file.mode ?? 'create'
    const target = join(session.rootPath, file.path)
    let exists = false
    try {
      exists = statSync(target).isFile()
    } catch {
      exists = false
    }
    return {
      path: file.path,
      bytes:
        typeof file.contents === 'string' ? Buffer.byteLength(file.contents) : file.contents.length,
      mode,
      exists
    }
  })

  return {
    group,
    number,
    id: plan.names.id,
    directory: plan.names.directory,
    minted: plan.minted,
    files,
    notes: [...plan.notes],
    collisions: files
      .filter((file) => file.mode === 'create' && file.exists)
      .map((file) => file.path)
  }
}

/**
 * Writes the plan.
 *
 * Re-plans rather than taking the panel's plan back, because the plan the panel
 * is holding was made against the project as it was when the button was first
 * pressed — and between then and now the person may have imported another map,
 * which changes the ledger and therefore the names. Re-planning costs a ROM read
 * and removes a whole class of stale-state bug.
 */
export function commitProjectMapImport(
  session: ExpansionDocumentSession,
  romPath: string,
  group: number,
  number: number,
  overwrite: boolean
): MapImportResult {
  const rom = romAt(romPath)
  const plan = planMapImport(rom, romPath, session, group, number)
  const report = commitMapImport(romPath, session, plan, { overwrite })

  return {
    id: plan.names.id,
    directory: plan.names.directory,
    written: [...report.written],
    overwritten: [...report.overwritten],
    notes: [...plan.notes]
  }
}

export function checkProjectForSession(session: ExpansionDocumentSession): ProjectCheckView {
  const report = checkProject(session.rootPath)
  return {
    rootPath: session.rootPath,
    mapsChecked: report.mapsChecked,
    scriptsScanned: report.scriptsScanned,
    findings: report.findings.map((finding) => ({
      severity: finding.severity,
      subject: finding.subject,
      detail: finding.detail,
      consequence: finding.consequence
    })),
    // Deliberately not a finding. Sixty-odd FRLG tilesets no layout names cost
    // build time and nothing else, and mixing them into the findings buries
    // the ones that mean something.
    unusedTilesets: unusedTilesets(session.rootPath)
  }
}

/**
 * Normalises every map's formatting, or says what it would change.
 *
 * All-at-once by design — see `normalizeMapJson`. Run as its own step before
 * bulk editing, because otherwise the first edit to a map that was formatted
 * unusually reindents the whole file and buries one changed value in two
 * thousand changed lines.
 */
export function normalizeProjectMaps(
  session: ExpansionDocumentSession,
  apply: boolean
): ProjectNormalizeView {
  const paths = listMapNames(session.rootPath).map((name) =>
    join(session.rootPath, PATHS.mapDirectory, name, 'map.json')
  )

  const result = normalizeMapJson(paths, !apply)
  if (apply) session.invalidate()

  const relative = (path: string): string =>
    path.startsWith(session.rootPath) ? path.slice(session.rootPath.length + 1) : path

  return {
    scanned: paths.length,
    reformatted: result.reformatted.map(relative),
    unreadable: result.unreadable.map(relative),
    applied: apply
  }
}
