import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type {
  ChangeSetPreview,
  ProjectMapScriptsView,
  ProjectScriptAssignRequest,
  ProjectScriptAssignView,
  ProjectScriptCheckRequest,
  ProjectScriptCheckView,
  ProjectScriptConvertRequest,
  ProjectScriptVocabularyView,
  ProjectScriptImportRequest,
  ProjectScriptImportView,
  ProjectScriptWriteRequest,
  ProjectScriptsIndexView
} from '@gen3/contracts'
import type { RomImage } from '@gen3/rom-core'
import type { TableProfileDefinition } from '@gen3/rom-tables'
import {
  appendStatement,
  combineEdits,
  compilePory,
  describePoryscriptInstall,
  listMapNames,
  loadSymbolRegistry,
  planMapScriptConversion,
  planMapWrite,
  planPoryFileWrite,
  PORY_EXAMPLES,
  readMap,
  readMapScriptFile,
  readProjectScriptLabels,
  EVENT_MACROS_PATH,
  MOVEMENT_MACROS_PATH,
  readScriptMacros,
  SPECIALS_PATH,
  scriptReferences,
  setEventScript,
  type PoryscriptInstall,
  type ProjectScriptLabels,
  type ScriptFilePlan
} from '@gen3/expansion'
import {
  batchPlan,
  type ExpansionDocumentSession,
  type ProjectWritePlan
} from './expansion-sessions'
import { planScriptImport, type ScriptImportReference } from './expansion-script-import'

/**
 * The project side of scripts, for the Scripts panel.
 *
 * Every write here is staged on the session and applied by the Changes panel,
 * the way every other project edit is. Two of them are gated on the compiler:
 * a draft `.pory` is run through the project's own `tools/poryscript` before it
 * is staged, so the panel shows the compiler's line and message instead of the
 * build failing twenty minutes later; and an import stages nothing for a map
 * whose output the compiler refused.
 */

const installView = (install: PoryscriptInstall): ProjectScriptsIndexView['install'] => ({
  complete: install.complete,
  version: install.version,
  missing: [...install.missing]
})

export const PROJECT_SCRIPTS_UNAVAILABLE: ProjectScriptsIndexView = {
  status: 'unavailable',
  reason: 'Scripts here come from a project’s files; this session is a ROM',
  install: { complete: false, version: null, missing: [] },
  maps: [],
  examples: []
}

export function readProjectScriptsIndex(
  session: ExpansionDocumentSession
): ProjectScriptsIndexView {
  const root = session.rootPath
  const labels = readProjectScriptLabels(root)
  const maps: ProjectScriptsIndexView['maps'] = []

  for (const name of listMapNames(root)) {
    let map
    try {
      map = readMap(root, name, session.groups)
    } catch {
      continue
    }
    const file = readMapScriptFile(root, name)
    const references = scriptReferences(map)
    maps.push({
      name,
      id: map.id,
      group: map.position.group,
      number: map.position.number,
      source: file.source,
      stub: file.stub,
      events:
        map.objectEvents.length +
        map.coordEvents.length +
        map.bgEvents.filter((event) => event.type === 'sign').length,
      scripted: references.length,
      undeclared: references.filter((reference) => !labels.byName.has(reference.script)).length
    })
  }

  return {
    status: 'ready',
    reason: '',
    install: installView(describePoryscriptInstall(root)),
    maps,
    examples: PORY_EXAMPLES.map((example) => ({ ...example }))
  }
}

