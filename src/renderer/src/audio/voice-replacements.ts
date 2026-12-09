import type { VoiceReplacement } from '@gen3/rom-audio'

interface ReplacementLocation {
  bar: number
  track: number
  tick: number
  held: number
  tails: number
  channels: Set<number>
  incomingTracks: Set<number>
  noteIds: Set<string>
}

/** Group actual engine events, keeping auditions out of score recommendations. */
export function replacementLocations(
  events: readonly VoiceReplacement[],
  ticksPerBar: number
): ReplacementLocation[] {
  const groups = new Map<string, ReplacementLocation>()
  for (const event of events) {
    if (event.audition) continue
    const bar = Math.floor(event.tick / Math.max(1, ticksPerBar)) + 1
    const key = `${bar}:${event.track}`
    let group = groups.get(key)
    if (!group) {
      group = {
        bar,
        track: event.track,
        tick: event.tick,
        held: 0,
        tails: 0,
        channels: new Set(),
        incomingTracks: new Set(),
        noteIds: new Set()
      }
      groups.set(key, group)
    }
    group.tick = Math.min(group.tick, event.tick)
    if (event.releasing) group.tails++
    else group.held++
    group.channels.add(event.channel)
    group.incomingTracks.add(event.incomingTrack)
    if (event.eventId) group.noteIds.add(event.eventId)
    if (event.incomingEventId) group.noteIds.add(event.incomingEventId)
  }
  return [...groups.values()].sort((a, b) => a.bar - b.bar || a.track - b.track)
}
