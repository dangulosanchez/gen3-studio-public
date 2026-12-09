/**
 * Moved to `@gen3/rom-text`.
 *
 * The Gen III character set is shared: species, item, move, and ability names
 * all use it, as do map region names and eventually dialogue. It sits below the
 * capability packages rather than inside one.
 *
 * `decodeGen3WesternText` renders line controls as newlines, which is lossy.
 * Anything that will be written back should use `decodeGen3Text` and
 * `encodeGen3Text` from `@gen3/rom-text`, which round-trip exactly.
 */
export { decodeGen3WesternText, GEN3_TEXT_TERMINATOR } from '@gen3/rom-text'
