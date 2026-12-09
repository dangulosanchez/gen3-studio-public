import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ChangeSetBuilder } from '@gen3/operations'
import { RomDocumentSession } from './document-sessions'
import { saveRomSessionTo } from './save-rom'

const temporaryDirectories: string[] = []

async function fixture(): Promise<{
  directory: string
  sourcePath: string
  outputPath: string
  session: RomDocumentSession
}> {
  const directory = await mkdtemp(join(tmpdir(), 'gen3-studio-save-'))
  temporaryDirectories.push(directory)
  const sourcePath = join(directory, 'source.gba')
  const outputPath = join(directory, 'working.gba')
  const bytes = Uint8Array.of(0, 1, 2, 3)
  await writeFile(sourcePath, bytes)
  return { directory, sourcePath, outputPath, session: new RomDocumentSession(sourcePath, bytes) }
}

function applyByte(session: RomDocumentSession, offset: number, value: number): void {
  const changeSet = new ChangeSetBuilder(session.image, 'Test save')
    .patch(offset, Uint8Array.of(value), 'test')
    .build()
  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  session.applyChangeSet(changeSet.id)
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  )
})

describe('saving a working ROM copy', () => {
  it('writes the candidate, leaves the source untouched, and records the destination', async () => {
    const { sourcePath, outputPath, session } = await fixture()
    applyByte(session, 1, 0xaa)

    const saved = await saveRomSessionTo(session, outputPath)

    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([0, 1, 2, 3])
    expect([...new Uint8Array(await readFile(outputPath))]).toEqual([0, 0xaa, 2, 3])
    expect(saved).toEqual({ filePath: outputPath, fileName: 'working.gba' })
    expect(session.savePath).toBe(outputPath)
    expect(session.hasUnsavedChanges).toBe(false)
  })

  it('updates the remembered working copy on a later save', async () => {
    const { outputPath, session } = await fixture()
    applyByte(session, 1, 0xaa)
    await saveRomSessionTo(session, outputPath)
    applyByte(session, 2, 0xbb)

    await saveRomSessionTo(session, session.savePath!)

    expect([...new Uint8Array(await readFile(outputPath))]).toEqual([0, 0xaa, 0xbb, 3])
    expect(session.hasUnsavedChanges).toBe(false)
  })

  it('refuses to overwrite the source ROM', async () => {
    const { sourcePath, session } = await fixture()
    applyByte(session, 1, 0xaa)

    await expect(saveRomSessionTo(session, sourcePath)).rejects.toThrow('not overwrite the source')
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([0, 1, 2, 3])
    expect(session.hasUnsavedChanges).toBe(true)
  })

  it('overwrites the opened file when that was explicitly confirmed', async () => {
    // The guard is a confirmation, not a wall: a hacker iterating on their own
    // ROM opens it, edits, and presses Save expecting to save. Only the save
    // dialog may pass this flag, and only after asking.
    const { sourcePath, session } = await fixture()
    applyByte(session, 1, 0xaa)

    const saved = await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })

    expect(saved.filePath).toBe(sourcePath)
    expect([...new Uint8Array(await readFile(sourcePath))]).toEqual([0, 0xaa, 2, 3])
    expect(session.savePath).toBe(sourcePath)
    expect(session.hasUnsavedChanges).toBe(false)
  })
})

describe('a file something else has written', () => {
  /**
   * The failure this guards against took a whole session's scripted work with
   * it, twice, and left no sign: a harness wrote to the ROM, the studio still
   * held the image it opened, and the next save put every byte of that image
   * back — over the harness's changes, in parts of the ROM the person saving
   * had never opened.
   */
  it('is refused rather than replaced with the session image', async () => {
    const { sourcePath, session } = await fixture()
    applyByte(session, 0, 0xaa)
    await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })

    // Something else edits the ROM: a harness, a patcher, a second window.
    await writeFile(sourcePath, Uint8Array.of(0xaa, 0x99, 2, 3))

    applyByte(session, 3, 0xbb)
    await expect(
      saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })
    ).rejects.toThrow(/has changed since this ROM was opened/u)

    // And the other edit is still there, which is the whole point.
    expect([...(await readFile(sourcePath))]).toStrictEqual([0xaa, 0x99, 2, 3])
  })

  it('saves normally when nothing else has touched it', async () => {
    const { sourcePath, session } = await fixture()
    applyByte(session, 0, 0xaa)
    await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })
    applyByte(session, 1, 0xbb)
    await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })
    expect([...(await readFile(sourcePath))]).toStrictEqual([0xaa, 0xbb, 2, 3])
  })

  it('lets a save through to a path it has never seen', async () => {
    const { outputPath, session } = await fixture()
    await writeFile(outputPath, Uint8Array.of(9, 9, 9, 9))
    applyByte(session, 0, 0xaa)
    // No fingerprint for this path means no basis to judge, not a conflict.
    await expect(saveRomSessionTo(session, outputPath)).resolves.toBeDefined()
  })

  it('can be overridden deliberately', async () => {
    const { sourcePath, session } = await fixture()
    await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true })
    await writeFile(sourcePath, Uint8Array.of(7, 7, 7, 7))
    applyByte(session, 0, 0xcc)
    await saveRomSessionTo(session, sourcePath, { allowSourceOverwrite: true, force: true })
    expect([...(await readFile(sourcePath))]).toStrictEqual([0xcc, 1, 2, 3])
  })
})
