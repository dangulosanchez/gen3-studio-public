import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadSymbolRegistry } from './symbols'

/**
 * Reading a project's music, as an inventory.
 *
 * This module reads and counts; it does not edit and it does not decode MIDI.
 * The binary side already has a large body of sequencing and rendering tooling,
 * and what that tooling has never had is a project to look at — a list of which
 * songs exist, what backs each one, and which slots are free. That is the whole
 * job here.
 *
 * Four files describe the same songs from different angles and none of them is
 * a superset of the others, which is why the inventory joins all four:
 *
 * - `sound/song_table.inc` is the **authority on identity**. A song's numeric
 *   id is its position in this table and nothing else.
 * - `include/constants/songs.h` names those positions for C. The name is *not*
 *   derivable from the symbol: slot 409 is `MUS_DESERT` and its files are
 *   `mus_route111.mid` / `.s`. A reader that lowercased the constant to find a
 *   file would be right 529 times out of 530 and silently wrong once.
 * - `sound/songs/midi/*.mid` is the editable source, and `*.s` beside it is the
 *   assembler output. Expansion **commits both**, which is unusual and useful:
 *   the `.s` can be read for facts the `.mid` would need a sequencer to answer
 *   (voicegroup, track count, priority, reverb) without decoding anything.
 * - `sound/songs/midi/midi.cfg` holds the `mid2agb` flags each `.mid` is
 *   converted with, so it is the file an edit to a song's voicegroup or volume
 *   has to change as well as the `.s`.
 *
 * **Placeholders here are deliberate and must not be reported as damage.**
 * Eighty table slots hold `dummy_song_header`, a real four-byte symbol declared
 * at the foot of the table; they are the reserved block between the last sound
 * effect and `START_MUS`, which is where a hack adds its own effects. Four
 * voicegroups are named `*unused*` and are referenced by nothing on purpose.
 * `MUS_NONE` and `MUS_ROUTE118` are values the engine tests for rather than
 * table indices. All four of those look like broken data to a naive check.
 */

/** Where the music lives, relative to the project root. */
export const SONG_PATHS = {
  songTable: 'sound/song_table.inc',
  midiDirectory: 'sound/songs/midi',
  midiConfig: 'sound/songs/midi/midi.cfg',
  voicegroupDirectory: 'sound/voicegroups',
  voicegroupIndex: 'sound/voice_groups.inc',
  constants: 'include/constants/songs.h'
} as const

/**
 * The symbol every reserved slot points at.
 *
 * Declared once at the end of `song_table.inc` as four zero bytes, so every
 * reserved slot is the same address and none of them costs a file.
 */
export const RESERVED_SONG_SYMBOL = 'dummy_song_header'

/** Constants that are engine signals rather than positions in the song table. */
export const SONG_SENTINEL_NAMES = ['MUS_NONE', 'MUS_ROUTE118'] as const

export class SongReadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SongReadError'
  }
}

export interface SongTableEntry {
  /** The song id, which is the entry's position and nothing else. */
  readonly id: number
  /** `mus_littleroot_town`, or `dummy_song_header` for a reserved slot. */
  readonly symbol: string
  /** `MUSIC_PLAYER_BGM` and its siblings, as written. */
  readonly musicPlayer: string
  readonly reserved: boolean
}

export interface SongTable {
  readonly entries: readonly SongTableEntry[]
  readonly sourcePath: string
}

export interface SongAssembly {
  readonly symbol: string
  readonly path: string
  /** `voicegroup_littleroot_town`. */
  readonly voicegroup: string
  readonly trackCount: number
  readonly blockCount: number
  /**
   * The eight `.equ` values `mid2agb` emits, exactly as written.
   *
   * Kept as text because two of them are not numbers: reverb is written
   * `reverb_set+50`, an assembler expression whose value depends on a symbol in
   * `MPlayDef.s`. Evaluating it here would be a confident wrong answer the day
   * that symbol changes, and the numbers that *are* plain are exposed below.
   */
  readonly settings: ReadonlyMap<string, string>
  readonly priority: number | null
  readonly masterVolume: number | null
}

export interface MidiConfigEntry {
  /** `mus_abandoned_ship` — the key with its `.mid` suffix removed. */
  readonly name: string
  /** The key exactly as written, which is not always `<name>.mid`. */
  readonly key: string
  /** Everything after the colon, unparsed. */
  readonly options: string
  /** From `-G`, absent on the five songs that keep the dummy voicegroup. */
  readonly voicegroup: string | null
}

