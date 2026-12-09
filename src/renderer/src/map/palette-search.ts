/**
 * What the palette's search box means.
 *
 * A mapper reaches for a block in one of two ways: by the id they read in the
 * status bar (`tile 0x1A3`) or by what it does (`grass`, `door`). Both are
 * accepted in one box, and a query matches a block if either reading does.
 *
 * Ids: `0x1A3` and `1a3` are hex; bare digits are read both ways, because the
 * status bar writes ids in hex and a person may still type the decimal one
 * (`419`). Both readings are highlighted rather than one guessed.
 *
 * Behaviors: a case-free substring of the behavior's name with its `MB_`
 * prefix and underscores ignored, so `tall grass`, `TALL_GRASS` and
 * `MB_TALL_GRASS` find the same blocks.
 *
 * Returns null for an empty query, which is "no filter".
 */
export function paletteQuery(text: string): ((id: number, behavior: string) => boolean) | null {
  const query = text.trim().toLowerCase()
  if (query === '') return null

  const ids = new Set<number>()
  const hex = /^0x([0-9a-f]+)$/u.exec(query)?.[1] ?? (/^[0-9a-f]+$/u.test(query) ? query : null)
  if (hex !== null) ids.add(Number.parseInt(hex, 16))
  if (/^\d+$/u.test(query)) ids.add(Number.parseInt(query, 10))

  const words = behaviorWords(query)
  return (id, behavior) =>
    ids.has(id) || (words !== '' && behavior !== '' && behaviorWords(behavior).includes(words))
}

function behaviorWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/^mb_/u, '')
    .replace(/[\s_]+/gu, ' ')
    .trim()
}
