import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The last few ROMs, remembered between runs.
 *
 * The one thing an application menu can offer that no amount of in-app
 * navigation can: this is a tool people open against the same two or three
 * `.gba` files every day, and every session began by walking a file picker to
 * the same directory.
 *
 * Kept beside the app's own settings rather than in a project sidecar, because
 * it is about this *machine*, not about any one hack. A path that has since
 * been moved or deleted is dropped on read rather than offered and then failing
 * — a menu item that cannot work is worse than one that is not there.
 */

const FILE = 'recent-roms.json'
const LIMIT = 8

function storePath(): string {
  return join(app.getPath('userData'), FILE)
}

export function readRecentRoms(): readonly string[] {
  try {
    const path = storePath()
    if (!existsSync(path)) return []
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((entry): entry is string => typeof entry === 'string')
      .filter((entry) => existsSync(entry))
      .slice(0, LIMIT)
  } catch {
    // A corrupt store is not worth an error on startup; it is a convenience.
    return []
  }
}

export function rememberRom(filePath: string): readonly string[] {
  const next = [filePath, ...readRecentRoms().filter((entry) => entry !== filePath)].slice(0, LIMIT)
  try {
    writeFileSync(storePath(), JSON.stringify(next, null, 2), 'utf8')
  } catch {
    // Read-only home directory, or similar. The list simply does not persist.
  }
  return next
}

export function clearRecentRoms(): void {
  try {
    writeFileSync(storePath(), '[]', 'utf8')
  } catch {
    // Same as above.
  }
}
