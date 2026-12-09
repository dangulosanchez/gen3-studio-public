import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildRecordSchema,
  buildRequestSchema,
  type BuildRequest
} from '../../../packages/contracts/src/project-build'
import {
  ApplyReviewedError,
  ProjectBusyError,
  ProjectDraftRegistry,
  ProjectWriteCoordinator,
  projectIdentity
} from './coordination'
import { BuildRecordStore } from './record-store'
import { ProjectBuildService } from './project-build-service'
import { buildEnvironment, type BuildProfile } from './profile'
import { BuildLog, parseDiagnostic } from './build-log'
import { captureSource, ProjectSourceObserver } from './source-state'
import { supervise, supervisorSource } from './process-supervisor'
import { EmulatorLauncher } from './emulator-launcher'

const scratch: string[] = []
afterEach(async () => {
  for (const root of scratch.splice(0)) await rm(root, { recursive: true, force: true })
})
async function temporary(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'studio-build-foundation-'))
  scratch.push(root)
  return root
}
function rom(): Buffer {
  const bytes = Buffer.alloc(1024)
  bytes.write('TEST EMERALD', 0xa0)
  bytes[0xb2] = 0x96
  let sum = -0x19
  for (let i = 0xa0; i <= 0xbc; i++) sum -= bytes[i]
  bytes[0xbd] = sum & 255
  return bytes
}
async function fixture(behavior = ''): Promise<{
  base: string
  root: string
  storage: string
  profile: BuildProfile
  drafts: ProjectDraftRegistry
  writes: ProjectWriteCoordinator
  store: BuildRecordStore
  service: ProjectBuildService
  request: (choice?: BuildRequest['draftChoice']) => BuildRequest
}> {
  const base = await temporary()
  const root = join(base, 'project with spaces $literal')
  const storage = join(base, 'studio data')
  await mkdir(root)
  await mkdir(storage)
  const executable = join(base, 'make fixture')
  await writeFile(
    executable,
    `#!${process.execPath}\nconst fs=require('node:fs'); const phase=process.argv.includes('generated')?'generated':process.argv.includes('rom')?'rom':'tools';\n${behavior}\nif(phase==='rom') fs.copyFileSync('seed.gba','pokeemerald.gba');\nconsole.log('finished '+phase);\n`
  )
  await chmod(executable, 0o755)
  await writeFile(join(root, 'seed.gba'), rom())
  await writeFile(join(root, 'input.c'), 'int main(void) { return 0; }\n')
  const profile: BuildProfile = {
    id: 'fixture-v1',
    make: executable,
    environment: buildEnvironment({ PATH: '/usr/bin:/bin', HOME: base }),
    output: 'pokeemerald.gba',
    toolchainFiles: [],
    sourcePolicy: {
      excludedDirectories: ['build', '.git'],
      generatedFiles: ['pokeemerald.gba'],
      coverage: 'All fixture input files'
    }
  }
  const drafts = new ProjectDraftRegistry()
  drafts.registerWindow('window')
  drafts.setWindowCoverage('window', true)
  const writes = new ProjectWriteCoordinator()
  const store = new BuildRecordStore(storage)
  const service = new ProjectBuildService(store, writes, { graceMs: 100, verifyMs: 500 })
  const request = (choice: BuildRequest['draftChoice'] = 'none'): BuildRequest => ({
    requestId: randomUUID(),
    intent: 'build',
    draftChoice: choice,
    inventoryRevision: drafts.snapshot().revision
  })
  return { base, root, storage, profile, drafts, writes, store, service, request }
}

