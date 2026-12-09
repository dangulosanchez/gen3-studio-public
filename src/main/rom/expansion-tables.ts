import { projectSongsAvailability, listProjectSongs, readProjectSongEntity } from './project-music'
import { randomUUID } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  ProjectTableReader,
  ProjectTrainerReader,
  PROJECT_TABLE_EDITOR_IDS,
  listProjectCries,
  planProjectTradeUpdate,
  projectCryCount,
  projectTradeCount,
  listProjectTrades,
  readProjectCryEntity,
  readProjectSpeciesRoster,
  readProjectTradeEntity,
  tradeWritableFields,
  type TradeWritePlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  EditorAvailability,
  EditorEntityResult,
  EntityPageResult,
  SpeciesRosterEntry
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { projectTrainerReader } from './expansion-trainer-tables'

/**
 * The catalog editors, answered from a project's source.
 *
 * `register-studio-handlers.ts` picks a `RomTableReader` for a ROM session on
 * four channels — availability, list, read, and the edit preview. This is the
 * other arm of those four branches: the same four questions, answered by
 * a project reader, so Species and Trainers open the workspace the ROM opens
 * rather than a second panel with the same nouns in it.
 *
 * Species, items, moves, trainers, abilities, types, trades and cries are
 * built — songs too, through `project-music.ts`. Every other catalog editor
 * answers `unavailable` with a reason naming what it would take, which is what
 * the workspace already renders for a table a ROM cannot read — an honest
 * empty state rather than an IPC error in a red card.
 *
 * The reader is held per session because parsing the 11 MB `species_info`
 * directory, or the four `.party` files, costs the better part of a second; it
 * re-reads itself when the files change, so an applied edit and an edit made in
 * a text editor beside this one both reach the next read.
 */
const readers = new WeakMap<ExpansionDocumentSession, Map<string, ProjectTableReader>>()

/**
 * Whichever reader serves this editor id.
 *
 * Two of them now, and the pair is not a hierarchy waiting to be extracted:
 * `ProjectTableReader` reads C entries whose fields are values or expressions,
 * and `ProjectTrainerReader` reads `.party` records in Showdown syntax. They
 * share the four questions the workspace asks and nothing else, which is what
 * a structural union expresses and an inheritance chain would not.
 */
type ProjectCatalogReader = ProjectTableReader | ProjectTrainerReader

function readerFor(
  session: ExpansionDocumentSession,
  editorId: string
): ProjectCatalogReader | null {
  if (!PROJECT_TABLE_EDITOR_IDS.includes(editorId)) return null
  // Held by its own module, so the catalog and the party channel share one
  // instance and one set of decoded sprites.
  if (editorId === 'trainers') return projectTrainerReader(session)

  let byEditor = readers.get(session)
  if (!byEditor) {
    byEditor = new Map()
    readers.set(session, byEditor)
  }

  const held = byEditor.get(editorId)
  if (held) return held

  const reader = new ProjectTableReader(session.rootPath, editorId)
  byEditor.set(editorId, reader)
  return reader
}

/**
 * Why a table has no project answer yet, in the workspace's own empty state.
 *
 * Named per subject rather than as one sentence, because "not implemented" is
 * not what a person wants to read: the moves table is a file this tool can
 * already parse, and saying so is the difference between a gap and a wall.
 */
const NOT_YET: Readonly<Record<string, string>> = {}

/**
 * Cries and trades, like songs, are not `ProjectTableReader` tables — see
 * `packages/expansion/src/{cries,trades}.ts` for why each has its own module
 * rather than a `FieldMapping` list. These two helpers answer the same
 * availability question the generic path answers below, from those modules'
 * counts instead of a reader's.
 */
function projectCriesAvailability(session: ExpansionDocumentSession): EditorAvailability {
  try {
    return {
      editorId: 'cries',
      profileId: null,
      status: 'ready',
      entityCount: projectCryCount(session.rootPath),
      writableFields: [],
      reason:
        'A cry is a sample. Read from the project\'s compiled .bin files and the species that use ' +
        'them; not editable here, the same as on a ROM.',
      probes: []
    }
  } catch (error) {
    return {
      editorId: 'cries',
      profileId: null,
      status: 'unavailable',
      entityCount: 0,
      writableFields: [],
      reason: error instanceof Error ? error.message : String(error),
      probes: []
    }
  }
}

function projectTradesAvailability(session: ExpansionDocumentSession): EditorAvailability {
  try {
    return {
      editorId: 'trades',
      profileId: null,
      status: 'ready',
      entityCount: projectTradeCount(session.rootPath),
      writableFields: [...tradeWritableFields()],
      reason: '',
      probes: []
    }
  } catch (error) {
    return {
      editorId: 'trades',
      profileId: null,
      status: 'unavailable',
      entityCount: 0,
      writableFields: [],
      reason: error instanceof Error ? error.message : String(error),
      probes: []
    }
  }
}

