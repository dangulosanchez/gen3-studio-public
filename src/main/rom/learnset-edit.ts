import {
  AllocationSession,
  isRefusal,
  surveyFreeSpace,
  type DeclaredReference
} from '@gen3/rom-alloc'
import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import {
  planOwnedPayload,
  type Consumer,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type SemanticImpact
} from './owned-payload'
import { planStructureMove, type MoveOutcome } from './move-structure'

/**
 * Level-up learnsets: the first structure in this project that grows.
 *
 * Measured against a clean Emerald on 2026-08-11: `gLevelUpLearnsets` is a
 * pointer table, one slot per species, each naming a `u16` array terminated by
 * `0xFFFF`. 412 species resolve to **411 distinct pointers** — one is shared,
 * by species 0 and 1 — the longest learnset is 17 moves, and there are 3,972
 * entries in total.
 *
 * That makes it the right first growth case. One level of ownership, so the
 * consumer set is computable exactly rather than approximated. A terminator
 * instead of a count byte, so there is no metadata to keep in step on the first
 * attempt. And a single shared pair, which is enough to prove the impact policy
 * against before anything with hundreds of consumers depends on it.
 *
 * The domain encodes; the operation stays ignorant of semantics. Level-up moves
 * are ordered by level, so an insert is not an append — that ordering is this
 * module's business and `planOwnedPayload` never learns about it.
 */

/** An entry packs a level in the top 7 bits and a move in the low 9. */
export const LEARNSET_TERMINATOR = 0xffff
const MOVE_MASK = 0x01ff
const LEVEL_SHIFT = 9
const MAX_ENTRIES = 64

export interface LearnsetEntry {
  readonly level: number
  readonly move: number
}

export function decodeLearnsetEntry(value: number): LearnsetEntry {
  return { move: value & MOVE_MASK, level: (value >>> LEVEL_SHIFT) & 0x7f }
}

export function encodeLearnsetEntry(entry: LearnsetEntry): number {
  return ((entry.level & 0x7f) << LEVEL_SHIFT) | (entry.move & MOVE_MASK)
}

export interface Learnset {
  readonly offset: RomOffset
  /** Encoded length including the terminator. */
  readonly length: number
  readonly entries: readonly LearnsetEntry[]
  readonly terminated: boolean
}

export function readLearnset(rom: RomImage, offset: RomOffset): Learnset {
  const entries: LearnsetEntry[] = []
  let cursor = offset

  for (let index = 0; index < MAX_ENTRIES; index += 1) {
    if (cursor + 2 > rom.size) break
    const value = rom.readU16LE(cursor)
    cursor += 2
    if (value === LEARNSET_TERMINATOR) {
      return { offset, length: cursor - offset, entries, terminated: true }
    }
    entries.push(decodeLearnsetEntry(value))
  }

  return { offset, length: cursor - offset, entries, terminated: false }
}

export function encodeLearnset(entries: readonly LearnsetEntry[]): Uint8Array {
  const out = new Uint8Array((entries.length + 1) * 2)
  entries.forEach((entry, index) => {
    const value = encodeLearnsetEntry(entry)
    out[index * 2] = value & 0xff
    out[index * 2 + 1] = (value >>> 8) & 0xff
  })
  out[entries.length * 2] = LEARNSET_TERMINATOR & 0xff
  out[entries.length * 2 + 1] = (LEARNSET_TERMINATOR >>> 8) & 0xff
  return out
}

/**
 * Where a new move belongs.
 *
 * Sorted by level, and an insert at an existing level goes after the moves
 * already there — the engine walks the list in order and a Pokémon learning two
 * moves at one level learns them in stored order.
 */
export function insertLearnsetEntry(
  entries: readonly LearnsetEntry[],
  entry: LearnsetEntry
): LearnsetEntry[] {
  const next = [...entries]
  let at = next.length
  for (let index = 0; index < next.length; index += 1) {
    if (next[index].level > entry.level) {
      at = index
      break
    }
  }
  next.splice(at, 0, entry)
  return next
}

export interface LearnsetTable {
  /** `gLevelUpLearnsets`, as a ROM offset. */
  readonly pointersOffset: RomOffset
  readonly speciesCount: number
}

/**
 * Every species whose slot names the same learnset.
 *
 * The whole reason `SemanticImpact` is supplied rather than inferred: for this
 * structure the consumer set really is computable here, and computing it is
 * cheap. For a map grid behind a shared layout it would not be, and the domain
 * that knows would have to say. Same interface either way.
 */
export function learnsetConsumers(
  rom: RomImage,
  table: LearnsetTable,
  pointer: number
): Consumer[] {
  const consumers: Consumer[] = []
  for (let species = 0; species < table.speciesCount; species += 1) {
    const slot = table.pointersOffset + species * 4
    if (slot + 4 > rom.size) break
    if (rom.readU32LE(slot) >>> 0 === pointer >>> 0) {
      consumers.push({ id: String(species), describedBy: `species ${species}` })
    }
  }
  return consumers
}

export interface LearnsetEditRequest {
  readonly species: number
  readonly entries: readonly LearnsetEntry[]
  readonly table: LearnsetTable
  /**
   * What to do when more than one species shares this learnset.
   *
   * `exclusive` refuses if it turns out not to be. Nothing here guesses.
   */
  readonly policy: SemanticImpact['policy']
}