describe('build lifecycle with real supervised child processes', () => {
  it('publishes the first record atomically while history readers are active', async () => {
    const f = await fixture()
    const handle = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    const record = await handle.done
    const id = randomUUID()
    const copied = structuredClone(record)
    copied.id = id
    copied.request.requestId = randomUUID()
    if (copied.artifact.kind === 'retained') copied.artifact.value.buildId = id
    const creating = f.store.create(copied)
    const reads = Array.from({ length: 30 }, () => f.store.list(record.projectId))
    await expect(Promise.all([creating, ...reads])).resolves.toBeDefined()
    expect((await f.store.list(record.projectId)).map((r) => r.id)).toContain(id)
  })

  it('shutdown prevents an in-flight preflight from starting a late build', async () => {
    const f = await fixture()
    const input = {
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    }
    const starting = f.service.start(input)
    const rejected = expect(starting).rejects.toThrow('shutting down')
    expect(await f.service.shutdown()).toEqual([])
    await rejected
    await expect(f.writes.write(f.root, 'after-shutdown', () => true)).resolves.toBe(true)
  })

  it('deduplicates simultaneous requests and recovers retries after a service restart', async () => {
    const f = await fixture()
    const input = {
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    }
    const [a, b] = await Promise.all([f.service.start(input), f.service.start(input)])
    expect(a.id).toBe(b.id)
    const record = await a.done
    const reopened = new ProjectBuildService(f.store, f.writes)
    const retry = await reopened.start(input)
    expect(retry.id).toBe(record.id)
    expect((await retry.done).result).toBe('complete')
    expect(await f.store.list(record.projectId)).toHaveLength(1)
  })

  it('a compiler failure preserves last-good bytes, and fixing source permits another incremental build', async () => {
    const f = await fixture(
      "if(phase==='rom' && fs.readFileSync('input.c','utf8').includes('broken')) { console.error('input.c:1:1: error: bad C');process.exit(2); }"
    )
    const input = { projectRoot: f.root, profile: f.profile, drafts: f.drafts }
    const good = await (await f.service.start({ ...input, request: f.request() })).done
    await writeFile(join(f.root, 'input.c'), 'broken')
    const failed = await (await f.service.start({ ...input, request: f.request() })).done
    expect(failed.result).toBe('process-failed')
    expect(failed.artifact.kind).toBe('pending')
    if (good.artifact.kind !== 'retained') throw new Error('Missing artifact')
    expect(await readFile(good.artifact.value.retainedPath)).toEqual(rom())
    await writeFile(join(f.root, 'input.c'), 'fixed')
    expect((await (await f.service.start({ ...input, request: f.request() })).done).result).toBe(
      'complete'
    )
  })

  it('blocks automatic play for changed source, and emulator setup failure does not become compiler failure', async () => {
    const f = await fixture()
    const launcher = new EmulatorLauncher(f.store, f.profile.environment)
    const identity = await projectIdentity(f.root)
    const saveProfileId = await launcher.createSaveProfile(identity.id, { kind: 'empty' })
    const input = {
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      emulator: { launcher, executable: join(f.base, 'missing-mgba') }
    }
    const request = { ...f.request(), intent: 'build-and-play' as const, saveProfileId }
    const record = await (await f.service.start({ ...input, request })).done
    expect(record.result).toBe('complete')
    expect(record.launchBlockedReason).toBeDefined()
    expect(record.launches).toEqual([])
    const changed = await f.service.start({
      ...input,
      request: { ...request, requestId: randomUUID() }
    })
    let edited = false
    f.service.subscribe(changed.id, ({ record: update }) => {
      if (update.lifecycle === 'retaining' && !edited) {
        edited = true
        writeFileSync(join(f.root, 'input.c'), 'external change before launch')
      }
    })
    const superseded = await changed.done
    expect(superseded.result).toBe('complete')
    expect(superseded.launchBlockedReason).toContain('source')
    expect(superseded.launches).toEqual([])
  })

  it('retains unchanged ROM bytes across no-op builds and replays terminal snapshots', async () => {
    const f = await fixture()
    const first = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    const updates: number[] = []
    f.service.subscribe(first.id, ({ record }) => updates.push(record.sequence))
    const record = await first.done
    expect(record.error).toBeUndefined()
    expect(record.result).toBe('complete')
    expect(record.phases.map((p) => p.name)).toEqual(['tools', 'generated', 'rom'])
    expect(record.phases.every((p) => p.cleanup === 'confirmed')).toBe(true)
    expect(buildRecordSchema.safeParse(record).success).toBe(true)
    const second = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    const another = await second.done
    expect(another.result).toBe('complete')
    if (record.artifact.kind !== 'retained' || another.artifact.kind !== 'retained')
      throw new Error('Missing retained artifacts')
    expect(another.artifact.value.sha256).toBe(record.artifact.value.sha256)
    expect(another.artifact.value.retainedPath).not.toBe(record.artifact.value.retainedPath)
    await rm(join(f.root, 'pokeemerald.gba'))
    expect(await readFile(record.artifact.value.retainedPath)).toEqual(rom())
    const late: string[] = []
    f.service.subscribe(first.id, ({ record: value }) => late.push(value.result))
    expect(late).toEqual(['complete'])
    expect(updates.every((n, i) => i === 0 || n > updates[i - 1])).toBe(true)
    expect((await f.store.readLog(record, 'stdout', 0)).toString()).toContain('finished rom')
    await writeFile(join(f.root, 'input.c'), 'later source change')
    const refreshed = await f.service.refreshSource(first.id, f.profile.sourcePolicy)
    expect(refreshed.source).toMatchObject({ kind: 'superseded', changedPaths: ['input.c'] })
    expect(refreshed.artifact.kind).toBe('retained')
  })

  it('stops after generation error even when the command exits zero', async () => {
    const f = await fixture(
      "if(phase==='generated') console.error('PORYSCRIPT ERROR: line 2: bad command');"
    )
    const handle = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    const record = await handle.done
    expect(record.result).toBe('process-failed')
    expect(record.phases.map((p) => p.name)).toEqual(['tools', 'generated'])
    expect(record.diagnostics[0]).toMatchObject({ family: 'poryscript', line: 2 })
    expect(record.artifact.kind).toBe('pending')
    expect(record.launches).toEqual([])
    const retry = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    expect((await retry.done).error).toContain('uncertain generated outputs')
  })

  it('refuses aliased concurrent builds and source writes, supports request retries', async () => {
    const f = await fixture(
      "if(phase==='tools') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);"
    )
    const request = f.request()
    const first = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request
    })
    const alias = join(f.base, 'alias')
    await symlink(f.root, alias)
    expect(
      (await f.service.start({ projectRoot: alias, profile: f.profile, drafts: f.drafts, request }))
        .id
    ).toBe(first.id)
    await expect(
      f.service.start({
        projectRoot: alias,
        profile: f.profile,
        drafts: f.drafts,
        request: f.request()
      })
    ).rejects.toBeInstanceOf(ProjectBusyError)
    await expect(f.writes.write(alias, 'undo', async () => {})).rejects.toBeInstanceOf(
      ProjectBusyError
    )
    expect((await first.done).result).toBe('complete')
    await expect(f.writes.write(alias, 'apply', async () => 'written')).resolves.toBe('written')
  })

  it('records source changes independently of successful compilation and retention', async () => {
    const f = await fixture(
      "if(phase==='generated') fs.appendFileSync('input.c','// external edit\\n');"
    )
    const handle = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    const record = await handle.done
    expect(record.result).toBe('complete')
    expect(['superseded', 'indeterminate']).toContain(record.source.kind)
    expect(record.artifact.kind).toBe('retained')
  })

  it('cancel preflight preserves drafts and starts no process', async () => {
    const f = await fixture()
    f.drafts.report({
      id: 'palette',
      windowId: 'window',
      editorId: 'species',
      revision: '1',
      state: 'unreviewed',
      planIds: []
    })
    const inventory = f.drafts.snapshot()
    const handle = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request('cancel')
    })
    const record = await handle.done
    expect(record.result).toBe('cancelled')
    expect(record.phases).toEqual([])
    expect(f.drafts.snapshot()).toEqual(inventory)
  })

  it('requires explicit exclusion of drafts and records partially applied reviewed operations', async () => {
    const f = await fixture()
    f.drafts.report({
      id: 'palette',
      windowId: 'window',
      editorId: 'species',
      revision: '1',
      state: 'unreviewed',
      planIds: []
    })
    const input = { projectRoot: f.root, profile: f.profile, drafts: f.drafts }
    expect((await (await f.service.start({ ...input, request: f.request() })).done).result).toBe(
      'preflight-failed'
    )
    const inventory = f.drafts.snapshot()
    const current = await (
      await f.service.start({ ...input, request: f.request('build-current-source') })
    ).done
    expect(current.result).toBe('complete')
    expect(current.draftInventory).toEqual(inventory)
    expect(f.drafts.snapshot()).toEqual(inventory)
    f.drafts.report({
      id: 'palette',
      windowId: 'window',
      editorId: 'species',
      revision: '2',
      state: 'reviewed',
      planIds: ['plan']
    })
    const partial = await (
      await f.service.start({
        ...input,
        request: f.request('apply-reviewed'),
        applyReviewed: async () => {
          await writeFile(join(f.root, 'input.c'), 'one plan landed')
          throw new ApplyReviewedError('second plan stale', ['operation-1'])
        }
      })
    ).done
    expect(partial.result).toBe('apply-failed')
    expect(partial.appliedOperationIds).toEqual(['operation-1'])
    expect(partial.phases).toEqual([])
  })

  it('checks drafts again after applying and captures the source baseline after successful writes', async () => {
    const f = await fixture()
    const participant = {
      id: 'palette',
      windowId: 'window',
      editorId: 'species',
      revision: '2',
      state: 'reviewed' as const,
      planIds: ['plan']
    }
    f.drafts.report(participant)
    const input = { projectRoot: f.root, profile: f.profile, drafts: f.drafts }
    const record = await (
      await f.service.start({
        ...input,
        request: f.request('apply-reviewed'),
        applyReviewed: async () => {
          await writeFile(join(f.root, 'input.c'), 'reviewed source')
          return { operationIds: ['apply-1'] }
        }
      })
    ).done
    expect(record.result).toBe('complete')
    expect(record.appliedOperationIds).toEqual(['apply-1'])
    const manifest = JSON.parse(await readFile(record.sourceBefore!.location, 'utf8'))
    expect(manifest.entries['input.c'].size).toBe('reviewed source'.length)
    const changed = await (
      await f.service.start({
        ...input,
        request: f.request('apply-reviewed'),
        applyReviewed: async () => {
          f.drafts.report({ ...participant, revision: '3' })
          return { operationIds: ['apply-2'] }
        }
      })
    ).done
    expect(changed.result).toBe('apply-failed')
    expect(changed.phases).toEqual([])
    expect(changed.appliedOperationIds).toEqual(['apply-2'])
  })

  it('cancels between phases without starting the next command', async () => {
    const f = await fixture()
    const handle = await f.service.start({
      projectRoot: f.root,
      profile: f.profile,
      drafts: f.drafts,
      request: f.request()
    })
    f.service.subscribe(handle.id, ({ record }) => {
      if (record.phases[0]?.outcome && record.cancellation === 'none') handle.cancel()
    })
    const record = await handle.done
    expect(record.result).toBe('cancelled')
    expect(record.phases).toHaveLength(1)
    expect(record.cancellation).toBe('confirmed')
    await expect(f.writes.write(f.root, 'edit', () => true)).resolves.toBe(true)
  })

  it('retention failure preserves previous bytes and stays distinct from compiler failure', async () => {
    const f = await fixture()
    const input = { projectRoot: f.root, profile: f.profile, drafts: f.drafts }
    const first = await (await f.service.start({ ...input, request: f.request() })).done
    const next = await f.service.start({ ...input, request: f.request() })
    let blocked = false
    f.service.subscribe(next.id, ({ record }) => {
      if (record.lifecycle === 'retaining' && !blocked) {
        blocked = true
        // Synchronous exclusive collision models inability to publish staging.
        mkdirSync(join(f.store.directory(record.projectId, record.id), 'artifact.staging'))
      }
    })
    const failure = await next.done
    expect(failure.result).toBe('retention-failed')
    expect(failure.phases.every((p) => p.outcome?.kind === 'exited' && p.outcome.code === 0)).toBe(
      true
    )
    expect(first.artifact.kind).toBe('retained')
    if (first.artifact.kind === 'retained')
      expect(await readFile(first.artifact.value.retainedPath)).toEqual(rom())
  })

  it('marks incomplete durable records interrupted without acting on saved PIDs', async () => {
    const f = await fixture()
    const record = await (
      await f.service.start({
        projectRoot: f.root,
        profile: f.profile,
        drafts: f.drafts,
        request: f.request()
      })
    ).done
    record.lifecycle = 'rom'
    record.result = 'pending'
    delete record.finishedAt
    await f.store.save(record)
    const recovered = await f.store.recover(record.projectId)
    expect(recovered[0].result).toBe('interrupted')
    expect(recovered[0].cancellation).toBe('cleanup-unknown')
    expect(buildRecordSchema.safeParse(recovered[0]).success).toBe(true)
  })
})