export function projectEditorAvailability(
  session: ExpansionDocumentSession,
  editorId: string
): EditorAvailability {
  if (editorId === 'songs') return projectSongsAvailability(session)
  if (editorId === 'cries') return projectCriesAvailability(session)
  if (editorId === 'trades') return projectTradesAvailability(session)
  const reader = readerFor(session, editorId)
  if (!reader) {
    return {
      editorId,
      profileId: null,
      status: 'unavailable',
      entityCount: 0,
      writableFields: [],
      reason:
        NOT_YET[editorId] ??
        `${editorId} is read from a ROM's tables; this session is a pokeemerald-expansion project.`,
      probes: []
    }
  }

  const availability = reader.availability()
  return {
    editorId,
    // A project has no ROM profile, and reporting one would be a claim about a
    // cartridge that is not open. Null is the honest answer the schema allows.
    profileId: null,
    status: availability.status,
    entityCount: availability.entityCount,
    writableFields: [...availability.writableFields],
    reason: availability.reason,
    // Probes compare a table against a reference build's bytes. Source has no
    // address to be wrong about, so there is nothing here to probe.
    probes: []
  }
}

/**
 * A project song's row, shaped the way a catalog reads rather than the way
 * `songs.h` spells it — backlog item "Songs reads like a catalog, not a
 * symbol dump."
 *
 * `listProjectSongs` hands back the raw constant as the label and the
 * lowercase symbol as the description, plus (as of the one additive line
 * there) the `song` macro's player column riding in `badges[0]`. This turns
 * that into what a person reads: the constant's words, title-cased, as the
 * name (`MUS_LITTLEROOT` → "Littleroot"), and a kind plus the constant as
 * the secondary line. The transform mirrors `songSymbolToLabel` in
 * `packages/rom-tables/src/profiles/emerald-us-songs.ts`, so a ROM's Songs
 * list and a project's read the same name for the same song — `MUS_RG_*`
 * songs land as "Rg …", which that function accepts too.
 *
 * The kind is Music, Sound effect, or Fanfare: `se_`/`ph_` symbols are
 * sound effects regardless of player, and a `mus_` symbol is Music on
 * `MUSIC_PLAYER_BGM` and a Fanfare on any other player — `mus_level_up` and
 * `mus_obtain_item` both play through `MUSIC_PLAYER_SE2`, which is how a
 * decomp project already tells a fanfare from a theme.
 */
function shapeProjectSongSummary(item: EntityPageResult['items'][number]): EntityPageResult['items'][number] {
  const symbol = item.description ?? ''
  const musicPlayer = item.badges?.[0] ?? ''
  const constant = item.label
  const kind =
    symbol.startsWith('se_') || symbol.startsWith('ph_')
      ? 'Sound effect'
      : musicPlayer === '' || musicPlayer === 'MUSIC_PLAYER_BGM'
        ? 'Music'
        : 'Fanfare'
  return {
    ...item,
    label: songConstantLabel(symbol) || constant,
    description: `${kind} · ${constant}`,
    badges: undefined
  }
}

/** `mus_littleroot` to `Littleroot`, `se_use_item` to `Use Item`. */
function songConstantLabel(symbol: string): string {
  const withoutPrefix = symbol.replace(/^(mus|se|ph)_/u, '')
  return withoutPrefix
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

export function listProjectEditorEntities(
  session: ExpansionDocumentSession,
  editorId: string,
  query: { readonly search: string; readonly offset: number; readonly limit: number }
): EntityPageResult {
  if (editorId === 'songs') {
    const page = listProjectSongs(session, query)
    return { total: page.total, items: page.items.map(shapeProjectSongSummary) }
  }
  if (editorId === 'cries') return listProjectCries(session.rootPath, query)
  if (editorId === 'trades') return listProjectTrades(session.rootPath, query)
  const page = requireReader(session, editorId).list(query)
  return {
    items: page.items.map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      // The enum value the reader resolved. Without it a picker parses the id
      // and gets NaN for a constant-keyed project entry.
      ...(item.numericId === undefined ? {} : { numericId: item.numericId })
    })),
    total: page.total
  }
}

const rosterCache = new Map<
  string,
  { readonly stamp: string; readonly rows: SpeciesRosterEntry[] }
>()

/**
 * The species picker's rows, named and numbered exactly as the listing is.
 *
 * Reading them parses every species file, about a second on a full project,
 * and every picker asks each time it opens -- so the answer is kept until one
 * of the files it came from changes.
 */
export function listProjectSpeciesRoster(session: ExpansionDocumentSession): SpeciesRosterEntry[] {
  const directory = join(session.rootPath, 'src/data/pokemon/species_info')
  const stamp = [
    ...readdirSync(directory).map((name) => join(directory, name)),
    join(session.rootPath, 'include/constants/species.h')
  ]
    .map((path) => `${path}:${statSync(path).mtimeMs}`)
    .join('|')
  const cached = rosterCache.get(session.rootPath)
  if (cached?.stamp === stamp) return cached.rows

  const listed = requireReader(session, 'species')
    .list({ search: '', offset: 0, limit: Number.MAX_SAFE_INTEGER })
    .items.flatMap((item) =>
      item.numericId === undefined
        ? []
        : [{ key: item.id.replace(/^species:/u, ''), label: item.label, id: item.numericId }]
    )
  const rows = readProjectSpeciesRoster(session.rootPath, listed).map((row) => ({
    ...row,
    types: [...row.types],
    abilities: [...row.abilities],
    stats: [...row.stats]
  }))
  rosterCache.set(session.rootPath, { stamp, rows })
  return rows
}

