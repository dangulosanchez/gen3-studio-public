import { projectWrites } from '../project-build/coordination'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { savedRomSchema, type SavedRom } from '@gen3/contracts'
import type { RomDocumentSession } from './document-sessions'

/**
 * Writes the session to its user-chosen working copy and remembers that path.
 *
 * The temporary file lives beside the destination so the final rename stays on
 * one filesystem. Writing over the file that was opened is refused *by default*
 * here and in the session, so no caller can turn Save into source overwrite by
 * accident.
 *
 * `allowSourceOverwrite` is the deliberate exception, and it exists because the
 * default is wrong for the person this tool is for. A hacker iterating on their
 * own ROM opens `example.gba`, edits, and presses Save expecting to save. The
 * Save and Save As handlers pass it because both came from the user asking to
 * write; the guard stays on for everything else, so no other code path can turn
 * a write into a source overwrite by accident.
 *
 * **A save writes the whole image**, because that is what a session holds: the
 * ROM as it was when opened, plus every change since. That is fine while this
 * tool is the only thing writing the file, and silently destructive the moment
 * it is not — a script, a patcher, or a second window edits the same ROM, and
 * the next Save here puts back the megabytes this session has been holding
 * since it opened, including over the other edit. Nothing warns, because from
 * the session's point of view nothing went wrong.
 *
 * So the file is read back and fingerprinted before it is replaced. If it does
 * not match what this session last read or wrote, the save is refused and says
 * what to do about it. Refusing costs a reload; not refusing costs work nobody
 * can see is missing until much later.
 */

/** Cheap enough on 32 MB to run on every save, strong enough to be conclusive. */
async function fingerprint(filePath: string): Promise<string | null> {
  try {
    return createHash('sha256')
      .update(await readFile(filePath))
      .digest('hex')
  } catch {
    // No file yet is not a conflict — Save As to a new path is the ordinary
    // case, and a path that cannot be read will fail loudly at the write.
    return null
  }
}
export async function saveRomSessionTo(
  session: RomDocumentSession,
  filePath: string,
  options: { readonly allowSourceOverwrite?: boolean; readonly force?: boolean } = {}
): Promise<SavedRom> {
  return projectWrites.destination(filePath, async () => {
    const overwritesSource = resolve(filePath) === resolve(session.filePath)
    if (overwritesSource && options.allowSourceOverwrite !== true) {
      throw new Error('Choose a new file name; Gen III Studio will not overwrite the source ROM')
    }

    const onDisk = await fingerprint(filePath)
    const known = session.knownFileFingerprint(filePath)
    if (onDisk !== null && known !== null && onDisk !== known && options.force !== true) {
      throw new Error(
        `${basename(filePath)} has changed since this ROM was opened — something else has ` +
          "written to it. Saving now would replace those changes with this session's copy of " +
          'the whole ROM, including every part of it you have not touched. Open the file again ' +
          'to pick up the other changes, or save this session to a new name.'
      )
    }

    const temporaryPath = `${filePath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporaryPath, session.image.exportBytes(), { flag: 'wx' })
      await rename(temporaryPath, filePath)
    } catch (cause) {
      await unlink(temporaryPath).catch(() => undefined)
      throw cause
    }

    session.markSaved(filePath, { allowSourceOverwrite: overwritesSource })
    // Fingerprint what was actually written rather than what was meant to be, so
    // the next save compares against the bytes on disk and not an assumption.
    session.rememberFileFingerprint(filePath, await fingerprint(filePath))
    return savedRomSchema.parse({ filePath, fileName: basename(filePath) })
  })
}