export interface Voicegroup {
  /** `voicegroup_abandoned_ship`, the symbol songs and other groups refer to. */
  readonly symbol: string
  /** `abandoned_ship`, as the `voice_group` macro was given it. */
  readonly label: string
  readonly path: string
  /**
   * The MIDI note the first declared voice sits at, when the group declares one.
   *
   * Drum kits are addressed by note rather than by program, so they are written
   * `voice_group rs_drumset, 36` and the macro biases the symbol backwards by
   * 36 slots. The declared voices therefore occupy indices 36 upward, and a
   * count read as "voices 0 to n" would have every drum in the wrong place.
   */
  readonly startingNote: number | null
  readonly voiceCount: number
  /** How many voices of each `voice_*` macro, which says what a group is made of. */
  readonly voiceKinds: ReadonlyMap<string, number>
  /** Other voicegroups this one pulls in through `voice_keysplit` and friends. */
  readonly references: readonly string[]
}

export interface Song {
  readonly id: number
  /** `mus_littleroot_town`. */
  readonly symbol: string
  /** `MUS_LITTLEROOT_TOWN`, or null if no constant names this slot. */
  readonly constant: string | null
  readonly musicPlayer: string
  readonly midiPath: string | null
  readonly assemblyPath: string | null
  readonly voicegroup: string | null
  readonly trackCount: number | null
  /** The `mid2agb` flags from `midi.cfg`, unparsed. */
  readonly midiOptions: string | null
}

export interface SongConstants {
  /** Every numeric `#define` in `songs.h`, boundary markers included. */
  readonly byName: ReadonlyMap<string, number>
  /** Song id to the constant that names it. */
  readonly byId: ReadonlyMap<number, string>
  /** `MUS_NONE`, `MUS_ROUTE118` — named values that are not table positions. */
  readonly sentinels: ReadonlyMap<string, number>
}

export interface ConstantSymbolMismatch {
  readonly id: number
  readonly constant: string
  readonly symbol: string
}

export interface VoicegroupDisagreement {
  readonly song: string
  readonly assembly: string
  readonly config: string | null
}

/**
 * Everything the join found that does not line up, with the counts beside it.
 *
 * Empty arrays are the expected result for all but the last few fields on a
 * healthy project, so an inventory is readable as a report: anything non-empty
 * here either has an explanation recorded in the test or is a real problem.
 */
export interface SongCrossCheck {
  readonly tableLength: number
  readonly namedSongs: number
  readonly reservedSlots: number
  readonly midiFiles: number
  readonly assemblyFiles: number
  readonly voicegroupsDeclared: number
  /** A `.mid` with no `.s` beside it never reaches the ROM. */
  readonly midiWithoutAssembly: readonly string[]
  /** A `.s` with no `.mid` is unregenerable: editing it means editing assembly. */
  readonly assemblyWithoutMidi: readonly string[]
  /** Table entries naming a symbol nothing defines — a link failure waiting. */
  readonly tableSymbolsWithoutFiles: readonly string[]
  /** Songs on disk the table never names, so the engine cannot play them. */
  readonly filesNotInTable: readonly string[]
  readonly songsWithoutConstant: readonly number[]
  readonly songsWithoutMidiConfig: readonly string[]
  readonly midiConfigWithoutSong: readonly string[]
  /** Slots whose constant is not the upper-case of their symbol. */
  readonly constantSymbolMismatches: readonly ConstantSymbolMismatch[]
  /** Voicegroups referred to but never declared. */
  readonly voicegroupsMissing: readonly string[]
  /** Voicegroups nothing refers to, songs and other voicegroups both counted. */
  readonly voicegroupsUnreferenced: readonly string[]
  /** Where `midi.cfg` and the generated `.s` name different voicegroups. */
  readonly voicegroupDisagreements: readonly VoicegroupDisagreement[]
  /** `.inc` files under `sound/voicegroups` that `voice_groups.inc` never includes. */
  readonly voicegroupsNotIncluded: readonly string[]
}

export interface SongInventory {
  /** One per table slot that names a real song, in id order. */
  readonly songs: readonly Song[]
  /** Ids of the reserved slots, which are free for a hack to claim. */
  readonly reservedIds: readonly number[]
  readonly voicegroups: readonly Voicegroup[]
  readonly constants: SongConstants
  readonly crossCheck: SongCrossCheck
}

/**
 * Reads the song table.
 *
 * The `song` macro is `song label, music_player, unknown`, and across all 610
 * entries the third argument always repeats the music player's index — so it
 * carries no information and is not modelled. Should that ever stop being true
 * the two would disagree, which is a thing to notice rather than to have
 * silently averaged into one field.
 */