export function readProjectMapScripts(
  session: ExpansionDocumentSession,
  mapName: string
): ProjectMapScriptsView {
  const root = session.rootPath
  const install = installView(describePoryscriptInstall(root))
  const unavailable = (reason: string): ProjectMapScriptsView => ({
    status: 'unavailable',
    reason,
    map: mapName,
    source: 'none',
    file: null,
    text: '',
    stub: false,
    incGenerated: false,
    statements: [],
    references: [],
    problems: [],
    install
  })

  let map
  try {
    map = readMap(root, mapName, session.groups)
  } catch (cause) {
    return unavailable((cause as Error).message)
  }

  const file = readMapScriptFile(root, mapName)
  const labels = readProjectScriptLabels(root)
  const references = scriptReferences(map).map((reference) => ({
    ...reference,
    declared: labels.byName.has(reference.script)
  }))

  const path = file.source === 'pory' ? file.poryPath : file.incPath
  const text = path === null ? '' : readFileSync(join(root, path), 'utf8')

  return {
    status: 'ready',
    reason: '',
    map: mapName,
    source: file.source,
    file: path,
    text,
    stub: file.stub,
    incGenerated: file.incGenerated,
    statements:
      file.index?.statements.map((statement) => ({
        kind: statement.kind,
        name: statement.name,
        scope: statement.scope,
        startLine: statement.startLine,
        endLine: statement.endLine,
        labels: statement.labels.map((label) => label.name)
      })) ?? [],
    references,
    events: scriptableEvents(map),
    problems: file.index?.problems.map((problem) => ({ ...problem })) ?? [],
    install
  }
}

/** `OBJ_EVENT_GFX_BOY_1` → `boy 1`: what a person on the map looks like, in words. */
function graphicsWords(value: unknown): string {
  if (typeof value !== 'string') return 'someone'
  return value
    .replace(/^OBJ_EVENT_GFX_/u, '')
    .replace(/_/gu, ' ')
    .toLowerCase()
}

/** Every event that can run a script, with the one it runs, if any. */
function scriptableEvents(
  map: ReturnType<typeof readMap>
): NonNullable<ProjectMapScriptsView['events']> {
  const script = (event: Record<string, unknown>): string | null =>
    typeof event.script === 'string' && event.script !== '0x0' && event.script !== '0'
      ? event.script
      : null
  const localId = (event: Record<string, unknown>): string | null =>
    typeof event.local_id === 'string' ? event.local_id : null
  const at = (event: Record<string, unknown>): string => `${String(event.x)}, ${String(event.y)}`
  return [
    ...map.objectEvents.map((event, index) => ({
      kind: 'object' as const,
      index,
      localId: localId(event),
      label: graphicsWords(event.graphics_id),
      script: script(event)
    })),
    ...map.coordEvents.map((event, index) => ({
      kind: 'coord' as const,
      index,
      localId: null,
      label: `trigger at ${at(event)}`,
      script: script(event)
    })),
    ...map.bgEvents
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.type === 'sign')
      .map(({ event, index }) => ({
        kind: 'background' as const,
        index,
        localId: null,
        label: `sign at ${at(event)}`,
        script: script(event)
      }))
  ]
}

function previewOf(session: ExpansionDocumentSession, plan: ScriptFilePlan): ChangeSetPreview {
  const id = randomUUID()
  session.stage(id, plan)
  const before = plan.before ?? ''
  const after = plan.after ?? ''
  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(after.length - before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That change leaves the file as it is' : null,
    patches: [],
    files: [{ path: plan.file, summary: plan.reason, byteDelta: after.length - before.length }]
  }
}

export function previewProjectScriptWrite(
  session: ExpansionDocumentSession,
  request: ProjectScriptWriteRequest
): ChangeSetPreview {
  const compiled = compilePory(session.rootPath, request.text)
  if (!compiled.ok) {
    return {
      id: randomUUID(),
      title: `Rewrite ${request.map}'s scripts`,
      changedByteCount: 0,
      canApply: false,
      blockedReason:
        compiled.line === null
          ? compiled.message
          : `poryscript: line ${compiled.line}: ${compiled.message}`,
      patches: [],
      files: []
    }
  }
  const pory = planPoryFileWrite(
    session.rootPath,
    request.map,
    request.text,
    `Rewrite ${request.map}'s scripts`
  )
  const events = request.events ?? []
  if (events.length === 0) return previewOf(session, pory)

  // The file and the events that name its labels, in one staged change: a
  // script given to an event, or a rename the events follow, never lands on
  // disk half done.
  const root = session.rootPath
  const map = readMap(root, request.map, session.groups)
  const mapJson = planMapWrite(
    map,
    combineEdits(
      `Point ${events.length} event${events.length === 1 ? '' : 's'} of ${request.map} at their scripts`,
      events.map((entry) => setEventScript(entry.kind, entry.index, entry.script))
    )
  )
  const id = randomUUID()
  session.stage(id, batchPlan(pory.reason, [pory, mapJson]))
  const before = pory.before ?? ''
  const after = pory.after ?? ''
  const mapPath = mapJson.path.startsWith(root) ? mapJson.path.slice(root.length + 1) : mapJson.path
  return {
    id,
    title: pory.reason,
    changedByteCount:
      Math.abs(after.length - before.length) +
      Math.abs(mapJson.after.length - mapJson.before.length),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: [
      ...(pory.unchanged
        ? []
        : [{ path: pory.file, summary: pory.reason, byteDelta: after.length - before.length }]),
      {
        path: mapPath,
        summary: mapJson.reason,
        byteDelta: mapJson.after.length - mapJson.before.length
      }
    ]
  }
}

