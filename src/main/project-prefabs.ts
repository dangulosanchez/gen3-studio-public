import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mapPrefabSchema, type MapPrefab } from '@gen3/contracts'
import { z } from 'zod'

/**
 * Saved pieces of map, for a source project.
 *
 * A ROM keeps these in the sidecar beside the `.gba`, because a ROM has
 * nowhere else to put a name. A project has a whole repository, and that is
 * exactly why they are *not* written into it: a decomp checkout is under
 * version control, and a tool that drops a new file next to somebody's source
 * has made a commit decision on their behalf. This lives beside the app's own
 * settings, the way `recent-roms.ts` does, keyed by the project's path.
 *
 * The consequence is that prefabs are per machine and are not shared with
 * anyone who clones the project. That is the right default and the wrong one
 * to be stuck with; moving the store into the repo is a small change when
 * somebody wants to commit them.
 *
 * The map editor's Heights answers (which side of a cliff is high, where the
 * art alone could not say) live here too, for the same reasons, under one
 * reserved key — the project's counterpart of the ROM sidecar's `heights`.
 */

const FILE = 'project-prefabs.json'

/** The reserved key Heights answers live under: project path → layout id → answers. */
const HEIGHTS = '__heights__'

const answerSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  high: z.enum(['N', 'S', 'W', 'E'])
})
export type ProjectHeightAnswer = z.infer<typeof answerSchema>

const heightsSchema = z.record(z.string(), z.record(z.string(), z.array(answerSchema)))

const storeSchema = z
  .object({ [HEIGHTS]: heightsSchema.optional() })
  .catchall(z.array(mapPrefabSchema))

type Store = z.infer<typeof storeSchema>

function storePath(): string {
  return join(app.getPath('userData'), FILE)
}

function readStore(): Store {
  try {
    const path = storePath()
    if (!existsSync(path)) return {}
    const parsed = storeSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
    // A store written by a newer shape, or half-written, is discarded rather
    // than partly trusted: a prefab with missing cells stamps a hole.
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

function writeStore(store: Store): void {
  try {
    writeFileSync(storePath(), JSON.stringify(store, null, 2), 'utf8')
  } catch {
    // A read-only home directory. The change still works for this session,
    // which is better than refusing the gesture outright.
  }
}

export function readProjectPrefabs(rootPath: string): MapPrefab[] {
  const list =
    rootPath === HEIGHTS ? [] : ((readStore()[rootPath] as MapPrefab[] | undefined) ?? [])
  return list.map((prefab) => ({
    ...prefab,
    cells: prefab.cells.map((cell) => ({ ...cell }))
  }))
}

/** Saves one under its name, or removes it when `prefab` is null. */
export function writeProjectPrefab(
  rootPath: string,
  name: string,
  prefab: MapPrefab | null
): MapPrefab[] {
  const store = readStore()
  const rest = ((store[rootPath] as MapPrefab[] | undefined) ?? []).filter(
    (entry) => entry.name !== name
  )
  const next = prefab ? [prefab, ...rest] : rest
  store[rootPath] = next
  writeStore(store)
  return next.map((entry) => ({ ...entry, cells: entry.cells.map((cell) => ({ ...cell })) }))
}

/** A project layout's Heights answers, oldest first. */
export function readProjectHeightAnswers(
  rootPath: string,
  layoutId: string
): ProjectHeightAnswer[] {
  return [...(readStore()[HEIGHTS]?.[rootPath]?.[layoutId] ?? [])]
}

/** Replaces a project layout's Heights answers (an empty list forgets them). */
export function writeProjectHeightAnswers(
  rootPath: string,
  layoutId: string,
  answers: readonly ProjectHeightAnswer[]
): void {
  const store = readStore()
  const heights = { ...(store[HEIGHTS] ?? {}) }
  const layouts = { ...(heights[rootPath] ?? {}) }
  if (answers.length) layouts[layoutId] = [...answers]
  else delete layouts[layoutId]
  heights[rootPath] = layouts
  store[HEIGHTS] = heights
  writeStore(store)
}
