/**
 * One shared AudioContext for the whole renderer.
 *
 * Browsers cap how many a page may create, so every player shares this one.
 *
 * It must be created — and resumed — inside the click that starts playback.
 * Autoplay policy grants a gesture a short window, and any `await` in between
 * spends it: a context first touched after a multi-second render is refused,
 * silently, and nothing plays. Callers should therefore call `unlockAudio()`
 * synchronously in the handler, then do their fetching.
 */
let sharedContext: AudioContext | null = null

export function requireAudioContext(): AudioContext {
  // Musical input is much less forgiving than passive playback. Ask Chromium
  // to favour the smallest practical output buffer over power savings so a
  // computer-key press reaches the speakers as quickly as the device permits.
  sharedContext ??= new AudioContext({ latencyHint: 'interactive' })
  return sharedContext
}

/**
 * Creates and resumes the context while a user gesture is still in scope.
 *
 * Returns a promise for the resume, which callers may ignore — the important
 * part is that construction happens synchronously, before any awaiting.
 */
export function unlockAudio(): Promise<void> {
  const context = requireAudioContext()
  return context.state === 'suspended' ? context.resume() : Promise.resolve()
}

/**
 * Decodes a `data:` URL's payload without `fetch`.
 *
 * Going through `fetch` would work, but it makes playback depend on the
 * renderer's content security policy for something already in memory.
 */
export function decodeDataUrl(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(',')
  if (comma === -1) throw new Error('Malformed data URL')
  const binary = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}
