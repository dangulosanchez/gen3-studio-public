import {
  readSong,
  sequenceSong,
  songToParts,
  type ImportedPart,
  type SequencedSong,
  type SongHeader,
  type SongSummary,
  type SongWriteOptions
} from '@gen3/rom-audio'
import type { RomImage } from '@gen3/rom-core'
import type { RomDocumentSession } from './document-sessions'

/**
 * Converts the editable score's actual playback state into write options.
 *
 * This deliberately does not consult the import form. Once the score exists,
 * its header, tempo and loop commands are what the user has been hearing and
 * editing, so they must also be what Add Track and the final ROM write retain.
 */
export function scoreWriteOptions(header: SongHeader, sequence: SequencedSong): SongWriteOptions {
  const loopLandings = sequence.trackLoops
    .map((loop) => loop.toTick)
    .filter((tick): tick is number => tick !== null)
  const commonLoopStart =
    loopLandings.length > 0 && loopLandings.every((tick) => tick === loopLandings[0])
      ? loopLandings[0]
      : 0

  return {
    voicegroup: header.voicegroup,
    beatsPerMinute: sequence.tempoChanges[0]?.beatsPerMinute ?? 120,
    priority: header.priority,
    reverb: header.reverb,
    ...(sequence.canonicalTicks === null
      ? {}
      : {
          loopTicks: Math.max(1, sequence.canonicalTicks),
          ...(commonLoopStart > 0 ? { loopStartTicks: commonLoopStart } : {})
        })
  }
}

/**
 * Resolves the exact editable import score that ROM preparation must write.
 *
 * Instrument-bank donors are ordinary song IDs and may change repeatedly. The
 * scratch ID is the identity of the score whose notes the user edited; using a
 * donor ID here would silently rebuild from the MIDI and discard those edits.
 */
export function requireScratchImportSource(
  session: RomDocumentSession,
  tableOffset: number,
  scratchSongId: number
): {
  readonly image: RomImage
  readonly song: SongSummary & { readonly header: SongHeader; readonly headerOffset: number }
  readonly sequence: SequencedSong
  readonly parts: readonly ImportedPart[]
  readonly options: SongWriteOptions
} {
  if (!session.hasSongBase(scratchSongId)) {
    throw new Error('The editable score is no longer available. Create it again before writing.')
  }

  const image = session.imageForSong(scratchSongId)
  const song = readSong(image, tableOffset, scratchSongId)
  if (!song.header || song.headerOffset === null) {
    throw new Error('The editable score could not be read. Nothing was prepared for writing.')
  }

  const header = song.header
  const headerOffset = song.headerOffset
  const sequence = sequenceSong(image, headerOffset)
  return {
    image,
    song: { ...song, header, headerOffset },
    sequence,
    parts: songToParts(sequence, image),
    options: scoreWriteOptions(header, sequence)
  }
}
