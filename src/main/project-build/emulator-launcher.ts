import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { LaunchAttempt, RetainedArtifact } from '../../../packages/contracts/src/project-build'
import { verifyRetained } from './artifacts'
import { BuildRecordStore } from './record-store'
import { resolveExecutable } from './profile'

const execute = promisify(execFile)

export class EmulatorLauncher {
  private active = new Map<string, { child: ChildProcess; attempt: LaunchAttempt }>()
  constructor(
    private store: BuildRecordStore,
    private environment: Record<string, string>
  ) {}

  async discover(selection?: string): Promise<string> {
    const candidates = selection
      ? [selection]
      : [
          '/Applications/mGBA.app/Contents/MacOS/mGBA',
          join(this.environment.HOME, 'Applications/mGBA.app/Contents/MacOS/mGBA'),
          'mgba'
        ]
    for (const candidate of candidates) {
      try {
        const executable = await resolveExecutable(candidate, this.environment.PATH)
        const options = {
          shell: false as const,
          env: this.environment,
          timeout: 10_000,
          maxBuffer: 64 * 1024
        }
        const version = await execute(executable, ['--version'], options)
        if (!/\b0\.10\.5\b/.test(version.stdout + version.stderr))
          throw new Error('This build profile has only verified mGBA 0.10.5')
        const help = await execute(executable, ['--help'], options)
        if (!/-C/.test(help.stdout + help.stderr))
          throw new Error('mGBA does not expose the measured configuration interface')
        return executable
      } catch (error) {
        if (selection) throw error
      }
    }
    throw new Error('Select a supported mGBA 0.10.5 executable')
  }

  async createSaveProfile(
    projectId: string,
    choice: { kind: 'empty' } | { kind: 'copy'; sourcePath: string }
  ): Promise<string> {
    const id = randomUUID()
    const directory = join(this.store.projectDirectory(projectId), 'saves', id)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      if (choice.kind === 'copy') {
        if (!(await lstat(choice.sourcePath)).isFile())
          throw new Error('Save import requires a regular file')
        await copyFile(choice.sourcePath, join(directory, 'game.sav'), constants.COPYFILE_EXCL)
        const [original, copied] = await Promise.all([
          readFile(choice.sourcePath),
          readFile(join(directory, 'game.sav'))
        ])
        if (!original.equals(copied)) throw new Error('Battery save changed while copying')
      }
      await mkdir(join(directory, 'states'))
      await writeFile(join(directory, 'portable.ini'), '', { flag: 'wx', mode: 0o600 })
      await writeFile(
        join(directory, 'profile.json'),
        JSON.stringify({
          id,
          projectId,
          createdAt: new Date().toISOString(),
          initialSave: choice.kind
        }),
        { flag: 'wx', mode: 0o600 }
      )
      return id
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      throw error
    }
  }

  async launch(
    projectId: string,
    artifact: RetainedArtifact,
    saveProfileId: string,
    executable: string,
    changed: (attempt: LaunchAttempt) => void | Promise<void>,
    beforeSpawn: () => Promise<void> = async () => {}
  ): Promise<LaunchAttempt> {
    z.string().uuid().parse(saveProfileId)
    await verifyRetained(artifact)
    const directory = join(this.store.projectDirectory(projectId), 'saves', saveProfileId)
    const profile = JSON.parse(await readFile(join(directory, 'profile.json'), 'utf8'))
    if (profile.id !== saveProfileId || profile.projectId !== projectId)
      throw new Error('Save profile identity mismatch')
    const key = `${projectId}/${saveProfileId}`
    if (this.active.has(key)) throw new Error('The selected battery save is already in use')
    // Exclusive disk marker also refuses uncertain ownership after a Studio restart.
    // Never kill an old PID or silently take over a possibly writable save.
    const marker = join(directory, 'active.json')
    const claim = await open(marker, 'wx', 0o600).catch(() => {
      throw new Error('Save profile is in use or needs ownership recovery')
    })
    const attempt: LaunchAttempt = {
      id: randomUUID(),
      artifactSha256: artifact.sha256,
      saveProfileId,
      requestedAt: new Date().toISOString(),
      executable,
      cwd: directory,
      args: [
        '-C',
        'autoload=0',
        '-C',
        'autosave=0',
        '-C',
        `savegamePath=${directory}`,
        '-C',
        `savestatePath=${join(directory, 'states')}`,
        artifact.retainedPath
      ],
      process: 'requested',
      romLoad: 'unverified',
      saveBehavior: 'selected-battery-profile-no-save-state'
    }
    try {
      await claim.writeFile(JSON.stringify({ attemptId: attempt.id, buildId: artifact.buildId }))
      await claim.sync()
    } catch (error) {
      await claim.close()
      await rm(marker, { force: true })
      throw error
    }
    await claim.close()
    try {
      await changed(structuredClone(attempt))
      await beforeSpawn()
    } catch (error) {
      attempt.process = 'failed'
      attempt.error = String(error)
      await rm(marker, { force: true })
      await changed(structuredClone(attempt))
      throw error
    }
    const notify = (): void => {
      Promise.resolve(changed(structuredClone(attempt))).catch(() => {
        /* durable record error is reported by the service */
      })
    }
    return new Promise<LaunchAttempt>((resolve) => {
      const child = spawn(executable, attempt.args, {
        cwd: directory,
        env: this.environment,
        shell: false,
        detached: true,
        stdio: 'ignore'
      })
      this.active.set(key, { child, attempt })
      child.once('spawn', () => {
        attempt.process = 'started'
        attempt.pid = child.pid
        attempt.startedAt = new Date().toISOString()
        child.unref()
        notify()
        resolve(structuredClone(attempt))
      })
      child.once('error', (error) => {
        attempt.process = 'failed'
        attempt.error = error.message
      })
      child.once('close', (code, signal) => {
        attempt.process = attempt.process === 'failed' ? 'failed' : 'exited'
        attempt.exitedAt = new Date().toISOString()
        attempt.exitCode = code
        attempt.signal = signal
        // The profile stays reserved until its exact owned process has exited.
        void rm(marker, { force: true })
          .then(() => {
            this.active.delete(key)
            notify()
            resolve(structuredClone(attempt))
          })
          .catch((error) => {
            attempt.error = `Save ownership cleanup failed: ${String(error)}`
            notify()
            resolve(structuredClone(attempt))
          })
      })
    })
  }
}
