import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { ActiveVoice } from '@gen3/rom-audio'
import type { SongTimelineResult } from '@gen3/contracts'
import type { LiveValueSource } from './useLiveSong'
import { soundingTargets, type SoundingClass } from './sounding-notes'
import './sounding-notes.css'
export function SoundingNotes({
  playback,
  audition,
  timeline,
  inputTrack
}: {
  readonly playback: LiveValueSource<readonly ActiveVoice[]>
  readonly audition: LiveValueSource<readonly ActiveVoice[]>
  readonly timeline: SongTimelineResult
  readonly inputTrack: number | null
}): null {
  const playing = useSyncExternalStore(playback.subscribe, playback.getSnapshot)
  const preview = useSyncExternalStore(audition.subscribe, audition.getSnapshot)
  const voices = [...playing, ...preview]
  // A pattern repeats one command, so the first note with an id names it.
  const notesById = useMemo(() => {
    const byId = new Map<string, SongTimelineResult['notes'][number]>()
    for (const note of timeline.notes) if (!byId.has(note.eventId)) byId.set(note.eventId, note)
    return byId
  }, [timeline])
  const pitchOf = (voice: ActiveVoice): number | undefined =>
    voice.key ?? (voice.eventId === undefined ? undefined : notesById.get(voice.eventId)?.key)

  // Elements this pass lit, so the next one touches only what changed. It
  // still runs on every render: React may have rewritten an element's class
  // since, and putting a highlight back costs one lookup per sounding note.
  const lit = useRef(new Map<Element, SoundingClass>())
  useEffect(() => {
    const targets = soundingTargets(voices, inputTrack, pitchOf, (value) => CSS.escape(value))
    const next = new Map<Element, SoundingClass>()
    if (targets.selector) {
      for (const node of document.querySelectorAll(targets.selector)) {
        const name = targets.classFor({
          noteEvent: node.getAttribute('data-note-event'),
          noteTick: node.getAttribute('data-note-tick'),
          pitch: node.getAttribute('data-piano-key') ?? node.getAttribute('data-helper-pitch')
        })
        if (name) next.set(node, name)
      }
    }
    for (const [node, name] of lit.current) {
      if (next.get(node) !== name && node.classList.contains(name)) node.classList.remove(name)
    }
    for (const [node, name] of next) {
      if (!node.classList.contains(name)) node.classList.add(name)
    }
    lit.current = next
  })
  useEffect(
    () => () => {
      for (const [node, name] of lit.current) node.classList.remove(name)
      lit.current = new Map()
    },
    []
  )

  // The studio names what each part sounds in its row of the parts list.
  return null
}

/**
 * What one part is sounding now, for its row in the parts list; `idle` when
 * it is silent. Each row listens for itself, so a note starting in one part
 * re-renders that row's text and nothing else.
 */
export function PartSounding({
  track,
  playback,
  audition,
  label,
  idle
}: {
  readonly track: number
  readonly playback: LiveValueSource<readonly ActiveVoice[]>
  readonly audition: LiveValueSource<readonly ActiveVoice[]>
  readonly label: (voice: ActiveVoice) => string
  readonly idle: string
}): React.JSX.Element {
  const playing = useSyncExternalStore(playback.subscribe, playback.getSnapshot)
  const preview = useSyncExternalStore(audition.subscribe, audition.getSnapshot)
  const names = [
    ...new Set(
      [...playing, ...preview].filter((voice) => voice.track === track).map((voice) => label(voice))
    )
  ].join(' ')
  return (
    <span
      className={`timeline-part-sounding${names ? ' has-sound' : ''}`}
      data-sounding-part={track}
    >
      {names || idle}
    </span>
  )
}
