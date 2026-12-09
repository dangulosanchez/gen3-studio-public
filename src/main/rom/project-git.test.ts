import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { commitProjectChanges, readProjectGit, ProjectGitError } from './project-git'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Committing what the app wrote, against a git repository made here.
 *
 * Deliberately not the user's project: this commits, and a test that commits
 * into somebody's hack is a test that rewrites their history. Everything the
 * module needs of a session is its `rootPath`, so a stand-in is honest.
 */
const git = (root: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trimEnd()

describe('a project’s git repository', () => {
  let root: string
  const session = (): ExpansionDocumentSession => ({ rootPath: root }) as ExpansionDocumentSession

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gen3-git-'))
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['config', 'user.email', 'test@example.com'])
    git(root, ['config', 'user.name', 'Test'])
    mkdirSync(join(root, 'data/maps/ExampleTown'), { recursive: true })
    writeFileSync(join(root, 'data/maps/ExampleTown/map.json'), '{}\n', 'utf8')
    writeFileSync(join(root, 'notes.txt'), 'mine\n', 'utf8')
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'Initial'])
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reports the branch, the last message, and what git can see', async () => {
    writeFileSync(join(root, 'data/maps/ExampleTown/map.json'), '{"x":1}\n', 'utf8')
    const view = await readProjectGit(session(), [
      { path: 'data/maps/ExampleTown/map.json', reason: 'Example Town person 3 says something' }
    ])

    expect(view.available).toBe(true)
    expect(view.branch).toBe('main')
    expect(view.headSubject).toBe('Initial')
    expect(view.interrupted).toBe('')
    expect(view.changed.map((entry) => entry.path)).toContain('data/maps/ExampleTown/map.json')
    expect(view.touched).toEqual([
      {
        path: 'data/maps/ExampleTown/map.json',
        reasons: ['Example Town person 3 says something']
      }
    ])
  })

  it('does not offer a file whose write changed nothing', async () => {
    // The plan ran and matched what was already there. Offering it would make
    // an empty commit, which says something happened when nothing did.
    const view = await readProjectGit(session(), [
      { path: 'data/maps/ExampleTown/map.json', reason: 'Set it to what it already was' }
    ])
    expect(view.touched).toEqual([])
  })

  it('commits only what it was given, leaving hand edits alone', async () => {
    writeFileSync(join(root, 'data/maps/ExampleTown/map.json'), '{"x":1}\n', 'utf8')
    writeFileSync(join(root, 'notes.txt'), 'mine, still being written\n', 'utf8')

    const result = await commitProjectChanges(session(), {
      sessionId: 'x',
      paths: ['data/maps/ExampleTown/map.json'],
      message: 'Example Town person 3 says something'
    })
    expect(result.files).toBe(1)
    expect(result.subject).toBe('Example Town person 3 says something')
    expect(git(root, ['log', '-1', '--format=%s'])).toBe('Example Town person 3 says something')

    // The file nobody named is untouched and still dirty — a decomp project
    // holds work from an editor and from Porymap, and sweeping it into a
    // commit about dialogue is how a history becomes worthless.
    expect(git(root, ['show', '--name-only', '--format=', 'HEAD'])).toBe(
      'data/maps/ExampleTown/map.json'
    )
    expect(git(root, ['status', '--porcelain'])).toContain('notes.txt')
  })

  it('commits only what it was given even when something else is staged', async () => {
    writeFileSync(join(root, 'data/maps/ExampleTown/map.json'), '{"x":1}\n', 'utf8')
    writeFileSync(join(root, 'notes.txt'), 'staged by hand\n', 'utf8')
    git(root, ['add', 'notes.txt'])

    await commitProjectChanges(session(), {
      sessionId: 'x',
      paths: ['data/maps/ExampleTown/map.json'],
      message: 'Only the map'
    })
    // Somebody else's staged work is not ours to commit.
    expect(git(root, ['show', '--name-only', '--format=', 'HEAD'])).toBe(
      'data/maps/ExampleTown/map.json'
    )
    expect(git(root, ['diff', '--cached', '--name-only'])).toBe('notes.txt')
  })

  it('refuses mid-merge rather than landing a commit somewhere unexpected', async () => {
    writeFileSync(join(root, '.git/MERGE_HEAD'), 'deadbeef\n', 'utf8')
    await expect(
      commitProjectChanges(session(), {
        sessionId: 'x',
        paths: ['data/maps/ExampleTown/map.json'],
        message: 'nope'
      })
    ).rejects.toThrow(/middle of a merge/u)
  })

  it('refuses an empty message and an empty list', async () => {
    await expect(
      commitProjectChanges(session(), { sessionId: 'x', paths: ['a'], message: '   ' })
    ).rejects.toThrow(ProjectGitError)
    await expect(
      commitProjectChanges(session(), { sessionId: 'x', paths: [], message: 'hi' })
    ).rejects.toThrow(/Nothing was chosen/u)
  })

  it('says so, rather than throwing, when there is no repository at all', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'gen3-nogit-'))
    try {
      const view = await readProjectGit({ rootPath: bare } as ExpansionDocumentSession, [])
      expect(view.available).toBe(false)
      expect(view.reason).toMatch(/not in a git repository/u)
      expect(existsSync(join(bare, '.git'))).toBe(false)
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })
})
