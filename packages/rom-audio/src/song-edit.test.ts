import { describe, expect, it } from 'vitest'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { encodeTrack } from './encode-track'
import { readTrack, type TrackEvent } from './track'
import { SongEditSession, type SpaceReserver } from './song-edit'
import { sequenceSong, type NoteSource } from './sequencer'

/**
 * A one-song ROM, built from events so the fixture states its own intent.
 *
 * Everything here is checked by decoding the result rather than by comparing
 * bytes, because the point of the edit layer is that what comes back out is
 * what was asked for — not that it took any particular encoding to get there.
 */
function buildRom(
  tracks: readonly (readonly TrackEvent[])[],
  padding = 0x400
): {
  rom: RomImage
  headerOffset: number
  trackOffsets: number[]
} {
  const headerOffset = 0x100
  const bytes = new Uint8Array(0x2000).fill(0xff)

  let cursor = 0x200
  const trackOffsets: number[] = []
  for (const events of tracks) {
    const encoded = encodeTrack(events)
    bytes.set(encoded, cursor)
    trackOffsets.push(cursor)
    // Deliberately snug, so growth has to be detected rather than absorbed.
    cursor += encoded.length
  }

  bytes[headerOffset] = tracks.length
  bytes[headerOffset + 1] = 0
  bytes[headerOffset + 2] = 0
  bytes[headerOffset + 3] = 0
  trackOffsets.forEach((offset, index) => {
    const pointer = offset + GBA_ROM_BASE
    const at = headerOffset + 8 + index * 4
    bytes[at] = pointer & 0xff
    bytes[at + 1] = (pointer >>> 8) & 0xff
    bytes[at + 2] = (pointer >>> 16) & 0xff
    bytes[at + 3] = (pointer >>> 24) & 0xff
  })

  void padding
  return { rom: RomImage.from(bytes), headerOffset, trackOffsets }
}

/** Hands out one span, from a region the fixture leaves empty. */
function stubReserver(start = 0x1000): SpaceReserver & { proposals: number[] } {
  let cursor = start
  const proposals: number[] = []
  return {
    proposals,
    propose(size) {
      proposals.push(size)
      const span = { start: cursor, length: size }
      cursor += size
      return { span }
    }
  }
}

