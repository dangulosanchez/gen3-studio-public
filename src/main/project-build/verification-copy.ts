import { appendFile, copyFile, lstat, mkdir, mkdtemp, readdir, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { captureSource, excluded, inside } from './source-state'
import type { BuildProfile } from './profile'

/** Copy regular source inputs, including ignored/untracked files. Never clean a live checkout. */
export async function createVerificationCopy(
  root: string,
  storage: string,
  profile: BuildProfile
): Promise<string> {
  if (root === storage || inside(root, storage))
    throw new Error('Verification storage must be outside the source project')
  await mkdir(join(storage, 'verification'), { recursive: true })
  const base = await mkdtemp(join(storage, 'verification', 'emerald-'))
  const before = await captureSource(root, profile.sourcePolicy, join(base, 'original-before.json'))
  if (before.reference.issues.length) throw new Error(before.reference.issues.join('\n'))
  const destination = join(base, 'project')
  await mkdir(destination)
  async function copy(relative: string): Promise<void> {
    if (excluded(relative, profile.sourcePolicy)) return
    const source = join(root, relative)
    const stat = await lstat(source)
    if (stat.isSymbolicLink()) throw new Error(`Verification copy refuses symlink: ${relative}`)
    if (stat.isDirectory()) {
      await mkdir(join(destination, relative), { recursive: true })
      for (const name of await readdir(source)) await copy(relative ? `${relative}/${name}` : name)
    } else if (stat.isFile()) {
      await copyFile(source, join(destination, relative))
      await chmod(join(destination, relative), stat.mode & 0o777)
    } else throw new Error(`Verification copy refuses special input: ${relative}`)
  }
  await copy('')
  const after = await captureSource(root, profile.sourcePolicy, join(base, 'original-after.json'))
  const copied = await captureSource(destination, profile.sourcePolicy, join(base, 'copy.json'))
  if (
    after.reference.issues.length ||
    copied.reference.issues.length ||
    before.reference.digest !== after.reference.digest ||
    before.reference.digest !== copied.reference.digest
  )
    throw new Error(
      'Source changed during copying. The partial copy was kept for inspection; create another copy.'
    )
  // The copy has no .git by design, and expansion's check_history.sh stops
  // make_tools.mk without history unless this file exists — its own escape.
  // Added after the comparison, and only when the project has none.
  await appendFile(join(destination, '.histignore'), '')
  return destination
}
