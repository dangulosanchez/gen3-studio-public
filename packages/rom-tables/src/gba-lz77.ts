/**
 * Moved to `@gen3/gba-graphics`.
 *
 * LZ77 is shared infrastructure: species, item, and trainer sprites need it,
 * and so will the map tileset renderer. It sits below the capability packages
 * rather than inside one. This re-export keeps existing imports working.
 */
export { decompressGbaLz77 } from '@gen3/gba-graphics'
