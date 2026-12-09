import { RomPointerScan, type Span } from '@gen3/rom-alloc'
import { GBA_ROM_BASE, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  byteToGen3Character,
  decodeGen3Text,
  decodeGen3TextForDisplay,
  GEN3_TEXT_TERMINATOR
} from '@gen3/rom-text'

/**
 * Every string in the ROM that something points at.
 *
 * The tool could already edit any text a script reaches and any text a table
 * row names. What it could not see is the third kind, which is most of the
 * words in the game: the main menu, the options screen, "It's super
 * effective!", every menu label, every trainer class, the Professor's speech.
 * None of those hang off a script or a catalogued table, so no editor had a
 * route to them and none could be searched for.
 *
 * **The index is built from pointers, not from a byte scan.** Sweeping 16 MB
 * for anything that decodes as text finds tens of thousands of accidents —
 * every sprite sheet contains bytes that happen to map to letters. Starting
 * from `RomPointerScan.targets()` inverts the problem: an offset is a candidate
 * only because some aligned word in the ROM addresses it. That single decision
 * buys three things at once.
 *
 * 1. **Precision.** A four-byte word has to match exactly, so a run of pixels
 *    is not a candidate unless something genuinely points at it.
 * 2. **An owner, for free.** A rewrite that has to grow needs to know every
 *    place the pointer is stored, and that is the same question the scan just
 *    answered. A string found by scanning bytes would have no such route.
 * 3. **Honesty about coverage.** What this finds is *pointed-at* text. A string
 *    reached by arithmetic on a base address — a table walked with an index
 *    rather than a pointer per entry — is invisible here, and the report says
 *    so rather than implying the index is the whole game.
 *
 * What it deliberately does **not** do is claim the strings it finds are
 * unused, unique, or safe to move. It reports how many words point at each one,
 * which is the number that matters: one referrer is the ordinary case, several
 * means an edit is shared, and the editing path refuses accordingly.
 */

/** A decode that runs this far without terminating is not a string. */
const MAX_TEXT_BYTES = 1024

/** Below this many visible characters, a match is noise rather than a string. */
const MIN_VISIBLE_CHARACTERS = 3

/**
 * Everything below this is header, entry point, and interrupt vector.
 *
 * Low pointer values occur by accident far more often than high ones — a
 * halfword of 1 or 2 followed by two zero bytes is an extremely common shape in
 * ordinary data — so candidates here are coincidences, not strings.
 */
const LOWEST_PLAUSIBLE_OFFSET = 0x200

/**
 * The characters English Emerald text is actually made of.
 *
 * The Gen III set maps most of 0x01–0x2B to accented capitals, which appear in
 * the European releases and essentially never in this one. Bytes in that range
 * are legal, so a decode does not fail on them — but a *string* made mostly of
 * them is graphics that happened to decode, which is the single largest source
 * of noise in a pointer-seeded index.
 */
