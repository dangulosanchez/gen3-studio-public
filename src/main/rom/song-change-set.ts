import {
  encodeTrack,
  readSongBlocks,
  sequenceSong,
  type SongEditSession,
  type SpaceReserver
} from '@gen3/rom-audio'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'

/**
 * A song write that is safe to stage, with allocation supplied when needed.
 *
 * The edit session is still the source of truth here: this function freezes
 * the exact candidate the score and transport have been reading, proves every
 * edited block was placed, and turns only the changed bytes into an ordinary
 * ChangeSet. Growing blocks stop unless the caller supplies a reserver backed
 * by a verified free-space survey.
 */
export function buildSongChangeSet(
  rom: RomImage,
  edits: SongEditSession,
  title: string,
  reserver?: SpaceReserver
): ChangeSet {
  if (!edits.hasChanges) throw new Error('This song has no pending edits')

  const candidate = edits.candidate(reserver)
  if (candidate.refusals.length > 0) {
    throw new Error(`This song is not ready to write: ${candidate.refusals.join('; ')}`)
  }
  if (candidate.image.size !== rom.size) {
    throw new Error('A scratch song needs allocated space before it can be written')
  }

  // The bytes in each placed block must be precisely the bytes made from the
  // current event model. This catches a stale candidate before it can become a
  // patch, rather than relying on the UI having happened to audition it first.
  for (const placement of candidate.placements) {
    const encoded = encodeTrack(edits.eventsAt(placement.blockOffset))
    if (!bytesEqual(candidate.image.readBytes(placement.span.start, encoded.length), encoded)) {
      throw new Error(
        `Song verification failed while encoding block 0x${placement.blockOffset.toString(16)}`
      )
    }
  }

  // Decode through the ordinary graph reader. A bad terminator or repointed
  // pattern is therefore rejected before staging instead of being discovered
  // later by the player (or on hardware).
  const readBack = readSongBlocks(candidate.image, edits.headerOffset)
  for (const placement of candidate.placements) {
    const block = readBack.get(placement.span.start)
    if (!block || block.length !== placement.span.length) {
      throw new Error(
        `Song verification failed while reading block 0x${placement.span.start.toString(16)} back`
      )
    }
  }
  sequenceSong(candidate.image, edits.headerOffset)

  const builder = new ChangeSetBuilder(rom, title)
  const before = rom.exportBytes()
  const after = candidate.image.exportBytes()
  for (const span of differingSpans(before, after)) {
    builder.patch(
      span.start,
      after.slice(span.start, span.start + span.length),
      'song score bytes, encoded and read back from the current edit state'
    )
  }
  const changeSet = builder.build()
  if (changeSet.patches.length === 0) {
    throw new Error('These edits do not change the encoded song')
  }

  // Exercise the same precondition path Apply uses, then demand byte-for-byte
  // identity with the candidate the editor was playing.
  const applied = applyChangeSet(rom, changeSet)
  if (!bytesEqual(applied.exportBytes(), after)) {
    throw new Error('Song verification failed: the staged patches do not recreate the candidate')
  }
  sequenceSong(applied, edits.headerOffset)

  return changeSet
}

interface DifferenceSpan {
  readonly start: number
  readonly length: number
}

/**
 * Groups nearby differences into reviewable patches.
 *
 * Re-encoding a track commonly leaves a few coincidentally equal command
 * bytes between changed bytes. Keeping gaps of eight bytes or less in the same
 * patch makes the preview describe musical blocks instead of producing dozens
 * of one-byte rows; the unchanged bytes remain protected by ChangeSet
 * preconditions just like the changed ones.
 */
function differingSpans(before: Uint8Array, after: Uint8Array): DifferenceSpan[] {
  if (before.length !== after.length) throw new Error('Song candidates must not resize the ROM')

  const spans: DifferenceSpan[] = []
  let start = -1
  let lastDifference = -1

  for (let index = 0; index < before.length; index += 1) {
    if (before[index] !== after[index]) {
      if (start === -1) start = index
      lastDifference = index
      continue
    }
    if (start !== -1 && index - lastDifference > MAXIMUM_JOIN_GAP) {
      spans.push({ start, length: lastDifference - start + 1 })
      start = -1
      lastDifference = -1
    }
  }

  if (start !== -1) spans.push({ start, length: lastDifference - start + 1 })
  return spans
}

const MAXIMUM_JOIN_GAP = 8

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  )
}
