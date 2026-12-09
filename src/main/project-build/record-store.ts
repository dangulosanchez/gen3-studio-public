import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { buildRecordSchema, type BuildRecord } from '../../../packages/contracts/src/project-build'

export async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(value, null, 2))
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

/** Only trusted main code supplies the store root; renderer IDs never become paths. */
export class BuildRecordStore {
  constructor(readonly root: string) {}
  projectDirectory(projectId: string): string {
    if (!/^[a-f0-9]{64}$/.test(projectId)) throw new Error('Invalid project identity')
    return join(this.root, 'projects', projectId)
  }
  directory(projectId: string, id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid build identity')
    return join(this.projectDirectory(projectId), 'builds', id)
  }
  async create(record: BuildRecord): Promise<string> {
    const directory = this.directory(record.projectId, record.id)
    const staging = join(dirname(directory), `.${record.id}.creating`)
    await mkdir(staging, { recursive: true, mode: 0o700 })
    try {
      await atomicJson(join(staging, 'record.json'), buildRecordSchema.parse(record))
      // History readers see either no build or a complete first record, never an empty directory.
      await rename(staging, directory)
      return directory
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }
  async save(record: BuildRecord): Promise<void> {
    await atomicJson(
      join(this.directory(record.projectId, record.id), 'record.json'),
      buildRecordSchema.parse(record)
    )
  }
  async list(projectId: string): Promise<BuildRecord[]> {
    const base = join(this.projectDirectory(projectId), 'builds')
    let ids: string[]
    try {
      ids = await readdir(base)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const result: BuildRecord[] = []
    for (const id of ids) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue
      // Corrupt records fail visibly; never silently forget an active build.
      result.push(
        buildRecordSchema.parse(JSON.parse(await readFile(join(base, id, 'record.json'), 'utf8')))
      )
    }
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
  async recover(projectId: string): Promise<BuildRecord[]> {
    const records = await this.list(projectId)
    for (const record of records) {
      if (record.lifecycle === 'finished') continue
      record.lifecycle = 'finished'
      record.result = 'interrupted'
      record.finishedAt = new Date().toISOString()
      record.cancellation = 'cleanup-unknown'
      record.source = {
        kind: 'indeterminate',
        reasons: [
          'Studio stopped before this build completed; no process ownership is inferred from saved PIDs.'
        ]
      }
      record.error =
        'Interrupted build requires ownership and generated-output recovery before another build.'
      record.sequence++
      await this.save(record)
    }
    return records
  }
  async readLog(
    record: BuildRecord,
    stream: 'stdout' | 'stderr',
    offset: number,
    length = 64 * 1024
  ): Promise<Buffer> {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > 1024 * 1024
    )
      throw new Error('Invalid log page')
    const path = join(this.directory(record.projectId, record.id), `${stream}.txt`)
    const file = await open(path, 'r')
    try {
      const bytes = Buffer.alloc(length)
      const result = await file.read(bytes, 0, length, offset)
      return bytes.subarray(0, result.bytesRead)
    } finally {
      await file.close()
    }
  }
}
