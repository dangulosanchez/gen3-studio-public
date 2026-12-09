/**
 * Decodes the GBA cartridge header, which is plain ASCII.
 *
 * Game text is not ASCII. Gen III dialogue, names, and region-map strings use a
 * game-specific character table and belong to a separate text codec.
 */
export function decodeAscii(bytes: Uint8Array): string {
  return new TextDecoder('ascii').decode(bytes).replace(/\0+$/u, '').trimEnd()
}