export function checkProjectScript(
  session: ExpansionDocumentSession,
  request: ProjectScriptCheckRequest
): ProjectScriptCheckView {
  const compiled = compilePory(session.rootPath, request.text)
  return compiled.ok
    ? { ok: true, line: null, message: '' }
    : { ok: false, line: compiled.line, message: compiled.message }
}

const ASSIGN_SUFFIX: Readonly<Record<ProjectScriptAssignRequest['kind'], string>> = {
  object: 'Npc',
  coord: 'Trigger',
  background: 'Sign'
}

/**
 * Gives one event a script it does not have.
 *
 * Three things in one staged change, because a label without its script is a
 * link error and a script without its label is dead code: the map's `.pory`
 * gains a skeleton under a fresh label (or is created from the importer's
 * stub first), and the event's `script` field names it. The label follows the
 * importer's own scheme — `<Map>_EventScript_Npc<localId>` — so a map that was
 * imported and one that was written by hand read the same.
 */
export function previewProjectScriptAssign(
  session: ExpansionDocumentSession,
  request: ProjectScriptAssignRequest
): ProjectScriptAssignView {
  const root = session.rootPath
  const map = readMap(root, request.map, session.groups)
  const events =
    request.kind === 'object'
      ? map.objectEvents
      : request.kind === 'coord'
        ? map.coordEvents
        : map.bgEvents
  const event = events[request.index]
  if (event === undefined) {
    throw new Error(`${request.map} has no ${request.kind} event at index ${request.index}`)
  }
  if (request.kind === 'background' && event.type !== 'sign') {
    throw new Error(
      `Background event ${request.index} is a ${String(event.type)}; only signs run scripts`
    )
  }

  const file = readMapScriptFile(root, request.map)
  if (file.source === 'asm' && !file.stub) {
    throw new Error(`${file.incPath} is hand-written assembly; convert it to poryscript first`)
  }
  // The importer's stub becomes the empty table; a `.pory` keeps its text.
  const current =
    file.source === 'pory' ? (planMapScriptConversion(root, request.map).before ?? '') : ''
  const base =
    file.source === 'pory'
      ? current
      : `mapscripts ${request.map}_MapScripts {}
`

  const labels = readProjectScriptLabels(root)
  const stem = `${request.map}_EventScript_${ASSIGN_SUFFIX[request.kind]}${request.index + 1}`
  let label = stem
  for (let suffix = 2; labels.byName.has(label) || file.declared.has(label); suffix += 1) {
    label = `${stem}_${suffix}`
  }

  const skeleton =
    request.kind === 'object'
      ? `script ${label} {
    lock
    faceplayer
    msgbox("…")
    release
    end
}`
      : request.kind === 'background'
        ? `script ${label} {
    msgbox("…", MSGBOX_SIGN)
    end
}`
        : `script ${label} {
    lockall
    msgbox("…")
    releaseall
    end
}`
  const text = appendStatement(base, skeleton)

  const pory = planPoryFileWrite(
    root,
    request.map,
    text,
    `Give ${request.map} ${request.kind} ${request.index + 1} a script`
  )
  const mapJson = planMapWrite(map, setEventScript(request.kind, request.index, label))
  const id = randomUUID()
  session.stage(id, batchPlan(pory.reason, [pory, mapJson]))

  return {
    label,
    text,
    change: {
      id,
      title: pory.reason,
      changedByteCount:
        text.length -
        (pory.before ?? '').length +
        Math.abs(mapJson.after.length - mapJson.before.length),
      canApply: true,
      blockedReason: null,
      patches: [],
      files: [
        {
          path: pory.file,
          summary: `${label} added`,
          byteDelta: text.length - (pory.before ?? '').length
        },
        {
          path: mapJson.path.startsWith(root) ? mapJson.path.slice(root.length + 1) : mapJson.path,
          summary: mapJson.reason,
          byteDelta: mapJson.after.length - mapJson.before.length
        }
      ]
    }
  }
}