export function readSongTable(rootPath: string): SongTable {
  const sourcePath = join(rootPath, SONG_PATHS.songTable)
  const source = read(sourcePath)

  const entries: SongTableEntry[] = []
  const pattern = /^[ \t]*song[ \t]+([A-Za-z_]\w*)[ \t]*,[ \t]*([A-Za-z_]\w*)/gm

  for (const match of source.matchAll(pattern)) {
    entries.push({
      id: entries.length,
      symbol: match[1],
      musicPlayer: match[2],
      reserved: match[1] === RESERVED_SONG_SYMBOL
    })
  }

  if (entries.length === 0) {
    throw new SongReadError(`${sourcePath} declares no songs, so the table did not parse`)
  }

  return { entries, sourcePath }
}

/** Song symbols that have a `.mid`, a `.s`, or both, with the paths. */
export function listSongFiles(
  rootPath: string
): Map<string, { midiPath: string | null; assemblyPath: string | null }> {
  const directory = join(rootPath, SONG_PATHS.midiDirectory)
  const files = new Map<string, { midiPath: string | null; assemblyPath: string | null }>()

  const slot = (name: string): { midiPath: string | null; assemblyPath: string | null } => {
    const existing = files.get(name)
    if (existing) return existing
    const created = { midiPath: null as string | null, assemblyPath: null as string | null }
    files.set(name, created)
    return created
  }

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (entry.name.endsWith('.mid'))
      slot(entry.name.slice(0, -4)).midiPath = join(directory, entry.name)
    else if (entry.name.endsWith('.s'))
      slot(entry.name.slice(0, -2)).assemblyPath = join(directory, entry.name)
  }

  return files
}

/**
 * Reads the header `mid2agb` writes at the top and foot of a generated `.s`.
 *
 * Everything between the two is the sequence itself, which this module has no
 * business interpreting. What the header gives cheaply is the voicegroup and
 * the track count — the two facts an inventory needs and the `.mid` would only
 * yield to a decoder.
 */
export function readSongAssembly(path: string, symbol: string): SongAssembly {
  const source = read(path)

  const settings = new Map<string, string>()
  const equPattern = new RegExp(
    `^[ \\t]*\\.equ[ \\t]+${escape(symbol)}_(\\w+)[ \\t]*,[ \\t]*(.+)$`,
    'gm'
  )
  for (const match of source.matchAll(equPattern)) settings.set(match[1], match[2].trim())

  const voicegroup = settings.get('grp')
  if (!voicegroup) {
    throw new SongReadError(`${path} declares no ${symbol}_grp, so its voicegroup is unknown`)
  }

  const header = new RegExp(
    `^${escape(symbol)}:[ \\t]*\\n[ \\t]*\\.byte[ \\t]+(\\d+)[^\\n]*\\n[ \\t]*\\.byte[ \\t]+(\\d+)`,
    'm'
  ).exec(source)
  if (!header) {
    throw new SongReadError(`${path} has no ${symbol} header block, so its track count is unknown`)
  }

  return {
    symbol,
    path,
    voicegroup,
    trackCount: Number.parseInt(header[1], 10),
    blockCount: Number.parseInt(header[2], 10),
    settings,
    priority: plainNumber(settings.get('pri')),
    masterVolume: plainNumber(settings.get('mvl'))
  }
}

/**
 * Reads `midi.cfg`.
 *
 * Keyed by the song name rather than by the literal key, because one line in
 * this project — `mus_rg_encounter_gym_leader` — is written without the `.mid`
 * suffix every other line carries. `make` does not care, so nothing upstream
 * ever forced the inconsistency out, and a reader that split on `.mid:` would
 * quietly lose exactly one song's conversion flags.
 */
export function readMidiConfig(rootPath: string): Map<string, MidiConfigEntry> {
  const path = join(rootPath, SONG_PATHS.midiConfig)
  const entries = new Map<string, MidiConfigEntry>()

  for (const line of read(path).split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('@')) continue

    const colon = trimmed.indexOf(':')
    if (colon === -1) continue

    const key = trimmed.slice(0, colon).trim()
    const options = trimmed.slice(colon + 1).trim()
    const name = key.endsWith('.mid') ? key.slice(0, -4) : key
    const group = /(?:^|\s)-G(\S+)/.exec(options)

    entries.set(name, {
      name,
      key,
      options,
      voicegroup: group ? `voicegroup${group[1]}` : null
    })
  }

  return entries
}

