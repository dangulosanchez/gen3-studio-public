import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { SymbolRegistry } from './symbols'

/**
 * What a ROM's numbered things are called in the project they moved to.
 *
 * The one thing in this backend that is persisted rather than derived, and the
 * reason is worth stating precisely. A project declares its own symbols in
 * `include/constants/`, so a registry read from it is always current — that is
 * why `SourceSymbolRegistry` is never written down. But binary `(group 1,
 * number 5)` → `MAP_EXAMPLE` is a fact about a *correspondence* between two
 * artefacts, and neither of them records it. If it is not written down it is
 * re-invented, differently, every time.
 *
 * **This is a mint ledger, and that is what makes migration re-runnable.**
 * Export a map twice without one and the second run mints `MAP_EXAMPLE_2`,
 * because nothing remembers that the first run already claimed the name. With
 * one, the second run is a no-op or an update. That property is the difference
 * between a migration you can iterate on and one you get a single attempt at.
 *
 * It lives beside the ROM rather than in the project because it is a fact about
 * the old artefact. A project that never came from a ROM has no use for it, and
 * a ROM exported into two different projects wants two ledgers, not one.
 */

export interface LegacyName {
  /** `MAP_EXAMPLE` — what the project calls it. */
  readonly id: string
  /** `Example` — the directory, and how other files refer to it. */
  readonly directory: string
  /** `LAYOUT_EXAMPLE`, when this entry is a map. */
  readonly layoutId?: string
}

export interface LegacyMap {
  /** Schema marker, so a future shape change can be recognised rather than guessed. */
  readonly version: 1
  /** Which ROM this describes, by SHA-1, so a ledger cannot be read against the wrong image. */
  readonly romSha1: string
  /**
   * The project this ledger describes, absolute.
   *
   * The file lives beside the ROM rather than inside the project, so two
   * projects importing from one image share it — and the second one reads the
   * first's minted names as its own. That is not hypothetical: a batch run
   * against a scratch copy of a project grew a ledger from 36 entries to 106,
   * and the next run against the real project read those as already imported,
   * skipped writing the tilesets they named, and failed at link time on
   * `gTileset_ExampleTown_2Secondary`. Every file in that project was internally
   * consistent; the lie was in the sidecar.
   *
   * Optional because ledgers written before this existed do not carry it. An
   * absent one is adopted by the first project to write it rather than refused,
   * which keeps those ledgers working.
   */
  readonly projectRoot?: string
  /** `"1.5"` → the names that binary map was given. */
  readonly maps: Record<string, LegacyName>
  /**
   * ROM layout index → the directory under `data/layouts/` holding it.
   *
   * The directory rather than the `LAYOUT_*` id, because the id is derived from
   * the directory and storing both invites them to disagree. Several ROM maps
   * naming one layout index are the same grid — every Pokémon Center interior
   * is one layout used a dozen times — so the first import writes it and the
   * rest point at it.
   */
  readonly layouts: Record<string, string>
  /** ROM tileset address → `gTileset_*`. */
  readonly tilesets: Record<string, string>
}

export function emptyLegacyMap(romSha1: string): LegacyMap {
  return { version: 1, romSha1, maps: {}, layouts: {}, tilesets: {} }
}

export function legacyMapPath(romPath: string): string {
  return `${romPath}.migration.json`
}

/**
 * Reads the ledger for a ROM, or an empty one.
 *
 * A ledger whose recorded SHA-1 does not match the ROM beside it is refused
 * rather than merged. It describes names minted against a different image, and
 * quietly reusing them would attach one ROM's history to another's content.
 */
export function readLegacyMap(romPath: string, romSha1: string): LegacyMap {
  const path = legacyMapPath(romPath)
  if (!existsSync(path)) return emptyLegacyMap(romSha1)

  let parsed: LegacyMap
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as LegacyMap
  } catch (cause) {
    throw new Error(`${path} is not readable: ${(cause as Error).message}`)
  }

  if (parsed.version !== 1) {
    throw new Error(`${path} is version ${String(parsed.version)}; this tool writes version 1`)
  }
  if (parsed.romSha1 !== romSha1) {
    throw new Error(
      `${path} was written for a ROM with SHA-1 ${parsed.romSha1}, but this one is ${romSha1}. ` +
        `Names minted against a different image would attach that ROM's history to this one.`
    )
  }

  return {
    version: 1,
    romSha1,
    maps: parsed.maps ?? {},
    layouts: parsed.layouts ?? {},
    tilesets: parsed.tilesets ?? {}
  }
}