const VOCABULARY_PREFIXES = [
  'FLAG_',
  'VAR_',
  'ITEM_',
  'SPECIES_',
  'MOVE_',
  'TRAINER_',
  'MUS_',
  'SE_',
  'LOCALID_',
  'MSGBOX_',
  'MAP_SCRIPT_',
  'MAP_'
] as const

const VOCABULARY_HEADERS = [
  'flags.h',
  'vars.h',
  'items.h',
  'species.h',
  'moves.h',
  'opponents.h',
  'songs.h',
  'event_objects.h',
  'map_scripts.h',
  'map_groups.h'
] as const

let vocabularyCache: { root: string; stamp: string; view: ProjectScriptVocabularyView } | null =
  null

/** When each file the vocabulary is read from last changed, as one key. */
function vocabularyStamp(root: string): string {
  return [
    ...VOCABULARY_HEADERS.map((header) => join(root, 'include/constants', header)),
    join(root, EVENT_MACROS_PATH),
    join(root, MOVEMENT_MACROS_PATH),
    join(root, SPECIALS_PATH)
  ]
    .map((path) => (existsSync(path) ? statSync(path).mtimeMs : 0))
    .join(':')
}

/**
 * Everything a script may name, from the project's own files. Held until one
 * of those files changes: the headers are large, but reading a dozen
 * modification times is not, and a flag declared a minute ago that the editor
 * then calls unknown would be worse than no check at all. (It was held per
 * project root until then, so a new flag completed only after a restart.)
 */
export function readProjectScriptVocabulary(
  session: ExpansionDocumentSession
): ProjectScriptVocabularyView {
  const root = session.rootPath
  const stamp = vocabularyStamp(root)
  if (vocabularyCache?.root === root && vocabularyCache.stamp === stamp) return vocabularyCache.view

  const registry = loadSymbolRegistry(root, {
    headers: VOCABULARY_HEADERS.filter((header) =>
      existsSync(join(root, 'include/constants', header))
    )
  })
  const macros = readScriptMacros(root)
  const byPrefix = new Map<string, string[]>()
  for (const name of registry.values.keys()) {
    // Longest prefix first, so `MAP_SCRIPT_ON_LOAD` files under `MAP_SCRIPT_`, not `MAP_`.
    const prefix = [...VOCABULARY_PREFIXES]
      .sort((a, b) => b.length - a.length)
      .find((candidate) => name.startsWith(candidate))
    if (prefix === undefined) continue
    const held = byPrefix.get(prefix)
    if (held) held.push(name)
    else byPrefix.set(prefix, [name])
  }
  // `MSGBOX_*` live in event.inc as assembler symbols, not a header.
  const msgbox = [...macros.symbols].filter((name) => name.startsWith('MSGBOX_'))
  if (msgbox.length > 0) byPrefix.set('MSGBOX_', msgbox)

  const view: ProjectScriptVocabularyView = {
    commands: [...macros.commands].sort(),
    constants: VOCABULARY_PREFIXES.filter((prefix) => byPrefix.has(prefix)).map((prefix) => ({
      prefix,
      names: [...new Set(byPrefix.get(prefix) as string[])].sort()
    })),
    specials: [...macros.specials].sort(),
    movementActions: [...new Set(macros.movementMacros.values())].sort(),
    signatures: [...macros.signatures].map(([command, signature]) => ({
      command,
      parameters: signature.parameters.map((parameter) => ({ ...parameter })),
      help: signature.help
    }))
  }
  vocabularyCache = { root, stamp, view }
  return view
}

