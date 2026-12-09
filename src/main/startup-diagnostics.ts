import { app, dialog, type BrowserWindow } from 'electron'

const BOOT_TIMEOUT_MS = 15_000
const BOOT_POLL_MS = 50
const SMOKE_READY = 'GEN3_STUDIO_DESKTOP_SMOKE_READY '
const SMOKE_FAILURE = 'GEN3_STUDIO_DESKTOP_SMOKE_FAILURE '

interface RendererBootState {
  readonly state: 'starting' | 'ready' | 'fatal' | 'missing'
  readonly hasShell: boolean
  readonly title: string
  readonly failure: string
}

interface RomRoundTripResult {
  readonly status: 'passed' | 'skipped'
  readonly reason?: string
  readonly gameCode?: string
  readonly undoTitle?: string
  readonly redoTitle?: string
}

export function isDesktopSmoke(): boolean {
  return process.env['GEN3_STUDIO_DESKTOP_SMOKE'] === '1'
}

/**
 * Shows a window only after the production renderer proves it committed.
 *
 * In smoke mode this is also the process oracle: any main-frame load failure,
 * preload exception, renderer crash, console error, fatal fallback, or timeout
 * exits non-zero with a machine-readable marker.
 */
export function attachStartupDiagnostics(window: BrowserWindow): void {
  const smoke = isDesktopSmoke()
  let settled = false
  let poll: ReturnType<typeof setInterval> | null = null

  const stopWaiting = (): void => {
    if (poll) clearInterval(poll)
    poll = null
    clearTimeout(timeout)
  }

  const fail = (summary: string, detail = ''): void => {
    if (settled) return
    settled = true
    stopWaiting()
    const failure = { summary, detail }
    console.error(`[startup] ${summary}${detail ? `: ${detail}` : ''}`)

    if (smoke) {
      console.error(`${SMOKE_FAILURE}${JSON.stringify(failure)}`)
      app.exit(1)
      return
    }

    if (!window.isDestroyed()) window.show()
    dialog.showErrorBox(
      'Gen III Studio could not start',
      `${summary}${detail ? `\n\n${detail}` : ''}\n\nYour ROM was not modified.`
    )
  }

  const finish = async (boot: RendererBootState): Promise<void> => {
    if (settled) return
    window.show()
    if (!window.isVisible()) {
      fail('The renderer started, but its window did not become visible')
      return
    }

    try {
      const romRoundTrip = smoke ? await exerciseRomSession(window) : undefined
      settled = true
      stopWaiting()
      if (smoke) {
        console.log(
          `${SMOKE_READY}${JSON.stringify({
            visible: window.isVisible(),
            title: boot.title,
            hasShell: boot.hasShell,
            romRoundTrip
          })}`
        )
        app.exit(0)
      }
    } catch (cause) {
      fail('The desktop ROM round-trip failed', formatCause(cause))
    }
  }

  const inspectRenderer = async (): Promise<void> => {
    if (settled || window.isDestroyed()) return
    try {
      const boot = (await window.webContents.executeJavaScript(
        `(() => {
          const root = document.getElementById('root')
          return {
            state: root?.dataset?.studioBoot ?? 'missing',
            hasShell: Boolean(document.querySelector('.studio-shell')),
            title: document.title,
            failure: document.querySelector('.renderer-failure pre')?.textContent ?? ''
          }
        })()`,
        true
      )) as RendererBootState

      if (boot.state === 'fatal') {
        fail('The renderer reported a fatal startup error', boot.failure)
      } else if (boot.state === 'ready' && boot.hasShell) {
        await finish(boot)
      }
    } catch (cause) {
      fail('The main process could not inspect the renderer', formatCause(cause))
    }
  }

  const beginPolling = (): void => {
    if (poll || settled) return
    void inspectRenderer()
    poll = setInterval(() => void inspectRenderer(), BOOT_POLL_MS)
  }

  window.webContents.on('did-finish-load', beginPolling)
  window.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame) {
        fail(
          'The application page could not be loaded',
          `${errorDescription} (${errorCode}) at ${validatedURL}`
        )
      }
    }
  )
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    fail('The desktop bridge could not be loaded', `${preloadPath}: ${error.message}`)
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    fail('The renderer process stopped unexpectedly', `${details.reason} (${details.exitCode})`)
  })
  window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level === 3 && !settled) {
      fail('The renderer logged a startup error', `${message} (${sourceId}:${line})`)
    }
  })
  window.on('unresponsive', () => fail('The renderer became unresponsive during startup'))

  const timeout = setTimeout(
    () => fail('The application did not become ready before the startup timeout'),
    BOOT_TIMEOUT_MS
  )
}

async function exerciseRomSession(window: BrowserWindow): Promise<RomRoundTripResult> {
  if (!process.env['GEN3_STUDIO_DESKTOP_SMOKE_ROM']) {
    return { status: 'skipped', reason: 'GEN3_EMERALD_ROM is not configured' }
  }

  return (await window.webContents.executeJavaScript(
    `(async () => {
      const studio = window.studio
      if (!studio) throw new Error('The preload bridge is missing')
      const opened = await studio.openRom()
      if (!opened) throw new Error('The smoke ROM did not open')
      try {
        const before = await studio.inspectRom(opened.sessionId)
        if (before.header.checksum.valid) {
          throw new Error('The smoke ROM checksum was expected to be intentionally stale')
        }
        const preview = await studio.previewHeaderChecksumRepair(opened.sessionId)
        if (!preview?.canApply) throw new Error(preview?.blockedReason ?? 'No checksum repair preview')
        await studio.applyChangeSet(opened.sessionId, preview.id)
        const applied = await studio.inspectRom(opened.sessionId)
        if (!applied.header.checksum.valid) throw new Error('Apply did not repair the checksum')
        const undo = await studio.undoLastChange(opened.sessionId)
        if (!undo.changed) throw new Error('Undo did not move document history')
        const undone = await studio.inspectRom(opened.sessionId)
        if (undone.header.checksum.valid) throw new Error('Undo did not restore the stale checksum')
        const redo = await studio.redoLastChange(opened.sessionId)
        if (!redo.changed) throw new Error('Redo did not move document history')
        const redone = await studio.inspectRom(opened.sessionId)
        if (!redone.header.checksum.valid) throw new Error('Redo did not restore the repair')
        return {
          status: 'passed',
          gameCode: opened.gameCode,
          undoTitle: undo.changed,
          redoTitle: redo.changed
        }
      } finally {
        await studio.closeRom(opened.sessionId)
      }
    })()`,
    true
  )) as RomRoundTripResult
}

function formatCause(cause: unknown): string {
  return cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)
}
