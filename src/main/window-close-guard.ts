import { closeBuildWindow } from './project-build/electron-builds'
import { dialog, BrowserWindow } from 'electron'
import type { CloseGuardState } from '@gen3/contracts'
import { getDocumentSession } from './rom/document-sessions'

const quitGuards = new Map<number, { confirm: () => boolean; approve: (value: boolean) => void }>()

/** Decide about drafts before cancelling compiler work or making shutdown irreversible. */
export function prepareStudioQuit(): boolean {
  for (const guard of quitGuards.values()) if (!guard.confirm()) return false
  for (const guard of quitGuards.values()) guard.approve(true)
  for (const window of BrowserWindow.getAllWindows()) window.setEnabled(false)
  return true
}
export function cancelStudioQuit(): void {
  for (const guard of quitGuards.values()) guard.approve(false)
  for (const window of BrowserWindow.getAllWindows()) window.setEnabled(true)
}

const guards = new Map<number, CloseGuardState>()

/** Receives renderer-only draft state alongside the main-owned session state. */
export function setWindowCloseGuard(webContentsId: number, state: CloseGuardState): void {
  guards.set(webContentsId, state)
}

/**
 * Keeps a window open until the user explicitly discards unsaved work.
 *
 * The renderer cannot reliably own this decision: by the time it unloads, the
 * desktop window is already closing. The main process holds the last reported
 * draft state and asks synchronously at the actual close boundary.
 */
export function attachWindowCloseGuard(window: BrowserWindow): void {
  let closeApproved = false
  const webContentsId = window.webContents.id

  const confirmDiscard = (): boolean => {
    const state = guards.get(webContentsId)
    if (!state) return true
    const hasUnsavedChanges = state.sessionId
      ? (getDocumentSession(state.sessionId)?.hasUnsavedChanges ?? state.hasUnsavedChanges)
      : state.hasUnsavedChanges
    if (!state.hasDraftChanges && !hasUnsavedChanges) return true

    const kinds = [
      state.hasDraftChanges ? 'an unapplied editor draft' : null,
      hasUnsavedChanges ? 'applied ROM changes that have not been saved' : null
    ].filter((kind): kind is string => kind !== null)

    return (
      dialog.showMessageBoxSync(window, {
        type: 'warning',
        title: 'Unsaved work',
        message: 'Discard unsaved work?',
        detail: `This window contains ${kinds.join(' and ')}. Continue only if you intend to discard it.`,
        buttons: ['Cancel', 'Discard Changes'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      }) === 1
    )
  }

  quitGuards.set(webContentsId, {
    confirm: confirmDiscard,
    approve: (value) => {
      closeApproved = value
    }
  })
  window.on('close', (event) => {
    if (closeApproved) {
      closeBuildWindow(webContentsId)
      return
    }
    if (!confirmDiscard()) {
      event.preventDefault()
      return
    }

    closeApproved = true
    closeBuildWindow(webContentsId)
    guards.delete(webContentsId)
  })

  // `beforeunload` covers reloads and renderer navigation. Electron prevents
  // them by default; preventing this event is the explicit instruction to
  // continue after the same discard decision used by a native window close.
  window.webContents.on('will-prevent-unload', (event) => {
    if (closeApproved || confirmDiscard()) {
      guards.delete(webContentsId)
      event.preventDefault()
    }
  })

  window.on('closed', () => {
    guards.delete(webContentsId)
    quitGuards.delete(webContentsId)
  })
}