export function previewProjectScriptConvert(
  session: ExpansionDocumentSession,
  request: ProjectScriptConvertRequest
): ChangeSetPreview {
  return previewOf(session, planMapScriptConversion(session.rootPath, request.map))
}

/**
 * Where the vanilla ROM and linker map are, when they are anywhere.
 *
 * The environment first, then the `pokeemerald-reference` checkout beside the
 * project, then the one beside this repository. Absent, the import still
 * works; it just emits every script instead of linking the vanilla ones.
 */
function locateReference(projectRoot: string): ScriptImportReference {
  const fromEnvironment = {
    vanillaRomPath: process.env.GEN3_VANILLA_ROM,
    mapFilePath: process.env.GEN3_REFERENCE_MAP
  }
  if (fromEnvironment.vanillaRomPath && fromEnvironment.mapFilePath) {
    return fromEnvironment as ScriptImportReference
  }
  for (const base of [resolve(projectRoot, '..'), resolve(process.cwd(), '..')]) {
    const checkout = resolve(base, 'pokeemerald-reference')
    const candidate = {
      vanillaRomPath: resolve(checkout, 'baserom.gba'),
      mapFilePath: resolve(checkout, 'pokeemerald.map')
    }
    if (existsSync(candidate.vanillaRomPath) && existsSync(candidate.mapFilePath)) return candidate
  }
  return {}
}

export function planProjectScriptImport(
  rom: RomImage,
  profile: TableProfileDefinition,
  session: ExpansionDocumentSession,
  request: ProjectScriptImportRequest
): ProjectScriptImportView {
  const plan = planScriptImport(rom, profile, session, {
    romPath: request.romPath,
    mapKeys: request.mapKeys,
    overwrite: request.overwrite === true,
    reference: locateReference(session.rootPath)
  })

  const plans: ProjectWritePlan[] = []
  const files: ChangeSetPreview['files'] = []
  for (const map of plan.maps) {
    if (map.status !== 'ready' || map.pory === null || map.mapJson === null) continue
    plans.push(map.pory, map.mapJson)
    files.push(
      {
        path: map.pory.file,
        summary: map.pory.reason,
        byteDelta: (map.pory.after ?? '').length - (map.pory.before ?? '').length
      },
      {
        path: map.mapJson.path.startsWith(session.rootPath)
          ? map.mapJson.path.slice(session.rootPath.length + 1)
          : map.mapJson.path,
        summary: map.mapJson.reason,
        byteDelta: map.mapJson.after.length - map.mapJson.before.length
      }
    )
  }

  let change: ChangeSetPreview | null = null
  if (plans.length > 0) {
    const id = randomUUID()
    const ready = plan.maps.filter((map) => map.status === 'ready').map((map) => map.mapName)
    session.stage(id, batchPlan(`Import scripts for ${ready.join(', ')}`, plans))
    change = {
      id,
      title: `Import scripts for ${ready.join(', ')}`,
      changedByteCount: files.reduce((sum, file) => sum + Math.abs(file.byteDelta), 0),
      canApply: true,
      blockedReason: null,
      patches: [],
      files
    }
  }

  return {
    status: 'ready',
    reason: '',
    maps: plan.maps.map((map) => ({
      key: map.key,
      mapName: map.mapName,
      status: map.status,
      reason: map.reason,
      source: map.source,
      blocksLinked: map.blocksLinked,
      blocksEmitted: map.blocksEmitted,
      commandsEmitted: map.commandsEmitted,
      events: map.links.length,
      problems: [...map.problems],
      notes: [...map.notes]
    })),
    alignment: plan.alignment.map((entry) => ({
      label: entry.label,
      resolved: entry.resolved,
      total: entry.total,
      differentIndex: entry.differentIndex
    })),
    notes: [...plan.notes],
    vanillaLinking: plan.vanillaLinking,
    change
  }
}

/** Kept for symmetry with the other project views; unused labels are cheap to read. */
export type { ProjectScriptLabels }
