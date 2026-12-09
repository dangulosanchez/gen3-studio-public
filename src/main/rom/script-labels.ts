import type { RomImage } from '@gen3/rom-core'
import type { ScriptLabelResolver } from '@gen3/rom-scripts'
import {
  RomTableReader,
  songLabel,
  type EntityTableDefinition,
  type TableProfileDefinition
} from '@gen3/rom-tables'

/**
 * Names for the numbers a script carries.
 *
 * `rom-scripts` decodes `giveitem 13` and stops there, because asking what item
 * 13 is called would mean depending on `rom-tables`, and the two are sibling
 * capability packages. So the projection takes a resolver and this composes
 * one — the same arrangement as claimed spans and script operand offsets.
 *
 * Every table is read once into an array rather than per lookup. A script view
 * asks for hundreds of names and a species table read is not free; the whole
 * set costs one pass and the result is reused for every script in the session.
 *
 * A table the profile does not define, or one whose probes fail, simply
 * contributes nothing. The projection then prints `ITEM#13`, which is the
 * honest rendering of a name this ROM could not supply — not an error.
 */

/** Table-backed names, indexed by entity id. */
type NameTable = readonly (string | undefined)[]

function readNames(
  rom: RomImage,
  profile: TableProfileDefinition,
  editorId: string
): NameTable | null {
  const definition: EntityTableDefinition | undefined = profile.tables[editorId]
  if (definition === undefined) return null

  let reader: RomTableReader
  try {
    reader = new RomTableReader(rom, definition)
  } catch {
    // An unresolvable anchor is a table this ROM does not have where the
    // profile expects it. Nameless is the correct outcome, not a thrown read.
    return null
  }

  const names: (string | undefined)[] = []
  for (let index = 0; index < definition.entityCount; index += 1) {
    try {
      const value = reader.readEntity(index).values[definition.labelField]
      if (typeof value === 'string' && value.length > 0) names[index] = value
    } catch {
      // One bad record does not invalidate the rest of the table.
    }
  }

  return names
}

function lookup(table: NameTable | null): ((id: number) => string | null) | undefined {
  if (table === null) return undefined
  return (id: number) => table[id] ?? null
}

export interface ScriptLabelOptions {
  /** Names for flags, which no ROM table carries. Comes from a registry. */
  readonly flags?: ReadonlyMap<number, string>
  /** Names for variables, likewise. */
  readonly variables?: ReadonlyMap<number, string>
  /** Names for specials, likewise — `gSpecials` indices, not a ROM table. */
  readonly specials?: ReadonlyMap<number, string>
  /** Names for maps, keyed `group.number`. */
  readonly maps?: ReadonlyMap<string, string>
}

/**
 * One entity domain's names in both directions, as *typeable identifiers*.
 *
 * The display tables above hold what the ROM prints — `ORAN BERRY`, with a
 * space — which is the wrong shape to type as a script operand. Each name
 * is synthesized into a pret-style identifier (`ITEM_ORAN_BERRY`) instead:
 * prefix, uppercase, every run of non-alphanumerics collapsed to one `_`.
 * Only *unique* identifiers survive, in both maps — vanilla tables are full
 * of `????????` placeholder rows that would otherwise all claim the same
 * name, and an ambiguous name silently resolving to one arbitrary id is
 * exactly the kind of wrong a script tool must not be.
 */
export interface ScriptNameIdentifiers {
  /** Typeable identifier → entity id. What the parser resolves. */
  readonly byName: Readonly<Record<string, number>>
  /** Entity id → typeable identifier. What the source serializer emits. */
  readonly byId: ReadonlyMap<number, string>
}

const EMPTY_IDENTIFIERS: ScriptNameIdentifiers = { byName: {}, byId: new Map() }

function synthesizeIdentifiers(
  prefix: string,
  entries: Iterable<readonly [number, string]>
): ScriptNameIdentifiers {
  const counts = new Map<string, number>()
  const candidates: [number, string][] = []
  for (const [id, name] of entries) {
    const body = name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/gu, '_')
      .replace(/^_+|_+$/gu, '')
    // A placeholder row (`????????`) sanitizes to nothing — no identifier.
    if (body.length === 0) continue
    const identifier = `${prefix}_${body}`
    counts.set(identifier, (counts.get(identifier) ?? 0) + 1)
    candidates.push([id, identifier])
  }

  const byName: Record<string, number> = {}
  const byId = new Map<number, string>()
  for (const [id, identifier] of candidates) {
    if (counts.get(identifier) !== 1) continue
    byName[identifier] = id
    byId.set(id, identifier)
  }
  return { byName, byId }
}

