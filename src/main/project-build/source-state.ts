import { createHash } from 'node:crypto'
import { lstatSync, watch, type BigIntStats, type FSWatcher } from 'node:fs'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import type {
  SourceAssessment,
  SourceManifest
} from '../../../packages/contracts/src/project-build'

export interface SourcePolicy {
  excludedDirectories: string[]
  generatedFiles: string[]
  coverage: string
  /**
   * Sources the project's own tools write back in place while it builds —
   * expansion's mapjson rewriting `src/data/heal_locations.json`. Read from
   * the project (`declaredToolWrites`); absent means none.
   */
  toolRewrittenFiles?: string[]
  /** Directories whose Makefile runs `ar`, which makes and removes `stXXXXXX` beside its archive. */
  toolTemporaryDirectories?: string[]
}
export type ManifestEntries = Record<string, { sha256: string; size: number; mode: number }>
export interface CapturedSource {
  reference: SourceManifest
  entries: ManifestEntries
}

export async function readManifestEntries(reference: SourceManifest): Promise<ManifestEntries> {
  const value = JSON.parse(await readFile(reference.location, 'utf8'))
  const entries = z
    .record(
      z.string(),
      z.object({
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        size: z.number().int().nonnegative(),
        mode: z.number().int()
      })
    )
    .parse(value.entries)
  if (sha256(JSON.stringify(entries)) !== reference.digest)
    throw new Error('Stored source manifest identity changed')
  return entries
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

const generatedSets = new WeakMap<SourcePolicy, Set<string>>()
export function excluded(path: string, policy: SourcePolicy): boolean {
  let generated = generatedSets.get(policy)
  if (!generated) {
    generated = new Set(policy.generatedFiles)
    generatedSets.set(policy, generated)
  }
  return (
    generated.has(path) ||
    policy.excludedDirectories.some((dir) => path === dir || path.startsWith(`${dir}/`))
  )
}

/**
 * Content hashes, keyed by the exact identity of the file they were read from.
 *
 * A build captures the same tree five to seven times, and re-reading 543 MB
 * each time was most of a repeat build. Every write to a file moves its ctime,
 * which no user-space call can set back, so an unchanged
 * (dev, inode, size, mode, mtime, ctime) means unchanged bytes and the earlier
 * hash still describes them. A file whose ctime is within RACY_NS of when it
 * was read is read again next time: a second write in the same clock tick as
 * the read would otherwise keep the first one's hash (git's "racily clean").
 */
const hashes = new Map<string, { identity: string; sha256: string }>()
const RACY_NS = 2_000_000_000n
// ponytail: unbounded, one entry per input path ever captured (~31k for the
// hack); evict per root if a session ever opens enough projects to matter.

function statIdentity(value: BigIntStats): string {
  return [value.dev, value.ino, value.size, value.mode, value.mtimeNs, value.ctimeNs].join(':')
}

/**
 * Hash ignored/untracked inputs too. Git's ignore rules are not a source manifest.
 * A file whose identity has not changed since it was hashed keeps that hash.
 */
export async function captureSource(
  root: string,
  policy: SourcePolicy,
  location: string
): Promise<CapturedSource> {
  const issues: string[] = []
  // The walk is ~31k lstats, so siblings are statted in parallel; files come
  // back in the same depth-first, sorted order as ever, so the digest is too.
  async function walk(path: string): Promise<{ path: string; stats: BigIntStats }[]> {
    if (excluded(path, policy)) return []
    const absolute = join(root, path)
    try {
      const stats = await lstat(absolute, { bigint: true })
      if (stats.isSymbolicLink()) issues.push(`Unobserved symlink input: ${path}`)
      else if (stats.isDirectory()) {
        const children = (await readdir(absolute)).sort()
        return (
          await Promise.all(children.map((child) => walk(path ? `${path}/${child}` : child)))
        ).flat()
      } else if (stats.isFile()) return [{ path, stats }]
      else issues.push(`Unsupported input type: ${path}`)
    } catch (error) {
      issues.push(`Cannot observe ${path}: ${String(error)}`)
    }
    return []
  }
  const entries: ManifestEntries = {}
  // Reads stay one at a time: a cold capture in parallel would hold the tree in memory.
  for (const { path, stats } of await walk('')) {
    const absolute = join(root, path)
    const identity = statIdentity(stats)
    const known = hashes.get(absolute)
    if (known?.identity === identity) {
      entries[path] = { sha256: known.sha256, size: Number(stats.size), mode: Number(stats.mode) }
      continue
    }
    try {
      const readAt = BigInt(Date.now()) * 1_000_000n
      const bytes = await readFile(absolute)
      const after = await lstat(absolute, { bigint: true })
      const digest = sha256(bytes)
      if (statIdentity(after) !== identity) {
        issues.push(`Input changed during observation: ${path}`)
        hashes.delete(absolute)
      } else if (after.ctimeNs + RACY_NS < readAt)
        hashes.set(absolute, { identity, sha256: digest })
      else hashes.delete(absolute)
      entries[path] = { sha256: digest, size: bytes.length, mode: Number(after.mode) }
    } catch (error) {
      issues.push(`Cannot observe ${path}: ${String(error)}`)
    }
  }
  const reference: SourceManifest = {
    digest: sha256(JSON.stringify(entries)),
    fileCount: Object.keys(entries).length,
    capturedAt: new Date().toISOString(),
    location,
    issues
  }
  await writeFile(location, JSON.stringify({ ...reference, entries }))
  return { reference, entries }
}

export interface SourceWriteStamp {
  path: string
  identity: string
}
function fileIdentity(path: string): string | undefined {
  try {
    const value = lstatSync(path, { bigint: true })
    if (!value.isFile()) return undefined
    return [value.dev, value.ino, value.ctimeNs, value.mtimeNs, value.size, value.mode].join(':')
  } catch {
    return undefined
  }
}
/** Capture immediately after a known Studio write, under its source lease. */
export function stampSourceWrites(paths: string[]): SourceWriteStamp[] {
  return [...new Set(paths)].flatMap((path) => {
    const identity = fileIdentity(path)
    return identity ? [{ path, identity }] : []
  })
}

export class ProjectSourceObserver {
  private watcher?: FSWatcher
  private paths = new Set<string>()
  private issues: string[] = []
  private baseline?: CapturedSource
  private acknowledgedWrites = new Map<string, string>()
  private compilerPhases: [number, number][] = []

  constructor(
    private root: string,
    private policy: SourcePolicy,
    writes: SourceWriteStamp[] = []
  ) {
    for (const write of writes) {
      if (inside(root, resolve(write.path)))
        this.acknowledgedWrites.set(relative(root, write.path).split(sep).join('/'), write.identity)
    }
  }

  start(): void {
    try {
      this.watcher = watch(this.root, { recursive: true }, (_event, filename) => {
        if (!filename) {
          this.uncertain('Watcher event had no filename')
          return
        }
        const path = filename.toString().split(sep).join('/')
        if (!excluded(path, this.policy)) {
          // macOS can deliver a just-applied Studio write after watcher registration.
          // Suppress only that exact file identity/ctime. External edits, even a
          // change-and-restore of identical bytes, change ctime and remain evidence.
          const acknowledged = this.acknowledgedWrites.get(path)
          if (acknowledged && fileIdentity(join(this.root, path)) === acknowledged) return
          if (this.paths.size < 10_000) this.paths.add(path)
          else this.uncertain('Watcher path limit reached')
        }
      })
      this.watcher.on('error', (error) => this.uncertain(`Watcher failed: ${error.message}`))
    } catch (error) {
      this.uncertain(`Watcher unavailable: ${String(error)}`)
    }
  }

  uncertain(reason: string): void {
    if (this.issues.length < 100 && !this.issues.includes(reason)) this.issues.push(reason)
  }

  async begin(location: string): Promise<CapturedSource> {
    this.baseline = await captureSource(this.root, this.policy, location)
    return this.baseline
  }

  async assess(
    location: string
  ): Promise<{ capture: CapturedSource; assessment: SourceAssessment }> {
    const capture = await captureSource(this.root, this.policy, location)
    // Give already queued watcher notifications a chance to join this observation.
    await new Promise<void>((resolve) => setImmediate(resolve))
    const baseline = this.baseline
    if (!baseline) throw new Error('Source baseline is missing')
    const same = (path: string): boolean =>
      JSON.stringify(baseline.entries[path]) === JSON.stringify(capture.entries[path])
    const changed = new Set<string>()
    const rewritten: string[] = []
    for (const path of this.paths) {
      if (same(path) && this.rewrittenByBuild(path, capture.entries[path] === undefined))
        rewritten.push(path)
      else changed.add(path)
    }
    for (const path of new Set([
      ...Object.keys(baseline.entries),
      ...Object.keys(capture.entries)
    ])) {
      if (!same(path)) changed.add(path)
    }
    const reasons = [...this.issues, ...baseline.reference.issues, ...capture.reference.issues]
    const assessment: SourceAssessment = reasons.length
      ? { kind: 'indeterminate', reasons }
      : changed.size
        ? { kind: 'superseded', changedPaths: [...changed].sort().slice(0, 10_000) }
        : {
            kind: 'no-change-observed',
            limitations: [
              this.policy.coverage,
              'Live filesystem observation cannot exclude undelivered transient edits or external writes after the final check.',
              'Make dependency tracking and external builds are not controlled by Studio.',
              ...(rewritten.length
                ? [
                    `The build rewrote ${rewritten.length} file(s) its own tools are declared to write (identical bytes, or a temporary that came and went) while compiling; an external change-and-restore of exactly these files inside a compiler phase looks the same: ${rewritten.sort().slice(0, 20).join(', ')}`
                  ]
                : [])
            ]
          }
    return { capture, assessment }
  }

  /** A compiler phase ran from `startMs` to `endMs`; writes inside it may be the build's own. */
  compiled(startMs: number, endMs: number): void {
    this.compilerPhases.push([startMs, endMs])
  }

  /**
   * The project's own tools rewrite some of their inputs in place: expansion's
   * `mapjson groups` writes `src/data/heal_locations.json` back on every run.
   * That is not the person changing source, but a watcher cannot tell who
   * wrote a file. What it can tell is when: a file whose bytes are unchanged
   * and whose ctime — set by the kernel on every write, never by the writer —
   * falls inside a compiler phase was last written while only the build ran.
   * Anything with different bytes, or last written between phases, is still
   * a source change.
   *
   * Only for the files the policy says a tool writes. When this held for any
   * file, an outside edit saved during a build, compiled, and undone before
   * the build ended read as no change — the ROM was called current source
   * with code in it the source no longer has.
   *
   * A file absent from both manifests came and went — `ar` makes a temporary
   * `libagbsyscall/stXXXXXX` beside the archive on a cold build. It has no
   * ctime left, so its directory's is the evidence: that directory last
   * changed while only the build ran. Only in a directory whose Makefile
   * runs `ar`.
   */
  private rewrittenByBuild(path: string, transient: boolean): boolean {
    const declared = transient
      ? (this.policy.toolTemporaryDirectories ?? []).includes(dirname(path))
      : (this.policy.toolRewrittenFiles ?? []).includes(path)
    if (!declared) return false
    try {
      const target = join(this.root, transient ? dirname(path) : path)
      const ms = Number(lstatSync(target, { bigint: true }).ctimeNs / 1_000_000n)
      return this.compilerPhases.some(([start, end]) => ms >= start && ms <= end)
    } catch {
      return false
    }
  }

  close(): void {
    this.watcher?.close()
  }
}

export function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep)
}