function differences(intended: Learnset, observed: Learnset): string[] {
  const problems: string[] = []
  if (!observed.terminated) problems.push('the learnset read back does not terminate')
  if (observed.entries.length !== intended.entries.length) {
    problems.push(`it has ${observed.entries.length} moves, not ${intended.entries.length}`)
    return problems
  }
  intended.entries.forEach((entry, index) => {
    const other = observed.entries[index]
    if (entry.level !== other.level || entry.move !== other.move) {
      problems.push(
        `slot ${index} reads level ${other.level} move ${other.move}, ` +
          `not level ${entry.level} move ${entry.move}`
      )
    }
  })
  return problems
}

export function planLearnsetEdit(
  rom: RomImage,
  request: LearnsetEditRequest,
  options: OwnedPayloadOptions
): PayloadOutcome<Learnset> {
  const space = new GbaAddressSpace(rom.size)
  const slot = request.table.pointersOffset + request.species * 4
  const pointer = rom.readU32LE(slot)
  const offset = space.tryToOffset(pointer)

  if (offset === null) {
    return {
      refusal: {
        reason: 'out-of-bounds',
        detail: `Species ${request.species} has no learnset in this ROM.`,
        consumers: []
      }
    }
  }

  const current = readLearnset(rom, offset)
  const payload = encodeLearnset(request.entries)
  const consumers = learnsetConsumers(rom, request.table, pointer)

  /**
   * Accepting a shared edit means every sharer gets it.
   *
   * If the learnset grows and only the requested species is repointed, the
   * others keep pointing at the old bytes — which this operation deliberately
   * leaves untouched — so they would silently keep the old moves. Declaring
   * every consumer's slot is what makes "accepted-shared" mean what it says.
   */
  const owners: DeclaredReference[] =
    request.policy === 'accepted-shared'
      ? consumers.map((consumer) => ({
          offset: request.table.pointersOffset + Number(consumer.id) * 4,
          describedBy: `gLevelUpLearnsets[${consumer.id}]`
        }))
      : [{ offset: slot, describedBy: `gLevelUpLearnsets[${request.species}]` }]
  const requested = consumers.find((entry) => entry.id === String(request.species)) ?? {
    id: String(request.species),
    describedBy: `species ${request.species}`
  }

  return planOwnedPayload<Learnset>(
    rom,
    {
      source: { start: offset, length: current.length },
      payload,
      owners,
      impact: { consumers, requestedConsumer: requested, policy: request.policy },
      // Two-byte entries; nothing loads a learnset a word at a time.
      decode: (image, at) => readLearnset(image, at),
      intended: {
        offset,
        length: payload.length,
        entries: request.entries,
        terminated: true
      },
      differences,
      describedBy: `species ${request.species} learnset`
    },
    { ...options, alignment: options.alignment ?? 2 }
  )
}

export interface LearnsetDetachRequest {
  readonly species: number
  readonly table: LearnsetTable
}

/**
 * Gives one species its own copy of a learnset it currently shares.
 *
 * The safe answer `planLearnsetEdit`'s `'detached'` policy declines to give:
 * not an edit, a plain relocation of the bytes exactly as they stand, with
 * only the requested species repointed. Every other sharer keeps reading
 * what it always read, at the address it always read it from.
 */
export function planLearnsetDetach(
  rom: RomImage,
  request: LearnsetDetachRequest,
  options: OwnedPayloadOptions
): MoveOutcome {
  const space = new GbaAddressSpace(rom.size)
  const slot = request.table.pointersOffset + request.species * 4
  const pointer = rom.readU32LE(slot)
  const offset = space.tryToOffset(pointer)
  if (offset === null) {
    throw new Error(`Species ${request.species} has no learnset in this ROM.`)
  }

  const current = readLearnset(rom, offset)
  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })
  const proposal = new AllocationSession(survey).propose(
    current.length,
    2,
    `Detached learnset copy for species ${request.species}`
  )
  if (isRefusal(proposal)) {
    throw new Error(
      `No verified free-space run can hold this ${current.length}-byte learnset. ` +
        `Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }

  // Every other species whose slot still names this pointer is a known,
  // intentional referrer this move must not rewrite — but the scan cannot
  // tell that apart from a mystery pointer unless it is named here too.
  const others = learnsetConsumers(rom, request.table, pointer).filter(
    (consumer) => consumer.id !== String(request.species)
  )

  return planStructureMove(
    rom,
    {
      source: { start: offset, length: current.length },
      allocation: proposal.allocation,
      declared: [{ offset: slot, describedBy: `gLevelUpLearnsets[${request.species}]` }],
      acknowledged: others.map((consumer) => ({
        offset: request.table.pointersOffset + Number(consumer.id) * 4,
        describedBy: consumer.describedBy
      })),
      describedBy: `species ${request.species} learnset`
    },
    // The learnset's own `offset` legitimately changes on a move; only the
    // decoded entries and termination are what a copy has to preserve.
    { decode: (image, at) => readLearnset(image, at.start), differences },
    { pointerScan: options.pointerScan, scriptOperandOffsets: options.scriptOperandOffsets }
  )
}