/** Every `.inc` under `sound/voicegroups`, subdirectories included. */
export function listVoicegroupFiles(rootPath: string): string[] {
  const root = join(rootPath, SONG_PATHS.voicegroupDirectory)
  const found: string[] = []

  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1
    )) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.inc')) found.push(path)
    }
  }

  walk(root)
  return found
}

/**
 * Reads one voicegroup file.
 *
 * A voice is one 12-byte entry, so counting `voice_*` lines counts voices —
 * with the single exception of `voice_group` itself, which declares the symbol
 * rather than a voice. Most groups pad to 128 with silent squares, which is why
 * the kind breakdown is worth keeping: it distinguishes a group with ninety
 * real instruments from one with three and a hundred and twenty-five fillers.
 */
export function readVoicegroup(path: string): Voicegroup {
  const source = read(path)

  const declaration = /^[ \t]*voice_group[ \t]+(\w+)[ \t]*(?:,[ \t]*(\d+))?[ \t]*$/m.exec(source)
  if (!declaration) {
    throw new SongReadError(`${path} has no voice_group declaration`)
  }

  const voiceKinds = new Map<string, number>()
  const references = new Set<string>()
  let voiceCount = 0

  for (const raw of source.split('\n')) {
    const line = raw.split('@')[0].trim()
    if (line === '') continue

    const macro = /^(voice_\w+)\b/.exec(line)
    if (!macro || macro[1] === 'voice_group') continue

    voiceCount += 1
    voiceKinds.set(macro[1], (voiceKinds.get(macro[1]) ?? 0) + 1)

    // A keysplit voice delegates to another whole voicegroup, which is how the
    // drum kits and the multi-sample pianos are shared. Following these is what
    // makes "referenced by nothing" mean something.
    for (const reference of line.matchAll(/\bvoicegroup_\w+/g)) references.add(reference[0])
  }

  return {
    symbol: `voicegroup_${declaration[1]}`,
    label: declaration[1],
    path,
    startingNote: declaration[2] === undefined ? null : Number.parseInt(declaration[2], 10),
    voiceCount,
    voiceKinds,
    references: [...references]
  }
}

/**
 * Reads the song constants.
 *
 * The registry is reused rather than reimplemented, then filtered by the
 * `MUS_` / `SE_` / `PH_` naming convention for the reverse lookup. The filter
 * earns its place: `START_MUS` is 350 and so is `MUS_LITTLEROOT_TEST`, so an
 * unfiltered reverse map would name slot 350 after a boundary marker roughly
 * half the time depending on file order.
 */
export function readSongConstants(rootPath: string, tableLength: number): SongConstants {
  const registry = loadSymbolRegistry(rootPath, { headers: ['songs.h'] })

  const byId = new Map<number, string>()
  const sentinels = new Map<string, number>()

  for (const [name, value] of registry.values) {
    if (!/^(?:MUS|SE|PH)_/.test(name)) continue
    if (value >= 0 && value < tableLength) {
      if (!byId.has(value)) byId.set(value, name)
    } else {
      sentinels.set(name, value)
    }
  }

  return { byName: registry.values, byId, sentinels }
}

/**
 * Joins all four views of the music into one inventory.
 *
 * One pass over the whole project. The `.s` files come to thirteen megabytes
 * and are read in full, which costs about a second and is worth it: the
 * alternative is seeking to a header whose offset nothing declares.
 */
