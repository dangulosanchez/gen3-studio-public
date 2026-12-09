/**
 * A MIDI source document keeps the file, not just its audible notes. Project
 * files also carry compiler loop markers, controllers and metadata which a
 * performance exporter cannot recreate. Untouched saves return the original
 * bytes; changing a note rebuilds only its track chunk.
 */
export interface MidiSourceEvent {
  readonly id: string
  readonly tick: number
  readonly order: number
  /** Explicit status even when the original event used running status. */
  readonly message: Uint8Array
}
export interface MidiSourceNote {
  readonly id: string
  readonly track: number
  readonly channel: number
  readonly key: number
  readonly velocity: number
  readonly tick: number
  readonly duration: number
  readonly endId: string
}
export interface MidiSourceDocument {
  readonly bytes: Uint8Array
  readonly warnings: readonly string[]
  readonly division: number
  readonly tracks: readonly {
    readonly start: number
    readonly end: number
    readonly events: readonly MidiSourceEvent[]
  }[]
  readonly notes: readonly MidiSourceNote[]
}
export interface MidiSourceNoteEdit {
  readonly id: string
  readonly insert?: Omit<MidiSourceNote, 'id' | 'endId'>
  readonly remove?: boolean
  readonly key?: number
  readonly velocity?: number
  readonly tick?: number
  readonly duration?: number
  /**
   * New data bytes for an existing channel message that is not a note — a
   * part's program change, say. Its time and channel stay where they were.
   */
  readonly data?: readonly number[]
  /**
   * A new part: a track chunk appended after the file's own, holding a program
   * change on `channel`. Existing tracks keep their indices, so every note
   * identity in the file stays what it was. Notes reach it as inserts.
   */
  readonly appendTrack?: {
    readonly track: number
    readonly channel: number
    readonly program: number
  }
  /** A new event that is not a note — a tempo, a loop marker — inserted as given. */
  readonly event?: {
    readonly track: number
    readonly tick: number
    readonly message: readonly number[]
  }
}