export function writeLegacyMap(romPath: string, ledger: LegacyMap, projectRoot?: string): void {
  // Stamped on write rather than asserted, so the first project to import from
  // a ROM claims its ledger and every later read can tell whether it is the
  // same one.
  const stamped: LegacyMap = projectRoot === undefined ? ledger : { ...ledger, projectRoot }
  writeFileSync(legacyMapPath(romPath), `${JSON.stringify(stamped, null, 2)}\n`, 'utf8')
}

export class LegacyMapProjectMismatch extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LegacyMapProjectMismatch'
  }
}

/**
 * Refuses a ledger that belongs to a different project.
 *
 * Separate from `readLegacyMap` so a caller that only wants to look — a survey,
 * a report — is not forced to name a project. Anything that *writes* should
 * call this first, because the failure it prevents does not surface until a
 * link step long afterwards, pointing at a symbol rather than at the sidecar.
 */
export function assertLedgerBelongsTo(ledger: LegacyMap, projectRoot: string): void {
  if (ledger.projectRoot === undefined) return
  if (ledger.projectRoot === projectRoot) return
  throw new LegacyMapProjectMismatch(
    `This ROM's migration ledger was written for ${ledger.projectRoot}, not ${projectRoot}. ` +
      `Importing from one ROM into two projects makes each read the other's minted names as ` +
      `its own — copy the ROM beside the second project, or remove the ledger to start it fresh.`
  )
}

export interface MintRequest {
  /** `"1.5"`. */
  readonly key: string
  /** What to call it if nothing has been minted yet — usually the region-map name. */
  readonly preferred: string
}

/**
 * The names a binary map should use, minting them if it has none yet.
 *
 * Idempotent by construction: a key already in the ledger returns what it was
 * given, and nothing else is consulted. Only a genuinely new key goes through
 * the naming rules below, and the result is recorded before it is used.
 *
 * Collisions are resolved against the project's own registry as well as the
 * ledger, because a name may be taken by a map that never came from this ROM.
 * Minting `MAP_ROUTE101` onto a project that already has Route 101 would
 * produce two maps claiming one constant and a build that refuses both.
 */
export function mintNames(
  ledger: LegacyMap,
  registry: SymbolRegistry,
  request: MintRequest
): {
  readonly ledger: LegacyMap
  readonly names: LegacyName
  readonly minted: boolean
  /** The name that was wanted, when something else already had it. */
  readonly wanted: string | null
} {
  const existing = ledger.maps[request.key]
  if (existing) return { ledger, names: existing, minted: false, wanted: null }

  const base = sanitise(request.preferred) || `Map${request.key.replace('.', '_')}`

  // Both names, not just the map's. A map mints a `MAP_*` and a `LAYOUT_*`, and
  // checking only the first lets the second land on somebody else's layout —
  // where it is worse than a duplicate, because `layouts.json` already has an
  // entry with that id, so the import adds none and the map silently points at
  // a stranger's block data. That is how sixteen imported routes ended up
  // referencing FireRed layouts that an Emerald build does not even emit.
  const taken = (candidate: string): boolean =>
    registry.values.has(idFor(candidate)) ||
    registry.values.has(layoutIdFor(candidate)) ||
    Object.values(ledger.maps).some((name) => name.directory === candidate)

  // The suffix is separated, and that is not cosmetic. Appending a bare digit
  // to `Route1` produces `Route12`, which is not a free name at all — it is a
  // *different real map*, so the loop either collides again or, worse, stops on
  // a name that reads as somewhere else entirely. `Route1_2` cannot be mistaken
  // for anything but what it is.
  let directory = base
  for (let suffix = 2; taken(directory); suffix += 1) directory = `${base}_${suffix}`

  const names: LegacyName = {
    id: idFor(directory),
    directory,
    layoutId: layoutIdFor(directory)
  }

  return {
    ledger: { ...ledger, maps: { ...ledger.maps, [request.key]: names } },
    names,
    minted: true,
    wanted: directory === base ? null : base
  }
}

/** `Example Town` → `ExampleTown`, which is how a map directory is written. */
function sanitise(name: string): string {
  return name
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

/** `ExampleTown` → `MAP_EXAMPLE_TOWN`. */
function idFor(directory: string): string {
  return `MAP_${screaming(directory)}`
}

/** `ExampleTown` → `LAYOUT_EXAMPLE_TOWN`. */
function layoutIdFor(directory: string): string {
  return `LAYOUT_${screaming(directory)}`
}

function screaming(directory: string): string {
  return directory
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
}