export function readSongInventory(rootPath: string): SongInventory {
  const table = readSongTable(rootPath)
  const files = listSongFiles(rootPath)
  const config = readMidiConfig(rootPath)
  const constants = readSongConstants(rootPath, table.entries.length)

  const voicegroups = listVoicegroupFiles(rootPath).map(readVoicegroup)
  const declaredVoicegroups = new Set(voicegroups.map((group) => group.symbol))

  const songs: Song[] = []
  const reservedIds: number[] = []
  const tableSymbolsWithoutFiles: string[] = []
  const songsWithoutConstant: number[] = []
  const songsWithoutMidiConfig: string[] = []
  const constantSymbolMismatches: ConstantSymbolMismatch[] = []
  const voicegroupDisagreements: VoicegroupDisagreement[] = []
  const referencedVoicegroups = new Set<string>()

  for (const group of voicegroups) {
    for (const reference of group.references) referencedVoicegroups.add(reference)
  }

  for (const entry of table.entries) {
    if (entry.reserved) {
      reservedIds.push(entry.id)
      continue
    }

    const onDisk = files.get(entry.symbol)
    if (!onDisk?.assemblyPath) tableSymbolsWithoutFiles.push(entry.symbol)

    const assembly = onDisk?.assemblyPath
      ? readSongAssembly(onDisk.assemblyPath, entry.symbol)
      : null
    if (assembly) referencedVoicegroups.add(assembly.voicegroup)

    const constant = constants.byId.get(entry.id) ?? null
    if (constant === null) songsWithoutConstant.push(entry.id)
    else if (constant.toLowerCase() !== entry.symbol) {
      constantSymbolMismatches.push({ id: entry.id, constant, symbol: entry.symbol })
    }

    const configured = config.get(entry.symbol) ?? null
    if (!configured) songsWithoutMidiConfig.push(entry.symbol)
    else if (
      assembly &&
      configured.voicegroup !== null &&
      configured.voicegroup !== assembly.voicegroup
    ) {
      voicegroupDisagreements.push({
        song: entry.symbol,
        assembly: assembly.voicegroup,
        config: configured.voicegroup
      })
    }

    songs.push({
      id: entry.id,
      symbol: entry.symbol,
      constant,
      musicPlayer: entry.musicPlayer,
      midiPath: onDisk?.midiPath ?? null,
      assemblyPath: onDisk?.assemblyPath ?? null,
      voicegroup: assembly?.voicegroup ?? null,
      trackCount: assembly?.trackCount ?? null,
      midiOptions: configured?.options ?? null
    })
  }

  const namedSymbols = new Set(songs.map((song) => song.symbol))
  const midiWithoutAssembly: string[] = []
  const assemblyWithoutMidi: string[] = []
  const filesNotInTable: string[] = []
  let midiFiles = 0
  let assemblyFiles = 0

  for (const [name, paths] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (paths.midiPath) midiFiles += 1
    if (paths.assemblyPath) assemblyFiles += 1
    if (paths.midiPath && !paths.assemblyPath) midiWithoutAssembly.push(name)
    if (paths.assemblyPath && !paths.midiPath) assemblyWithoutMidi.push(name)
    if (!namedSymbols.has(name)) filesNotInTable.push(name)
  }

  const midiConfigWithoutSong = [...config.keys()].filter((name) => !files.has(name)).sort()

  const included = includedVoicegroupFiles(rootPath)
  const voicegroupsNotIncluded = voicegroups
    .filter((group) => !included.has(relativeVoicegroupPath(rootPath, group.path)))
    .map((group) => group.path)

  return {
    songs,
    reservedIds,
    voicegroups,
    constants,
    crossCheck: {
      tableLength: table.entries.length,
      namedSongs: songs.length,
      reservedSlots: reservedIds.length,
      midiFiles,
      assemblyFiles,
      voicegroupsDeclared: voicegroups.length,
      midiWithoutAssembly,
      assemblyWithoutMidi,
      tableSymbolsWithoutFiles,
      filesNotInTable,
      songsWithoutConstant,
      songsWithoutMidiConfig,
      midiConfigWithoutSong,
      constantSymbolMismatches,
      voicegroupsMissing: [...referencedVoicegroups]
        .filter((symbol) => !declaredVoicegroups.has(symbol))
        .sort(),
      voicegroupsUnreferenced: voicegroups
        .map((group) => group.symbol)
        .filter((symbol) => !referencedVoicegroups.has(symbol))
        .sort(),
      voicegroupDisagreements,
      voicegroupsNotIncluded
    }
  }
}

/**
 * The voicegroup files `voice_groups.inc` actually assembles.
 *
 * A `.inc` that nothing includes contributes no bytes, so its voices exist on
 * disk and not in the ROM. That is a silent failure mode for a hand-added
 * voicegroup and the only thing this file is here to catch.
 */
function includedVoicegroupFiles(rootPath: string): Set<string> {
  const path = join(rootPath, SONG_PATHS.voicegroupIndex)
  if (!existsSync(path)) return new Set()

  const included = new Set<string>()
  for (const match of read(path).matchAll(/\.include\s+"sound\/voicegroups\/([^"]+)"/g)) {
    included.add(match[1])
  }
  return included
}

function relativeVoicegroupPath(rootPath: string, path: string): string {
  const prefix = join(rootPath, SONG_PATHS.voicegroupDirectory) + '/'
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

function plainNumber(value: string | undefined): number | null {
  return value !== undefined && /^\d+$/.test(value) ? Number.parseInt(value, 10) : null
}

function escape(symbol: string): string {
  return symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new SongReadError(`Could not read ${path}`)
  }
}
