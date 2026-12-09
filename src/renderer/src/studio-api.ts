import type { SavedRom, StudioApi } from '@gen3/contracts'

export const STUDIO_DOCUMENT_CHANGED = 'gen3-studio:document-changed'

/**
 * `history`: an entry joined the history without changing what is shown (a
 * settled cliff side), so nothing re-reads the document or drops a draft.
 */
export type StudioDocumentChangeKind = 'apply' | 'undo' | 'redo' | 'save' | 'save-as' | 'history'

export interface StudioDocumentChange {
  readonly sessionId: string
  readonly kind: StudioDocumentChangeKind
  readonly hasUnsavedChanges: boolean
  readonly savedRom?: SavedRom
}

let wrappedApi: StudioApi | null = null

function announceDocumentChange(detail: StudioDocumentChange): void {
  window.dispatchEvent(new CustomEvent<StudioDocumentChange>(STUDIO_DOCUMENT_CHANGED, { detail }))
}

/** Subscribes to successful document mutations made through any workspace. */
export function onStudioDocumentChange(
  listener: (change: StudioDocumentChange) => void
): () => void {
  const handle = (event: Event): void =>
    listener((event as CustomEvent<StudioDocumentChange>).detail)
  window.addEventListener(STUDIO_DOCUMENT_CHANGED, handle)
  return () => window.removeEventListener(STUDIO_DOCUMENT_CHANGED, handle)
}

/**
 * The only bridge to the main process.
 *
 * The renderer has no filesystem, Node, or raw IPC access; everything it can do
 * arrives through the narrow preload surface, and this is where that surface is
 * asserted to exist.
 */
export function requireStudioApi(): StudioApi {
  if (!window.studio) {
    throw new Error(
      'The desktop bridge is unavailable. Restart Gen III Studio and use its Electron window, not the renderer URL in a browser.'
    )
  }
  if (wrappedApi) return wrappedApi

  // contextBridge freezes its exposed object and gives every method a
  // non-configurable property. Using that object as a Proxy target and returning
  // wrapped methods violates the Proxy invariants in production Electron. Copy
  // the bridge onto an ordinary renderer-owned facade before decorating the few
  // document operations that need to announce changes.
  const raw = window.studio
  wrappedApi = {
    ...raw,
    applyChangeSet: async (sessionId, changeSetId) => {
      const result = await raw.applyChangeSet(sessionId, changeSetId)
      announceDocumentChange({ sessionId, kind: 'apply', hasUnsavedChanges: true })
      return result
    },
    // A settled cliff side is a history entry with no bytes; the header's
    // Undo has to hear of it like any other, without the map re-reading
    // itself and dropping the stroke still being drawn.
    settleMapHeight: async (request) => {
      const result = await raw.settleMapHeight(request)
      announceDocumentChange({
        sessionId: request.sessionId,
        kind: 'history',
        hasUnsavedChanges: true
      })
      return result
    },
    undoLastChange: async (sessionId) => {
      const result = await raw.undoLastChange(sessionId)
      if (result.changed) {
        announceDocumentChange({
          sessionId,
          kind: 'undo',
          hasUnsavedChanges: result.hasUnsavedChanges
        })
      }
      return result
    },
    redoLastChange: async (sessionId) => {
      const result = await raw.redoLastChange(sessionId)
      if (result.changed) {
        announceDocumentChange({
          sessionId,
          kind: 'redo',
          hasUnsavedChanges: result.hasUnsavedChanges
        })
      }
      return result
    },
    saveRom: async (sessionId) => {
      const result = await raw.saveRom(sessionId)
      if (result) {
        announceDocumentChange({
          sessionId,
          kind: 'save',
          hasUnsavedChanges: false,
          savedRom: result
        })
      }
      return result
    },
    saveRomAs: async (sessionId) => {
      const result = await raw.saveRomAs(sessionId)
      if (result) {
        announceDocumentChange({
          sessionId,
          kind: 'save-as',
          hasUnsavedChanges: false,
          savedRom: result
        })
      }
      return result
    }
  }

  return wrappedApi
}
