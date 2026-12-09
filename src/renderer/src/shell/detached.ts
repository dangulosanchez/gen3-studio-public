/**
 * Whether this window was opened to show one editor.
 *
 * The main process passes the session and the editor as query parameters, so a
 * detached window is the same renderer told to render less: no explorer, no tab
 * bar, no Open ROM. It joins a document that is already open rather than
 * loading one, which is why the session id has to arrive with it.
 */
export interface DetachedRequest {
  readonly sessionId: string
  readonly editorId: string
}

export function detachedRequest(): DetachedRequest | null {
  try {
    const params = new URLSearchParams(window.location.search)
    const sessionId = params.get('studio-session')
    const editorId = params.get('studio-editor')
    if (!sessionId || !editorId) return null
    return { sessionId, editorId }
  } catch {
    // A renderer without a parseable location is the ordinary main window.
    return null
  }
}