const melody: TrackEvent[] = [
  { kind: 'voice', voice: 5 },
  { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
  { kind: 'wait', ticks: 24 },
  { kind: 'note', key: 64, velocity: 100, gateTime: 12 },
  { kind: 'wait', ticks: 24 },
  { kind: 'end' }
]

function eventsOf(rom: RomImage, offset: number): readonly TrackEvent[] {
  return readTrack(rom, offset).events
}

describe('editing a song virtually', () => {
  it('adds and removes tracks through the same undo history as notes', () => {
    const second: TrackEvent[] = [
      { kind: 'voice', voice: 9 },
      { kind: 'note', key: 48, velocity: 90, gateTime: 12 },
      { kind: 'wait', ticks: 48 },
      { kind: 'end' }
    ]
    const { rom, headerOffset } = buildRom([melody, second])
    const session = new SongEditSession(rom, headerOffset, 10)

    session.transaction('Add track', () => session.addTrack(33))
    expect(session.trackCount).toBe(3)
    expect(session.candidate(stubReserver()).image.readU8(headerOffset)).toBe(3)

    expect(session.undo()).toBe('Add track')
    expect(session.trackCount).toBe(2)
    expect(session.candidate(stubReserver()).image.readU8(headerOffset)).toBe(2)

    session.redo()
    expect(session.trackCount).toBe(3)
    session.transaction('Remove track', () => session.removeTrack(0))
    expect(session.trackCount).toBe(2)
    const removed = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(removed.notes.some((note) => note.key === 60 || note.key === 64)).toBe(false)
    expect(removed.notes.some((note) => note.key === 48)).toBe(true)

    expect(session.undo()).toBe('Remove track')
    expect(session.trackCount).toBe(3)
  })

  it('adds, edits and deletes an automation point atomically', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const point = session.transaction('Add automation point', () =>
      session.insertControl(0, 12, 'volume', 72)
    )

    let song = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(song.controlChanges).toContainEqual(
      expect.objectContaining({ track: 0, tick: 12, kind: 'volume', value: 72 })
    )

    session.transaction('Change automation point', () => session.setControlValue(point, 55))
    song = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(song.controlChanges).toContainEqual(
      expect.objectContaining({ track: 0, tick: 12, kind: 'volume', value: 55 })
    )

    session.transaction('Delete automation point', () => session.deleteControl(point))
    song = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(song.controlChanges.some((change) => change.tick === 12)).toBe(false)
    session.undo()
    expect(
      sequenceSong(session.candidate(stubReserver()).image, headerOffset).controlChanges
    ).toContainEqual(expect.objectContaining({ tick: 12, value: 55 }))
  })

  it('moves score loop boundaries without deleting notes beyond a shorter loop', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    session.transaction('Change score loop', () => session.setLoop(12, 36, true))
    let song = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(song.canonicalTicks).toBe(36)
    expect(song.trackLoops[0]?.toTick).toBe(12)

    session.transaction('Lengthen score loop', () => session.setLoop(12, 72, true))
    song = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(song.canonicalTicks).toBe(72)
    expect(song.notes.some((note) => note.key === 64)).toBe(true)

    session.undo()
    expect(sequenceSong(session.candidate(stubReserver()).image, headerOffset).canonicalTicks).toBe(
      36
    )
  })

  it('leaves the original ROM untouched', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const before = rom.exportBytes()

    const session = new SongEditSession(rom, headerOffset)
    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, { key: 67 })
    session.candidate(stubReserver())

    expect(rom.exportBytes()).toEqual(before)
  })

  it('reports no pending changes until something is edited', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    expect(session.hasChanges).toBe(false)
    expect(session.plan().blocks).toEqual([])

    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, { key: 67 })
    expect(session.hasChanges).toBe(true)
  })

  it('edits ROM-native reverb through the candidate and undo history', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    session.transaction('Change reverb', () => session.setReverb(72))
    expect(session.reverb).toBe(72)
    expect(session.hasChanges).toBe(true)
    expect(session.headerChanged).toBe(true)
    expect(session.candidate().image.readU8(headerOffset + 3)).toBe(0x80 | 72)

    expect(session.undo()).toBe('Change reverb')
    expect(session.reverb).toBe(0)
    expect(session.hasChanges).toBe(false)
    expect(session.headerChanged).toBe(false)

    session.redo()
    expect(session.reverb).toBe(72)
    session.setReverb(0)
    expect(session.candidate().image.readU8(headerOffset + 3)).toBe(0)
  })

  it('changes the score tempo through the same undo history as note edits', () => {
    const timed: TrackEvent[] = [{ kind: 'tempo', beatsPerMinute: 120 }, ...melody]
    const { rom, headerOffset, trackOffsets } = buildRom([timed])
    const session = new SongEditSession(rom, headerOffset)

    session.transaction('Change tempo', () => session.setTempo(167))
    const changed = eventsOf(session.candidate().image, trackOffsets[0]!)
    expect(changed[0]).toEqual({ kind: 'tempo', beatsPerMinute: 166 })

    expect(session.undo()).toBe('Change tempo')
    expect(eventsOf(session.candidate().image, trackOffsets[0]!)[0]).toEqual({
      kind: 'tempo',
      beatsPerMinute: 120
    })
  })

  it('transposes a complete part as one undoable edit', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    session.transposeTrack(0, 12)
    const notes = eventsOf(session.candidate().image, trackOffsets[0]!).filter(
      (event): event is Extract<TrackEvent, { kind: 'note' }> => event.kind === 'note'
    )
    expect(notes.map((note) => note.key)).toEqual([72, 76])
    expect(session.undo()).toBe('Part 0 octave up')
    expect(eventsOf(session.candidate().image, trackOffsets[0]!)).toEqual(melody)
  })

  it('changes the instrument bank through the header and undo history', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const voicegroup = (GBA_ROM_BASE + 0x600) >>> 0

    session.transaction('Change instrument bank', () => session.setVoicegroup(voicegroup))
    expect(session.headerChanged).toBe(true)
    expect(session.candidate().image.readU32LE(headerOffset + 4)).toBe(voicegroup)

    expect(session.undo()).toBe('Change instrument bank')
    expect(session.headerChanged).toBe(false)
    expect(session.candidate().image.readU32LE(headerOffset + 4)).toBe(0xffffffff)
  })

  it('gives an interior traversal address the identity of its canonical event', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)
    const secondNoteOffset = session.blocks.get(block)!.eventOffsets[3]!

    expect(session.eventIdOf({ blockOffset: secondNoteOffset, eventIndex: 0 })).toBe(
      session.eventIdOf({ blockOffset: block, eventIndex: 3 })
    )
  })

  it('applies a pitch change that survives a decode of the candidate', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, { key: 67 })

    const { image, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])

    const events = eventsOf(image, trackOffsets[0]!)
    expect(events[1]).toEqual({ kind: 'note', key: 67, velocity: 100, gateTime: 12 })
    // The note that was not touched must be exactly as it was.
    expect(events[3]).toEqual({ kind: 'note', key: 64, velocity: 100, gateTime: 12 })
  })

  it('changes a note without disturbing the ones that inherit from it', () => {
    // The second note states no key or velocity, so it sounds like the first.
    const inheriting: TrackEvent[] = [
      { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'note', key: null, velocity: null, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'end' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([inheriting])
    const session = new SongEditSession(rom, headerOffset)

    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 }, { key: 72 })

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events[0]).toMatchObject({ key: 72 })
    // Pinned to what it sounded before the edit, rather than following along.
    expect(events[2]).toMatchObject({ key: 60 })
  })

  it('pins an inheriting note to what the deleted note actually sounded', () => {
    // The earlier version of this test used key 60, which is also the engine's
    // initial key — so pinning to the wrong value looked correct. A key that
    // differs from the default is what makes the assertion mean anything.
    const inheriting: TrackEvent[] = [
      { kind: 'note', key: 72, velocity: 110, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'note', key: null, velocity: null, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'end' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([inheriting])
    const session = new SongEditSession(rom, headerOffset)

    session.deleteNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 })

    const remaining = session.eventsAt(trackOffsets[0]!).find((event) => event.kind === 'note')
    expect(remaining).toMatchObject({ key: 72, velocity: 110 })
  })

  it('pins an inheriting note when the note before it is re-pitched', () => {
    const inheriting: TrackEvent[] = [
      { kind: 'note', key: 72, velocity: 110, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'note', key: null, velocity: null, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'end' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([inheriting])
    const session = new SongEditSession(rom, headerOffset)

    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 }, { key: 48 })

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events[0]).toMatchObject({ key: 48 })
    // It sounded 72 before the edit, and must go on sounding 72.
    expect(events[2]).toMatchObject({ key: 72 })
  })

  it('pins an inheriting note when the note it inherits from is deleted', () => {
    const inheriting: TrackEvent[] = [
      { kind: 'note', key: 60, velocity: 90, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'note', key: null, velocity: null, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'end' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([inheriting])
    const session = new SongEditSession(rom, headerOffset)

    session.deleteNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 })

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events.some((event) => event.kind === 'note' && event.key === 60)).toBe(true)
    expect(events.filter((event) => event.kind === 'note')).toHaveLength(1)
    // Deleting a note must not move anything: waits carry the time.
    expect(events.filter((event) => event.kind === 'wait')).toHaveLength(2)
  })

  it('inserts a note by splitting the wait that spans its tick', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    const source = session.insertNote(trackOffsets[0]!, 12, {
      key: 62,
      velocity: 80,
      gateTicks: 6
    })
    const events = session.eventsAt(trackOffsets[0]!)

    expect(events[source.eventIndex]).toMatchObject({ kind: 'note', key: 62, velocity: 80 })
    // The 24-tick wait became 12 before the note and 12 after it, so everything
    // downstream still lands where it did.
    const waits = events.filter((event) => event.kind === 'wait')
    expect(waits.reduce((sum, event) => sum + (event.kind === 'wait' ? event.ticks : 0), 0)).toBe(
      48
    )
  })

  it('keeps a block in place when the edit does not make it bigger', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, { key: 67 })

    const plan = session.plan()
    expect(plan.relocations).toBe(0)
    expect(plan.bytesToReserve).toBe(0)
    expect(plan.blocks[0]!.fitsInPlace).toBe(true)

    const reserver = stubReserver()
    session.candidate(reserver)
    expect(reserver.proposals).toEqual([])
  })

  it('reserves space and repoints the header when a block outgrows its span', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    // Enough new notes to guarantee the block no longer fits.
    for (let index = 0; index < 8; index += 1) {
      session.insertNote(trackOffsets[0]!, 1 + index, { key: 70, velocity: 90, gateTicks: 1 })
    }

    const plan = session.plan()
    expect(plan.relocations).toBe(1)
    expect(plan.bytesToReserve).toBeGreaterThan(plan.blocks[0]!.originalLength)
    expect(plan.pointersToRewrite).toBe(1)

    const reserver = stubReserver()
    const { image, placements, refusals } = session.candidate(reserver)
    expect(refusals).toEqual([])
    expect(placements[0]!.moved).toBe(true)

    // The header must now point at the new home, and the track must decode there.
    const pointer = image.readU32LE(headerOffset + 8)
    expect(pointer).toBe((placements[0]!.span.start + GBA_ROM_BASE) >>> 0)
    const moved = eventsOf(image, placements[0]!.span.start)
    expect(moved.filter((event) => event.kind === 'note')).toHaveLength(10)
  })

  it('refuses to place a grown block when no space is offered', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    for (let index = 0; index < 8; index += 1) {
      session.insertNote(trackOffsets[0]!, 1 + index, { key: 70, velocity: 90, gateTicks: 1 })
    }

    const { refusals, placements } = session.candidate()
    expect(placements).toEqual([])
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toContain('no space was reserved')
  })

  it('rewrites a pattern call when the pattern body moves', () => {
    const body: TrackEvent[] = [
      { kind: 'note', key: 48, velocity: 100, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'patternEnd' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([body])
    const bodyOffset = trackOffsets[0]!

    // A head that calls the body twice, so the body has two referrers.
    const head: TrackEvent[] = [
      { kind: 'patternCall', target: bodyOffset + GBA_ROM_BASE },
      { kind: 'patternCall', target: bodyOffset + GBA_ROM_BASE },
      { kind: 'end' }
    ]
    const bytes = rom.exportBytes()
    const headOffset = 0x300
    bytes.set(encodeTrack(head), headOffset)
    const pointer = headOffset + GBA_ROM_BASE
    bytes[headerOffset + 8] = pointer & 0xff
    bytes[headerOffset + 9] = (pointer >>> 8) & 0xff
    bytes[headerOffset + 10] = (pointer >>> 16) & 0xff
    bytes[headerOffset + 11] = (pointer >>> 24) & 0xff

    const session = new SongEditSession(RomImage.from(bytes), headerOffset)
    expect(session.blocks.get(bodyOffset)!.referrers).toHaveLength(2)

    for (let index = 0; index < 8; index += 1) {
      session.insertNote(bodyOffset, 1, { key: 70, velocity: 90, gateTicks: 1 })
    }

    const { image, placements, refusals } = session.candidate(stubReserver())
    expect(refusals).toEqual([])
    const moved = placements.find((placement) => placement.blockOffset === bodyOffset)!
    expect(moved.moved).toBe(true)

    // Both calls in the head must now name the new address.
    const headEvents = eventsOf(image, headOffset)
    const target = (moved.span.start + GBA_ROM_BASE) >>> 0
    expect(headEvents[0]).toEqual({ kind: 'patternCall', target })
    expect(headEvents[1]).toEqual({ kind: 'patternCall', target })
  })

  it('refuses to pretend a shared pattern command belongs to one track', () => {
    const body: TrackEvent[] = [
      { kind: 'note', key: 48, velocity: 100, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'patternEnd' }
    ]
    const emptyPart: TrackEvent[] = [{ kind: 'end' }]
    const { rom, headerOffset, trackOffsets } = buildRom([body, emptyPart])
    const bodyOffset = trackOffsets[0]!
    const headOffset = 0x300
    const bytes = rom.exportBytes()
    bytes.set(
      encodeTrack([{ kind: 'patternCall', target: bodyOffset + GBA_ROM_BASE }, { kind: 'end' }]),
      headOffset
    )
    const pointer = headOffset + GBA_ROM_BASE
    bytes[headerOffset + 8] = pointer & 0xff
    bytes[headerOffset + 9] = (pointer >>> 8) & 0xff
    bytes[headerOffset + 10] = (pointer >>> 16) & 0xff
    bytes[headerOffset + 11] = (pointer >>> 24) & 0xff
    const session = new SongEditSession(RomImage.from(bytes), headerOffset)

    expect(() =>
      session.reassignNote({ blockOffset: bodyOffset, eventIndex: 0 }, 1, {
        localTick: 0,
        key: 48,
        velocity: 100,
        gateTicks: 12
      })
    ).toThrow(/shared pattern/)
  })

  it('forgets changes on revert', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, { key: 67 })

    session.revert()

    expect(session.hasChanges).toBe(false)
    expect(session.eventsAt(trackOffsets[0]!)[1]).toMatchObject({ key: 60 })
  })

  it('refuses to edit something that is not a note', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)

    expect(() =>
      session.editNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 }, { key: 1 })
    ).toThrow(/is not a note/)
  })
})

