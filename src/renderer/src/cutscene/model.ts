import type { MapEventSummary, MapRender } from '@gen3/contracts'
import { decodeGen3TextForDisplay, encodeGen3Text } from '@gen3/rom-text'
import { dialogueProblem } from '../dialogue-creator/dialogue-problem'
import { localIdOf } from '../overworld/map-context'

export type CutsceneDirection = 'south' | 'north' | 'west' | 'east'
export type CutsceneCueKind = 'move' | 'face' | 'dialogue' | 'music' | 'flag' | 'wait'

export interface CutsceneActor {
  readonly id: string
  readonly label: string
  readonly graphicsId: number
  readonly localId: number | null
  readonly x: number
  readonly y: number
  readonly direction: CutsceneDirection
  readonly visible: boolean
}

interface CueBase {
  readonly id: string
  readonly at: number
}

export interface MoveCue extends CueBase {
  readonly kind: 'move'
  readonly actorId: string
  readonly duration: number
  readonly toX: number
  readonly toY: number
}

export interface FaceCue extends CueBase {
  readonly kind: 'face'
  readonly actorId: string
  readonly direction: CutsceneDirection
}

export interface DialogueCue extends CueBase {
  readonly kind: 'dialogue'
  readonly actorId: string | null
  readonly duration: number
  readonly text: string
}

export interface MusicCue extends CueBase {
  readonly kind: 'music'
  readonly songId: number
}

export interface FlagCue extends CueBase {
  readonly kind: 'flag'
  readonly flagId: number
  readonly value: boolean
}

export interface WaitCue extends CueBase {
  readonly kind: 'wait'
  readonly duration: number
}

export type CutsceneCue = MoveCue | FaceCue | DialogueCue | MusicCue | FlagCue | WaitCue

export interface CutsceneDocument {
  readonly version: 1
  readonly title: string
  readonly map: { readonly group: number; readonly number: number; readonly name: string }
  readonly duration: number
  readonly actors: readonly CutsceneActor[]
  readonly cues: readonly CutsceneCue[]
}

export interface ActorPlaybackState extends CutsceneActor {
  readonly moving: boolean
}

export interface CutscenePlaybackState {
  readonly actors: readonly ActorPlaybackState[]
  readonly dialogue: DialogueCue | null
  readonly songId: number | null
}

export interface CutsceneDiagnostic {
  readonly severity: 'error' | 'warning'
  readonly cueId: string | null
  readonly message: string
}

export function createCutsceneDocument(render: MapRender, title = 'New scene'): CutsceneDocument {
  const actors = render.events.flatMap((event) => {
    if (event.kind !== 'object' || event.graphicsId === null) return []
    const localId = localIdOf(event)
    if (localId === null) return []
    return [actorFromEvent(event, localId)]
  })
  return {
    version: 1,
    title,
    map: {
      group: render.group,
      number: render.number,
      name: `Map ${render.group}.${render.number}`
    },
    duration: 8,
    actors,
    cues: []
  }
}

export function actorFromEvent(event: MapEventSummary, localId: number): CutsceneActor {
  return {
    id: `object-${localId}`,
    label: event.label || `Object ${localId}`,
    graphicsId: event.graphicsId ?? 0,
    localId,
    x: event.x,
    y: event.y,
    direction: 'south',
    visible: true
  }
}

export function cueEnd(cue: CutsceneCue): number {
  return cue.at + ('duration' in cue ? cue.duration : 0)
}

export function playbackAt(document: CutsceneDocument, time: number): CutscenePlaybackState {
  const clamped = Math.max(0, Math.min(document.duration, time))
  const actors = document.actors.map((actor): ActorPlaybackState => {
    let state: ActorPlaybackState = { ...actor, moving: false }
    const cues = document.cues
      .filter(
        (cue): cue is MoveCue | FaceCue =>
          (cue.kind === 'move' || cue.kind === 'face') && cue.actorId === actor.id
      )
      .sort((left, right) => left.at - right.at)
    for (const cue of cues) {
      if (cue.at > clamped) break
      if (cue.kind === 'face') {
        state = { ...state, direction: cue.direction }
        continue
      }
      const start = { x: state.x, y: state.y }
      const progress = cue.duration <= 0 ? 1 : Math.min(1, (clamped - cue.at) / cue.duration)
      state = {
        ...state,
        x: start.x + (cue.toX - start.x) * progress,
        y: start.y + (cue.toY - start.y) * progress,
        direction: directionForDelta(cue.toX - start.x, cue.toY - start.y, state.direction),
        moving: progress > 0 && progress < 1
      }
      if (progress < 1) break
    }
    return state
  })
  const activeDialogue = [...document.cues]
    .filter(
      (cue): cue is DialogueCue =>
        cue.kind === 'dialogue' && cue.at <= clamped && cueEnd(cue) > clamped
    )
    .sort((left, right) => right.at - left.at)[0]
  const music = [...document.cues]
    .filter((cue): cue is MusicCue => cue.kind === 'music' && cue.at <= clamped)
    .sort((left, right) => right.at - left.at)[0]
  return { actors, dialogue: activeDialogue ?? null, songId: music?.songId ?? null }
}

