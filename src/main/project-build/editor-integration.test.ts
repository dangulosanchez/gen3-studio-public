import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planPoryFileWrite } from '@gen3/expansion'
import { ExpansionDocumentSession } from '../rom/expansion-sessions'
import { commitMapImport } from '../rom/expansion-import'
import { commitMapUpdate } from '../rom/expansion-map-update'
import { commitTrainerImport } from '../rom/expansion-trainer-import'
import { commitEncounterImport } from '../rom/expansion-encounter-import'
import { commitScriptImport } from '../rom/expansion-script-import'
import { projectIdentity, projectWrites, ProjectDraftRegistry } from './coordination'
import { createVerificationCopy } from './verification-copy'
import type { BuildProfile } from './profile'
import { projectBuildCommandSchema } from '../../../packages/contracts/src/project-build-api'

const temporary: string[] = []
afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})
async function fixture(): Promise<{
  root: string
  base: string
  session: ExpansionDocumentSession
}> {
  const base = await mkdtemp(join(tmpdir(), 'studio-build-editors-'))
  temporary.push(base)
  const root = join(base, 'source with spaces')
  for (const path of [
    'include/constants',
    'data/maps/Test',
    'data/layouts',
    'data/tilesets',
    'src/data'
  ])
    await mkdir(join(root, path), { recursive: true })
  await writeFile(
    join(root, 'include/constants/expansion.h'),
    '#define EXPANSION_VERSION_MAJOR 1\n#define EXPANSION_VERSION_MINOR 0\n#define EXPANSION_VERSION_PATCH 0\n'
  )
  for (const path of [
    'data/maps/map_groups.json',
    'data/layouts/layouts.json',
    'src/data/wild_encounters.json'
  ])
    await writeFile(join(root, path), '{}')
  await writeFile(join(root, 'Makefile'), '')
  await writeFile(join(root, 'data/maps/Test/scripts.pory'), 'original\n')
  return { root, base, session: ExpansionDocumentSession.open(root) }
}
describe('editor and build ownership', () => {
  it('blocks Apply, undo, redo and direct imports before they can change files or history', async () => {
    const { root, session } = await fixture()
    const path = join(root, 'data/maps/Test/scripts.pory')
    const plan = planPoryFileWrite(root, 'Test', 'changed\n', 'test change')
    session.stage('reviewed', plan)
    const lease = projectWrites.acquire((await projectIdentity(root)).root, 'running build')
    try {
      for (const operation of [
        () => session.applyStaged('reviewed'),
        () => session.undo(),
        () => session.redo(),
        () => commitMapImport('', session, {} as never, {}),
        () => commitMapUpdate('', session, {} as never),
        () => commitTrainerImport(session, {} as never),
        () => commitEncounterImport(session, {} as never),
        () => commitScriptImport({ maps: [{ pory: plan, mapJson: null }] } as never)
      ])
        expect(operation).toThrow('owned by running build')
      expect(session.hasStaged('reviewed')).toBe(true)
      expect(session.undoDepth).toBe(0)
      expect(await readFile(path, 'utf8')).toBe('original\n')
      lease.run(() => expect(session.applyStaged('reviewed')).toBe(true))
      expect(await readFile(path, 'utf8')).toBe('changed\n')
      expect(session.undoDepth).toBe(1)
      expect(() => session.undo()).toThrow('owned by running build')
      expect(session.undoDepth).toBe(1)
    } finally {
      lease.release()
    }
    session.undo()
    expect(await readFile(path, 'utf8')).toBe('original\n')
    session.redo()
    expect(await readFile(path, 'utf8')).toBe('changed\n')
  })
  it('guards an export into an open source tree through a symlinked destination', async () => {
    const { root, base, session } = await fixture()
    const alias = join(base, 'alias')
    await symlink(root, alias)
    const lease = projectWrites.acquire(session.rootPath, 'running build')
    try {
      await expect(
        projectWrites.destination(join(alias, 'new-source.txt'), () =>
          writeFile(join(alias, 'new-source.txt'), 'should not land')
        )
      ).rejects.toThrow('owned by running build')
      await expect(lstat(join(root, 'new-source.txt'))).rejects.toThrow()
    } finally {
      lease.release()
    }
  })

  it('holds an async writer lease across awaits and canonical aliases', async () => {
    const { root, base, session } = await fixture()
    const alias = join(base, 'alias')
    await symlink(root, alias)
    let release!: () => void
    const pause = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const ready = new Promise<void>((resolve) => {
      entered = resolve
    })
    const writing = projectWrites.write(alias, 'import', async () => {
      entered()
      await pause
      session.apply(planPoryFileWrite(root, 'Test', 'imported', 'import'))
    })
    await ready
    expect(() => projectWrites.acquire(session.rootPath, 'build')).toThrow('owned by import')
    release()
    await writing
    const lease = projectWrites.acquire(session.rootPath, 'build')
    lease.release()
  })
  it('keeps a disconnected window unknown, and removes only explicitly closed windows', () => {
    const drafts = new ProjectDraftRegistry()
    drafts.registerWindow('one')
    drafts.registerWindow('two')
    drafts.setWindowCoverage('one', true)
    drafts.setWindowCoverage('two', true)
    drafts.report({
      id: 'two',
      windowId: 'two',
      editorId: 'species',
      revision: '1',
      state: 'reviewed',
      planIds: ['preview']
    })
    drafts.disconnectWindow('two')
    expect(drafts.snapshot().complete).toBe(false)
    expect(drafts.snapshot().participants[0].state).toBe('unknown')
    drafts.closeWindow('two')
    expect(drafts.snapshot()).toMatchObject({ complete: true, participants: [] })
  })
  it('copies source inputs without build outputs, hardlinks, or changes to the original', async () => {
    const { root, base } = await fixture()
    await mkdir(join(root, 'build'))
    await writeFile(join(root, 'build', 'cached.o'), 'cached')
    await writeFile(join(root, 'pokeemerald.gba'), 'old ROM')
    await writeFile(join(root, '.ignored-input'), 'ignored but needed')
    const profile = {
      sourcePolicy: {
        excludedDirectories: ['build', '.git'],
        generatedFiles: ['pokeemerald.gba'],
        coverage: 'fixture'
      }
    } as BuildProfile
    const copied = await createVerificationCopy(root, join(base, 'storage'), profile)
    expect(await readFile(join(copied, '.ignored-input'), 'utf8')).toBe('ignored but needed')
    expect((await lstat(join(copied, '.ignored-input'))).nlink).toBe(1)
    await expect(lstat(join(copied, 'pokeemerald.gba'))).rejects.toThrow()
    await expect(lstat(join(copied, 'build'))).rejects.toThrow()
    expect(await readFile(join(root, 'pokeemerald.gba'), 'utf8')).toBe('old ROM')
    await symlink(join(base, 'outside'), join(root, 'external-input'))
    await expect(createVerificationCopy(root, join(base, 'storage'), profile)).rejects.toThrow(
      'symlink'
    )
  })
  it('rejects executable, command and path injection at the build bridge', () => {
    const command = {
      kind: 'start',
      sessionId: crypto.randomUUID(),
      request: {
        requestId: crypto.randomUUID(),
        intent: 'build',
        draftChoice: 'none',
        inventoryRevision: '1'
      }
    }
    expect(projectBuildCommandSchema.safeParse(command).success).toBe(true)
    expect(
      projectBuildCommandSchema.safeParse({ ...command, projectRoot: '/elsewhere' }).success
    ).toBe(false)
    expect(
      projectBuildCommandSchema.safeParse({
        ...command,
        request: { ...command.request, executable: '/bin/sh', args: ['-c', 'echo bad'] }
      }).success
    ).toBe(false)
  })
})