export function readProjectEditorEntity(
  session: ExpansionDocumentSession,
  editorId: string,
  entityId: string
): EditorEntityResult {
  if (editorId === 'songs') return readProjectSongEntity(session, entityId)
  if (editorId === 'cries') return readProjectCryEntity(session.rootPath, entityId)
  if (editorId === 'trades') return readProjectTradeEntity(session.rootPath, entityId)
  const entity = requireReader(session, editorId).readEntityById(entityId)
  const values: EditorEntityResult['values'] = {}
  // The wire copy is mutable and the reader's is not; a spread would keep the
  // readonly arrays a reference list carries and the schema types reject those.
  for (const [key, value] of Object.entries(entity.values)) {
    values[key] = Array.isArray(value)
      ? value.map(String)
      : (value as Exclude<typeof value, readonly string[]>)
  }
  return { id: entity.id, revision: entity.revision, values }
}

/**
 * Stages a field edit as a file plan, the way every other project edit is.
 *
 * The plan carries the whole file before and after, so applying it is the same
 * operation as applying a map write, and undo is exact. Nothing is written
 * here: `session.applyStaged` is still the only gate, exactly as
 * `previewProjectRegionCellEdit` leaves it.
 */
export function previewProjectEditorUpdate(
  session: ExpansionDocumentSession,
  command: {
    readonly editorId: string
    readonly entityId: string
    readonly baseRevision: string
    readonly changes: Readonly<
      Record<string, { readonly before: unknown; readonly after: unknown }>
    >
  }
): ChangeSetPreview {
  if (command.editorId === 'trades') return previewProjectTradeUpdate(session, command)
  const reader = requireReader(session, command.editorId)
  const plan = reader.planEntityUpdate(
    command as Parameters<ProjectTableReader['planEntityUpdate']>[0]
  )

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That field already reads that way' : null,
    // A project edit is a file rewrite, not a set of ROM patches; the file row
    // below is where its change list lives.
    patches: [],
    files: [
      {
        path: relative(session.rootPath, plan.path),
        summary: plan.notes.length > 0 ? `${plan.reason} — ${plan.notes.join('; ')}` : plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * A trade's edit, staged the same way the generic path above stages one —
 * `TradeWritePlan` carries exactly the fields the session's generic file
 * writer (`applyMapWrite`) needs, so it stages and applies through the same
 * route as every other project text edit, with its own field-level refusals
 * living in `planProjectTradeUpdate` rather than in a `FieldMapping` list.
 */
function previewProjectTradeUpdate(
  session: ExpansionDocumentSession,
  command: {
    readonly entityId: string
    readonly baseRevision: string
    readonly changes: Readonly<Record<string, { readonly before: unknown; readonly after: unknown }>>
  }
): ChangeSetPreview {
  const plan: TradeWritePlan = planProjectTradeUpdate(
    session.rootPath,
    command as Parameters<typeof planProjectTradeUpdate>[1]
  )

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That field already reads that way' : null,
    patches: [],
    files: [
      {
        path: relative(session.rootPath, plan.path),
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * The Pokédex description card's edit, answered from a project.
 *
 * `previewPokedexDescriptionEdit` is a bespoke channel — a ROM's Pokédex text
 * is length-limited and pointer-owned, which is why it is not just another
 * catalog field — but the card behind it is one field of the species editor
 * either way, and a project states that field as a `COMPOUND_STRING(...)` this
 * package can already write (see `project-table-reader.ts`'s `stringEditable`
 * fields). `species` is the numeric id the card already has, the same one the
 * ROM half of this channel reads by; `entityIdForNumericId` is what turns that
 * into the string id `planEntityUpdate` addresses.
 */
export function previewProjectPokedexDescriptionEdit(
  session: ExpansionDocumentSession,
  species: number,
  text: string
): ChangeSetPreview {
  const reader = requireReader(session, 'species')
  if (!(reader instanceof ProjectTableReader)) {
    throw new Error('species is not read from a project table reader')
  }
  const entityId = reader.entityIdForNumericId(species)
  if (!entityId) throw new Error(`This project declares no species #${species}.`)

  const entity = readProjectEditorEntity(session, 'species', entityId)
  const before = entity.values['description']
  if (typeof before !== 'string') {
    throw new Error(`Species ${species} has no description this project can edit.`)
  }

  return previewProjectEditorUpdate(session, {
    editorId: 'species',
    entityId,
    baseRevision: entity.revision,
    changes: { description: { before, after: text } }
  })
}

function requireReader(session: ExpansionDocumentSession, editorId: string): ProjectCatalogReader {
  const reader = readerFor(session, editorId)
  if (!reader) {
    throw new Error(
      NOT_YET[editorId] ??
        `${editorId} is read from a ROM's tables; this session is a pokeemerald-expansion project.`
    )
  }
  return reader
}