/**
 * Moving, resizing and undoing.
 *
 * The invariant behind nearly every assertion here is that an edit is local:
 * one note changes and every other note stays exactly where and what it was.
 * Timing is checked by summing waits, because that is what actually decides
 * when a note sounds.
 */
describe('editing time', () => {
  const twoBars: TrackEvent[] = [
    { kind: 'voice', voice: 5 },
    { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'note', key: 64, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'note', key: 67, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'end' }
  ]

  /** Where each note sounds, so timing can be asserted without byte-counting. */
  function schedule(events: readonly TrackEvent[]): { tick: number; key: number | null }[] {
    const out: { tick: number; key: number | null }[] = []
    let tick = 0
    for (const event of events) {
      if (event.kind === 'wait') tick += event.ticks
      else if (event.kind === 'note' || event.kind === 'tie') out.push({ tick, key: event.key })
    }
    return out
  }

  function totalTicks(events: readonly TrackEvent[]): number {
    return events.reduce((sum, event) => sum + (event.kind === 'wait' ? event.ticks : 0), 0)
  }

  it('reports the tick a note sounds at', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    expect(session.tickOf({ blockOffset: trackOffsets[0]!, eventIndex: 1 })).toBe(0)
    expect(session.tickOf({ blockOffset: trackOffsets[0]!, eventIndex: 3 })).toBe(24)
    expect(session.tickOf({ blockOffset: trackOffsets[0]!, eventIndex: 5 })).toBe(48)
  })

  it('moves a note without disturbing the others', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    // The middle note, from beat one to halfway through beat two.
    session.moveNote({ blockOffset: trackOffsets[0]!, eventIndex: 3 }, 36)

    const played = schedule(session.eventsAt(trackOffsets[0]!))
    expect(played).toEqual([
      { tick: 0, key: 60 },
      { tick: 36, key: 64 },
      { tick: 48, key: 67 }
    ])
    // The track still runs the same length, so nothing after it shifted.
    expect(totalTicks(session.eventsAt(trackOffsets[0]!))).toBe(72)
  })

  it('moves a note backwards past its neighbour', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    session.moveNote({ blockOffset: trackOffsets[0]!, eventIndex: 5 }, 12)

    expect(schedule(session.eventsAt(trackOffsets[0]!))).toEqual([
      { tick: 0, key: 60 },
      { tick: 12, key: 67 },
      { tick: 24, key: 64 }
    ])
    expect(totalTicks(session.eventsAt(trackOffsets[0]!))).toBe(72)
  })

  it('keeps a moved note’s pitch when it was inheriting one', () => {
    const inheriting: TrackEvent[] = [
      { kind: 'note', key: 72, velocity: 110, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'note', key: null, velocity: null, gateTime: 12 },
      { kind: 'wait', ticks: 24 },
      { kind: 'end' }
    ]
    const { rom, headerOffset, trackOffsets } = buildRom([inheriting])
    const session = new SongEditSession(rom, headerOffset)

    // Landing before the note it used to follow, it must still sound 72 rather
    // than picking up whatever it now finds itself after.
    session.moveNote({ blockOffset: trackOffsets[0]!, eventIndex: 2 }, 0)

    const played = schedule(session.eventsAt(trackOffsets[0]!))
    expect(played.every((note) => note.key === 72)).toBe(true)
  })

  it('lets two notes sound at once on one track', () => {
    // Chords are legal: 162 of Emerald's tracks have overlapping notes.
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    session.insertNote(trackOffsets[0]!, 0, { key: 64, velocity: 90, gateTicks: 12 })
    session.insertNote(trackOffsets[0]!, 0, { key: 67, velocity: 90, gateTicks: 12 })

    const atZero = schedule(session.eventsAt(trackOffsets[0]!)).filter((note) => note.tick === 0)
    expect(atZero).toHaveLength(3)
    expect(atZero.map((note) => note.key).sort()).toEqual([60, 64, 67])
  })

  it('changes a note’s length in place while it still fits one command', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    session.setNoteLength({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, 96)

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events[1]).toMatchObject({ kind: 'note', gateTime: 96 })
    expect(totalTicks(events)).toBe(72)
  })

  it('turns an over-long note into a tie closed at the right tick', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    // 300 ticks is past anything one note command can say.
    session.setNoteLength({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, 300)

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events[1]).toMatchObject({ kind: 'tie', key: 60 })

    const endIndex = events.findIndex((event) => event.kind === 'endOfTie')
    expect(endIndex).toBeGreaterThan(0)
    expect(events[endIndex]).toMatchObject({ key: 60 })
    // The closing command has to land exactly where the note should stop.
    let tick = 0
    for (let at = 0; at < endIndex; at += 1) {
      const event = events[at]!
      if (event.kind === 'wait') tick += event.ticks
    }
    expect(tick).toBe(300)
  })

  it('turns a shortened tie back into an ordinary note', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    session.setNoteLength({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, 300)
    session.setNoteLength({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, 48)

    const events = session.eventsAt(trackOffsets[0]!)
    expect(events[1]).toMatchObject({ kind: 'note', gateTime: 48 })
    // The command that closed the tie must be gone, not left dangling.
    expect(events.some((event) => event.kind === 'endOfTie')).toBe(false)
  })

  it('survives a round trip through the encoder after moving and resizing', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([twoBars])
    const session = new SongEditSession(rom, headerOffset)

    session.moveNote({ blockOffset: trackOffsets[0]!, eventIndex: 3 }, 36)
    session.setNoteLength({ blockOffset: trackOffsets[0]!, eventIndex: 1 }, 300)

    const events = session.eventsAt(trackOffsets[0]!)
    const reparsed = readTrack(RomImage.from(encodeTrack(events)), 0).events

    // Not event-for-event: a wait longer than the length table's largest entry
    // is written as several commands, so 228 ticks comes back as 96, 96 and 36.
    // What has to survive is the music — when each note sounds, and for how long.
    expect(schedule(reparsed)).toEqual(schedule(events))
    expect(totalTicks(reparsed)).toBe(totalTicks(events))
    expect(reparsed.filter((event) => event.kind !== 'wait')).toEqual(
      events.filter((event) => event.kind !== 'wait')
    )
  })
})