export function readMidiSource(input: Uint8Array): MidiSourceDocument {
  const bytes = new Uint8Array(input)
  const view = new DataView(bytes.buffer)
  const text = (offset: number): string =>
    String.fromCharCode(...bytes.subarray(offset, offset + 4))
  const lengthAt = (offset: number): number => {
    if (offset + 8 > bytes.length) throw new Error('Truncated MIDI chunk header')
    const length = view.getUint32(offset + 4)
    if (offset + 8 + length > bytes.length) throw new Error('Truncated MIDI chunk')
    return length
  }
  if (text(0) !== 'MThd' || lengthAt(0) < 6) throw new Error('Missing MIDI header')
  if (view.getUint16(8) > 1)
    throw new Error('Only MIDI formats 0 and 1 can share a project timeline')
  const division = view.getUint16(12)
  if (!division || division & 0x8000)
    throw new Error('Project note editing needs MIDI ticks per beat')
  const tracks: MidiSourceDocument['tracks'][number][] = []
  const notes: MidiSourceNote[] = []
  const warnings: string[] = []
  for (let chunk = 8 + lengthAt(0); chunk < bytes.length;) {
    const size = lengthAt(chunk)
    const end = chunk + 8 + size
    if (text(chunk) !== 'MTrk') {
      chunk = end
      continue
    }
    const events: MidiSourceEvent[] = []
    const pending = new Map<string, MidiSourceEvent[]>()
    // Repeated note-ons on one channel/key have no unique note-off identity.
    // Keep those events intact but do not expose an ambiguous editable note.
    const ambiguous = new Set<string>()
    let cursor = chunk + 8,
      tick = 0,
      running = 0
    const byte = (): number => {
      if (cursor >= end) throw new Error('Truncated MIDI event')
      return bytes[cursor++]
    }
    const variable = (): number => {
      let value = 0
      for (let i = 0; i < 4; i++) {
        const next = byte()
        value = value * 128 + (next & 127)
        if (!(next & 128)) return value
      }
      throw new Error('MIDI variable-length value exceeds four bytes')
    }
    while (cursor < end) {
      tick += variable()
      let status = bytes[cursor]
      if (status < 0x80) {
        if (!running) throw new Error('MIDI running status has no channel status')
        status = running
      } else byte()
      let message: Uint8Array
      if (status >= 0x80 && status <= 0xef) {
        running = status
        const data = Array.from(
          { length: status >> 4 === 0xc || status >> 4 === 0xd ? 1 : 2 },
          byte
        )
        if (data.some((value) => value > 127)) {
          // Some shipped expansion MIDIs encode volume 128. mid2agb accepts
          // that byte; retain it rather than silently clamping the source.
          if (status >> 4 !== 0xb || data[0] > 127) throw new Error('Invalid MIDI channel data')
          warnings.push(`Track ${tracks.length}: retained nonstandard controller value ${data[1]}`)
        }
        message = Uint8Array.from([status, ...data])
      } else if (status === 0xff || status === 0xf0 || status === 0xf7) {
        running = 0
        const start = cursor
        if (status === 0xff) byte()
        const length = variable()
        if (cursor + length > end) throw new Error('Truncated MIDI metadata or SysEx')
        cursor += length
        message = new Uint8Array(1 + cursor - start)
        message[0] = status
        message.set(bytes.subarray(start, cursor), 1)
      } else throw new Error(`Unsupported MIDI system status ${status.toString(16)}`)
      const event = { id: `${tracks.length}:${events.length}`, tick, order: events.length, message }
      events.push(event)
      const kind = status >> 4
      if (kind !== 8 && kind !== 9) continue
      const key = `${status & 15}:${message[1]}`
      const held = pending.get(key) ?? []
      if (kind === 9 && message[2] > 0) {
        if (held.length) ambiguous.add(key)
        held.push(event)
        pending.set(key, held)
      } else {
        const on = held.shift()
        if (on && !ambiguous.has(key))
          notes.push({
            id: on.id,
            endId: event.id,
            track: tracks.length,
            channel: status & 15,
            key: message[1],
            velocity: on.message[2],
            tick: on.tick,
            duration: tick - on.tick
          })
        if (!held.length) ambiguous.delete(key)
      }
    }
    tracks.push({ start: chunk, end, events })
    chunk = end
  }
  if (tracks.length !== view.getUint16(10))
    throw new Error('MIDI header track count differs from its chunks')
  return { bytes, division, tracks, notes, warnings }
}

function variable(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0x0fffffff)
    throw new Error('MIDI event gap is outside the supported range')
  const result = [value & 127]
  while ((value = Math.floor(value / 128))) result.unshift((value & 127) | 128)
  return result
}

