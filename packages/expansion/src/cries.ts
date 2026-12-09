import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EditorEntityResult, EntityPageResult } from '@gen3/contracts'
import { RomImage } from '@gen3/rom-core'
import { encodeWavDataUrl, tryReadSample } from '@gen3/rom-audio'
import { blankComments } from './c-reader'
import { readSpecies, stringField } from './species'

/** A cry field's value: every catalog field here is a plain scalar. */
type CryFieldValue = string | number | boolean | null

interface CryEntityQuery {
  readonly search: string
  readonly offset: number
  readonly limit: number
}

/**
 * A project's cries, from `include/constants/cries.h`, `sound/cry_tables.inc`
 * and `sound/direct_sound_data.inc`.
 *
 * **Read-only, on purpose.** A cry is a sample: `CryTableReader` on the ROM
 * side decodes tone data the build produced from these same files, and there
 * is no field here to write back to that the game reads independently of the
 * `.bin` itself. Nothing in this module ever plans an edit.
 *
 * Three files, three different things, joined the way `songs.ts` joins four:
 *
 * - `cries.h` declares `enum PokemonCry { CRY_NONE, ... }`, but not as a plain
 *   enum — `#if P_FAMILY_BULBASAUR` guards whole families, which is exactly
 *   the shape `symbols.ts`'s `loadSymbolRegistry` gives up on (an unresolvable
 *   entry stops the run for everything after it — confirmed empirically: it
 *   resolves only `CRY_NONE` on this project's `cries.h`). So this reader
 *   parses the enum itself, skipping preprocessor lines rather than being
 *   stopped by them, on the same reasoning `readKeyedBlocks` already states
 *   for species: "the preprocessor decides which of them compile, this is not
 *   the preprocessor, and reporting every entry the file declares is the
 *   answer an editor wants anyway." The ids this produces are declaration
 *   order, which matches the ROM's numbering only for a build that compiles
 *   every guarded family — the same fallback the rest of this codebase takes
 *   when a header cannot be resolved.
 * - `sound/direct_sound_data.inc` names each cry's compiled sample —
 *   `Cry_Bulbasaur::` followed by `.incbin "sound/direct_sound_samples/cries/
 *   bulbasaur.bin"`. The label is derived from the constant
 *   (`CRY_NIDORAN_F` -> `Cry_NidoranF`), never guessed independent of it —
 *   `labelFor` and the project's own naming agree on every case checked
 *   against this project's file, mega and two-word species included.
 * - The `.bin` itself is the ROM's own `DirectSoundWaveData` bytes, header and
 *   BDPCM payload together — `.incbin` places them at the symbol's address
 *   unmodified, so `@gen3/rom-audio`'s ROM sample decoder reads a project's
 *   `.bin` file exactly as it reads that address in a built ROM. Verified
 *   against this project's `bulbasaur.bin`: 10512 Hz, 8184 samples, 0.78s,
 *   compressed.
 *
 * `toneType`, `key`, `sampleLength`, `panSweep` and the four ADSR fields have
 * no per-cry statement to read: every cry goes through the `cry` / `cry_reverse`
 * macro in `asm/macros/music_voice.inc`, which hardcodes one envelope
 * (`0x20, 60, 0, 0, ..., 0xff, 0, 0xff, 0`) for all of them. That is a literal
 * the project states, just once for every entry rather than once per entry, so
 * it is reported rather than left absent — with the macro named, so a reader
 * of the values knows why they never vary.
 */

const CRIES_HEADER = 'include/constants/cries.h'
const DIRECT_SOUND_DATA = 'sound/direct_sound_data.inc'
const ENTITY_PREFIX = 'cries:'

export class CryReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CryReadError'
  }
}

export interface ProjectCry {
  /** `CRY_BULBASAUR`. */
  readonly name: string
  /** Declaration order in `cries.h`, `CRY_NONE` at 0 — see the module comment. */
  readonly id: number
  /** `Cry_Bulbasaur`, the label `direct_sound_data.inc` and `cry_tables.inc` use. */
  readonly label: string
  /** Relative to the project root, or null when no `.incbin` names this label. */
  readonly samplePath: string | null
}

