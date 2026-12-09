import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { realpath, writeFile as nativeWriteFile } from 'node:fs/promises'
import {
  draftParticipantSchema,
  type DraftInventory,
  type DraftParticipant,
  type BuildRequest
} from '../../../packages/contracts/src/project-build'

export async function projectIdentity(path: string): Promise<{ root: string; id: string }> {
  const root = await realpath(path)
  return { root, id: createHash('sha256').update(root).digest('hex') }
}

export class ProjectBusyError extends Error {
  constructor(readonly owner: string) {
    super(`Project is owned by ${owner}`)
  }
}

/** Share one coordinator across every build and source writer in a main process. */
export class ProjectWriteCoordinator {
  private roots = new Set<string>()

  registerRoot(path: string): void {
    this.roots.add(realpathSync(path))
  }

  private context = new AsyncLocalStorage<{ root: string; token: symbol }>()
  private owners = new Map<string, { owner: string; token: symbol }>()

  acquire(
    canonicalRoot: string,
    owner: string
  ): { release: () => void; run: <T>(work: () => T) => T } {
    this.roots.add(canonicalRoot)
    const active = [...this.owners.entries()].find(
      ([root]) =>
        root === canonicalRoot ||
        root.startsWith(canonicalRoot + sep) ||
        canonicalRoot.startsWith(root + sep)
    )?.[1]
    if (active) throw new ProjectBusyError(active.owner)
    const token = Symbol(owner)
    this.owners.set(canonicalRoot, { owner, token })
    return {
      run: <T>(work: () => T): T => this.context.run({ root: canonicalRoot, token }, work),
      release: () => {
        if (this.owners.get(canonicalRoot)?.token === token) this.owners.delete(canonicalRoot)
      }
    }
  }

  /** Existing project writers are synchronous. Hold ownership for their entire transaction. */
  writeSync<T>(path: string, owner: string, work: () => T): T {
    const root = realpathSync(path)
    const current = this.context.getStore()
    if (current?.root === root && this.owners.get(root)?.token === current.token) return work()
    const lease = this.acquire(root, owner)
    try {
      return lease.run(work)
    } finally {
      lease.release()
    }
  }

  async write<T>(path: string, operationId: string, write: () => T | Promise<T>): Promise<T> {
    const { root } = await projectIdentity(path)
    const current = this.context.getStore()
    if (current?.root === root && this.owners.get(root)?.token === current.token) return write()
    const lease = this.acquire(root, operationId)
    try {
      return await lease.run(write)
    } finally {
      lease.release()
    }
  }
  /** Exports and ROM saves can also target an open source tree. Resolve existing symlinks before leasing it. */
  async destination<T>(file: string, work: () => T | Promise<T>): Promise<T> {
    let ancestor = resolve(file)
    const suffix: string[] = []
    let target: string
    for (;;) {
      try {
        target = join(realpathSync(ancestor), ...suffix.reverse())
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        suffix.push(basename(ancestor))
        const parent = dirname(ancestor)
        if (parent === ancestor) throw error
        ancestor = parent
      }
    }
    const root = [...this.roots]
      .sort((a, b) => b.length - a.length)
      .find((root) => target === root || target.startsWith(root + sep))
    return root ? this.write(root, 'Export into source project', work) : work()
  }
}

/** Missing window coverage stays unknown. Unmounting must not erase a dirty draft. */
export class ProjectDraftRegistry {
  private revision = 0
  private participants = new Map<string, DraftParticipant>()
  private windows = new Map<string, boolean>()

  registerWindow(windowId: string): void {
    this.windows.set(windowId, false)
    this.revision++
  }

  setWindowCoverage(windowId: string, complete: boolean): void {
    if (!this.windows.has(windowId))
      throw new Error('Register the window before reporting coverage')
    this.windows.set(windowId, complete)
    this.revision++
  }

  report(value: DraftParticipant): void {
    const participant = draftParticipantSchema.parse(value)
    if (!this.windows.has(participant.windowId)) throw new Error('Unknown draft window')
    this.participants.set(participant.id, participant)
    this.revision++
  }

  disconnectWindow(windowId: string): void {
    if (!this.windows.has(windowId)) return
    this.windows.set(windowId, false)
    for (const [id, participant] of this.participants) {
      if (participant.windowId === windowId)
        this.participants.set(id, { ...participant, state: 'unknown', planIds: [] })
    }
    this.revision++
  }

  /** Native close guard already obtained an explicit discard decision. */
  closeWindow(windowId: string): void {
    this.windows.delete(windowId)
    for (const [id, participant] of this.participants)
      if (participant.windowId === windowId) this.participants.delete(id)
    this.revision++
  }

  removeCleanParticipant(id: string): void {
    const draft = this.participants.get(id)
    if (draft && draft.state !== 'clean')
      throw new Error('Preserve or explicitly discard this draft first')
    this.participants.delete(id)
    this.revision++
  }

  snapshot(): DraftInventory {
    return {
      revision: String(this.revision),
      complete: this.windows.size > 0 && [...this.windows.values()].every(Boolean),
      participants: structuredClone(
        [...this.participants.values()].sort((a, b) => a.id.localeCompare(b.id))
      )
    }
  }

  check(request: BuildRequest): DraftInventory {
    const inventory = this.snapshot()
    if (inventory.revision !== request.inventoryRevision)
      throw new Error('Drafts changed; review build preflight again')
    if (request.draftChoice === 'cancel' || request.draftChoice === 'build-current-source')
      return inventory
    if (!inventory.complete || inventory.participants.some((p) => p.state === 'unknown'))
      throw new Error('Draft coverage is incomplete; explicitly choose Build Current Source')
    const pending = inventory.participants.filter((p) => p.state !== 'clean')
    if (request.draftChoice === 'none' && pending.length)
      throw new Error('Choose how to handle pending drafts')
    if (request.draftChoice === 'apply-reviewed' && pending.some((p) => p.state !== 'reviewed'))
      throw new Error('Review unreviewed drafts before Apply & Build')
    return inventory
  }
}

/** Writers report committed operation receipts even if a later plan fails. */
export class ApplyReviewedError extends Error {
  constructor(
    message: string,
    readonly appliedOperationIds: string[]
  ) {
    super(message)
  }
}

export const projectWrites = new ProjectWriteCoordinator()

/** Used by legacy synchronous plans which carry file paths rather than a session. */
export function writeProjectFiles<T>(paths: string[], owner: string, work: () => T): T {
  const roots = new Set<string>()
  for (const path of paths) {
    let directory = dirname(path)
    while (!existsSync(join(directory, 'include/constants/expansion.h'))) {
      const parent = dirname(directory)
      if (parent === directory) throw new Error('Cannot establish project ownership for ' + path)
      directory = parent
    }
    roots.add(realpathSync(directory))
  }
  const ordered = [...roots].sort()
  const enter = (index: number): T =>
    index === ordered.length
      ? work()
      : projectWrites.writeSync(ordered[index], owner, () => enter(index + 1))
  return enter(0)
}

/** The native save dialog chooses a path; only project destinations take a build lease. */
export const guardedWriteFile: typeof nativeWriteFile = async (path, data, options) => {
  if (typeof path !== 'string') throw new Error('Studio export requires a file path')
  await projectWrites.destination(path, () => nativeWriteFile(path, data, options))
}
