import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { createMakeProbe, applyMakeProbe } from './make-profile'
import {
  buildRequestSchema,
  type BuildRecord,
  type BuildRequest,
  type BuildUpdate,
  type DraftInventory,
  type LaunchAttempt
} from '../../../packages/contracts/src/project-build'
import {
  ApplyReviewedError,
  projectIdentity,
  projectWrites,
  ProjectDraftRegistry,
  ProjectWriteCoordinator
} from './coordination'
import { BuildRecordStore } from './record-store'
import { BuildLog, validateDiagnosticPaths } from './build-log'
import {
  buildEnvironment,
  profileEvidence,
  refreshAuditedBuildFiles,
  type BuildProfile
} from './profile'
import {
  captureSource,
  inside,
  ProjectSourceObserver,
  readManifestEntries,
  type SourcePolicy,
  type SourceWriteStamp
} from './source-state'
import { supervise } from './process-supervisor'
import { readCandidate, retainArtifact } from './artifacts'
import { transition } from './lifecycle'
import { observeGit } from './git-evidence'
import type { EmulatorLauncher } from './emulator-launcher'

export interface StartBuild {
  projectRoot: string
  profile: BuildProfile
  drafts: ProjectDraftRegistry
  request: BuildRequest
  /** Runs the existing reviewed-plan transaction under this service's write lease.
   * It must return receipts, not update the draft registry until it returns. */
  applyReviewed?: (
    inventory: DraftInventory
  ) => Promise<{ operationIds: string[]; observedWrites?: SourceWriteStamp[] }>
  emulator?: { launcher: EmulatorLauncher; executable: string }
}
export interface BuildHandle {
  id: string
  done: Promise<BuildRecord>
  cancel: () => void
}

class Cancelled extends Error {}

/** Backend foundation only. Main must register all editor writers before exposing IPC. */
export class ProjectBuildService {
  private requests = new Map<string, { serialized: string; handle: Promise<BuildHandle> }>()
  private records = new Map<string, BuildRecord>()
  private logs = new Map<string, BuildLog>()
  private active = new Map<string, BuildHandle>()
  private subscribers = new Map<string, Set<(update: BuildUpdate) => void>>()
  private persistence = new Map<string, Promise<void>>()
  private shuttingDown = false

  constructor(
    readonly store: BuildRecordStore,
    private writes: ProjectWriteCoordinator = projectWrites,
    private processOptions: {
      graceMs?: number
      verifyMs?: number
      rawLogLimit?: number
      tailLimit?: number
    } = {}
  ) {}

  async start(input: StartBuild): Promise<BuildHandle> {
    const request = buildRequestSchema.parse(input.request)
    const identity = await projectIdentity(input.projectRoot)
    if (this.shuttingDown) throw new Error('Build service is shutting down')
    const key = `${identity.id}/${request.requestId}`
    const serialized = JSON.stringify({ request, profile: input.profile })
    const retry = this.requests.get(key)
    if (retry) {
      if (retry.serialized !== serialized)
        throw new Error('Request ID was already used with different build options')
      return retry.handle
    }
    const preparation = this.prepare(input, request, identity)
    this.requests.set(key, { serialized, handle: preparation })
    try {
      return await preparation
    } catch (error) {
      this.requests.delete(key)
      throw error
    }
  }