function read(rootPath: string, relative: string): string {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    throw new CryReadError(`${relative} is not readable`)
  }
}

/**
 * Declaration order within `enum PokemonCry`, tolerant of the `#if`/`#endif`
 * lines every family beyond the first is guarded by — see the module comment.
 */
function readCryConstants(rootPath: string): ReadonlyMap<string, number> {
  const source = blankComments(read(rootPath, CRIES_HEADER))
  const body = /enum\s+PokemonCry\s*\{([\s\S]*?)\n\}/.exec(source)
  if (!body) throw new CryReadError(`${CRIES_HEADER} declares no PokemonCry enum, so cries did not parse`)

  const ids = new Map<string, number>()
  let next = 0
  for (const rawLine of body[1].split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = /^([A-Za-z_]\w*)\s*,?\s*$/.exec(line)
    if (!match) continue
    ids.set(match[1], next)
    next += 1
  }

  if (ids.size === 0) throw new CryReadError(`${CRIES_HEADER} declared a PokemonCry enum with no entries`)
  return ids
}

/** `Cry_Bulbasaur::` -> `sound/direct_sound_samples/cries/bulbasaur.bin`. */
function readCrySampleFiles(rootPath: string): ReadonlyMap<string, string> {
  const source = read(rootPath, DIRECT_SOUND_DATA)
  const pattern = /^(\w+)::[ \t]*\n(?:[ \t]*\.if[^\n]*\n)*[ \t]*\.incbin[ \t]+"([^"]+)"/gm
  const files = new Map<string, string>()
  for (const match of source.matchAll(pattern)) files.set(match[1], match[2])
  return files
}

/**
 * `CRY_NIDORAN_F` -> `Cry_NidoranF`: each underscore-separated word of the
 * constant, first letter capitalised and the rest lowercased, joined without
 * separators and prefixed `Cry_`. Checked against this project's file for
 * every multi-word and digit-suffixed case it declares — `CRY_MR_MIME` ->
 * `Cry_MrMime`, `CRY_HO_OH` -> `Cry_HoOh`, `CRY_PORYGON2` -> `Cry_Porygon2`,
 * `CRY_SCEPTILE_MEGA` -> `Cry_SceptileMega` — all present in `cry_tables.inc`
 * exactly as this produces them.
 */
function labelFor(cryName: string): string {
  const withoutPrefix = cryName.startsWith('CRY_') ? cryName.slice(4) : cryName
  const words = withoutPrefix.split('_').filter((word) => word.length > 0)
  return `Cry_${words.map((word) => word.charAt(0) + word.slice(1).toLowerCase()).join('')}`
}

function readCries(rootPath: string): readonly ProjectCry[] {
  const ids = readCryConstants(rootPath)
  const samples = readCrySampleFiles(rootPath)
  const cries: ProjectCry[] = []
  for (const [name, id] of ids) {
    if (name === 'CRY_NONE') continue
    const label = labelFor(name)
    cries.push({ name, id, label, samplePath: samples.get(label) ?? null })
  }
  return cries.sort((a, b) => a.id - b.id)
}

/** `.cryId = CRY_X` on every species that declares one, reversed. */
function readSpeciesCryUsers(rootPath: string): ReadonlyMap<string, readonly string[]> {
  const table = readSpecies(rootPath)
  const users = new Map<string, string[]>()
  for (const record of table.records) {
    const text = record.fields.get('cryId')?.trim()
    if (!text || !/^[A-Za-z_]\w*$/.test(text)) continue
    const displayName = stringField(record, 'speciesName') ?? record.key
    const list = users.get(text)
    if (list) list.push(displayName)
    else users.set(text, [displayName])
  }
  return users
}

interface DecodedCrySample {
  readonly dataUrl: string
  readonly sampleRate: number
  readonly durationSeconds: number
}