/**
 * Moving a block that points into itself.
 *
 * A looping track ends with a `GOTO` back to its own start, and that jump's
 * position shifts whenever anything is inserted ahead of it. Writing the loop
 * pointer at the index the jump *used* to have puts it straight through
 * whatever now lives there — which decodes as whatever those bytes spell, and
 * turns a three-note riff into thousands of notes of noise.
 */
describe('relocating a block that loops', () => {
  const looping: TrackEvent[] = [
    { kind: 'voice', voice: 5 },
    { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'goto', target: 0 }
  ]

  function loopingRom(): { rom: RomImage; headerOffset: number; block: number } {
    const bytes = new Uint8Array(0x4000).fill(0xff)
    const headerOffset = 0x100
    const block = 0x200
    // The jump names the block's own start, as a real looping track does.
    const events = looping.map((event) =>
      event.kind === 'goto' ? { ...event, target: (block + GBA_ROM_BASE) >>> 0 } : event
    )
    bytes.set(encodeTrack(events), block)

    bytes[headerOffset] = 1
    const pointer = (block + GBA_ROM_BASE) >>> 0
    bytes[headerOffset + 8] = pointer & 0xff
    bytes[headerOffset + 9] = (pointer >>> 8) & 0xff
    bytes[headerOffset + 10] = (pointer >>> 16) & 0xff
    bytes[headerOffset + 11] = (pointer >>> 24) & 0xff
    return { rom: RomImage.from(bytes), headerOffset, block }
  }

  it('keeps the loop pointing at the block’s start after an insertion moves it', () => {
    const { rom, headerOffset, block } = loopingRom()
    const session = new SongEditSession(rom, headerOffset)

    session.transaction('Add', () =>
      session.insertNote(block, 12, { key: 67, velocity: 90, gateTicks: 6 })
    )

    const { image, placements, refusals } = session.candidate(stubReserver(0x1000))
    expect(refusals).toEqual([])
    const moved = placements[0]!

    const events = readTrack(image, moved.span.start).events
    const jump = events.find((event) => event.kind === 'goto')
    expect(jump).toBeDefined()
    // At the block's new start, not wherever the old index now points.
    expect(jump).toEqual({ kind: 'goto', target: (moved.span.start + GBA_ROM_BASE) >>> 0 })
  })

  it('accepts a second edit aimed at where the block moved to', () => {
    // Everything reads the song from the candidate, so once a block relocates
    // its notes are reported at the new address. A session that only knew the
    // old one would refuse the next edit — or, worse, aim it at whatever else
    // happens to live there.
    const { rom, headerOffset, block } = loopingRom()
    const session = new SongEditSession(rom, headerOffset)
    const reserver = stubReserver(0x1000)

    session.transaction('First', () =>
      session.insertNote(block, 12, { key: 67, velocity: 90, gateTicks: 6 })
    )
    const first = session.candidate(reserver)
    const moved = first.placements[0]!.span.start
    expect(moved).not.toBe(block)

    // Addressed the way the score now reports it.
    expect(() =>
      session.transaction('Second', () =>
        session.insertNote(moved, 18, { key: 72, velocity: 90, gateTicks: 6 })
      )
    ).not.toThrow()

    const second = session.candidate(reserver)
    expect(second.refusals).toEqual([])
    const notes = readTrack(second.image, second.placements[0]!.span.start).events.filter(
      (event) => event.kind === 'note'
    )
    expect(notes.map((note) => (note.kind === 'note' ? note.key : null))).toEqual([60, 67, 72])
  })

  it('maps decoded indices back across waits that expand during encoding', () => {
    const { rom, headerOffset, block } = loopingRom()
    const session = new SongEditSession(rom, headerOffset)
    const inserted = session.transaction('Add late note', () =>
      session.insertNote(block, 300, { key: 70, velocity: 90, gateTicks: 6 })
    )
    const eventId = session.eventIdOf(inserted)
    const { image, placements } = session.candidate(stubReserver(0x1000))
    const placed = placements[0]!.span.start
    const decoded = readTrack(image, placed).events
    const decodedIndex = decoded.findIndex((event) => event.kind === 'note' && event.key === 70)

    // The model holds one 276-tick wait; MP2K writes it as several commands,
    // so this decoded index is deliberately not the model's event index.
    expect(decodedIndex).not.toBe(inserted.eventIndex)
    const identity = session.identify({ blockOffset: placed, eventIndex: decodedIndex })
    expect(identity.eventId).toBe(eventId)
    expect(session.tickOf(identity.source)).toBe(300)
  })

  it('finds a track’s block whatever it has been moved to', () => {
    const { rom, headerOffset, block } = loopingRom()
    const session = new SongEditSession(rom, headerOffset)

    expect(session.blockForTrack(0)).toBe(block)
    expect(session.blockForTrack(3)).toBeNull()

    // Still the block this session knows it by, after it has moved.
    session.transaction('Add', () =>
      session.insertNote(block, 6, { key: 64, velocity: 90, gateTicks: 6 })
    )
    session.candidate(stubReserver(0x1000))
    expect(session.blockForTrack(0)).toBe(block)
  })

  it('reads the moved block back as exactly the notes it should hold', () => {
    const { rom, headerOffset, block } = loopingRom()
    const session = new SongEditSession(rom, headerOffset)
    session.transaction('Add', () =>
      session.insertNote(block, 12, { key: 67, velocity: 90, gateTicks: 6 })
    )

    const { image, placements } = session.candidate(stubReserver(0x1000))
    const events = readTrack(image, placements[0]!.span.start).events
    const notes = events.filter((event) => event.kind === 'note')

    // Two notes and nothing else: a pointer written over a note would leave a
    // stream that decodes into far more than this.
    expect(notes).toHaveLength(2)
    expect(notes.map((note) => (note.kind === 'note' ? note.key : null))).toEqual([60, 67])
  })
})

