import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'

/**
 * The menu a desktop application is expected to have.
 *
 * The window shipped with `autoHideMenuBar` and no application menu at all,
 * which on macOS means no ⌘Q, no ⌘W, no Preferences slot, and no Edit menu —
 * so the system's own Cut/Copy/Paste never appeared even though the shortcuts
 * worked. That is a small thing that makes an app feel unfinished.
 *
 * Deliberately **not** a second navigation surface. Thirty editors in submenus
 * would be a worse way to reach them than either the tree or the palette, and
 * a menu that lists everything ages badly. What belongs here is what only the
 * menu can offer: the standard roles, and **Recent ROMs**, which is the one
 * genuine papercut — this is a tool people open against the same two or three
 * files every day.
 */

export interface ApplicationMenuHooks {
  readonly onOpenRom: () => void
  readonly onOpenProject: () => void
  readonly onOpenRecent: (filePath: string) => void
  readonly onSave: (saveAs: boolean) => void
  readonly recentFiles: () => readonly string[]
  readonly onClearRecent: () => void
  readonly onTogglePalette: () => void
}

export function buildApplicationMenu(hooks: ApplicationMenuHooks): void {
  const recent = hooks.recentFiles()
  const isMac = process.platform === 'darwin'

  const recentItems: MenuItemConstructorOptions[] =
    recent.length === 0
      ? [{ label: 'No recent ROMs', enabled: false }]
      : [
          ...recent.map((filePath) => ({
            label: filePath.split('/').pop() ?? filePath,
            // The full path as the tooltip, because two hacks are very often
            // both called "game.gba".
            toolTip: filePath,
            click: () => hooks.onOpenRecent(filePath)
          })),
          { type: 'separator' as const },
          { label: 'Clear Menu', click: () => hooks.onClearRecent() }
        ]

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open ROM…', accelerator: 'CmdOrCtrl+O', click: () => hooks.onOpenRom() },
        {
          label: 'Open Project…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => hooks.onOpenProject()
        },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => hooks.onSave(false) },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => hooks.onSave(true) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        // Undo and redo are the document's, not the text field's, so they are
        // sent to the renderer rather than given the editing role.
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => send('studio:menu-undo')
        },
        {
          label: 'Redo',
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: () => send('studio:menu-redo')
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'Go',
      submenu: [
        {
          label: 'Go to…',
          accelerator: 'CmdOrCtrl+K',
          click: () => hooks.onTogglePalette()
        }
      ]
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : [])
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** Menu clicks belong to the focused window, or to the first one if none is. */
function send(channel: string): void {
  const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  target?.webContents.send(channel)
}

export function sendToFocused(channel: string): void {
  send(channel)
}
