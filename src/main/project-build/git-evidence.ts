import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { BuildRecord } from '../../../packages/contracts/src/project-build'

const execute = promisify(execFile)

export async function observeGit(
  root: string,
  environment: Record<string, string>
): Promise<BuildRecord['git'][number]> {
  const base = {
    capturedAt: new Date().toISOString(),
    attribution: 'observed-unattributed' as const
  }
  const run = async (args: string[]): Promise<string> =>
    (
      await execute('git', ['--no-optional-locks', '-C', root, ...args], {
        shell: false,
        env: environment,
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024
      })
    ).stdout.trimEnd()
  try {
    const repository = await run(['rev-parse', '--show-toplevel'])
    const head = await run(['rev-parse', 'HEAD']).catch(() => undefined)
    const status = await run([
      'status',
      '--porcelain=v2',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all'
    ])
    return { ...base, available: true, root: repository, head, status }
  } catch (error) {
    return { ...base, available: false, error: String(error) }
  }
}
