import type { PlayFromHereResult } from '@gen3/contracts'

/**
 * Apply first, then play — and only play once the apply has returned, so the
 * playtest reads files or an image that already hold the paint. An apply that
 * did not happen plays nothing: playing the old version under an "Apply and
 * play" would show the person a map without what they just drew.
 */
export async function playAfterApply(
  apply: (() => Promise<boolean>) | undefined,
  play: () => Promise<PlayFromHereResult>
): Promise<PlayFromHereResult> {
  const refused = (message: string): PlayFromHereResult => ({
    launched: false,
    message,
    romPath: null,
    pid: null,
    elapsedMs: 0,
    logTail: '',
    notes: []
  })
  try {
    if (apply && !(await apply()))
      return refused('The paint was not applied, so nothing was played. The paint bar says why.')
    return await play()
  } catch (cause) {
    return refused(cause instanceof Error ? cause.message : String(cause))
  }
}