function tableIdentifiers(prefix: string, table: NameTable | null): ScriptNameIdentifiers {
  if (table === null) return EMPTY_IDENTIFIERS
  const entries: [number, string][] = []
  table.forEach((name, id) => {
    if (name !== undefined) entries.push([id, name])
  })
  return synthesizeIdentifiers(prefix, entries)
}

export interface ScriptEntityIdentifiers {
  readonly items: ScriptNameIdentifiers
  readonly species: ScriptNameIdentifiers
  readonly moves: ScriptNameIdentifiers
  readonly trainers: ScriptNameIdentifiers
  readonly specials: ScriptNameIdentifiers
}

/** Names kept exactly as given (already identifiers), unique-only like the rest. */
function verbatimIdentifiers(entries: ReadonlyMap<number, string>): ScriptNameIdentifiers {
  const counts = new Map<string, number>()
  for (const name of entries.values()) counts.set(name, (counts.get(name) ?? 0) + 1)
  const byName: Record<string, number> = {}
  const byId = new Map<number, string>()
  for (const [id, name] of entries) {
    if (counts.get(name) !== 1 || !/^[A-Za-z_]\w*$/u.test(name)) continue
    byName[name] = id
    byId.set(id, name)
  }
  return { byName, byId }
}

/**
 * Every entity domain's typeable identifiers, from the same table reads the
 * display resolver uses — so a name only ever resolves to the id whose
 * display it was synthesized from. Specials keep their registry names
 * verbatim (`HealPlayerParty` is already an identifier — uppercasing it
 * would destroy the exact spelling the viewer displays), unique-only like
 * the rest, and they come from a registry rather than a ROM table, so they
 * resolve even with no profile (`null`) — the table-backed domains are
 * simply empty then.
 */
export function buildScriptEntityIdentifiers(
  rom: RomImage,
  profile: TableProfileDefinition | null,
  specials: ReadonlyMap<number, string>
): ScriptEntityIdentifiers {
  return {
    items: tableIdentifiers('ITEM', profile === null ? null : readNames(rom, profile, 'items')),
    species: tableIdentifiers(
      'SPECIES',
      profile === null ? null : readNames(rom, profile, 'species')
    ),
    moves: tableIdentifiers('MOVE', profile === null ? null : readNames(rom, profile, 'moves')),
    trainers: tableIdentifiers(
      'TRAINER',
      profile === null ? null : readNames(rom, profile, 'trainers')
    ),
    specials: verbatimIdentifiers(specials)
  }
}

/**
 * Builds a resolver from whatever this ROM's table profile can supply.
 *
 * Construct once per session. Nothing here mutates the image.
 *
 * Pass a profile that has already been through `resolveAnchoredOffsets`, so a
 * hack that relocated its tables still resolves names. A profile still holding
 * reference-build offsets will read the wrong bytes on such an image.
 */
export function buildScriptLabelResolver(
  rom: RomImage,
  profile: TableProfileDefinition,
  options: ScriptLabelOptions = {}
): ScriptLabelResolver {
  const items = readNames(rom, profile, 'items')
  const species = readNames(rom, profile, 'species')
  const moves = readNames(rom, profile, 'moves')
  const trainers = readNames(rom, profile, 'trainers')
  const songs = profile.songDetails

  return {
    item: lookup(items),
    species: lookup(species),
    move: lookup(moves),
    trainer: lookup(trainers),
    song: songs === undefined ? undefined : (id) => songLabel(songs, id),
    flag: options.flags === undefined ? undefined : (id) => options.flags!.get(id) ?? null,
    variable:
      options.variables === undefined ? undefined : (id) => options.variables!.get(id) ?? null,
    special: options.specials === undefined ? undefined : (id) => options.specials!.get(id) ?? null,
    map:
      options.maps === undefined
        ? undefined
        : (group, number) => options.maps!.get(`${group}.${number}`) ?? null
  }
}