describe('source, logs and draft contracts', () => {
  it('does not miss a transient source edit merely because the final bytes match', async () => {
    const f = await fixture()
    const observer = new ProjectSourceObserver(f.root, f.profile.sourcePolicy)
    observer.start()
    try {
      const original = await readFile(join(f.root, 'input.c'))
      const before = await observer.begin(join(f.storage, 'before.json'))
      // Inside a compiler phase too: the phase forgives only what the project's
      // own tools are declared to write, and input.c is not one of them.
      const start = Date.now()
      await writeFile(join(f.root, 'input.c'), 'transient edit')
      await new Promise((resolve) => setTimeout(resolve, 25))
      await writeFile(join(f.root, 'input.c'), original)
      observer.compiled(start, Date.now())
      const after = await observer.assess(join(f.storage, 'after.json'))
      expect(after.capture.reference.digest).toBe(before.reference.digest)
      expect(['superseded', 'indeterminate']).toContain(after.assessment.kind)
    } finally {
      observer.close()
    }
  })

  it('a preflight token cannot authorize drafts created afterward', async () => {
    const f = await fixture()
    const request = f.request('build-current-source')
    f.drafts.report({
      id: 'new-editor',
      windowId: 'window',
      editorId: 'region',
      revision: '1',
      state: 'unreviewed',
      planIds: []
    })
    expect(() => f.drafts.check(request)).toThrow('Drafts changed')
    expect(() => f.drafts.removeCleanParticipant('new-editor')).toThrow(
      'Preserve or explicitly discard'
    )
  })

  it('includes ignored files, reports symlinks and refuses unavailable draft coverage', async () => {
    const f = await fixture()
    await writeFile(join(f.root, '.gitignore'), 'secret-input.c\n')
    await writeFile(join(f.root, 'secret-input.c'), 'source')
    await symlink(join(f.root, 'input.c'), join(f.root, 'linked.c'))
    const manifest = await captureSource(
      f.root,
      f.profile.sourcePolicy,
      join(f.storage, 'manifest.json')
    )
    expect(manifest.entries['secret-input.c']).toBeDefined()
    expect(manifest.reference.issues).toContain('Unobserved symlink input: linked.c')
    f.drafts.disconnectWindow('window')
    expect(() => f.drafts.check(f.request())).toThrow('coverage is incomplete')
    expect(() => f.drafts.check(f.request('build-current-source'))).not.toThrow()
    expect(buildRequestSchema.safeParse({ ...f.request(), executable: '/bin/sh' }).success).toBe(
      false
    )
  })

  it('source observer fails closed and does not confuse expected outputs with inputs', async () => {
    const f = await fixture()
    const observer = new ProjectSourceObserver(f.root, f.profile.sourcePolicy)
    observer.start()
    try {
      await observer.begin(join(f.storage, 'before.json'))
      await writeFile(join(f.root, 'pokeemerald.gba'), rom())
      observer.uncertain('Injected watcher loss')
      const { assessment } = await observer.assess(join(f.storage, 'after.json'))
      expect(assessment).toMatchObject({
        kind: 'indeterminate',
        reasons: expect.arrayContaining(['Injected watcher loss'])
      })
    } finally {
      observer.close()
    }
  })

  it('bounds logs, handles split UTF-8, and preserves raw diagnostic offsets', async () => {
    const base = await temporary()
    const log = new BuildLog(join(base, 'stdout.txt'), join(base, 'stderr.txt'), 128, 64)
    const bytes = Buffer.from('input.c:2:3: error: café\n')
    log.append('stderr', bytes.subarray(0, bytes.length - 2))
    log.append('stderr', bytes.subarray(bytes.length - 2))
    log.append('stdout', Buffer.alloc(1024 * 1024, 120))
    log.close()
    expect(log.diagnostics[0]).toMatchObject({ message: 'café', offset: 0, line: 2, column: 3 })
    expect(log.state.retainedBytes).toBe(128)
    expect(log.state.truncated).toBe(true)
    expect(Buffer.byteLength(log.tail().tail)).toBeLessThanOrEqual(64)
    expect(log.tail().tailTruncated).toBe(true)
    expect(parseDiagnostic("expected value, got '}' (125)", 'stderr', 5)?.line).toBeUndefined()
    expect(
      buildEnvironment({ PATH: '/bin', HOME: base, MAKEFLAGS: '-i', SECRET_TOKEN: 'not persisted' })
    ).not.toHaveProperty('SECRET_TOKEN')
  })
})