  private async prepare(
    input: StartBuild,
    request: BuildRequest,
    identity: { root: string; id: string }
  ): Promise<BuildHandle> {
    const id = randomUUID()
    const lease = this.writes.acquire(identity.root, id)
    try {
      // Canonicalize storage too: a symlink must not place records inside source.
      const storageRoot = await realpath(this.store.root)
      if (identity.root === storageRoot || inside(identity.root, storageRoot))
        throw new Error('Build retention must be outside the source project')
      const profile = structuredClone(input.profile)
      profile.environment = buildEnvironment(profile.environment)
      await refreshAuditedBuildFiles(profile)
      const evidence = await profileEvidence(profile)
      const history = await this.store.recover(identity.id)
      if (this.shuttingDown) throw new Error('Build service is shutting down')
      const existing = history.find((prior) => prior.request.requestId === request.requestId)
      if (existing) {
        if (
          JSON.stringify(existing.request) !== JSON.stringify(request) ||
          existing.profile.fingerprint !== evidence.fingerprint
        )
          throw new Error('Request ID was already used with different build options')
        this.records.set(existing.id, existing)
        lease.release()
        return {
          id: existing.id,
          done: Promise.resolve(structuredClone(existing)),
          cancel: () => {}
        }
      }
      const directory = this.store.directory(identity.id, id)
      const record: BuildRecord = {
        schemaVersion: 1,
        id,
        projectId: identity.id,
        projectRoot: identity.root,
        request,
        lifecycle: 'preflight',
        result: 'pending',
        createdAt: new Date().toISOString(),
        sequence: 0,
        draftInventory: input.drafts.snapshot(),
        appliedOperationIds: [],
        source: { kind: 'pending' },
        profile: {
          id: profile.id,
          ...evidence,
          environment: profile.environment,
          coverage: profile.sourcePolicy.coverage
        },
        phases: [],
        cancellation: 'none',
        diagnostics: [],
        diagnosticsTruncated: false,
        log: {
          stdoutPath: join(directory, 'stdout.txt'),
          stderrPath: join(directory, 'stderr.txt'),
          retainedBytes: 0,
          truncated: false
        },
        artifact: { kind: 'pending' },
        launches: [],
        git: []
      }
      // Snapshot main-owned configuration; mutations by a caller cannot change an active build.
      const config = {
        ...input,
        profile,
        request,
        applyReviewed: input.applyReviewed
          ? (inventory: DraftInventory) => lease.run(() => input.applyReviewed!(inventory))
          : undefined
      }
      let cancelProcess: (() => void) | undefined
      let cancelled = request.draftChoice === 'cancel'
      const handle: BuildHandle = {
        id,
        done: Promise.resolve(record),
        cancel: () => {
          if (record.lifecycle === 'finished') return
          cancelled = true
          record.cancellation = 'requested'
          cancelProcess?.()
          this.notify(record)
        }
      }
      this.records.set(id, record)
      this.active.set(id, handle)
      handle.done = this.run(
        record,
        config,
        history,
        () => cancelled,
        (cancel) => {
          cancelProcess = cancel
        },
        lease.release
      )
      return handle
    } catch (error) {
      lease.release()
      throw error
    }
  }

  private snapshot(record: BuildRecord): BuildUpdate {
    return {
      record: structuredClone(record),
      ...(this.logs.get(record.id)?.tail() ?? { tail: '', tailTruncated: false })
    }
  }

  private notify(record: BuildRecord): void {
    record.sequence++
    const update = this.snapshot(record)
    for (const subscriber of this.subscribers.get(record.id) ?? []) {
      try {
        subscriber(structuredClone(update))
      } catch {
        /* one detached subscriber cannot interrupt the build */
      }
    }
  }

  private async publish(record: BuildRecord): Promise<void> {
    this.notify(record)
    const snapshot = structuredClone(record)
    const previous = this.persistence.get(record.id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => this.store.save(snapshot))
    this.persistence.set(record.id, next)
    await next
  }

  subscribe(id: string, callback: (update: BuildUpdate) => void): () => void {
    const record = this.records.get(id)
    if (!record) throw new Error('Unknown build')
    const listeners = this.subscribers.get(id) ?? new Set()
    listeners.add(callback)
    this.subscribers.set(id, listeners)
    callback(this.snapshot(record))
    return () => {
      listeners.delete(callback)
    }
  }

  get(id: string): BuildRecord | undefined {
    const record = this.records.get(id)
    return record ? structuredClone(record) : undefined
  }

  /** Completed records describe their last observation, not an eternal freshness
   * promise. Main calls this on a later source change or history inspection. */
  async refreshSource(id: string, policy: SourcePolicy): Promise<BuildRecord> {
    const record = this.records.get(id)
    if (!record?.sourceBefore || record.lifecycle !== 'finished')
      throw new Error('No completed source baseline')
    const lease = this.writes.acquire(record.projectRoot, `refresh:${id}`)
    try {
      const baseline = await readManifestEntries(record.sourceBefore)
      const current = await captureSource(
        record.projectRoot,
        policy,
        join(this.store.directory(record.projectId, id), `source-refresh-${randomUUID()}.json`)
      )
      record.sourceAfter = current.reference
      const paths = [
        ...new Set([...Object.keys(baseline), ...Object.keys(current.entries)])
      ].filter((path) => JSON.stringify(baseline[path]) !== JSON.stringify(current.entries[path]))
      if (current.reference.issues.length)
        record.source = { kind: 'indeterminate', reasons: current.reference.issues }
      else if (paths.length)
        record.source = {
          kind: 'superseded',
          changedPaths: paths.slice(0, 10_000),
          observationIssues:
            record.source.kind === 'indeterminate'
              ? record.source.reasons
              : record.source.kind === 'superseded'
                ? record.source.observationIssues
                : undefined
        }
      else if (
        record.source.kind === 'no-change-observed' &&
        !record.source.limitations.includes(
          'Later rechecks compare contents; they do not monitor every event since completion.'
        )
      )
        record.source.limitations.push(
          'Later rechecks compare contents; they do not monitor every event since completion.'
        )
      await this.publish(record)
      return structuredClone(record)
    } catch (error) {
      record.source = { kind: 'indeterminate', reasons: [String(error)] }
      await this.publish(record)
      return structuredClone(record)
    } finally {
      lease.release()
    }
  }