describe('taking edits back', () => {
  const melodyBlock: TrackEvent[] = [
    { kind: 'note', key: 60, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'note', key: 64, velocity: 100, gateTime: 12 },
    { kind: 'wait', ticks: 24 },
    { kind: 'end' }
  ]

  it('has nothing to undo before anything is edited', () => {
    const { rom, headerOffset } = buildRom([melodyBlock])
    const session = new SongEditSession(rom, headerOffset)

    expect(session.canUndo).toBe(false)
    expect(session.undo()).toBeNull()
  })

  it('undoes one edit and redoes it', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock])
    const session = new SongEditSession(rom, headerOffset)
    const source = { blockOffset: trackOffsets[0]!, eventIndex: 0 }

    session.transaction('Transpose', () => session.editNote(source, { key: 67 }))
    expect(session.eventsAt(trackOffsets[0]!)[0]).toMatchObject({ key: 67 })

    expect(session.undo()).toBe('Transpose')
    expect(session.eventsAt(trackOffsets[0]!)[0]).toMatchObject({ key: 60 })
    expect(session.hasChanges).toBe(false)

    expect(session.redo()).toBe('Transpose')
    expect(session.eventsAt(trackOffsets[0]!)[0]).toMatchObject({ key: 67 })
  })

  it('counts a move as one step, not the delete and insert it is made of', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock])
    const session = new SongEditSession(rom, headerOffset)

    session.transaction('Move', () =>
      session.moveNote({ blockOffset: trackOffsets[0]!, eventIndex: 0 }, 12)
    )

    expect(session.undoLabels).toEqual(['Move'])
    session.undo()
    expect(session.eventsAt(trackOffsets[0]!)).toEqual(melodyBlock)
  })

  it('keeps one event identity through a move, undo and redo', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)
    const original = { blockOffset: block, eventIndex: 0 }
    const eventId = session.eventIdOf(original)

    const moved = session.transaction('Move', () => session.moveNote(original, 12))
    expect(session.eventIdOf(moved)).toBe(eventId)

    session.undo()
    expect(session.eventIdOf(original)).toBe(eventId)

    session.redo()
    const movedAgain = session.eventsAt(block).findIndex((event, eventIndex) => {
      if (event.kind !== 'note' && event.kind !== 'tie') return false
      return session.eventIdOf({ blockOffset: block, eventIndex }) === eventId
    })
    expect(movedAgain).toBeGreaterThanOrEqual(0)
    expect(session.tickOf({ blockOffset: block, eventIndex: movedAgain })).toBe(12)
  })

  it('reassigns a note to another track without losing its identity or long duration', () => {
    const emptyPart: TrackEvent[] = [{ kind: 'voice', voice: 7 }, { kind: 'end' }]
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock, emptyPart])
    const session = new SongEditSession(rom, headerOffset)
    const original = { blockOffset: trackOffsets[0]!, eventIndex: 0 }
    const eventId = session.eventIdOf(original)

    const reassigned = session.transaction('Reassign', () =>
      session.reassignNote(original, 1, {
        localTick: 36,
        key: 60,
        velocity: 100,
        gateTicks: 300
      })
    )

    expect(reassigned.blockOffset).toBe(trackOffsets[1])
    expect(session.eventIdOf(reassigned)).toBe(eventId)
    expect(session.tickOf(reassigned)).toBe(36)
    expect(session.eventsAt(trackOffsets[1]!).some((event) => event.kind === 'tie')).toBe(true)
    expect(session.eventsAt(trackOffsets[1]!).some((event) => event.kind === 'endOfTie')).toBe(true)
    expect(session.eventsAt(trackOffsets[0]!)[0]).not.toMatchObject({ kind: 'note', key: 60 })

    expect(session.undo()).toBe('Reassign')
    expect(session.eventIdOf(original)).toBe(eventId)
    expect(session.eventsAt(trackOffsets[1]!)).toEqual(emptyPart)
  })

  it('abandons the redo branch once a new edit is made', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock])
    const session = new SongEditSession(rom, headerOffset)
    const source = { blockOffset: trackOffsets[0]!, eventIndex: 0 }

    session.transaction('First', () => session.editNote(source, { key: 67 }))
    session.undo()
    expect(session.canRedo).toBe(true)

    session.transaction('Second', () => session.editNote(source, { key: 62 }))
    expect(session.canRedo).toBe(false)
  })

  it('walks a whole history back to where it started', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melodyBlock])
    const session = new SongEditSession(rom, headerOffset)
    const source = { blockOffset: trackOffsets[0]!, eventIndex: 0 }

    // Each operation returns where the note ended up, because a move is a
    // removal and an insertion — the index it had before means nothing after.
    session.transaction('a', () => session.editNote(source, { key: 61 }))
    const moved = session.transaction('b', () => session.moveNote(source, 12))
    session.transaction('c', () => session.setNoteLength(moved, 300))
    session.transaction('d', () =>
      session.insertNote(trackOffsets[0]!, 6, { key: 70, velocity: 90, gateTicks: 3 })
    )

    while (session.canUndo) session.undo()

    expect(session.hasChanges).toBe(false)
    expect(session.eventsAt(trackOffsets[0]!)).toEqual(melodyBlock)
  })
})

