/**
 * The multi-byte glyphs the Gen III codec leaves as `{XX}` escapes.
 *
 * "PKMN" and "POKEBLOCK" are drawn with dedicated ligature glyphs rather than
 * letters — `charmap.txt` gives `PKMN = 53 54` and
 * `POKEBLOCK = 55 56 57 58 59` — and each byte carries two or three letters.
 * Six of Emerald's trainer classes use the first, and the POKéBLOCK CASE item
 * uses the second, so without this they read as "{53}{54} TRAINER" and
 * "{55}{56}{57}{58}{59} CASE".
 *
 * **Only ever applied on the way to a label, never to a value.** `readField`
 * decodes with the lossless codec precisely because those strings are written
 * back through `encodeGen3Text`, which walks one character at a time — teaching
 * it to fold a letter pair back into a single byte would be a change to the
 * write path made to fix a display problem. So expansion happens here, at the
 * point where a string stops being data and becomes something a person reads.
 */
const LIGATURE_GLYPHS: readonly (readonly [string, string])[] = [
  ['{53}{54}', 'PKMN'],
  ['{55}{56}{57}{58}{59}', 'POKEBLOCK']
]

export function expandLigatureGlyphs(text: string): string {
  if (!text.includes('{')) return text
  return LIGATURE_GLYPHS.reduce(
    (expanded, [escape, letters]) => expanded.split(escape).join(letters),
    text
  )
}
