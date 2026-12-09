import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dialog, type BrowserWindow } from 'electron'
import { ChangeSetBuilder } from '@gen3/operations'
import { createDocumentSession, releaseDocumentSession } from './rom/document-sessions'
import { attachWindowCloseGuard, setWindowCloseGuard } from './window-close-guard'

vi.mock('electron', () => ({
  dialog: { showMessageBoxSync: vi.fn() }
}))

let nextWebContentsId = 1

function windowFixture(): {
  window: BrowserWindow
  windowEvents: EventEmitter
  webContentsEvents: EventEmitter
  webContentsId: number
} {
  const windowEvents = new EventEmitter()
  const webContentsEvents = new EventEmitter()
  const webContentsId = nextWebContentsId++
  const window = windowEvents as unknown as BrowserWindow
  Object.assign(window, {
    webContents: Object.assign(webContentsEvents, { id: webContentsId })
  })
  return { window, windowEvents, webContentsEvents, webContentsId }
}

beforeEach(() => {
  vi.mocked(dialog.showMessageBoxSync).mockReset()
})

describe('main-owned window close guard', () => {
  it('allows a clean window to close without asking', () => {
    const fixture = windowFixture()
    const preventDefault = vi.fn()
    setWindowCloseGuard(fixture.webContentsId, {
      sessionId: null,
      hasDraftChanges: false,
      hasUnsavedChanges: false
    })
    attachWindowCloseGuard(fixture.window)

    fixture.windowEvents.emit('close', { preventDefault })

    expect(preventDefault).not.toHaveBeenCalled()
    expect(dialog.showMessageBoxSync).not.toHaveBeenCalled()
  })

  it('keeps a dirty window open until discard is explicit', () => {
    const fixture = windowFixture()
    const firstClose = { preventDefault: vi.fn() }
    const secondClose = { preventDefault: vi.fn() }
    setWindowCloseGuard(fixture.webContentsId, {
      sessionId: null,
      hasDraftChanges: true,
      hasUnsavedChanges: false
    })
    attachWindowCloseGuard(fixture.window)
    vi.mocked(dialog.showMessageBoxSync).mockReturnValueOnce(0).mockReturnValueOnce(1)

    fixture.windowEvents.emit('close', firstClose)
    fixture.windowEvents.emit('close', secondClose)

    expect(firstClose.preventDefault).toHaveBeenCalledOnce()
    expect(secondClose.preventDefault).not.toHaveBeenCalled()
    expect(dialog.showMessageBoxSync).toHaveBeenCalledTimes(2)
  })

  it('uses the main-owned session as the authority on applied changes', () => {
    const fixture = windowFixture()
    const session = createDocumentSession('/tmp/close-source.gba', new Uint8Array(8))
    const changeSet = new ChangeSetBuilder(session.image, 'Dirty session')
      .patch(0, Uint8Array.of(1), 'test')
      .build()
    session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(changeSet.id)
    setWindowCloseGuard(fixture.webContentsId, {
      sessionId: session.id,
      hasDraftChanges: false,
      // Deliberately stale: the main-owned session must win.
      hasUnsavedChanges: false
    })
    attachWindowCloseGuard(fixture.window)
    vi.mocked(dialog.showMessageBoxSync).mockReturnValue(0)
    const close = { preventDefault: vi.fn() }

    fixture.windowEvents.emit('close', close)

    expect(close.preventDefault).toHaveBeenCalledOnce()
    expect(dialog.showMessageBoxSync).toHaveBeenCalledOnce()
    releaseDocumentSession(session.id)
  })

  it('protects a renderer reload through will-prevent-unload', () => {
    const fixture = windowFixture()
    setWindowCloseGuard(fixture.webContentsId, {
      sessionId: null,
      hasDraftChanges: true,
      hasUnsavedChanges: false
    })
    attachWindowCloseGuard(fixture.window)
    vi.mocked(dialog.showMessageBoxSync).mockReturnValueOnce(0).mockReturnValueOnce(1)
    const canceledReload = { preventDefault: vi.fn() }
    const approvedReload = { preventDefault: vi.fn() }

    fixture.webContentsEvents.emit('will-prevent-unload', canceledReload)
    fixture.webContentsEvents.emit('will-prevent-unload', approvedReload)

    expect(canceledReload.preventDefault).not.toHaveBeenCalled()
    expect(approvedReload.preventDefault).toHaveBeenCalledOnce()
  })
})
