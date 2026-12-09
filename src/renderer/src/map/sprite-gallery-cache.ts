/**
 * The map form's sprite pictures, one read per document session.
 *
 * A module of its own so Overworld Studio can drop a session's pictures when
 * it applies — a sprite it edits or creates would otherwise keep its old
 * picture, or no picture, in the Graphics grid until the document is reopened.
 */
export const spriteGalleries = new Map<string, Promise<unknown>>()

/** Drop one session's pictures, so the next form reads the sprites again. */
export function forgetSpriteGallery(sessionId: string): void {
  spriteGalleries.delete(sessionId)
}
