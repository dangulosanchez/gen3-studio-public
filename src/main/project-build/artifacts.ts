import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RetainedArtifact } from '../../../packages/contracts/src/project-build'
import { inside, sha256 } from './source-state'

export function validateGba(bytes: Buffer): void {
  if (bytes.length < 192 || bytes.length > 32 * 1024 * 1024 || bytes[0xb2] !== 0x96)
    throw new Error('Output is not a plausible GBA ROM')
  let checksum = 0
  for (let i = 0xa0; i <= 0xbc; i++) checksum = (checksum - bytes[i]) & 0xff
  checksum = (checksum - 0x19) & 0xff
  if (bytes[0xbd] !== checksum) throw new Error('GBA header checksum does not match')
}

export async function readCandidate(
  root: string,
  output: string
): Promise<{ bytes: Buffer; path: string }> {
  const path = join(root, output)
  if (!inside(root, path) || !inside(root, await realpath(path)) || !(await lstat(path)).isFile())
    throw new Error('Build output must be a regular file inside the project')
  const before = await lstat(path)
  const bytes = await readFile(path)
  const after = await lstat(path)
  if (
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs
  )
    throw new Error('Build output changed while being validated')
  validateGba(bytes)
  return { bytes, path }
}

export async function retainArtifact(
  root: string,
  output: string,
  buildDirectory: string,
  buildId: string
): Promise<RetainedArtifact> {
  const candidate = await readCandidate(root, output)
  const staging = join(buildDirectory, 'artifact.staging')
  const published = join(buildDirectory, 'artifact')
  await mkdir(staging, { mode: 0o700 })
  try {
    const retained = join(staging, 'game.gba')
    await copyFile(candidate.path, retained, constants.COPYFILE_EXCL)
    const copied = await readFile(retained)
    const after = await readCandidate(root, output)
    const hash = sha256(candidate.bytes)
    if (sha256(copied) !== hash || sha256(after.bytes) !== hash)
      throw new Error('Build output changed during retention')
    const artifact: RetainedArtifact = {
      buildId,
      originalPath: candidate.path,
      retainedPath: join(published, 'game.gba'),
      sha256: hash,
      size: copied.length,
      validation: 'gba-header-checksum',
      provenance: 'checked-make-phases',
      retainedAt: new Date().toISOString()
    }
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(artifact, null, 2), {
      flag: 'wx',
      mode: 0o600
    })
    await rename(staging, published)
    return artifact
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export async function verifyRetained(artifact: RetainedArtifact): Promise<void> {
  if (!(await lstat(artifact.retainedPath)).isFile())
    throw new Error('Retained ROM is not a regular file')
  const bytes = await readFile(artifact.retainedPath)
  validateGba(bytes)
  if (bytes.length !== artifact.size || sha256(bytes) !== artifact.sha256)
    throw new Error('Retained ROM identity changed')
}
