import { guardedWriteFile as writeFile } from '../project-build/coordination'
import { readFile } from 'node:fs/promises'

/**
 * Names for a hack's own flags, variables, and specials — the ones vanilla
 * `pokeemerald-reference` never heard of, either because the hack renamed one
 * or added one past the reference count.
 *
 * Stored beside the ROM rather than inside it: it is metadata about the ROM,
 * not bytes in it, so it has no business going through the `ChangeSet`
 * machinery, and it survives a `Save As` copy the same names should — this
 * is one project, however many `.gba` files it exports.
 */

const MAX_SIDECAR_BYTES = 1024 * 1024

/**
 * A saved rectangle of map cells, stamped by name.
 *
 * Cells are stored sparsely — a cell may set a metatile, a collision, an
 * elevation, or any combination — which is the same shape the brush already
 * paints, so a prefab is exactly a named paint pattern.
 *
 * `primaryTileset` and `secondaryTileset` record what it was lifted from.
 * Metatile ids mean different things under a different pair, so a prefab
 * stamped onto a map that loads other tilesets produces garden furniture made
 * of cave wall. The ids are kept and the mismatch is reported rather than
 * refused: sharing a tileset half is common, and a person who knows their hack
 * may well mean it.
 */
export interface MapPrefab {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly cells: readonly {
    readonly metatileId?: number
    readonly collision?: number
    readonly elevation?: number
  }[]
  readonly primaryTileset: number
  readonly secondaryTileset: number
}

export interface ProjectSidecar {
  readonly flags: ReadonlyMap<number, string>
  readonly variables: ReadonlyMap<number, string>
  readonly specials: ReadonlyMap<number, string>
  /**
   * The project's script ledger: stored GBA pointer → name, one entry per
   * script created or rewritten through Script Creator (plus any renamed by
   * hand). What makes an address like 0x8F6EAFC findable again next week.
   */
  readonly scripts: ReadonlyMap<number, string>
  /** Saved rectangles, newest first. Keyed by name, which is how they are picked. */
  readonly prefabs: readonly MapPrefab[]
  /**
   * Offer nothing below this ROM offset when allocating.
   *
   * XSE's `#dynamic` written down once and kept. Hackers routinely reserve the
   * low half of an expanded ROM for the game as shipped and put everything they
   * add above a line they choose; without this the tool allocates into the
   * largest run it finds, which is frequently a gap somebody was saving.
   *
   * Null means no floor, which is the behaviour every existing project had.
   */
  readonly allocationFloor: number | null
  /**
   * Spans an edit abandoned, so the room can be used again.
   *
   * Every relocation so far has left its old bytes where they were — correct,
   * conservative, and invisible until a heavily edited ROM runs out of room.
   * Nothing in the image marks them dead: they still hold what they held, so no
   * free-space signal can find them and only the editor that moved the
   * structure knows.
   *
   * Kept here rather than written into the ROM because **blanking them is the
   * one thing the allocator spec forbids** (§4.5, released never blanked): an
   * erased span is unrecoverable if some reader nobody modelled still points at
   * it, while a stale one merely wastes room. Losing this file therefore costs
   * only the reuse — the ROM stays exactly as valid as it was.
   */
  readonly releasedSpans: readonly {
    readonly start: number
    readonly length: number
    readonly why: string
  }[]
  /**
   * Addresses this ROM's own code holds, that the profile cannot know about.
   *
   * A profile records where the *reference build* keeps a table's address —
   * thirteen literal-pool sites for `gWildMonHeaders`, say — and relocating the
   * table rewrites exactly those. A hack that has hooked the game's code
   * usually keeps its own copy of the same address somewhere in its expanded
   * region, and that fourteenth pointer is invisible to the profile.
   *
   * Left undeclared, the allocator refuses the move, which is right: rewriting
   * thirteen of fourteen would leave one patch reading whatever lands at the
   * old address, and the damage would surface days later with nothing to point
   * at. Declared here, the site travels with the table like any other.
   *
   * Keyed by the root's symbol so it survives the table moving, the profile
   * being revised, and this file being read by a later version.
   */
  readonly extraReferences: readonly {
    /** The profile root this address points at, e.g. `gWildMonHeaders`. */
    readonly symbol: string
    /** Where the pointer is stored, as a ROM offset. */
    readonly offset: number
    /** Why it exists, in the author's words. */
    readonly why: string
  }[]
  /**
   * The map editor's Heights answers: which side of a cliff the person says
   * is high, where the art alone could not say. Per layout (its index in the
   * layout table, as a string); see `HeightsAnswer` in rom-maps' heights.ts.
   */
  readonly heights?: ReadonlyMap<string, readonly HeightAnswer[]>
}

/** One Heights answer: at this cliff square, the ground on this side is high. */
export interface HeightAnswer {
  readonly x: number
  readonly y: number
  readonly high: 'N' | 'S' | 'W' | 'E'
}

export const EMPTY_PROJECT_SIDECAR: ProjectSidecar = {
  flags: new Map(),
  variables: new Map(),
  specials: new Map(),
  scripts: new Map(),
  prefabs: [],
  allocationFloor: null,
  releasedSpans: [],
  extraReferences: [],
  heights: new Map()
}

