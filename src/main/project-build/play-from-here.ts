import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { loadSymbolRegistry, planNewGameEdit } from '@gen3/expansion'
import type { MapRender } from '@gen3/contracts'
import { applyChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'
import { planPlaytestStart, type StartWarpTarget } from '../rom/new-game-code-edit'
import type { SourcePolicy } from './source-state'

/**
 * Play from here: a throwaway build where New Game puts the player on one tile.
 *
 * Everything in this file works on text or on a playtest copy, never on the
 * person's project. The copy lives under Studio's build storage and keeps its
 * `build/` between playtests, so the second one recompiles a file or two
 * rather than the game.
 */

export interface PlaytestStart {
  /** `MAP_EXAMPLE_TOWN`, from the session's own map list. */
  readonly mapId: string
  readonly group: number
  readonly number: number
  readonly x: number
  readonly y: number
}

/**
 * Why the player cannot stand on this cell, or null when they can.
 *
 * Read from the same render the canvas draws, on either backend: two collision
 * bits, and SetWarpDestination's coordinates are signed bytes on both.
 */
export function cellRefusal(render: MapRender, x: number, y: number): string | null {
  if (render.status !== 'ready') return render.reason
  if (x < 0 || y < 0 || x >= render.width || y >= render.height)
    return `(${x}, ${y}) is outside this ${render.width}×${render.height} map.`
  if (x > 127 || y > 127)
    return `A new game's landing tile is a signed byte, so (${x}, ${y}) cannot be reached; pick a cell within 127 of the top-left corner.`
  const cells = Buffer.from(render.cellsBase64, 'base64')
  const collision = (cells.readUInt16LE((y * render.width + x) * 2) >> 10) & 3
  return collision === 0
    ? null
    : `(${x}, ${y}) is blocked (collision ${collision}), so the player could not stand there. Pick a walkable cell.`
}

/**
 * `src/new_game.c` with the start this build compiles moved to one tile.
 *
 * The New Game editor's own planner does the rewrite, so the refusals are its
 * refusals: no SetWarpDestination call, or more than one that this build
 * compiles, and nothing is written. `rootPath` is only read, for the Makefile's
 * GAME_VERSION and the map constants. A map made since the last build is not in
 * `map_groups.h` yet, so its value is supplied from the session's own list.
 */
export function playtestNewGame(rootPath: string, source: string, start: PlaytestStart): string {
  const loaded = loadSymbolRegistry(rootPath, { headers: ['map_groups.h'] })
  const values = new Map(loaded.values)
  if (!values.has(start.mapId)) values.set(start.mapId, start.number | (start.group << 8))
  return planNewGameEdit(
    rootPath,
    { startMapId: start.mapId, startX: start.x, startY: start.y, startWarpId: 'WARP_ID_NONE' },
    { source, symbols: { values, names: loaded.names } }
  ).after
}

/**
 * The open ROM's bytes, unsaved edits included, with a new game landing on
 * one tile. The session's image is not touched; this is a copy.
 */
export function playtestRom(
  image: RomImage,
  to: StartWarpTarget
): { bytes: Uint8Array; notes: string[] } {
  const { changeSet, notes } = planPlaytestStart(image, to)
  return { bytes: applyChangeSet(image, changeSet).exportBytes(), notes }
}

/** Exactly one occurrence of `find` replaced, or null when it is absent or ambiguous. */
function replaceOnce(source: string, find: string, replacement: string): string | null {
  const at = source.indexOf(find)
  if (at === -1 || source.indexOf(find, at + 1) !== -1) return null
  return source.slice(0, at) + replacement + source.slice(at + find.length)
}

/**
 * `src/overworld.c` arriving like an ordinary warp instead of in the truck.
 *
 * CB2_NewGame hands the field ExecuteTruckSequence, which runs on whatever map
 * a new game lands on: it stamps the truck's door blocks at (4,1)–(4,3) and
 * locks the player for the ride. The FireRed arm of the same `if` already
 * names the ordinary arrival, so this is that line, once.
 */
export function playtestOverworld(source: string): string | null {
  return replaceOnce(
    source,
    'gFieldCallback = ExecuteTruckSequence;',
    'gFieldCallback = FieldCB_WarpExitFadeFromBlack;'
  )
}

/**
 * `src/main_menu.c` with New Game going straight to the field.
 *
 * Birch's speech ends in Task_NewGameBirchSpeech_Cleanup, which frees the
 * windows and calls CB2_NewGame; this does the same the moment New Game is
 * chosen, with the first preset name, so a playtest is title → New Game →
 * standing on the tile.
 */
export function playtestMainMenu(source: string): string | null {
  return replaceOnce(
    source,
    'gTasks[taskId].func = Task_NewGameBirchSpeech_Init;',
    '{ NewGameBirchSpeech_SetDefaultPlayerName(0); FreeAllWindowBuffers(); SetMainCallback2(CB2_NewGame); DestroyTask(taskId); return; } // Studio playtest'
  )
}

/**
 * Bring the playtest copy up to the project, preserving modification times.
 *
 * Make decides what to rebuild from mtimes, so a file is copied only when the
 * project's own size or mtime changed since it was last copied, and keeps the
 * project's mtime. Generated outputs are
 * taken from the project only when the copy has none: the first playtest
 * starts from what the person last built, and after that make owns them.
 * Anything else the project no longer has is removed. `overrides` are the
 * rewritten files — or files only the copy has, like `.histignore` — written
 * only when their text changed, so replaying the same cell recompiles nothing.
 */
export async function syncPlaytestCopy(
  root: string,
  copy: string,
  policy: SourcePolicy,
  overrides: ReadonlyMap<string, string>
): Promise<{ copied: number }> {
  const generated = new Set(policy.generatedFiles)
  const skip = (path: string): boolean =>
    policy.excludedDirectories.some((dir) => path === dir || path.startsWith(`${dir}/`))
  // What each project file looked like when it was last copied. Comparing the
  // project with itself, not with the copy, is what lets the build's own
  // writes stand: expansion's mapjson rewrites map_groups.h and
  // heal_locations.json in the copy, and copying the project's older ones back
  // made every repeat playtest regenerate every map.
  const manifestPath = `${copy}.synced.json`
  const synced: Record<string, string> = JSON.parse(
    await readFile(manifestPath, 'utf8').catch(() => '{}')
  )
  let copied = 0
  async function visit(relative: string): Promise<void> {
    const destination = join(copy, relative)
    await mkdir(destination, { recursive: true })
    // What the copy already has, from one readdir rather than an lstat per file.
    const existing = new Set(await readdir(destination))
    const present = new Set<string>()
    // Siblings in parallel: a repeat sync is ~31k lstats and almost no copies,
    // and one at a time they took 11 s of a 20 s playtest.
    const sync = async (entry: Dirent): Promise<void> => {
      const path = relative ? `${relative}/${entry.name}` : entry.name
      if (skip(path)) return
      present.add(entry.name)
      if (entry.isSymbolicLink()) throw new Error(`Playtest copy refuses symlink: ${path}`)
      if (entry.isDirectory()) return visit(path)
      if (!entry.isFile()) throw new Error(`Playtest copy refuses special input: ${path}`)
      const target = join(copy, path)
      if (overrides.has(path)) return
      const from = await lstat(join(root, path))
      const stamp = `${from.size}:${Math.trunc(from.mtimeMs)}`
      if (existing.has(entry.name) && (generated.has(path) || synced[path] === stamp)) return
      await copyFile(join(root, path), target)
      await chmod(target, from.mode & 0o777)
      await utimes(target, from.atime, from.mtime)
      synced[path] = stamp
      copied++
    }
    await Promise.all((await readdir(join(root, relative), { withFileTypes: true })).map(sync))
    for (const name of existing) {
      const path = relative ? `${relative}/${name}` : name
      if (present.has(name) || skip(path) || generated.has(path) || overrides.has(path)) continue
      await rm(join(destination, name), { recursive: true, force: true })
    }
  }
  await visit('')
  await writeFile(manifestPath, JSON.stringify(synced))
  for (const [path, text] of overrides) {
    const current = await readFile(join(copy, path), 'utf8').catch(() => null)
    if (current === text) continue
    await writeFile(join(copy, path), text)
    copied++
  }
  return { copied }
}
