import { GBA_ROM_BASE, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { ChangeSetBuilder, applyChangeSet, type ChangeSet } from '@gen3/operations'
import {
  readSongHeader,
  readSongBlocks,
  sequenceSong,
  SONG_HEADER_SIZE,
  type SpaceReserver
} from '@gen3/rom-audio'

/** Move the edited native command graph intact, rather than reducing it to MIDI-like parts. */
export function buildScratchSongChangeSet(
  destination: RomImage,
  source: RomImage,
  headerOffset: number,
  entryOffset: number,
  reserver: SpaceReserver
): ChangeSet {
  const header = readSongHeader(source, headerOffset)
  if (header.trackCount < 1 || header.trackCount > 10)
    throw new Error('The music player supports one to ten tracks')
  const blocks = readSongBlocks(source, headerOffset)
  const headerLength = SONG_HEADER_SIZE + header.trackCount * 4
  const length = headerLength + [...blocks.values()].reduce((sum, b) => sum + b.length, 0)
  const allocation = reserver.propose(length, 4, 'preserve edited native song')
  if (!allocation) throw new Error(`No verified free-space span can hold this ${length} B song`)
  const start = allocation.span.start
  const bytes = new Uint8Array(length)
  bytes.set(source.readBytes(headerOffset, headerLength))
  const locations = new Map<number, number>()
  let cursor = headerLength
  for (const block of blocks.values()) {
    locations.set(block.offset, cursor)
    bytes.set(source.readBytes(block.offset, block.length), cursor)
    cursor += block.length
  }
  const address = new GbaAddressSpace(source.size)
  const relocate = (pointer: number): number => {
    const target = address.tryToOffset(pointer)
    for (const block of blocks.values()) {
      if (target !== null && block.eventOffsets.includes(target))
        return GBA_ROM_BASE + start + locations.get(block.offset)! + target - block.offset
    }
    throw new Error('The song contains a pointer that does not resolve to a command boundary')
  }
  const view = new DataView(bytes.buffer)
  header.tracks.forEach((pointer, index) =>
    view.setUint32(SONG_HEADER_SIZE + index * 4, relocate(pointer), true)
  )
  for (const block of blocks.values())
    block.events.forEach((event, index) => {
      if (event.kind === 'goto' || event.kind === 'patternCall' || event.kind === 'repeat') {
        const at =
          locations.get(block.offset)! +
          block.eventOffsets[index] -
          block.offset +
          (event.kind === 'repeat' ? 2 : 1)
        view.setUint32(at, relocate(event.target), true)
      }
    })
  const pointer = new Uint8Array(4)
  new DataView(pointer.buffer).setUint32(0, GBA_ROM_BASE + start, true)
  const change = new ChangeSetBuilder(destination, 'Write edited native score')
    .patch(start, bytes, 'Native song header and command graph, with relocated pointers')
    .patch(entryOffset, pointer, 'Song table destination')
    .build()
  const actual = sequenceSong(applyChangeSet(destination, change), start)
  const expected = sequenceSong(source, headerOffset)
  const musical = (song: typeof actual): string =>
    JSON.stringify({
      header: [
        song.header.trackCount,
        song.header.priority,
        song.header.reverb,
        song.header.voicegroup
      ],
      notes: song.notes.map(({ source, ...note }) => {
        void source
        return note
      }),
      controls: song.controlChanges.map(({ source, ...control }) => {
        void source
        return control
      }),
      tempos: song.tempoChanges,
      loops: song.trackLoops,
      ticks: song.canonicalTicks,
      length: song.lengthTicks
    })
  if (musical(actual) !== musical(expected))
    throw new Error('Saved native song does not reproduce the edited performance')
  return change
}