  /** Release a closed history view's in-memory tail; durable records/logs remain. */
  releaseView(id: string): void {
    if (this.active.has(id)) throw new Error('An active build cannot be released')
    const record = this.records.get(id)
    if (!record) return
    this.requests.delete(`${record.projectId}/${record.request.requestId}`)
    this.records.delete(id)
    this.logs.delete(id)
    this.subscribers.delete(id)
    this.persistence.delete(id)
  }

  async shutdown(): Promise<BuildRecord[]> {
    this.shuttingDown = true
    // Requests still resolving paths/profile/history must not start after quit.
    await Promise.allSettled([...this.requests.values()].map((request) => request.handle))
    const handles = [...this.active.values()]
    for (const handle of handles) handle.cancel()
    return Promise.all(handles.map((handle) => handle.done))
  }

  private async run(
    record: BuildRecord,
    config: StartBuild,
    history: BuildRecord[],
    cancelled: () => boolean,
    setProcess: (cancel: (() => void) | undefined) => void,
    release: () => void
  ): Promise<BuildRecord> {
    const directory = this.store.directory(record.projectId, record.id)
    let log: BuildLog | undefined
    let observer: ProjectSourceObserver | undefined
    let observedWrites: SourceWriteStamp[] = []
    let releaseSafe = true
    let result: BuildRecord['result'] = 'preflight-failed'
    const checkCancel = (): void => {
      if (cancelled()) throw new Cancelled('Build cancelled')
    }
    const assess = async (name: string): Promise<void> => {
      if (!observer || !record.sourceBefore) return
      const state = await observer.assess(join(directory, `${name}.json`))
      record.sourceAfter = state.capture.reference
      record.source = state.assessment
    }
    try {
      await this.store.create(record)
      log = new BuildLog(
        record.log.stdoutPath,
        record.log.stderrPath,
        this.processOptions.rawLogLimit,
        this.processOptions.tailLimit
      )
      this.logs.set(record.id, log)
      record.log = log.state
      record.diagnostics = log.diagnostics
      const runPhase = async (
        phase: { name: BuildRecord['phases'][number]['name']; args: string[] },
        receive?: (stream: 'stdout' | 'stderr', bytes: Buffer) => void
      ): Promise<void> => {
        checkCancel()
        result = 'process-failed'
        if (phase.name !== 'profile') transition(record, phase.name)
        const phaseRecord: BuildRecord['phases'][number] = {
          ...phase,
          executable: config.profile.make,
          cwd: record.projectRoot,
          startedAt: new Date().toISOString(),
          cleanup: 'pending'
        }
        record.phases.push(phaseRecord)
        await this.publish(record)
        checkCancel()
        const priorErrors = log!.errorCount
        let dirtyLog = false
        const runner = supervise(
          {
            executable: config.profile.make,
            args: phase.args,
            cwd: record.projectRoot,
            environment: config.profile.environment
          },
          (stream, bytes) => {
            receive?.(stream, bytes)
            log!.append(stream, bytes)
            dirtyLog = true
          },
          this.processOptions
        )
        setProcess(runner.cancel)
        if (cancelled()) runner.cancel()
        const timer = setInterval(() => {
          if (dirtyLog) {
            dirtyLog = false
            this.notify(record)
          }
        }, 100)
        let outcome
        try {
          outcome = await runner.done
        } finally {
          clearInterval(timer)
          setProcess(undefined)
        }
        releaseSafe = outcome.cleanup === 'confirmed'
        // Writes stamped inside this window may be the project's own tools.
        observer?.compiled(Date.parse(phaseRecord.startedAt), Date.now())
        log!.phaseBoundary()
        Object.assign(phaseRecord, outcome, { finishedAt: new Date().toISOString() })
        record.diagnosticsTruncated = log!.diagnosticsTruncated
        await this.publish(record)
        if (outcome.cleanup !== 'confirmed') {
          releaseSafe = false
          result = 'cleanup-failed'
          record.cancellation = 'cleanup-unknown'
          throw new Error(
            'Owned process cleanup could not be confirmed; the project lease remains held'
          )
        }
        checkCancel()
        if (
          outcome.outcome.kind !== 'exited' ||
          outcome.outcome.code !== 0 ||
          outcome.stoppedSurvivors
        )
          throw new Error(`Build phase ${phase.name} did not finish successfully`)
        if (log!.state.error)
          throw new Error(`Build log could not be retained: ${log!.state.error}`)
        if (log!.errorCount > priorErrors)
          throw new Error(`Build phase ${phase.name} reported an error despite a zero exit`)
      }
      checkCancel()
      record.draftInventory = config.drafts.check(record.request)
      const last = history.at(-1)
      // Conservative cache recovery: only a fresh disposable checkout is accepted
      // after interruption or a failed mutating phase. No live-tree clean target.
      const cacheUnsafe = history.some(
        (prior) =>
          prior.result === 'interrupted' ||
          prior.result === 'cleanup-failed' ||
          (prior.phases.some((phase) => phase.name !== 'profile') &&
            prior.result === 'cancelled') ||
          (prior.result === 'process-failed' &&
            ['tools', 'generated'].includes(prior.phases.at(-1)?.name ?? ''))
      )
      if (cacheUnsafe)
        throw new Error(
          'An earlier build left uncertain generated outputs. Use a new disposable verification checkout before resuming this root.'
        )
      if (last && last.profile.fingerprint !== record.profile.fingerprint) {
        log.append(
          'stdout',
          Buffer.from(
            'Build configuration changed since the previous build. Using the current project rules; incremental outputs are managed by make. Use a verification copy when a clean rebuild is needed.\n'
          )
        )
      }
      if (
        record.request.intent === 'build-and-play' &&
        (!record.request.saveProfileId || !config.emulator)
      )
        throw new Error(
          'Build & Play requires an explicitly selected save profile and supported emulator'
        )
      record.git.push(await observeGit(record.projectRoot, config.profile.environment))
      await this.publish(record)
      checkCancel()
      if (record.request.draftChoice === 'apply-reviewed') {
        result = 'apply-failed'
        transition(record, 'applying')
        await this.publish(record)
        config.drafts.check(record.request)
        if (!config.applyReviewed) throw new Error('Reviewed-plan apply integration is unavailable')
        try {
          const applied = await config.applyReviewed(record.draftInventory)
          record.appliedOperationIds = [...applied.operationIds]
          observedWrites = applied.observedWrites ?? []
        } catch (error) {
          if (error instanceof ApplyReviewedError)
            record.appliedOperationIds = [...error.appliedOperationIds]
          throw error
        }
        checkCancel()
        config.drafts.check(record.request)
      }
      if (config.profile.discoverOutputs) {
        const probe = await createMakeProbe(directory)
        let output = ''
        let overflow = false
        await runPhase({ name: 'profile', args: probe.args }, (stream, bytes) => {
          if (stream === 'stdout') {
            if (output.length + bytes.length > 2 * 1024 * 1024) overflow = true
            else output += bytes.toString('utf8')
          }
        })
        if (overflow) throw new Error('Build profile response exceeded its size limit')
        applyMakeProbe(config.profile, record.projectRoot, output, probe.marker)
        const discoveredEvidence = await profileEvidence(config.profile)
        record.profile = {
          id: config.profile.id,
          ...discoveredEvidence,
          environment: config.profile.environment,
          coverage: config.profile.sourcePolicy.coverage
        }
        await this.publish(record)
      }
      result = 'preflight-failed'
      transition(record, 'observing')
      observer = new ProjectSourceObserver(
        record.projectRoot,
        config.profile.sourcePolicy,
        observedWrites
      )
      observer.start()
      record.sourceBefore = (await observer.begin(join(directory, 'source-before.json'))).reference
      await assess('source-preflight')
      if (record.source.kind === 'superseded')
        throw new Error('Source changed while collecting the baseline; retry preflight')
      await this.publish(record)
      const phases = [
        { name: 'tools' as const, args: ['-f', 'make_tools.mk', '-j1'] },
        { name: 'generated' as const, args: ['-j1', 'generated'] },
        { name: 'rom' as const, args: ['-j1', 'rom', 'SETUP_PREREQS=0'] }
      ]
      for (const phase of phases)
        await runPhase({
          ...phase,
          args: config.profile.discoverOutputs ? [...phase.args, 'TEST=0', 'MODERN=1'] : phase.args
        })
      checkCancel()
      result = 'artifact-failed'
      transition(record, 'validating')
      await this.publish(record)
      await assess('source-after')
      try {
        await profileEvidence(config.profile)
        await readCandidate(record.projectRoot, config.profile.output)
      } catch (error) {
        record.artifact = { kind: 'invalid', reason: String(error) }
        throw error
      }
      checkCancel()
      result = 'retention-failed'
      transition(record, 'retaining')
      await this.publish(record)
      try {
        record.artifact = {
          kind: 'retained',
          value: await retainArtifact(
            record.projectRoot,
            config.profile.output,
            directory,
            record.id
          )
        }
      } catch (error) {
        record.artifact = { kind: 'retention-failed', reason: String(error) }
        throw error
      }
      await this.publish(record)
      checkCancel()
      await assess('source-retained')
      if ((await profileEvidence(config.profile)).fingerprint !== record.profile.fingerprint) {
        observer.uncertain('Toolchain changed during the build')
        await assess('source-toolchain-changed')
      }
      result = 'complete'
      if (record.request.intent === 'build-and-play') {
        if (record.source.kind !== 'no-change-observed')
          record.launchBlockedReason = `Automatic play blocked: source is ${record.source.kind}`
        else {
          transition(record, 'launching')
          await this.publish(record)
          checkCancel()
          try {
            const executable = await config.emulator!.launcher.discover(config.emulator!.executable)
            const changed = (attempt: LaunchAttempt): Promise<void> => {
              const index = record.launches.findIndex((entry) => entry.id === attempt.id)
              if (index === -1) record.launches.push(attempt)
              else record.launches[index] = attempt
              return this.publish(record).catch((error) => {
                record.error = `Launch record persistence failed: ${String(error)}`
                this.notify(record)
                throw error
              })
            }
            await config.emulator!.launcher.launch(
              record.projectId,
              record.artifact.value,
              record.request.saveProfileId!,
              executable,
              changed,
              async () => {
                await assess('source-prelaunch')
                checkCancel()
                if (
                  (await profileEvidence(config.profile)).fingerprint !== record.profile.fingerprint
                )
                  observer!.uncertain('Toolchain changed before launch')
                await assess('source-dispatch')
                checkCancel()
                if (record.source.kind !== 'no-change-observed')
                  throw new Error('Source changed or became uncertain before launch')
              }
            )
          } catch (error) {
            if (error instanceof Cancelled) throw error
            record.launchBlockedReason = `mGBA launch failed: ${String(error)}`
          }
        }
      }
      result = 'complete'
    } catch (error) {
      if (error instanceof Cancelled) {
        result = 'cancelled'
        record.cancellation = 'confirmed'
        transition(record, 'cancelling')
      } else record.error = String(error)
    } finally {
      setProcess(undefined)
      try {
        await assess('source-final')
        if (observer)
          record.git.push(await observeGit(record.projectRoot, config.profile.environment))
        await validateDiagnosticPaths(record.projectRoot, record.diagnostics)
      } catch (error) {
        record.source = { kind: 'indeterminate', reasons: [String(error)] }
      }
      observer?.close()
      try {
        log?.close()
      } catch (error) {
        record.error = `Log close failed: ${String(error)}`
      }
      record.result = result
      record.finishedAt = new Date().toISOString()
      transition(record, 'finished')
      try {
        await this.publish(record)
      } catch (error) {
        record.error = `Record persistence failed: ${String(error)}`
        this.notify(record)
      }
      if (releaseSafe) {
        release()
        this.active.delete(record.id)
      }
      for (const [id] of this.records) {
        if (this.records.size <= 20) break
        if (!this.active.has(id) && !this.subscribers.get(id)?.size) this.releaseView(id)
      }
    }
    return structuredClone(record)
  }
}