describe('process ownership and save profiles', () => {
  it('the watchdog cleans up after the owning main process is killed', async () => {
    const base = await temporary()
    const pidFile = join(base, 'owned-pid')
    const command = {
      executable: process.execPath,
      args: [
        '-e',
        `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)`
      ],
      cwd: base,
      environment: { PATH: '/usr/bin:/bin' },
      graceMs: 150,
      verifyMs: 1500
    }
    const parent = spawn(
      process.execPath,
      [
        '-e',
        `
      const {spawn}=require('node:child_process');
      const helper=spawn(process.execPath,['-e',${JSON.stringify(supervisorSource)}],{stdio:['pipe','ignore','ignore','ignore']});
      helper.stdin.write(${JSON.stringify(JSON.stringify(command) + '\n')});
      setInterval(()=>{},1000);
    `
      ],
      { stdio: 'ignore' }
    )
    let pid = 0
    try {
      for (let i = 0; i < 100; i++) {
        pid = Number(await readFile(pidFile, 'utf8').catch(() => '0'))
        if (pid) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(pid).toBeGreaterThan(0)
      parent.kill('SIGKILL')
      let alive = true
      for (let i = 0; i < 150; i++) {
        try {
          process.kill(pid, 0)
        } catch {
          alive = false
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(alive).toBe(false)
    } finally {
      parent.kill('SIGKILL')
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          /* already cleaned up */
        }
      }
    }
  })

  it('kills a TERM-resistant descendant and preserves an unrelated process', async () => {
    const base = await temporary()
    const pidFile = join(base, 'child-pid')
    const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore'
    })
    const command = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(child.pid));setInterval(()=>{},1000);`
    const runner = supervise(
      {
        executable: process.execPath,
        args: ['-e', command],
        cwd: base,
        environment: { PATH: '/usr/bin:/bin' }
      },
      () => {},
      { graceMs: 150, verifyMs: 1500 }
    )
    try {
      let childPid = 0
      for (let i = 0; i < 100; i++) {
        const value = await readFile(pidFile, 'utf8').catch(() => '')
        if (value) {
          childPid = Number(value)
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(childPid).toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 100))
      runner.cancel()
      const result = await runner.done
      expect(result.cleanup).toBe('confirmed')
      expect(() => process.kill(childPid, 0)).toThrow()
      expect(() => process.kill(sentinel.pid!, 0)).not.toThrow()
    } finally {
      runner.cancel()
      sentinel.kill('SIGKILL')
    }
  })

  it('uses stable save paths with distinct retained ROMs and never claims a verified load', async () => {
    const f = await fixture()
    const executable = join(f.base, 'emulator fixture')
    await writeFile(
      executable,
      `#!${process.execPath}\nif(process.argv.includes('--version')) console.log('mGBA 0.10.5');else if(process.argv.includes('--help')) console.log('-C configuration');else setTimeout(()=>{},300);`
    )
    await chmod(executable, 0o755)
    const launcher = new EmulatorLauncher(f.store, f.profile.environment)
    const project = await projectIdentity(f.root)
    const saveProfileId = await launcher.createSaveProfile(project.id, { kind: 'empty' })
    const input = { projectRoot: f.root, profile: f.profile, drafts: f.drafts }
    const build = await (await f.service.start({ ...input, request: f.request() })).done
    if (build.artifact.kind !== 'retained') throw new Error('Missing artifact')
    const updates: string[] = []
    const attempt = await launcher.launch(
      project.id,
      build.artifact.value,
      saveProfileId,
      await launcher.discover(executable),
      (a) => {
        updates.push(a.process)
      }
    )
    expect(attempt.process).toBe('started')
    expect(attempt.romLoad).toBe('unverified')
    expect(attempt.args).toContain('autoload=0')
    expect(attempt.args).toContain('autosave=0')
    expect(attempt.args.at(-1)).toBe(build.artifact.value.retainedPath)
    await expect(
      launcher.launch(project.id, build.artifact.value, saveProfileId, executable, () => {})
    ).rejects.toThrow('in use')
    for (let i = 0; i < 100 && !updates.includes('exited'); i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    expect(updates).toEqual(['requested', 'started', 'exited'])
  })
})
