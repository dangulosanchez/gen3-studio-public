import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { is } from '@electron-toolkit/utils'

/**
 * One editor, in its own window.
 *
 * Tabs make a working set visible; they do not let you *look at two things at
 * once*. The workflows these editors added are cross-referencing ones — find a
 * spare flag, open the script that will set it, check the map its trigger sits
 * on — and every one of those wants two panels side by side, which one window
 * cannot give however its navigation is arranged.
 *
 * A detached window is cheap here for a reason worth stating: **the document
 * lives in the main process, not in the renderer.** A `RomDocumentSession` is
 * keyed by id and holds the image, the undo stack and the staged change sets,
 * so a second window is a second *view* of the same document rather than a
 * second copy of it. It attaches by id, edits through the same handlers, and
 * the change-broadcast every window already listens to keeps them agreeing.
 *
 * What it deliberately is not: a second document. Opening a different ROM is
 * still the main window's job, and a detached window whose session has gone
 * away says so rather than silently showing stale bytes.
 */

/** Detached windows, so a second request for the same editor raises the first. */
const windows = new Map<string, BrowserWindow>()

function keyOf(sessionId: string, editorId: string): string {
  return `${sessionId}:${editorId}`
}

export function openEditorWindow(
  sessionId: string,
  editorId: string,
  title: string
): 'opened' | 'raised' {
  const key = keyOf(sessionId, editorId)
  const existing = windows.get(key)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    return 'raised'
  }

  const window = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 640,
    minHeight: 480,
    show: false,
    autoHideMenuBar: true,
    title,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  windows.set(key, window)
  window.on('closed', () => {
    if (windows.get(key) === window) windows.delete(key)
  })

  // Same renderer, told which session to attach to and which editor to show.
  // No close guard: a detached window owns no unapplied state that the main
  // window does not also see, so closing one must never block quitting.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Built as a URL rather than handed to `loadFile`'s `query` option, which
  // failed silently here — the window was created, never loaded, and sat with
  // an empty URL while the renderer waited for parameters that never arrived.
  // `assertTrustedRenderer` compares origin and pathname only, so the search
  // string is invisible to it and IPC still works.
  const url =
    is.dev && process.env['ELECTRON_RENDERER_URL']
      ? new URL(process.env['ELECTRON_RENDERER_URL'])
      : pathToFileURL(join(__dirname, '../renderer/index.html'))
  url.searchParams.set('studio-session', sessionId)
  url.searchParams.set('studio-editor', editorId)

  window.loadURL(url.toString()).catch((cause: unknown) => {
    // A window that cannot load is worse than none: it would sit blank and
    // hidden forever. Close it and let the failure be visible in the log.
    console.error('Opening a detached editor window failed', cause)
    if (!window.isDestroyed()) window.destroy()
  })

  window.once('ready-to-show', () => window.show())
  return 'opened'
}

/** Closes every detached view of a session, for when its document goes away. */
export function closeEditorWindowsFor(sessionId: string): void {
  for (const [key, window] of windows) {
    if (!key.startsWith(`${sessionId}:`)) continue
    if (!window.isDestroyed()) window.close()
    windows.delete(key)
  }
}