const CORE_CHARACTERS = /[A-Za-z0-9 .,!?'’‘“”…\-:;()/&+=×·♂♀¥éÉ▶<>%¿¡]/

/** Below this share of core characters, a match is graphics rather than text. */
const MINIMUM_CORE_SHARE = 0.85

/** Line break, scroll, and paragraph controls, all legal inside a string. */
const LINE_CONTROLS = new Set([0xfa, 0xfb, 0xfe])
/** Begins a two-byte placeholder such as the player's name. */
const PLACEHOLDER_BEGIN = 0xfd
/** Begins a formatting escape — colour, font, pause — with one operand byte. */
const FORMAT_BEGIN = 0xfc

export interface IndexedString {
  readonly offset: RomOffset
  readonly pointer: GbaPointer
  /** Encoded length including the terminator. */
  readonly byteLength: number
  /** Rendered for reading: line controls become newlines. Not reversible. */
  readonly text: string
  /**
   * The same string in the reversible `{XX}`-escape form.
   *
   * What an editor must work in. `decodeGen3TextForDisplay` renders 0xFA and
   * 0xFE both as a newline and 0xFB as two, and `encodeGen3Text` refuses a
   * literal newline outright rather than guess which of the three was meant —
   * so the display form cannot be handed back to the encoder at all. The two
   * are kept side by side: one to read, one to edit.
   */
  readonly source: string
  /**
   * How many byte windows anywhere in the ROM hold this exact pointer.
   *
   * Counted at every offset, not every fourth, because §3.5 of the allocator
   * spec measures 74.4% of script-held pointers at a storage offset that is not
   * a multiple of four — a stride of four cannot see three quarters of them.
   * The cost is that an unaligned window can match by coincidence, which is why
   * `alignedReferrers` is reported beside it: a high total with a low aligned
   * count is noise, and the editing path re-derives ownership properly rather
   * than trusting either number.
   */
  readonly referrers: number
  /** The subset stored at a multiple of four — code literal pools and tables. */
  readonly alignedReferrers: number
  /** True when at least one control or placeholder byte is present. */
  readonly hasControls: boolean
  /**
   * True when this string begins inside another indexed string.
   *
   * Real and worth keeping — something genuinely points here, and Emerald does
   * point into the middle of a message to reuse its tail — but it is the same
   * bytes seen twice, so a browser that shows every one of them reads as
   * duplicated. Flagged rather than dropped, and hidden by default.
   */
  readonly interior: boolean
}

export interface TextIndex {
  readonly strings: readonly IndexedString[]
  /** Offsets that were pointed at but did not decode as a string. */
  readonly rejected: number
  /** Distinct offsets any aligned word addressed. */
  readonly candidates: number
  readonly elapsedMs: number
}

/**
 * Measures the string at an offset, or returns null.
 *
 * Strict on purpose. A byte outside the Gen III character set ends the
 * candidate immediately rather than being escaped into the result, because an
 * escape in the middle of what claims to be dialogue is the signature of a
 * decode that wandered into graphics.
 */
export function measureStringStrictly(rom: RomImage, offset: RomOffset): Span | null {
  if (offset < LOWEST_PLAUSIBLE_OFFSET) return null

  let cursor = offset
  let visible = 0
  let letters = 0
  let core = 0

  while (cursor < rom.size && cursor - offset < MAX_TEXT_BYTES) {
    const byte = rom.readU8(cursor)

    if (byte === GEN3_TEXT_TERMINATOR) {
      if (visible < MIN_VISIBLE_CHARACTERS || letters === 0) return null
      if (core / visible < MINIMUM_CORE_SHARE) return null
      return { start: offset, length: cursor - offset + 1 }
    }

    if (byte === PLACEHOLDER_BEGIN || byte === FORMAT_BEGIN) {
      // Both take one operand byte, which may be anything at all. A
      // placeholder is a name the game substitutes, so it counts as core.
      cursor += 2
      visible += 1
      core += 1
      continue
    }

    if (LINE_CONTROLS.has(byte)) {
      cursor += 1
      continue
    }

    const character = byteToGen3Character(byte)
    if (character === undefined) return null
    visible += 1
    if (CORE_CHARACTERS.test(character)) core += 1
    if (/[A-Za-z]/.test(character)) letters += 1
    cursor += 1
  }

  return null
}

export interface TextIndexOptions {
  /** A scan to reuse. Building one is a full pass over the image. */
  readonly pointerScan?: RomPointerScan
}

/**
 * Builds the index.
 *
 * Two passes over the image and no more: one to mark every offset a word
 * addresses, one to count how many words hold each accepted string's pointer.
 * The second is only run for offsets that survived the decode, which on a clean
 * Emerald is a few thousand rather than the hundred thousand-odd candidates.
 */
export function buildTextIndex(rom: RomImage, options: TextIndexOptions = {}): TextIndex {
  const started = Date.now()
  const scan = options.pointerScan ?? RomPointerScan.of(rom)
  const targets = scan.targets()

  const strings: IndexedString[] = []
  let candidates = 0
  let rejected = 0

  for (let offset = 0; offset < rom.size; offset += 1) {
    if (!targets.has(offset)) continue
    candidates += 1

    const span = measureStringStrictly(rom, offset)
    if (span === null) {
      rejected += 1
      continue
    }

    const bytes = rom.readBytes(offset, span.length)
    strings.push({
      offset,
      pointer: (GBA_ROM_BASE + offset) >>> 0,
      byteLength: span.length,
      text: decodeGen3TextForDisplay(bytes),
      source: decodeGen3Text(bytes),
      referrers: 0,
      alignedReferrers: 0,
      hasControls: bytes.some(
        (byte) => LINE_CONTROLS.has(byte) || byte === PLACEHOLDER_BEGIN || byte === FORMAT_BEGIN
      ),
      interior: false
    })
  }

  // Offsets ascend, so the only string a later one can begin inside is one
  // whose span has not yet ended. Tracking the furthest end seen is enough.
  let furthestEnd = 0
  for (let index = 0; index < strings.length; index += 1) {
    const entry = strings[index]!
    if (entry.offset < furthestEnd) strings[index] = { ...entry, interior: true }
    furthestEnd = Math.max(furthestEnd, entry.offset + entry.byteLength)
  }

  // Referrer counts in one pass, not one pass per string: a scan per accepted
  // string is thousands of sweeps over sixteen megabytes. Each span is one byte
  // long, so a word is counted only when it addresses the string's first byte
  // rather than anywhere inside it.
  const counted = scan.referrersIntoEach(
    strings.map((entry) => ({ start: entry.offset, length: 1 }))
  )

  return {
    strings: strings.map((entry, index) => {
      const matches = counted.perSpan[index] ?? []
      return {
        ...entry,
        referrers: matches.length,
        alignedReferrers: matches.filter((match) => match.aligned).length
      }
    }),
    rejected,
    candidates,
    elapsedMs: Date.now() - started
  }
}

/**
 * Normalises a string for searching.
 *
 * Somebody hunting for the league types "pokemon league"; the ROM holds
 * "POKéMON LEAGUE" and curly quotes throughout. Folding case, the accented
 * vowels, and the typographic quotes is the difference between a search that
 * answers and one that says nothing is there.
 */
export function foldForSearch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
}