/**
 * Decodes a project's `.bin` cry sample the same way the ROM reader decodes
 * the compiled bytes — see the module comment for why the formats agree.
 * Returns null rather than throwing: a `.incbin` that does not resolve, or a
 * `.bin` this decoder does not recognise, is reported as no audio rather than
 * as a crash.
 */
function decodeCrySample(
  rootPath: string,
  relativePath: string,
  reversed: boolean
): DecodedCrySample | null {
  let bytes: Uint8Array
  try {
    bytes = readFileSync(join(rootPath, relativePath))
  } catch {
    return null
  }

  const sample = tryReadSample(RomImage.from(bytes), 0)
  if (!sample) return null

  // The engine reverses at playback time; the ROM's readCryAudio does the
  // same rather than keeping a second copy, and this mirrors it.
  const samples = reversed ? sample.samples.slice().reverse() : sample.samples

  return {
    dataUrl: encodeWavDataUrl(samples, { sampleRate: sample.sampleRate }),
    sampleRate: sample.sampleRate,
    durationSeconds: sample.durationSeconds
  }
}

function entityId(name: string): string {
  return `${ENTITY_PREFIX}${name}`
}

function nameFromEntityId(id: string): string {
  if (!id.startsWith(ENTITY_PREFIX)) throw new CryReadError(`Entity ${id} does not belong to the cries editor`)
  return id.slice(ENTITY_PREFIX.length)
}

export function projectCryCount(rootPath: string): number {
  return readCries(rootPath).length
}

export function listProjectCries(rootPath: string, query: CryEntityQuery): EntityPageResult {
  const cries = readCries(rootPath)
  const users = readSpeciesCryUsers(rootPath)
  const search = query.search.trim().toLocaleLowerCase()

  const matches: EntityPageResult['items'][number][] = []
  for (const cry of cries) {
    const names = users.get(cry.name) ?? []
    const label =
      names.length > 3
        ? `${names[0]} and ${names.length - 1} others`
        : names.length > 0
          ? names.join(', ')
          : cry.name.slice('CRY_'.length)
    const haystack = `${label} ${cry.name}`.toLocaleLowerCase()
    if (search && !haystack.includes(search)) continue
    matches.push({ id: entityId(cry.name), label, description: `cry #${cry.id}`, numericId: cry.id })
  }

  return { items: matches.slice(query.offset, query.offset + query.limit), total: matches.length }
}

/**
 * Every cry goes through the same `cry`/`cry_reverse` macro in
 * `asm/macros/music_voice.inc` — see the module comment for why these four
 * plus the ADSR pair are literal, shared constants rather than absent.
 */
const SHARED_TONE_FIELDS: Readonly<Record<string, number>> = {
  toneType: 0x20,
  key: 60,
  sampleLength: 0,
  panSweep: 0,
  attack: 0xff,
  decay: 0,
  sustain: 0xff,
  release: 0
}

export function readProjectCryEntity(rootPath: string, id: string): EditorEntityResult {
  const name = nameFromEntityId(id)
  const cry = readCries(rootPath).find((candidate) => candidate.name === name)
  if (!cry) throw new CryReadError(`This project declares no ${name}`)

  const users = readSpeciesCryUsers(rootPath).get(cry.name) ?? []
  const values: Record<string, CryFieldValue> = { cryId: cry.id, ...SHARED_TONE_FIELDS }
  if (users.length > 0) values.species = users.join(', ')

  if (cry.samplePath) {
    values.sample = cry.samplePath
    const forward = decodeCrySample(rootPath, cry.samplePath, false)
    if (forward) {
      values.cry = forward.dataUrl
      values.crySampleRate = `${Math.round(forward.sampleRate)} Hz`
      values.cryDuration = `${forward.durationSeconds.toFixed(2)} s`
    }
    const reversed = decodeCrySample(rootPath, cry.samplePath, true)
    if (reversed) values.cryReversed = reversed.dataUrl
  }

  // Nothing here is ever staged for a write, so a stable-but-arbitrary
  // revision is enough: it only has to disagree with itself if the entity it
  // names changes, and a cry's identity is its name.
  return { id: entityId(cry.name), revision: cry.name, values }
}