/**
 * Editing several notes at once.
 *
 * The hazard is ordering. A move is a removal and an insertion, so the moment
 * one note in a selection shifts, every index after it names a different event
 * — and a batch that ignored that would quietly edit the wrong notes half way
 * through. These check the result rather than the mechanism.
 */
describe('batch edits', () => {
  /**
   * Onsets and the pitches that actually sound.
   *
   * Inheritance is resolved here rather than reading the raw key, because a
   * note written with no key of its own is not silent or wrong — it sounds
   * whatever came before it, and that is what these assertions are about.
   */
  function schedule(events: readonly TrackEvent[]): { tick: number; key: number }[] {
    const out: { tick: number; key: number }[] = []
    let tick = 0
    let key = 60
    for (const event of events) {
      if (event.kind === 'wait') tick += event.ticks
      else if (event.kind === 'note' || event.kind === 'tie') {
        key = event.key ?? key
        out.push({ tick, key })
      }
    }
    return out
  }

  /** Four notes deliberately off the grid, the last two inheriting. */
  const sloppy: TrackEvent[] = [
    { kind: 'note', key: 60, velocity: 100, gateTime: 6 },
    { kind: 'wait', ticks: 7 },
    { kind: 'note', key: 62, velocity: 100, gateTime: 6 },
    { kind: 'wait', ticks: 6 },
    { kind: 'note', key: null, velocity: null, gateTime: 6 },
    { kind: 'wait', ticks: 5 },
    { kind: 'note', key: null, velocity: null, gateTime: 6 },
    { kind: 'wait', ticks: 12 },
    { kind: 'end' }
  ]

  function sourcesOf(session: SongEditSession, blockOffset: number): NoteSource[] {
    const events = session.eventsAt(blockOffset)
    const out: NoteSource[] = []
    events.forEach((event, eventIndex) => {
      if (event.kind === 'note' || event.kind === 'tie') out.push({ blockOffset, eventIndex })
    })
    return out
  }

  it('quantises every note in a selection, not just the first', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    // Onsets are 0, 7, 13, 18; the nearest sixth is 0, 6, 12, 18.
    const before = schedule(session.eventsAt(block))
    expect(before.map((note) => note.tick)).toEqual([0, 7, 13, 18])

    session.applyBatch(
      'Quantise',
      sourcesOf(session, block).map((source, index) => ({
        kind: 'move' as const,
        source,
        deltaTicks: [0, -1, -1, 0][index]!
      }))
    )

    expect(schedule(session.eventsAt(block)).map((note) => note.tick)).toEqual([0, 6, 12, 18])
  })

  it('can batch-edit a newly inserted note after its address changes', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)
    const inserted = session.transaction('Draw', () =>
      session.insertNote(block, 3, { key: 69, velocity: 90, gateTicks: 6 })
    )
    const eventId = session.eventIdOf(inserted)

    session.applyBatch('Move and transpose', [
      { kind: 'move', source: inserted, deltaTicks: 6 },
      { kind: 'edit', source: inserted, key: 72 }
    ])

    const eventIndex = session.eventsAt(block).findIndex((event, index) => {
      if (event.kind !== 'note' && event.kind !== 'tie') return false
      return session.eventIdOf({ blockOffset: block, eventIndex: index }) === eventId
    })
    expect(eventIndex).toBeGreaterThanOrEqual(0)
    expect(session.eventsAt(block)[eventIndex]).toMatchObject({ key: 72 })
    expect(session.tickOf({ blockOffset: block, eventIndex })).toBe(9)
  })

  it('inserts a multi-track clipboard as one undoable step and returns stable identities', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy, sloppy])
    const session = new SongEditSession(rom, headerOffset)

    const eventIds = session.applyBatch('Paste 2 notes', [
      { kind: 'insert', track: 0, localTick: 24, key: 70, velocity: 81, gateTicks: 9 },
      { kind: 'insert', track: 1, localTick: 30, key: 74, velocity: 93, gateTicks: 12 }
    ])

    expect(eventIds).toHaveLength(2)
    expect(new Set(eventIds).size).toBe(2)
    expect(schedule(session.eventsAt(trackOffsets[0]!))).toContainEqual({ tick: 24, key: 70 })
    expect(schedule(session.eventsAt(trackOffsets[1]!))).toContainEqual({ tick: 30, key: 74 })
    expect(session.undoLabels.at(-1)).toBe('Paste 2 notes')

    session.undo()
    expect(schedule(session.eventsAt(trackOffsets[0]!))).not.toContainEqual(
      expect.objectContaining({ key: 70 })
    )
    expect(schedule(session.eventsAt(trackOffsets[1]!))).not.toContainEqual(
      expect.objectContaining({ key: 74 })
    )
  })

  it('rejects an invalid clipboard destination before inserting anything', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const session = new SongEditSession(rom, headerOffset)
    const before = schedule(session.eventsAt(trackOffsets[0]!))

    expect(() =>
      session.applyBatch('Paste', [
        { kind: 'insert', track: 0, localTick: 24, key: 70, velocity: 81, gateTicks: 9 },
        { kind: 'insert', track: 9, localTick: 30, key: 74, velocity: 93, gateTicks: 12 }
      ])
    ).toThrow('no part 9')
    expect(schedule(session.eventsAt(trackOffsets[0]!))).toEqual(before)
    expect(session.canUndo).toBe(false)
  })

  it('keeps every pitch when quantising a run of inheriting notes', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    const pitchesBefore = schedule(session.eventsAt(block)).length
    session.applyBatch(
      'Quantise',
      sourcesOf(session, block).map((source) => ({
        kind: 'move' as const,
        source,
        deltaTicks: -1
      }))
    )

    const after = schedule(session.eventsAt(block))
    expect(after).toHaveLength(pitchesBefore)
    // The two notes that inherited must still sound 62, not drift to a default.
    expect(after.map((note) => note.key)).toEqual([60, 62, 62, 62])
  })

  it('transposes a whole selection as one step', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    session.applyBatch(
      'Transpose',
      sourcesOf(session, block).map((source) => ({ kind: 'edit' as const, source, key: 70 }))
    )

    expect(schedule(session.eventsAt(block)).every((note) => note.key === 70)).toBe(true)
    expect(session.undoLabels).toEqual(['Transpose'])

    session.undo()
    expect(schedule(session.eventsAt(block)).map((note) => note.key)).toEqual([60, 62, 62, 62])
  })

  it('deletes several notes without losing track of which is which', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    const sources = sourcesOf(session, block)
    session.applyBatch('Delete', [
      { kind: 'delete', source: sources[0]! },
      { kind: 'delete', source: sources[2]! }
    ])

    const after = schedule(session.eventsAt(block))
    expect(after).toHaveLength(2)
    // The survivors keep their own onsets: deleting changes no timing at all.
    expect(after.map((note) => note.tick)).toEqual([7, 18])
  })

  it('ignores an edit whose note an earlier edit in the batch removed', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    const sources = sourcesOf(session, block)
    expect(() =>
      session.applyBatch('Mixed', [
        { kind: 'delete', source: sources[1]! },
        { kind: 'edit', source: sources[1]!, key: 80 }
      ])
    ).not.toThrow()

    expect(schedule(session.eventsAt(block))).toHaveLength(3)
  })

  it('moves notes backwards past each other without corrupting the run', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([sloppy])
    const block = trackOffsets[0]!
    const session = new SongEditSession(rom, headerOffset)

    const sources = sourcesOf(session, block)
    session.applyBatch('Shuffle', [
      { kind: 'move', source: sources[3]!, deltaTicks: -18 },
      { kind: 'move', source: sources[0]!, deltaTicks: 18 }
    ])

    const after = schedule(session.eventsAt(block))
    expect(after).toHaveLength(4)
    // Whatever the order, every note still has a home and its own pitch.
    expect(after.map((note) => note.tick).every((tick) => tick >= 0)).toBe(true)
    expect([...after].sort((left, right) => left.key - right.key).map((note) => note.key)).toEqual([
      60, 62, 62, 62
    ])
  })
})

