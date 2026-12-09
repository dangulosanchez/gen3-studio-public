import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const reads = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (path: string, ...rest: never[]) => {
      reads.paths.push(String(path))
      return actual.readFile(path, ...rest)
    }
  }
})
import { captureSource } from './source-state'

const temporary: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})
const policy = { excludedDirectories: ['out'], generatedFiles: [], coverage: 'fixture' }

async function fixture(): Promise<{ root: string; out: string }> {
  const base = await mkdtemp(join(tmpdir(), 'studio-capture-'))
  temporary.push(base)
  const root = join(base, 'project')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'a.c'), 'alpha')
  await writeFile(join(root, 'src', 'b.c'), 'bravo')
  // A whole-second mtime, so the test can put it back exactly.
  await utimes(join(root, 'src', 'b.c'), 1_700_000_000, 1_700_000_000)
  return { root, out: base }
}
async function capture(
  root: string,
  out: string,
  name: string
): Promise<Awaited<ReturnType<typeof captureSource>> & { read: string[] }> {
  reads.paths.length = 0
  const result = await captureSource(root, policy, join(out, `${name}.json`))
  return { ...result, read: reads.paths.map((path) => path.slice(root.length + 1)).sort() }
}

describe('captureSource reuses hashes by file identity', () => {
  it('does not re-read unchanged files, and re-reads one whose bytes changed under an old mtime', async () => {
    const { root, out } = await fixture()
    // Hashed "later": the racy window is measured from the read, not the write.
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 10_000)
    const first = await capture(root, out, 'first')
    expect(first.read).toEqual(['src/a.c', 'src/b.c'])

    const second = await capture(root, out, 'second')
    expect(second.read).toEqual([])
    expect(second.reference.digest).toBe(first.reference.digest)

    // Same size, mtime put back: only ctime, which no writer can set, moves.
    await writeFile(join(root, 'src', 'b.c'), 'BRAVO')
    await utimes(join(root, 'src', 'b.c'), 1_700_000_000, 1_700_000_000)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    const third = await capture(root, out, 'third')
    expect(third.read).toEqual(['src/b.c'])
    expect(third.entries['src/b.c'].sha256).not.toBe(first.entries['src/b.c'].sha256)
    expect(third.entries['src/a.c']).toEqual(first.entries['src/a.c'])
    expect(third.reference.digest).not.toBe(first.reference.digest)
  })

  it('keeps no hash for a file written moments before it was read', async () => {
    const { root, out } = await fixture()
    await capture(root, out, 'first')
    expect((await capture(root, out, 'second')).read).toEqual(['src/a.c', 'src/b.c'])
  })

  it('sees an added and a removed file, and keeps the depth-first order of the manifest', async () => {
    const { root, out } = await fixture()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    await capture(root, out, 'first')
    await writeFile(join(root, 'src.h'), 'header')
    await rm(join(root, 'src', 'a.c'))
    const after = await capture(root, out, 'second')
    expect(Object.keys(after.entries)).toEqual(['src/b.c', 'src.h'])
    expect(after.read).toEqual(['src.h'])
  })
})
