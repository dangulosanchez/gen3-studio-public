import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { mkdirSync, realpathSync, existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { getExpansionSession } from '../rom/expansion-sessions'
import {
  projectBuildCommandSchema,
  PROJECT_BUILD_CHANNEL,
  PROJECT_BUILD_UPDATE_CHANNEL,
  type ProjectBuildWorkspace,
  type BuildDraftReport
} from '../../../packages/contracts/src/project-build-api'
import type { BuildRecord, BuildUpdate } from '../../../packages/contracts/src/project-build'
import {
  ApplyReviewedError,
  ProjectDraftRegistry,
  projectIdentity,
  projectWrites
} from './coordination'
import { BuildRecordStore, atomicJson } from './record-store'
import { ProjectBuildService, type BuildHandle } from './project-build-service'
import { buildEnvironment, emeraldProfile, type BuildProfile } from './profile'
import { EmulatorLauncher } from './emulator-launcher'
import { inside, stampSourceWrites } from './source-state'
import { createVerificationCopy } from './verification-copy'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import type { PlayFromHereResult } from '../../../packages/contracts/src/index'
import { retainArtifact } from './artifacts'
import {
  playtestMainMenu,
  playtestNewGame,
  playtestOverworld,
  syncPlaytestCopy,
  type PlaytestStart
} from './play-from-here'
import {
  isDevkitArmRoot,
  nativePkgConfigPath,
  nativeRuntimePaths,
  resolveDevkitArm
} from './native-tools'

const LIMIT = 640 * 1024 * 1024
const settingsSchema = z.object({
  devkit: z.string().optional(),
  mgba: z.string().optional(),
  libpng: z.string().optional(),
  selectedSaveProfileId: z.string().uuid().optional()
})
type Settings = z.infer<typeof settingsSchema>
type Project = {
  root: string
  id: string
  drafts: ProjectDraftRegistry
  settings: Settings
  tools: ProjectBuildWorkspace['tools']
  profile?: BuildProfile
  emulator?: string
  launcher: EmulatorLauncher
  active?: BuildHandle
  quarantine?: ReturnType<typeof projectWrites.acquire>
}
let store: BuildRecordStore
let service: ProjectBuildService
const projects = new Map<string, Promise<Project>>()
const windows = new Map<number, { root: string; sessionId: string; report?: BuildDraftReport }>()

function initialize(): void {
  if (service) return
  const root = join(app.getPath('userData'), 'build-run')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  store = new BuildRecordStore(root)
  service = new ProjectBuildService(store)
}
function environment(settings: Settings): Record<string, string> {
  const devkit = resolveDevkitArm(
    settings.devkit ?? process.env.DEVKITARM,
    '/opt/devkitpro/devkitARM'
  )
  const prefixes = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...nativeRuntimePaths(app.getPath('home')),
    join(devkit, 'bin'),
    '/opt/devkitpro/tools/bin'
  ]
  return buildEnvironment({
    PATH: [...prefixes, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    HOME: app.getPath('home'),
    TMPDIR: app.getPath('temp'),
    DEVKITARM: devkit,
    DEVKITPRO: process.env.DEVKITPRO ?? '/opt/devkitpro',
    PKG_CONFIG_PATH: nativePkgConfigPath(
      join(app.getPath('userData'), 'build-run', 'native-tools'),
      settings.libpng ??
        (existsSync('/opt/homebrew/opt/libpng/lib/pkgconfig')
          ? '/opt/homebrew/opt/libpng/lib/pkgconfig'
          : process.env.PKG_CONFIG_PATH)
    )
  })
}
async function projectFor(root: string): Promise<Project> {
  initialize()
  root = realpathSync(root)
  let pending = projects.get(root)
  if (!pending) {
    pending = (async () => {
      const identity = await projectIdentity(root)
      const directory = store.projectDirectory(identity.id)
      await mkdir(directory, { recursive: true })
      let settings: Settings = {}
      try {
        settings = settingsSchema.parse(
          JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8'))
        )
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const recovered = await store.recover(identity.id)
      const quarantine = recovered.some(
        (record) => record.result === 'interrupted' || record.result === 'cleanup-failed'
      )
        ? projectWrites.acquire(
            identity.root,
            'interrupted build ownership; create a verification copy'
          )
        : undefined
      return {
        quarantine,
        ...identity,
        drafts: new ProjectDraftRegistry(),
        settings,
        tools: { ready: false, detail: 'Inspect build tools to check this project.' },
        launcher: new EmulatorLauncher(store, environment(settings))
      }
    })()
    projects.set(root, pending)
    pending.catch(() => projects.delete(root))
  }
  return pending
}

/** Called as soon as main opens a project, before its renderer can report drafts. */
export function registerBuildWindow(
  webContentsId: number,
  sessionId: string,
  discardPrevious = false
): void {
  const session = getExpansionSession(sessionId)
  if (!session) return
  const root = realpathSync(session.rootPath)
  if (windows.get(webContentsId)?.root === root) {
    windows.get(webContentsId)!.sessionId = sessionId
    return
  }
  const old = windows.get(webContentsId)
  if (old && !discardPrevious)
    throw new Error('Build request does not match this window’s open project')
  if (old) void projectFor(old.root).then((p) => p.drafts.closeWindow(String(webContentsId)))
  windows.set(webContentsId, { root, sessionId })
  void projectFor(root)
    .then((p) => p.drafts.registerWindow(String(webContentsId)))
    .catch(() => {})
}
export function closeBuildWindow(id: number, sessionId?: string): void {
  const binding = windows.get(id)
  if (sessionId && binding?.sessionId !== sessionId) return
  if (binding)
    void projectFor(binding.root).then((project) => project.drafts.closeWindow(String(id)))
  windows.delete(id)
}

function send(project: Project, update: BuildUpdate): void {
  for (const [id, binding] of windows) {
    if (binding.root !== project.root) continue
    const window = BrowserWindow.getAllWindows().find((w) => w.webContents.id === id)
    if (window && !window.isDestroyed())
      window.webContents.send(PROJECT_BUILD_UPDATE_CHANNEL, update)
  }
}
async function inspectTools(project: Project): Promise<void> {
  try {
    project.profile = await emeraldProfile(project.root, environment(project.settings))
    project.tools = {
      ready: true,
      detail:
        'Emerald modern · TEST=0 · project Makefile → tools → generated source → ROM · incremental, no cleanup'
    }
  } catch (error) {
    project.profile = undefined
    project.tools = { ready: false, detail: String(error) }
  }
  try {
    project.emulator = await project.launcher.discover(project.settings.mgba)
    project.tools.emulator = project.emulator
  } catch (error) {
    project.emulator = undefined
    project.tools.emulatorError = String(error)
  }
}
async function saves(project: Project): Promise<ProjectBuildWorkspace['saveProfiles']> {
  const base = join(store.projectDirectory(project.id), 'saves')
  const entries = await readdir(base).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const result: ProjectBuildWorkspace['saveProfiles'] = []
  for (const id of entries) {
    if (!z.string().uuid().safeParse(id).success) continue
    const value = JSON.parse(await readFile(join(base, id, 'profile.json'), 'utf8'))
    if (value.id !== id || value.projectId !== project.id)
      throw new Error('Invalid battery profile')
    result.push({
      id,
      createdAt: value.createdAt,
      initialSave: value.initialSave,
      inUse: existsSync(join(base, id, 'active.json'))
    })
  }
  return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
async function records(project: Project): Promise<BuildRecord[]> {
  const result = await store.list(project.id)
  const latest = result.map((r) => service.get(r.id) ?? r)
  const active = project.active && service.get(project.active.id)
  if (active && !latest.some((record) => record.id === active.id)) latest.push(active)
  return latest
}
async function retainedBytes(history: BuildRecord[]): Promise<number> {
  let bytes = 0
  for (const record of history) {
    if (record.artifact.kind !== 'retained' || record.artifactRemovedAt) continue
    try {
      bytes += (await stat(record.artifact.value.retainedPath)).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return bytes
}
async function workspace(project: Project): Promise<ProjectBuildWorkspace> {
  const history = await records(project)
  return {
    inventory: project.drafts.snapshot(),
    ownershipBlocked: project.quarantine
      ? 'Original project write ownership is uncertain after an interrupted build. Create a verification copy; Studio will not reuse or write this checkout.'
      : undefined,
    records: history
      .filter(
        (r, i) =>
          i >= history.length - 40 || (r.artifact.kind === 'retained' && !r.artifactRemovedAt)
      )
      .reverse(),
    activeBuildId: project.active?.id,
    tools: project.tools,
    saveProfiles: await saves(project),
    selectedSaveProfileId: project.settings.selectedSaveProfileId,
    retainedBytes: await retainedBytes(history),
    retentionLimitBytes: LIMIT
  }
}
async function saveSettings(project: Project): Promise<void> {
  await atomicJson(join(store.projectDirectory(project.id), 'settings.json'), project.settings)
}

export function registerProjectBuildHandlers(
  assertTrusted: (event: IpcMainInvokeEvent) => void
): void {
  initialize()
  app.on('web-contents-created', (_event, contents) => {
    contents.on('render-process-gone', () => {
      const binding = windows.get(contents.id)
      if (binding)
        void projectFor(binding.root).then((p) => p.drafts.disconnectWindow(String(contents.id)))
    })
    contents.on('destroyed', () => {
      const binding = windows.get(contents.id)
      if (binding)
        void projectFor(binding.root).then((p) => p.drafts.disconnectWindow(String(contents.id)))
      windows.delete(contents.id)
    })
  })
  ipcMain.handle(
    PROJECT_BUILD_CHANNEL,
    async (event, value: unknown): Promise<ProjectBuildWorkspace> => {
      assertTrusted(event)
      const command = projectBuildCommandSchema.parse(value)
      const session = getExpansionSession(command.sessionId)
      if (!session) throw new Error('Open a source project first')
      registerBuildWindow(event.sender.id, session.id)
      const project = await projectFor(session.rootPath)
      const binding = windows.get(event.sender.id)!
      const windowId = String(event.sender.id)
      const owner = BrowserWindow.fromWebContents(event.sender)
      if (!owner) throw new Error('Build requests require an open Studio window')
      switch (command.kind) {
        case 'report': {
          const report = command.draft
          // Unknown editors remain explicit; only an exact reviewed plan can be applied by Build.
          for (const planId of report.planIds)
            if (!session.hasStaged(planId)) throw new Error('Reviewed plan is no longer available')
          if (!report.dirty && report.planIds.length)
            throw new Error('A clean editor cannot contain reviewed plans')
          binding.report = report
          project.drafts.report({
            id: windowId,
            windowId,
            editorId: report.label || report.editorId,
            revision: report.revision,
            state: !report.coverageComplete
              ? 'unknown'
              : !report.dirty
                ? 'clean'
                : report.planIds.length
                  ? 'reviewed'
                  : 'unreviewed',
            planIds: report.coverageComplete ? report.planIds : []
          })
          project.drafts.setWindowCoverage(windowId, report.coverageComplete)
          break
        }
        case 'inspect':
          await inspectTools(project)
          break
        case 'start': {
          if (project.active) throw new Error('A build is already running for this project')
          // Validate the inventory before resolving tools, then the service checks it again under its lease.
          project.drafts.check(command.request)
          await inspectTools(project)
          if (!project.profile) throw new Error(project.tools.detail)
          if ((await retainedBytes(await records(project))) + 32 * 1024 * 1024 > LIMIT)
            throw new Error(
              'Retained ROM storage is full. Remove an unused ROM from Build history before building.'
            )
          const handle = await service.start({
            projectRoot: project.root,
            profile: project.profile,
            drafts: project.drafts,
            request: command.request,
            emulator: project.emulator
              ? { launcher: project.launcher, executable: project.emulator }
              : undefined,
            applyReviewed: async (inventory) => {
              const operations: string[] = []
              const writtenPaths: string[] = []
              try {
                for (const participant of inventory.participants) {
                  const editor = windows.get(Number(participant.windowId))
                  const editingSession = editor && getExpansionSession(editor.sessionId)
                  if (!editingSession || realpathSync(editingSession.rootPath) !== project.root)
                    throw new Error('A reviewed editor disconnected')
                  for (const id of participant.planIds) {
                    writtenPaths.push(...editingSession.stagedPaths(id))
                    if (!editingSession.applyStaged(id))
                      throw new Error('A reviewed plan is no longer available')
                    operations.push(id)
                  }
                }
                return { operationIds: operations, observedWrites: stampSourceWrites(writtenPaths) }
              } catch (error) {
                throw new ApplyReviewedError(String(error), operations)
              }
            }
          })
          project.active = handle
          const unsubscribe = service.subscribe(handle.id, (update) => {
            send(project, update)
            if (
              update.record.lifecycle === 'finished' &&
              !update.record.launches.some(
                (attempt) => attempt.process === 'requested' || attempt.process === 'started'
              )
            )
              queueMicrotask(() => unsubscribe())
          })
          void handle.done
            .then((record) => {
              if (record.result !== 'cleanup-failed') project.active = undefined
              send(project, { record, tail: '', tailTruncated: false })
            })
            .catch((error) => {
              unsubscribe()
              dialog.showErrorBox('Build record could not be saved', String(error))
            })
          break
        }
        case 'cancel': {
          if (project.active?.id !== command.buildId)
            throw new Error('This build is no longer active')
          project.active.cancel()
          break
        }
        case 'choose-tool': {
          if (project.active) throw new Error('Wait for the build before changing tools')
          const result = await dialog.showOpenDialog(owner, {
            title:
              command.tool === 'mgba'
                ? 'Select the mGBA executable (inside mGBA.app/Contents/MacOS)'
                : command.tool === 'devkit'
                  ? 'Select devkitARM (the folder containing bin)'
                  : 'Select the libpng pkgconfig folder',
            properties: [command.tool === 'mgba' ? 'openFile' : 'openDirectory']
          })
          if (!result.canceled && result.filePaths[0]) {
            const selected = realpathSync(result.filePaths[0])
            if (command.tool === 'devkit' && !isDevkitArmRoot(selected)) {
              dialog.showErrorBox(
                'Invalid devkitARM folder',
                'Choose the devkitARM folder containing bin/arm-none-eabi-gcc.'
              )
              break
            }
            project.settings[command.tool] = selected
            if (command.tool !== 'mgba')
              project.launcher = new EmulatorLauncher(store, environment(project.settings))
            await saveSettings(project)
            // Keep the existing launcher alive: its save ownership outlives tool settings.
            await inspectTools(project)
          }
          break
        }
        case 'save-profile': {
          if (command.choice === 'select') {
            if (!(await saves(project)).some((p) => p.id === command.profileId))
              throw new Error('Unknown battery save profile')
            project.settings.selectedSaveProfileId = command.profileId
          } else {
            let choice: { kind: 'empty' } | { kind: 'copy'; sourcePath: string } = { kind: 'empty' }
            if (command.choice === 'copy') {
              const result = await dialog.showOpenDialog(owner, {
                title: 'Import a COPY of a battery save',
                filters: [{ name: 'Battery save', extensions: ['sav'] }],
                properties: ['openFile']
              })
              if (result.canceled || !result.filePaths[0]) break
              choice = { kind: 'copy', sourcePath: result.filePaths[0] }
            }
            project.settings.selectedSaveProfileId = await project.launcher.createSaveProfile(
              project.id,
              choice
            )
          }
          await saveSettings(project)
          break
        }
        case 'reveal': {
          const record = (await records(project)).find((r) => r.id === command.buildId)
          if (!record) throw new Error('Unknown build in this project')
          let path =
            command.target === 'record'
              ? join(store.directory(project.id, record.id), 'record.json')
              : command.target === 'artifact'
                ? record.artifact.kind === 'retained' && !record.artifactRemovedAt
                  ? record.artifact.value.retainedPath
                  : undefined
                : command.target === 'stdout'
                  ? record.log.stdoutPath
                  : record.log.stderrPath
          if (command.target === 'diagnostic') {
            const diagnostic = record.diagnostics[command.diagnosticIndex ?? -1]
            if (!diagnostic?.file)
              throw new Error('This diagnostic has no validated source location')
            path = resolve(project.root, diagnostic.file)
            if (!inside(project.root, path) || !inside(project.root, realpathSync(path)))
              throw new Error('Diagnostic source is outside the project')
          }
          if (!path || !existsSync(path))
            throw new Error('This build has no retained file for that action')
          shell.showItemInFolder(path)
          break
        }
        case 'remove-artifact': {
          if (project.active) throw new Error('Wait for the build before removing retained ROMs')
          const record = (await records(project)).find((r) => r.id === command.buildId)
          if (!record || record.lifecycle !== 'finished' || record.artifact.kind !== 'retained')
            throw new Error('No completed retained ROM')
          // Durable save markers also pin ROMs across Studio restarts; saved PIDs are never trusted.
          const profiles = await saves(project)
          for (const profile of profiles.filter((p) => p.inUse)) {
            const marker = JSON.parse(
              await readFile(
                join(store.projectDirectory(project.id), 'saves', profile.id, 'active.json'),
                'utf8'
              )
            )
            if (marker.buildId === record.id)
              throw new Error('This ROM is pinned by an emulator or uncertain save owner')
          }
          const result = await dialog.showMessageBox(owner, {
            type: 'question',
            buttons: ['Cancel', 'Remove retained ROM'],
            defaultId: 0,
            cancelId: 0,
            message: 'Remove this retained ROM?',
            detail: 'Its build record and logs stay available. Battery saves are kept separately.'
          })
          if (result.response === 1) {
            await rm(record.artifact.value.retainedPath, { force: true })
            record.artifactRemovedAt = new Date().toISOString()
            record.sequence++
            service.releaseView(record.id)
            await store.save(record)
          }
          break
        }
        case 'verification-copy': {
          if (project.active)
            throw new Error('Wait for the build before making a verification copy')
          await inspectTools(project)
          if (!project.profile) throw new Error(project.tools.detail)
          const copy = (): Promise<string> =>
            createVerificationCopy(project.root, store.root, project.profile!)
          const path = project.quarantine
            ? await project.quarantine.run(copy)
            : await projectWrites.write(project.root, 'Create verification copy', copy)
          return { ...(await workspace(project)), verificationPath: path }
        }
      }
      return workspace(project)
    }
  )
}
export async function shutdownProjectBuilds(): Promise<BuildRecord[]> {
  return service ? service.shutdown() : []
}

/* -------------------------------------------------------------------------- */
/* Play from here                                                             */
/* -------------------------------------------------------------------------- */

function playtestResult(
  started: number,
  value: Partial<PlayFromHereResult> & { message: string }
): PlayFromHereResult {
  return {
    launched: false,
    romPath: null,
    pid: null,
    logTail: '',
    notes: [],
    ...value,
    elapsedMs: Date.now() - started
  }
}

/**
 * A fresh, empty battery save for every playtest, so New Game is the only
 * choice on the menu. Earlier ones are removed unless mGBA still holds them.
 */
async function freshSaveProfile(launcher: EmulatorLauncher, id: string): Promise<string> {
  const base = join(store.projectDirectory(id), 'saves')
  for (const name of await readdir(base).catch(() => [] as string[]))
    if (!existsSync(join(base, name, 'active.json')))
      await rm(join(base, name), { recursive: true, force: true })
  return launcher.createSaveProfile(id, { kind: 'empty' })
}

async function logTail(record: BuildRecord): Promise<string> {
  const read = (path: string): Promise<string> => readFile(path, 'utf8').catch(() => '')
  const text = (await read(record.log.stdoutPath)) + (await read(record.log.stderrPath))
  return text.split('\n').slice(-40).join('\n').trim()
}

/**
 * Play from here on a project: sync a playtest copy that outlives the call,
 * rewrite its new game, and Build & Play it through the one build service.
 *
 * The copy sits under Studio's build storage, never in the project, and keeps
 * its `build/` so the second playtest is incremental. The project is held
 * under the shared write lease only while it is being read.
 */
export async function playProjectFromHere(
  rootPath: string,
  start: PlaytestStart
): Promise<PlayFromHereResult> {
  const started = Date.now()
  const project = await projectFor(rootPath)
  await inspectTools(project)
  if (!project.profile) return playtestResult(started, { message: project.tools.detail })
  if (!project.emulator)
    return playtestResult(started, {
      message: `mGBA is not available, so there is nothing to play on: ${project.tools.emulatorError ?? 'not found'}`
    })
  const sourceProfile = project.profile
  const read = (path: string): Promise<string> => readFile(join(project.root, path), 'utf8')
  const notes: string[] = []
  // The copy has no .git, and expansion's make_tools.mk refuses to build
  // without history unless this file exists — its own documented escape.
  const overrides = new Map<string, string>([['.histignore', '']])
  try {
    overrides.set(
      'src/new_game.c',
      playtestNewGame(project.root, await read('src/new_game.c'), start)
    )
  } catch (error) {
    return playtestResult(started, {
      message: `This project's new game cannot be moved: ${(error as Error).message}`
    })
  }
  const overworld = playtestOverworld(await read('src/overworld.c'))
  if (overworld) overrides.set('src/overworld.c', overworld)
  else notes.push('CB2_NewGame’s truck callback was not found once, so the truck ride may play.')
  const menu = playtestMainMenu(await read('src/main_menu.c'))
  if (menu) overrides.set('src/main_menu.c', menu)
  else notes.push('New Game’s hand-off to Birch was not found once, so his speech plays first.')

  const copy = join(store.root, 'playtest', project.id, 'project')
  try {
    await projectWrites.write(project.root, 'Copy for Play from here', () =>
      syncPlaytestCopy(project.root, copy, sourceProfile.sourcePolicy, overrides)
    )
  } catch (error) {
    return playtestResult(started, {
      message: `The project could not be copied for a playtest: ${String(error)}`
    })
  }
  const identity = await projectIdentity(copy)
  // Earlier playtest ROMs are throwaway; their records stay, as the cache
  // safety checks read them, but the 32 MB images do not.
  for (const old of await store.list(identity.id)) {
    if (old.artifact.kind !== 'retained' || old.artifactRemovedAt) continue
    await rm(old.artifact.value.retainedPath, { force: true })
    old.artifactRemovedAt = new Date().toISOString()
    old.sequence++
    service.releaseView(old.id)
    await store.save(old)
  }
  const saveProfileId = await freshSaveProfile(project.launcher, identity.id)
  const drafts = new ProjectDraftRegistry()
  let record: BuildRecord
  try {
    const handle = await service.start({
      projectRoot: copy,
      profile: await emeraldProfile(copy, environment(project.settings)),
      drafts,
      request: {
        requestId: randomUUID(),
        intent: 'build-and-play',
        // What is saved is what plays; unapplied editor drafts are not in the copy.
        draftChoice: 'build-current-source',
        inventoryRevision: drafts.snapshot().revision,
        saveProfileId
      },
      emulator: { launcher: project.launcher, executable: project.emulator }
    })
    record = await handle.done
  } catch (error) {
    return playtestResult(started, {
      message: `The playtest build could not start: ${String(error)}`,
      notes
    })
  }
  if (record.result !== 'complete') {
    const phase = record.phases.at(-1)?.name ?? ''
    if (
      record.error?.includes('uncertain generated outputs') ||
      (record.result === 'process-failed' && ['tools', 'generated'].includes(phase))
    ) {
      // The build service will not build over outputs a failed or interrupted
      // tools/generated phase may have left. The copy is disposable, so it
      // goes, and the next playtest starts it again.
      await rm(join(store.root, 'playtest', project.id), { recursive: true, force: true })
      await rm(store.projectDirectory(identity.id), { recursive: true, force: true })
    }
    return playtestResult(started, {
      message: `The playtest build failed: ${record.error ?? record.result}`,
      logTail: await logTail(record),
      notes
    })
  }
  // The build service's own source check decides whether this ROM plays, as
  // it does for Build & Play: the project's tools rewriting their inputs with
  // the same bytes is not a source change there any more, so nothing here
  // second-guesses it.
  const attempt = record.launches.at(-1)
  const romPath = record.artifact.kind === 'retained' ? record.artifact.value.retainedPath : null
  if (record.launchBlockedReason || attempt?.process !== 'started')
    return playtestResult(started, {
      message: record.launchBlockedReason ?? `mGBA did not start: ${attempt?.error ?? 'no launch'}`,
      romPath,
      notes
    })
  return playtestResult(started, {
    launched: true,
    message: `Playing ${start.mapId} at (${start.x}, ${start.y}).`,
    romPath,
    pid: attempt.pid ?? null,
    notes
  })
}

let romLauncher: EmulatorLauncher | undefined

/**
 * Play from here on a ROM: the patched image, written to a throwaway file in
 * build storage and opened in mGBA. The open document is never written.
 */
export async function playRomFromHere(
  romPath: string,
  bytes: Uint8Array,
  notes: string[]
): Promise<PlayFromHereResult> {
  const started = Date.now()
  initialize()
  romLauncher ??= new EmulatorLauncher(store, environment({}))
  let executable: string
  try {
    executable = await romLauncher.discover()
  } catch (error) {
    return playtestResult(started, {
      message: `mGBA is not available, so there is nothing to play on: ${String(error)}`,
      notes
    })
  }
  const identity = await projectIdentity(romPath)
  const runs = join(store.root, 'playtest', identity.id, 'runs')
  await rm(runs, { recursive: true, force: true })
  await mkdir(runs, { recursive: true })
  // Canonical, because retention compares real paths (`/var` is `/private/var`).
  const run = join(realpathSync(runs), randomUUID())
  await mkdir(join(run, 'source'), { recursive: true })
  await writeFile(join(run, 'source', 'playtest.gba'), bytes)
  const artifact = await retainArtifact(join(run, 'source'), 'playtest.gba', run, randomUUID())
  const saveProfileId = await freshSaveProfile(romLauncher, identity.id)
  const attempt = await romLauncher.launch(
    identity.id,
    artifact,
    saveProfileId,
    executable,
    () => {}
  )
  return attempt.process === 'started'
    ? playtestResult(started, {
        launched: true,
        message: 'Playing a copy of this ROM from that cell.',
        romPath: artifact.retainedPath,
        pid: attempt.pid ?? null,
        notes
      })
    : playtestResult(started, {
        message: `mGBA did not start: ${attempt.error ?? attempt.process}`,
        romPath: artifact.retainedPath,
        notes
      })
}