describe('recording take history', () => {
  it('undoes and redoes multiple committed batches as one complete take', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const add = (key: number, group: string): readonly string[] =>
      session.applyBatch(
        'Record take',
        [{ kind: 'insert', track: 0, localTick: 12, key, velocity: 90, gateTicks: 6 }],
        group
      )
    add(67, 'take-a')
    add(69, 'take-a')
    expect(session.undoLabels).toEqual(['Record take'])
    expect(session.eventsAt(trackOffsets[0]).filter((e) => e.kind === 'note')).toHaveLength(4)
    session.undo()
    expect(session.eventsAt(trackOffsets[0]).filter((e) => e.kind === 'note')).toHaveLength(2)
    session.redo()
    expect(session.eventsAt(trackOffsets[0]).filter((e) => e.kind === 'note')).toHaveLength(4)
    add(71, 'take-a')
    expect(session.undoLabels).toHaveLength(2)
  })
  it('does not absorb an ordinary edit or a different take into a previous group', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const edits = [
      { kind: 'insert' as const, track: 0, localTick: 12, key: 67, velocity: 90, gateTicks: 6 }
    ]
    session.applyBatch('Record take', edits, 'a')
    session.applyBatch('Draw note', edits)
    session.applyBatch('Record take', edits, 'a')
    session.applyBatch('Record take', edits, 'b')
    expect(session.undoLabels).toEqual(['Record take', 'Draw note', 'Record take', 'Record take'])
  })
  it('rolls back a failed continuation while keeping the earlier take undoable', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const edit = {
      kind: 'insert' as const,
      track: 0,
      localTick: 12,
      key: 67,
      velocity: 90,
      gateTicks: 6
    }
    session.applyBatch('Record take', [edit], 'a')
    expect(() =>
      session.transaction(
        'Record take',
        () => {
          session.insertNote(trackOffsets[0], 24, { key: 69, velocity: 90, gateTicks: 6 })
          throw new Error('rejected')
        },
        'a'
      )
    ).toThrow('rejected')
    expect(session.eventsAt(trackOffsets[0]).filter((e) => e.kind === 'note')).toHaveLength(3)
    session.undo()
    expect(session.eventsAt(trackOffsets[0]).filter((e) => e.kind === 'note')).toHaveLength(2)
  })
})