export function validateCutscene(
  document: CutsceneDocument,
  mapWidth: number,
  mapHeight: number
): CutsceneDiagnostic[] {
  const diagnostics: CutsceneDiagnostic[] = []
  const actorIds = new Set(document.actors.map((actor) => actor.id))
  if (!document.title.trim()) diagnostics.push(error(null, 'Give this scene a title.'))
  if (document.duration <= 0) diagnostics.push(error(null, 'Scene duration must be positive.'))
  for (const actor of document.actors) {
    if (actor.x < 0 || actor.y < 0 || actor.x >= mapWidth || actor.y >= mapHeight) {
      diagnostics.push(error(null, `${actor.label} starts outside the map.`))
    }
  }
  for (const cue of document.cues) {
    if (cue.at < 0 || cueEnd(cue) > document.duration) {
      diagnostics.push(error(cue.id, 'Cue falls outside the scene duration.'))
    }
    if ('actorId' in cue && cue.actorId !== null && !actorIds.has(cue.actorId)) {
      diagnostics.push(error(cue.id, 'Cue refers to an actor that no longer exists.'))
    }
    if (cue.kind === 'move') {
      if (cue.duration <= 0) diagnostics.push(error(cue.id, 'Movement needs a positive duration.'))
      if (cue.toX < 0 || cue.toY < 0 || cue.toX >= mapWidth || cue.toY >= mapHeight) {
        diagnostics.push(error(cue.id, 'Movement ends outside the map.'))
      }
    }
    if (cue.kind === 'dialogue') {
      const problem = cue.text.trim() ? dialogueProblem(cue.text) : 'Dialogue cannot be empty.'
      if (problem !== null) diagnostics.push(error(cue.id, problem))
    }
    if ('duration' in cue && cue.duration <= 0) {
      diagnostics.push(error(cue.id, 'Cue duration must be positive.'))
    }
  }
  for (const actor of document.actors) {
    const moves = document.cues
      .filter((cue): cue is MoveCue => cue.kind === 'move' && cue.actorId === actor.id)
      .sort((left, right) => left.at - right.at)
    for (let index = 1; index < moves.length; index += 1) {
      if (moves[index]!.at < cueEnd(moves[index - 1]!)) {
        diagnostics.push(error(moves[index]!.id, `${actor.label} has overlapping movement cues.`))
      }
    }
  }
  const dialogue = document.cues
    .filter((cue): cue is DialogueCue => cue.kind === 'dialogue')
    .sort((left, right) => left.at - right.at)
  for (let index = 1; index < dialogue.length; index += 1) {
    if (dialogue[index]!.at < cueEnd(dialogue[index - 1]!)) {
      diagnostics.push({
        severity: 'warning',
        cueId: dialogue[index]!.id,
        message: 'Dialogue cues overlap; the later line wins during preview.'
      })
    }
  }
  return diagnostics
}

export function defaultCue(
  kind: CutsceneCueKind,
  at: number,
  actor: CutsceneActor | null,
  sequence: number
): CutsceneCue {
  const base = { id: `cue-${sequence}`, at: Math.max(0, at) }
  if (kind === 'move') {
    return {
      ...base,
      kind,
      actorId: actor?.id ?? '',
      duration: 1,
      toX: Math.round(actor?.x ?? 0),
      toY: Math.round(actor?.y ?? 0)
    }
  }
  if (kind === 'face') return { ...base, kind, actorId: actor?.id ?? '', direction: 'south' }
  if (kind === 'dialogue') {
    return { ...base, kind, actorId: actor?.id ?? null, duration: 2, text: 'New dialogue' }
  }
  if (kind === 'music') return { ...base, kind, songId: 0 }
  if (kind === 'flag') return { ...base, kind, flagId: 0, value: true }
  return { ...base, kind, duration: 1 }
}

export function replaceCue(document: CutsceneDocument, next: CutsceneCue): CutsceneDocument {
  return {
    ...document,
    cues: document.cues
      .map((cue) => (cue.id === next.id ? next : cue))
      .sort((left, right) => left.at - right.at)
  }
}

function directionForDelta(dx: number, dy: number, fallback: CutsceneDirection): CutsceneDirection {
  if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) return dx < 0 ? 'west' : 'east'
  if (dy !== 0) return dy < 0 ? 'north' : 'south'
  return fallback
}

function error(cueId: string | null, message: string): CutsceneDiagnostic {
  return { severity: 'error', cueId, message }
}

/**
 * A cue's `{XX}` text as the player reads it: breaks as breaks, the player's
 * name as a name. Left as typed while it does not encode, which the cue's own
 * diagnostic is already saying.
 */
export function spoken(text: string): string {
  try {
    return decodeGen3TextForDisplay(
      encodeGen3Text(text.replace(/\r\n|\r|\n/gu, '{FA}'), { terminate: true })
    )
      .replace(/\{FD\}\{01\}/gu, 'PLAYER')
      .replace(/\{FD\}\{0([2-4])\}/gu, (_, id: string) => `[VAR ${Number(id) - 1}]`)
  } catch {
    return text
  }
}
