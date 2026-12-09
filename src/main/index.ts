import { shutdownProjectBuilds } from './project-build/electron-builds'
import { app, BrowserWindow, dialog } from 'electron'
import { join } from 'node:path'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { registerStudioHandlers, setRecentMenuRefresh } from './ipc/register-studio-handlers'
import { attachWindowCloseGuard, prepareStudioQuit, cancelStudioQuit } from './window-close-guard'
import { attachStartupDiagnostics, isDesktopSmoke } from './startup-diagnostics'
import { buildApplicationMenu, sendToFocused } from './application-menu'
import { clearRecentRoms, readRecentRoms } from './recent-roms'

/** A menu click that carries a value, sent to whichever window has focus. */
function sendToFocused2(channel: string, value: unknown): void {
  const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  target?.webContents.send(channel, value)
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    title: 'Gen III Studio',
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  attachStartupDiagnostics(mainWindow)
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault()
  })
  attachWindowCloseGuard(mainWindow)

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'), {
      query:
        isDesktopSmoke() && process.env['GEN3_STUDIO_SMOKE_FAILURE'] === 'renderer'
          ? { 'studio-smoke-failure': 'renderer' }
          : undefined
    })
  }
}

const smokeProfile = process.env['GEN3_STUDIO_DESKTOP_SMOKE_PROFILE']
if (isDesktopSmoke() && smokeProfile) app.setPath('userData', smokeProfile)

const ownsDataProfile = app.requestSingleInstanceLock()
if (!ownsDataProfile) app.quit()
app.on('second-instance', () => {
  const window = BrowserWindow.getAllWindows()[0]
  if (window) {
    if (window.isMinimized()) window.restore()
    window.focus()
  }
})
let buildShutdownComplete = false
let quittingBuilds = false
app.on('before-quit', (event) => {
  if (buildShutdownComplete || !ownsDataProfile) return
  event.preventDefault()
  if (quittingBuilds) return
  if (!prepareStudioQuit()) return
  quittingBuilds = true
  void shutdownProjectBuilds()
    .then((records) => {
      if (records.some((record) => record.cancellation === 'cleanup-unknown')) {
        dialog.showErrorBox(
          'Build cleanup needs attention',
          'Studio could not confirm that all owned compiler processes stopped. Studio will stay open; inspect the build log before quitting again.'
        )
        quittingBuilds = false
        cancelStudioQuit()
        return
      }
      buildShutdownComplete = true
      app.quit()
    })
    .catch((error) => {
      quittingBuilds = false
      cancelStudioQuit()
      dialog.showErrorBox('Build shutdown failed', String(error))
    })
})

app.whenReady().then(() => {
  if (!ownsDataProfile) return
  if (process.platform === 'darwin') app.dock?.setIcon(icon)
  electronApp.setAppUserModelId('org.gen3studio.desktop')
  registerStudioHandlers()

  // The menu is rebuilt rather than mutated whenever the recent list changes,
  // because Electron's menu is immutable once set and a stale Open Recent is
  // worse than none.
  const refreshMenu = (): void =>
    buildApplicationMenu({
      onOpenRom: () => sendToFocused('studio:menu-open-rom'),
      onOpenProject: () => sendToFocused('studio:menu-open-project'),
      onOpenRecent: (filePath) => sendToFocused2('studio:menu-open-recent', filePath),
      onSave: (saveAs) => sendToFocused2('studio:menu-save', saveAs),
      onTogglePalette: () => sendToFocused('studio:menu-palette'),
      recentFiles: () => readRecentRoms(),
      onClearRecent: () => {
        clearRecentRoms()
        refreshMenu()
      }
    })
  refreshMenu()
  setRecentMenuRefresh(refreshMenu)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