export function editMidiSource(
  document: MidiSourceDocument,
  edits: readonly MidiSourceNoteEdit[]
): Uint8Array {
  const removed = new Set<string>()
  const additions = new Map<number, MidiSourceEvent[]>()
  const expected: MidiSourceNote[] = []
  const replacements = new Map<string, { tick: number; message: Uint8Array }>()
  const byId = new Map(document.notes.map((note) => [note.id, note]))
  const touched = new Set<string>()
  const appended = edits
    .flatMap((edit) => (edit.appendTrack ? [edit.appendTrack] : []))
    .sort((a, b) => a.track - b.track)
  appended.forEach((part, index) => {
    if (
      part.track !== document.tracks.length + index ||
      ![part.channel, part.program].every(Number.isInteger) ||
      part.channel < 0 ||
      part.channel > 15 ||
      part.program < 0 ||
      part.program > 127
    )
      throw new Error('Invalid MIDI part addition')
  })
  // An appended chunk starts as its program change and end of track.
  const tracks = [
    ...document.tracks,
    ...appended.map((part) => ({
      start: document.bytes.length,
      end: document.bytes.length,
      events: [
        {
          id: `${part.track}:0`,
          tick: 0,
          order: 0,
          message: Uint8Array.from([0xc0 | part.channel, part.program])
        },
        { id: `${part.track}:1`, tick: 0, order: 1, message: Uint8Array.from([0xff, 0x2f, 0]) }
      ]
    }))
  ]
  for (const edit of edits) {
    if (touched.has(edit.id)) throw new Error('A MIDI note may be edited only once per transaction')
    touched.add(edit.id)
    if (edit.appendTrack) continue
    if (edit.event) {
      const { track, tick, message } = edit.event
      const status = message[0] ?? 0
      if (
        !tracks[track] ||
        !Number.isInteger(tick) ||
        tick < 0 ||
        status >> 4 === 8 ||
        status >> 4 === 9 ||
        status < 0x80 ||
        !message.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255) ||
        (status === 0xff && message[1] === 0x2f)
      )
        throw new Error('Invalid inserted MIDI event')
      const list = additions.get(track) ?? []
      list.push({
        id: edit.id,
        tick,
        order: tracks[track].events.length + list.length,
        message: Uint8Array.from(message)
      })
      additions.set(track, list)
      continue
    }
    // An existing event that is not a note — a controller, a program, a tempo,
    // a loop marker — can take new data, move, or go. Notes go the note way.
    const other = byId.has(edit.id)
      ? undefined
      : document.tracks.flatMap((track) => track.events).find((event) => event.id === edit.id)
    const otherKind = (other?.message[0] ?? 0) >> 4
    // A note event no pairable note owns (a same-key overlap, a stray note-off)
    // can only be removed raw; anything else here is a non-note event.
    if (other && !edit.insert && ((otherKind !== 8 && otherKind !== 9) || edit.remove)) {
      if (other.message[0] === 0xff && other.message[1] === 0x2f)
        throw new Error('The end of a MIDI track moves with its last event')
      if (edit.remove) {
        removed.add(other.id)
        continue
      }
      const meta = other.message[0] === 0xff
      const data = edit.data ?? [...other.message.subarray(1)]
      if (
        (edit.data && !meta && (otherKind < 0xa || otherKind > 0xe)) ||
        (edit.data && meta && (data[0] !== other.message[1] || data[1] !== other.message[2])) ||
        data.length !== other.message.length - 1 ||
        !data.every((value) => Number.isInteger(value) && value >= 0 && value <= (meta ? 255 : 127))
      )
        throw new Error('Invalid MIDI message data')
      const tick = edit.tick ?? other.tick
      if (!Number.isInteger(tick) || tick < 0) throw new Error('Invalid MIDI event time')
      replacements.set(other.id, { tick, message: Uint8Array.from([other.message[0], ...data]) })
      continue
    }
    if (edit.data) throw new Error('Only controller, program, bend and meta events take new data')
    if (
      edit.insert &&
      (byId.has(edit.id) ||
        document.tracks.some((track) => track.events.some((event) => event.id === edit.id)))
    )
      throw new Error('Inserted MIDI identity already exists')
    const note = edit.insert
      ? { ...edit.insert, id: edit.id, endId: `${edit.id}:off` }
      : byId.get(edit.id)
    if (!note) throw new Error('The source note is missing or has ambiguous note-off pairing')
    if (
      !tracks[note.track] ||
      !Number.isInteger(note.channel) ||
      note.channel < 0 ||
      note.channel > 15
    )
      throw new Error('Invalid MIDI insertion track or channel')
    if (edit.remove) {
      if (!edit.insert) {
        removed.add(note.id)
        removed.add(note.endId)
      }
      continue
    }
    const key = edit.key ?? note.key,
      velocity = edit.velocity ?? note.velocity
    const tick = edit.tick ?? note.tick,
      duration = edit.duration ?? note.duration
    if (
      ![key, velocity, tick, duration].every(Number.isInteger) ||
      key < 0 ||
      key > 127 ||
      velocity < 1 ||
      velocity > 127 ||
      tick < 0 ||
      duration < 0
    )
      throw new Error('Invalid MIDI note edit')
    expected.push({ ...note, key, velocity, tick, duration })
    if (
      !edit.insert &&
      key === note.key &&
      velocity === note.velocity &&
      tick === note.tick &&
      duration === note.duration
    )
      continue
    const events = tracks[note.track].events
    if (edit.insert) {
      const list = additions.get(note.track) ?? []
      const order = events.length + list.length
      list.push(
        {
          id: note.id,
          tick,
          order,
          message: Uint8Array.from([0x90 | note.channel, key, velocity])
        },
        {
          id: note.endId,
          tick: tick + duration,
          order: duration > 0 ? -1 : order + 1,
          message: Uint8Array.from([0x80 | note.channel, key, 0])
        }
      )
      additions.set(note.track, list)
      continue
    }
    const on = events.find((event) => event.id === note.id)!.message.slice()
    const off = events.find((event) => event.id === note.endId)!.message.slice()
    on[1] = off[1] = key
    on[2] = velocity
    replacements.set(note.id, { tick, message: on })
    replacements.set(note.endId, { tick: tick + duration, message: off })
  }
  expected.push(...document.notes.filter((note) => !touched.has(note.id)))
  if (!replacements.size && !removed.size && !additions.size && !appended.length)
    return document.bytes.slice()
  const pieces: Uint8Array[] = []
  let cursor = 0
  for (const [index, track] of tracks.entries()) {
    if (
      index < document.tracks.length &&
      !additions.has(index) &&
      !track.events.some((event) => replacements.has(event.id) || removed.has(event.id))
    )
      continue
    pieces.push(document.bytes.subarray(cursor, track.start))
    const events = [
      ...track.events
        .filter((event) => !removed.has(event.id))
        .map((event) => ({ ...event, ...replacements.get(event.id) })),
      ...(additions.get(index) ?? []).map((event) => ({ ...event }))
    ]
    const latest = events.reduce((last, event) => Math.max(last, event.tick), 0)
    // Keep end-of-track behind notes lengthened beyond the original ending.
    for (const event of events)
      if (event.message[0] === 0xff && event.message[1] === 0x2f)
        event.tick = Math.max(event.tick, latest)
    const ending = (event: MidiSourceEvent): number =>
      Number(event.message[0] === 0xff && event.message[1] === 0x2f)
    events.sort((a, b) => a.tick - b.tick || ending(a) - ending(b) || a.order - b.order)
    const payload: number[] = []
    let tick = 0
    for (const event of events) {
      payload.push(...variable(event.tick - tick))
      for (const byte of event.message) payload.push(byte)
      tick = event.tick
    }
    const encoded = new Uint8Array(8 + payload.length)
    encoded.set([77, 84, 114, 107])
    new DataView(encoded.buffer).setUint32(4, payload.length)
    encoded.set(payload, 8)
    pieces.push(encoded)
    cursor = track.end
  }
  pieces.push(document.bytes.subarray(cursor))
  const result = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    result.set(piece, at)
    at += piece.length
  }
  if (appended.length) {
    // A single-track file cannot hold a second chunk; format 1 can.
    const header = new DataView(result.buffer)
    if (header.getUint16(8) === 0) header.setUint16(8, 1)
    header.setUint16(10, tracks.length)
  }
  // Moving a note onto another note of the same key can change which off
  // event closes it. Refuse that ambiguity rather than changing other music.
  const normalize = (notes: readonly MidiSourceNote[]): string =>
    JSON.stringify(
      notes
        .map((note) => [
          note.track,
          note.channel,
          note.tick,
          note.duration,
          note.key,
          note.velocity
        ])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    )
  if (normalize(readMidiSource(result).notes) !== normalize(expected))
    throw new Error('This edit makes MIDI note-off pairing ambiguous; move the notes apart first')
  return result
}