/** Heights answers per layout, dropping anything that is not one. */
export function toHeightAnswers(value: unknown): ReadonlyMap<string, readonly HeightAnswer[]> {
  const out = new Map<string, HeightAnswer[]>()
  if (typeof value !== 'object' || value === null) return out
  for (const [key, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue
    const answers = list.flatMap((entry): HeightAnswer[] => {
      if (typeof entry !== 'object' || entry === null) return []
      const { x, y, high } = entry as Record<string, unknown>
      if (
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        !Number.isInteger(x) ||
        !Number.isInteger(y)
      )
        return []
      if (high !== 'N' && high !== 'S' && high !== 'W' && high !== 'E') return []
      return [{ x, y, high }]
    })
    if (answers.length) out.set(key, answers)
  }
  return out
}

/**
 * A floor, or null.
 *
 * Anything unreadable becomes null rather than zero: an unparseable setting
 * should behave as though it was never set, and zero is a floor that happens to
 * mean the same thing today but would stop meaning it the moment a negative or
 * relative form is added.
 */
function toFloor(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null
  return value
}

/** Released spans, dropping anything that is not a positive range. */
function toReleased(
  value: unknown
): readonly { readonly start: number; readonly length: number; readonly why: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const start = record['start']
    const length = record['length']
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0) return []
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length <= 0) return []
    return [{ start, length, why: typeof record['why'] === 'string' ? record['why'] : '' }]
  })
}

/**
 * Declared references, dropping anything that is not one.
 *
 * A bad entry is discarded rather than rejected wholesale: this file is
 * hand-editable by design, and one malformed line should not cost a project its
 * flag names.
 */
function toExtraReferences(
  value: unknown
): readonly { readonly symbol: string; readonly offset: number; readonly why: string }[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const symbol = record['symbol']
    const offset = record['offset']
    if (typeof symbol !== 'string' || symbol === '') return []
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return []
    return [{ symbol, offset, why: typeof record['why'] === 'string' ? record['why'] : '' }]
  })
}

/** `example.gba` → `example.gen3studio.json`, beside the ROM it names. */
export function projectSidecarPath(romPath: string): string {
  return romPath.replace(/\.gba$/iu, '') + '.gen3studio.json'
}

function toMap(names: unknown): ReadonlyMap<number, string> {
  const map = new Map<number, string>()
  if (typeof names !== 'object' || names === null) return map

  for (const [key, value] of Object.entries(names)) {
    const id = Number(key)
    if (Number.isInteger(id) && id >= 0 && typeof value === 'string' && value.length > 0) {
      map.set(id, value)
    }
  }
  return map
}

function toRecord(names: ReadonlyMap<number, string>): Record<string, string> {
  const record: Record<string, string> = {}
  for (const [id, name] of names) record[String(id)] = name
  return record
}

/**
 * Prefabs read back from a file a person may have edited by hand.
 *
 * Anything malformed is dropped rather than throwing: a bad prefab must never
 * be the reason a ROM will not open, which is the same rule the name maps
 * follow.
 */
function toPrefabs(value: unknown): readonly MapPrefab[] {
  if (!Array.isArray(value)) return []

  const prefabs: MapPrefab[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const name = record['name']
    const width = record['width']
    const height = record['height']
    const cells = record['cells']
    if (typeof name !== 'string' || name.length === 0) continue
    if (typeof width !== 'number' || typeof height !== 'number') continue
    if (width < 1 || height < 1 || !Array.isArray(cells)) continue
    // A pattern whose cell count disagrees with its dimensions would stamp off
    // the end of itself.
    if (cells.length !== width * height) continue

    prefabs.push({
      name,
      width,
      height,
      cells: cells.map((cell) => {
        const source = (typeof cell === 'object' && cell !== null ? cell : {}) as Record<
          string,
          unknown
        >
        const pick = (key: string): number | undefined =>
          typeof source[key] === 'number' ? (source[key] as number) : undefined
        return {
          metatileId: pick('metatileId'),
          collision: pick('collision'),
          elevation: pick('elevation')
        }
      }),
      primaryTileset: typeof record['primaryTileset'] === 'number' ? record['primaryTileset'] : 0,
      secondaryTileset:
        typeof record['secondaryTileset'] === 'number' ? record['secondaryTileset'] : 0
    })
  }
  return prefabs
}

/**
 * Reads a project's sidecar, or an empty one if there is nothing to read.
 *
 * A missing file, an unreadable one, or one a person hand-edited into invalid
 * JSON all resolve the same way: no overrides. This is read on every ROM
 * open, so a bad sidecar must never be the reason a ROM will not open.
 */
export async function readProjectSidecar(romPath: string): Promise<ProjectSidecar> {
  let text: string
  try {
    text = await readFile(projectSidecarPath(romPath), 'utf8')
  } catch {
    return EMPTY_PROJECT_SIDECAR
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_SIDECAR_BYTES) return EMPTY_PROJECT_SIDECAR

  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return EMPTY_PROJECT_SIDECAR
    const record = parsed as Record<string, unknown>
    return {
      flags: toMap(record['flags']),
      variables: toMap(record['variables']),
      specials: toMap(record['specials']),
      scripts: toMap(record['scripts']),
      prefabs: toPrefabs(record['prefabs']),
      allocationFloor: toFloor(record['allocationFloor']),
      releasedSpans: toReleased(record['releasedSpans']),
      extraReferences: toExtraReferences(record['extraReferences']),
      heights: toHeightAnswers(record['heights'])
    }
  } catch {
    return EMPTY_PROJECT_SIDECAR
  }
}

/** Writes a project's sidecar beside its ROM, overwriting whatever was there. */
export async function writeProjectSidecar(romPath: string, sidecar: ProjectSidecar): Promise<void> {
  const payload = {
    flags: toRecord(sidecar.flags),
    variables: toRecord(sidecar.variables),
    specials: toRecord(sidecar.specials),
    scripts: toRecord(sidecar.scripts),
    prefabs: sidecar.prefabs,
    allocationFloor: sidecar.allocationFloor,
    releasedSpans: sidecar.releasedSpans,
    extraReferences: sidecar.extraReferences,
    heights: Object.fromEntries(sidecar.heights ?? [])
  }
  await writeFile(projectSidecarPath(romPath), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}