export interface TextSearchOptions {
  readonly limit?: number
  /** Interior matches are the same bytes seen twice, so they are off by default. */
  readonly includeInterior?: boolean
}

/**
 * Free-text search over the index.
 *
 * Case- and accent-insensitive substring over the rendered text. Ranked by how
 * early the match falls and then by how short the string is, so an exact label
 * beats a paragraph that happens to contain it.
 */
export function searchTextIndex(
  index: TextIndex,
  query: string,
  options: TextSearchOptions = {}
): readonly IndexedString[] {
  const limit = options.limit ?? 200
  const pool = options.includeInterior
    ? index.strings
    : index.strings.filter((entry) => !entry.interior)

  const needle = foldForSearch(query.trim())
  if (needle.length === 0) return pool.slice(0, limit)

  const scored: Array<{ entry: IndexedString; at: number }> = []
  for (const entry of pool) {
    const at = foldForSearch(entry.text).indexOf(needle)
    if (at >= 0) scored.push({ entry, at })
  }

  scored.sort(
    (left, right) => left.at - right.at || left.entry.text.length - right.entry.text.length
  )
  return scored.slice(0, limit).map((hit) => hit.entry)
}

/** The indexed string that begins exactly at an offset, if one does. */
export function stringAt(index: TextIndex, offset: RomOffset): IndexedString | undefined {
  return index.strings.find((entry) => entry.offset === offset)
}