describe('mixed note and automation phrase history', () => {
  it('keeps controller targets stable through preceding insertions and undoes everything together', () => {
    const { rom, headerOffset } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    const point = session.transaction('Setup', () => session.insertControl(0, 24, 'volume', 40))
    const ids = session.applyBatch('Paste phrase', [
      { kind: 'insertControl', track: 0, localTick: 0, controller: 'pan', value: -30 },
      { kind: 'insert', track: 0, localTick: 12, key: 67, velocity: 90, gateTicks: 6 },
      { kind: 'deleteControl', source: point },
      { kind: 'insertControl', track: 0, localTick: 24, controller: 'volume', value: 80 }
    ])
    expect(ids).toHaveLength(1)
    const read = () => sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(read().notes).toHaveLength(3)
    expect(
      read()
        .controlChanges.filter((p) => p.kind === 'volume')
        .map((p) => p.value)
    ).toEqual([80])
    expect(session.undo()).toBe('Paste phrase')
    expect(read().notes).toHaveLength(2)
    expect(
      read()
        .controlChanges.filter((p) => p.kind === 'volume')
        .map((p) => p.value)
    ).toEqual([40])
    expect(session.redo()).toBe('Paste phrase')
    expect(read().notes).toHaveLength(3)
  })
  it('rolls back notes and controls when a later operation fails', () => {
    const { rom, headerOffset, trackOffsets } = buildRom([melody])
    const session = new SongEditSession(rom, headerOffset)
    expect(() =>
      session.applyBatch('Bad phrase', [
        { kind: 'insertControl', track: 0, localTick: 12, controller: 'volume', value: 40 },
        { kind: 'insert', track: 0, localTick: 12, key: 67, velocity: 90, gateTicks: 6 },
        { kind: 'deleteControl', source: { blockOffset: trackOffsets[0], eventIndex: 1 } }
      ])
    ).toThrow('not an automation point')
    const result = sequenceSong(session.candidate(stubReserver()).image, headerOffset)
    expect(result.notes).toHaveLength(2)
    expect(result.controlChanges.filter((p) => p.kind === 'volume')).toHaveLength(0)
    expect(session.undo()).toBeNull()
  })
})

it('keeps musical history identities stable across Undo/Redo and distinct after branching', () => {
  const { rom, headerOffset } = buildRom([melody])
  const session = new SongEditSession(rom, headerOffset)
  session.transaction('First', () => {})
  const first = session.undoEntryIds[0]
  session.undo()
  expect(session.redoEntryIds).toEqual([first])
  session.redo()
  expect(session.undoEntryIds).toEqual([first])
  session.undo()
  session.transaction('First', () => {})
  expect(session.undoEntryIds[0]).not.toBe(first)
  expect(session.redoEntryIds).toEqual([])
})
