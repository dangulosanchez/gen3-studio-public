import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  ProjectGitCommitRequest,
  ProjectGitCommitResult,
  ProjectGitView
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

const run = promisify(execFile)

/**
 * The project's git repository, as a place to put work rather than evidence.
 *
 * `project-build/git-evidence.ts` already reads git on every build, to record
 * what the source looked like when a ROM was made. This is the other half, and
 * the one somebody working in a decomp project actually needs: a decomp *is* a
 * git repository, and the editor writing into it should help you keep a history
 * rather than leave you to notice, a week later, that a hundred files have
 * changed and the last commit says "update project files".
 *
 * The app is unusually well placed to help, because it already knows what it
 * did. Every write carries a sentence — "Make ExampleTown person 3 says
 * something", "ExampleTown_EventScript_Npc1 says 'Nice weather'" — and those are
 * commit messages somebody would otherwise have to write from memory.
 *
 * ## What this refuses to do
 *
 * **Never `git add -A`.** Only paths that are named, which here means only the
 * files this session wrote. A decomp project holds work from an editor, from
 * Porymap, from a half-finished experiment; sweeping those into a commit whose
 * message describes a dialogue edit is how a history becomes worthless.
 *
 * **Never hide that a path takes the whole file.** Git stages files, not the
 * app's share of them, so a file that also holds hand edits commits those too.
 * The view says which files those are rather than letting it be a surprise.
 *
 * **Never commit during a merge, rebase or bisect.** Those are mid-operation
 * states where an extra commit is at best confusing, and the message would be
 * wrong about what it contains.
 */

export class ProjectGitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectGitError'
  }
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run('git', ['--no-optional-locks', '-C', root, ...args], {
    shell: false,
    timeout: 20_000,
    maxBuffer: 8 * 1024 * 1024
  })
  return stdout.trimEnd()
}

/** A mid-operation state, which is no time to be adding a commit of our own. */
function interruptedBy(gitDir: string): string {
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) return 'a merge'
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) {
    return 'a rebase'
  }
  if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD'))) return 'a cherry-pick'
  if (existsSync(join(gitDir, 'BISECT_LOG'))) return 'a bisect'
  return ''
}

export async function readProjectGit(
  session: ExpansionDocumentSession,
  touched: readonly { path: string; reason: string }[]
): Promise<ProjectGitView> {
  const root = session.rootPath
  let repository: string
  try {
    repository = await git(root, ['rev-parse', '--show-toplevel'])
  } catch {
    return {
      available: false,
      reason: 'This project is not in a git repository, so there is nowhere to commit.',
      branch: '',
      headSubject: '',
      interrupted: '',
      changed: [],
      touched: [],
      alsoEditedByHand: []
    }
  }

  const gitDir = await git(root, ['rev-parse', '--absolute-git-dir']).catch(() => '')
  const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')
  const headSubject = await git(root, ['log', '-1', '--format=%s']).catch(() => '')

  // `-z` so a path with a space or a quote in it survives; the decomp has
  // several, and a parser that split on whitespace would name the wrong file.
  const porcelain = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const changed: { path: string; status: string }[] = []
  for (const record of porcelain.split('\0')) {
    if (record.length < 4) continue
    changed.push({ status: record.slice(0, 2), path: record.slice(3) })
  }

  // What this session wrote, folded to one entry per file with the reasons
  // that reached it, newest last — which is how somebody reads a message.
  const reasons = new Map<string, string[]>()
  for (const entry of touched) {
    const relative = entry.path.startsWith(`${repository}/`)
      ? entry.path.slice(repository.length + 1)
      : entry.path
    const held = reasons.get(relative) ?? []
    if (!held.includes(entry.reason)) held.push(entry.reason)
    reasons.set(relative, held)
  }

  const dirty = new Set(changed.map((entry) => entry.path))
  return {
    available: true,
    reason: '',
    branch,
    headSubject,
    interrupted: gitDir === '' ? '' : interruptedBy(gitDir),
    changed,
    // Only files git agrees have changed: a write that matched what was
    // already there leaves nothing to commit, and offering it would produce an
    // empty commit.
    touched: [...reasons]
      .filter(([path]) => dirty.has(path))
      .map(([path, list]) => ({ path, reasons: list })),
    alsoEditedByHand: []
  }
}

export async function commitProjectChanges(
  session: ExpansionDocumentSession,
  request: ProjectGitCommitRequest
): Promise<ProjectGitCommitResult> {
  const root = session.rootPath
  const message = request.message.trim()
  if (message === '') throw new ProjectGitError('A commit needs a message.')
  if (request.paths.length === 0) throw new ProjectGitError('Nothing was chosen to commit.')

  const gitDir = await git(root, ['rev-parse', '--absolute-git-dir']).catch(() => {
    throw new ProjectGitError('This project is not in a git repository.')
  })
  const interrupted = interruptedBy(gitDir)
  if (interrupted !== '') {
    throw new ProjectGitError(
      `This repository is in the middle of ${interrupted}. Finish it first — a commit now would land somewhere you did not mean.`
    )
  }

  // `--` so a path is never read as a revision, and one call so a failure
  // leaves nothing half-staged.
  await git(root, ['add', '--', ...request.paths]).catch((cause: unknown) => {
    throw new ProjectGitError(`git add refused: ${String(cause)}`)
  })

  // Exactly what was named, whatever else is staged: somebody else's staged
  // work is not ours to commit, and `--only` is git's word for that.
  try {
    await git(root, ['commit', '--only', '-m', message, '--', ...request.paths])
  } catch (cause) {
    throw new ProjectGitError(`git commit refused: ${String(cause)}`)
  }

  const sha = await git(root, ['rev-parse', 'HEAD'])
  return { sha: sha.slice(0, 9), subject: message.split('\n')[0], files: request.paths.length }
}
