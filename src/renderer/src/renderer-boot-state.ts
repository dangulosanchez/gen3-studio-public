export const RENDERER_BOOT_ATTRIBUTE = 'studioBoot'

/**
 * The open document's session id, mirrored onto the root element.
 *
 * Beside the boot flag, and for the same reason: a harness driving the real app
 * has no other way to reach it, and every operation the studio API exposes takes
 * one. Reflecting it is cheaper than adding a bespoke test channel, and it is
 * already the identifier the renderer passes on every call.
 */
export const RENDERER_SESSION_ATTRIBUTE = 'sessionId'

export function toError(cause: unknown): Error {
  if (cause instanceof Error) return cause
  if (typeof cause === 'string') return new Error(cause)
  try {
    return new Error(JSON.stringify(cause))
  } catch {
    return new Error(String(cause))
  }
}
