import { cutsceneDocumentSchema, type CutsceneDocumentPayload } from '@gen3/contracts'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import {
  AllocationSession,
  isRefusal,
  RomPointerScan,
  surveyFreeSpace,
  type ClaimedSpan,
  type FreeSpaceReport
} from '@gen3/rom-alloc'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { readMapEvents, readMapIndex, type MapProfileDefinition } from '@gen3/rom-maps'
import {
  decodeMovementProgram,
  MOVEMENT_STEP_END,
  resolveStdScripts,
  StdScript,
  walkScriptGraph
} from '@gen3/rom-scripts'
import { encodeGen3Text } from '@gen3/rom-text'
import { resolveExclusiveObjectEvent, type TrainerEventLogicTarget } from './event-logic-install'

export type CutsceneInstallTarget = TrainerEventLogicTarget

export interface CompiledCutsceneBundle {
  readonly bytes: Uint8Array
  readonly scriptLength: number
  readonly resourceCount: number
}

export interface CutsceneInstallPlan {
  readonly changeSet: ChangeSet
  readonly allocation: { readonly start: number; readonly length: number }
  readonly scriptPointer: number
  readonly originalScriptPointer: number
  readonly triggerLocalId: number
}

export interface CutsceneInstallOptions {
  readonly claims: readonly ClaimedSpan[]
  readonly survey?: FreeSpaceReport
  readonly pointerScan?: RomPointerScan
}

type Resource = { readonly kind: 'movement' | 'text'; readonly bytes: Uint8Array }
type Operation =
  | { readonly kind: 'delay'; readonly frames: number }
  | { readonly kind: 'movement'; readonly localId: number; readonly resource: number }
  | { readonly kind: 'dialogue'; readonly resource: number }
  | { readonly kind: 'music'; readonly songId: number }
  | { readonly kind: 'flag'; readonly flagId: number; readonly value: boolean }

const OBJECT_SCRIPT_POINTER_OFFSET = 16
const EMERALD_SONG_SLOT_COUNT = 610
const EMERALD_PERSISTENT_FLAG_END = 0x095f
const EMERALD_SPECIAL_FLAG_START = 0x4000
const EMERALD_SPECIAL_FLAG_END = 0x407f
const WALK = { south: 0x08, north: 0x09, west: 0x0a, east: 0x0b } as const
const FACE = { south: 0x00, north: 0x01, west: 0x02, east: 0x03 } as const

function u16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

function textBytes(text: string): Uint8Array {
  return encodeGen3Text(text.replaceAll("'", '’').replace(/\r\n|\r|\n/gu, '{FA}'), {
    terminate: true
  })
}

function delayOperations(operations: Operation[], frames: number): void {
  let remaining = Math.max(0, Math.round(frames))
  while (remaining > 0) {
    const chunk = Math.min(remaining, 0xffff)
    operations.push({ kind: 'delay', frames: chunk })
    remaining -= chunk
  }
}

function isSafeEmeraldFlagId(flagId: number): boolean {
  return (
    (flagId >= 1 && flagId <= EMERALD_PERSISTENT_FLAG_END) ||
    (flagId >= EMERALD_SPECIAL_FLAG_START && flagId <= EMERALD_SPECIAL_FLAG_END)
  )
}

function moveProgram(startX: number, startY: number, toX: number, toY: number): Uint8Array {
  const bytes: number[] = []
  const dx = Math.round(toX - startX)
  const dy = Math.round(toY - startY)
  if (Math.abs(dx) + Math.abs(dy) > 1024) {
    throw new Error('One movement cue exceeds the 1,024-step installation limit.')
  }
  for (let count = 0; count < Math.abs(dx); count += 1) bytes.push(dx < 0 ? WALK.west : WALK.east)
  for (let count = 0; count < Math.abs(dy); count += 1) bytes.push(dy < 0 ? WALK.north : WALK.south)
  if (bytes.length === 0) bytes.push(0x14) // delay_16
  bytes.push(MOVEMENT_STEP_END)
  return Uint8Array.from(bytes)
}

function operationLength(operation: Operation): number {
  if (operation.kind === 'delay' || operation.kind === 'flag') return 3
  if (operation.kind === 'movement') return 10
  if (operation.kind === 'dialogue') return 8
  return 4
}

/** Compiles the Director's supported cue vocabulary into one relocatable bundle. */
export function compileCutsceneBundle(
  start: number,
  romSize: number,
  input: CutsceneDocumentPayload
): CompiledCutsceneBundle {
  const document = cutsceneDocumentSchema.parse(input)
  if (document.cues.length === 0) throw new Error('Add at least one cue before installing a scene.')
  if (new Set(document.actors.map((actor) => actor.id)).size !== document.actors.length) {
    throw new Error('Actor IDs must be unique before this scene can be installed.')
  }
  if (new Set(document.cues.map((cue) => cue.id)).size !== document.cues.length) {
    throw new Error('Cue IDs must be unique before this scene can be installed.')
  }
  const actors = new Map(document.actors.map((actor) => [actor.id, actor]))
  const positions = new Map(document.actors.map((actor) => [actor.id, { x: actor.x, y: actor.y }]))
  const operations: Operation[] = []
  const resources: Resource[] = []
  let cursorSeconds = 0

  for (const cue of [...document.cues].sort((left, right) => left.at - right.at)) {
    const gap = cue.at - cursorSeconds
    if (gap > 0.01) delayOperations(operations, gap * 60)
    if (cue.kind === 'move' || cue.kind === 'face') {
      const actor = actors.get(cue.actorId)
      if (!actor) throw new Error(`Cue ${cue.id} refers to an actor that does not exist.`)
      if (actor.localId === null) {
        throw new Error(`${actor.label} is a guest actor with no map-local object ID.`)
      }
      const resource = resources.length
      if (cue.kind === 'face') {
        resources.push({
          kind: 'movement',
          bytes: Uint8Array.of(FACE[cue.direction], MOVEMENT_STEP_END)
        })
      } else {
        const startPosition = positions.get(actor.id) ?? { x: actor.x, y: actor.y }
        resources.push({
          kind: 'movement',
          bytes: moveProgram(startPosition.x, startPosition.y, cue.toX, cue.toY)
        })
        positions.set(actor.id, { x: cue.toX, y: cue.toY })
        cursorSeconds = Math.max(cursorSeconds, cue.at + cue.duration)
      }
      operations.push({ kind: 'movement', localId: actor.localId, resource })
    } else if (cue.kind === 'dialogue') {
      const resource = resources.length
      resources.push({ kind: 'text', bytes: textBytes(cue.text) })
      operations.push({ kind: 'dialogue', resource })
      cursorSeconds = Math.max(cursorSeconds, cue.at + cue.duration)
    } else if (cue.kind === 'music') {
      if (cue.songId >= EMERALD_SONG_SLOT_COUNT) {
        throw new Error(
          `Song ${cue.songId} is outside Emerald's ${EMERALD_SONG_SLOT_COUNT}-entry song table.`
        )
      }
      operations.push({ kind: 'music', songId: cue.songId })
    } else if (cue.kind === 'flag') {
      if (!isSafeEmeraldFlagId(cue.flagId)) {
        throw new Error(
          `Flag 0x${cue.flagId.toString(16).toUpperCase()} is outside Emerald's persistent and special flag storage.`
        )
      }
      operations.push({ kind: 'flag', flagId: cue.flagId, value: cue.value })
    } else {
      delayOperations(operations, cue.duration * 60)
      cursorSeconds = Math.max(cursorSeconds, cue.at + cue.duration)
    }
  }

  const scriptLength =
    1 + operations.reduce((sum, operation) => sum + operationLength(operation), 0) + 2
  const resourceOffsets: number[] = []
  let resourceCursor = start + scriptLength
  for (const resource of resources) {
    resourceOffsets.push(resourceCursor)
    resourceCursor += resource.bytes.length
  }
  if (resourceCursor > romSize) throw new Error('The compiled scene would extend beyond the ROM.')
  const space = new GbaAddressSpace(romSize)
  const script: number[] = [0x69] // lockall
  for (const operation of operations) {
    if (operation.kind === 'delay') script.push(0x28, ...u16(operation.frames))
    else if (operation.kind === 'flag') {
      script.push(operation.value ? 0x29 : 0x2a, ...u16(operation.flagId))
    } else if (operation.kind === 'music') {
      script.push(0x33, ...u16(operation.songId), 0x00)
    } else if (operation.kind === 'movement') {
      const pointer = space.toPointer(resourceOffsets[operation.resource]!)
      script.push(0x4f, ...u16(operation.localId), ...u32(pointer))
      script.push(0x51, ...u16(operation.localId))
    } else {
      const pointer = space.toPointer(resourceOffsets[operation.resource]!)
      script.push(0x0f, 0x00, ...u32(pointer), 0x09, StdScript.MsgboxDefault)
    }
  }
  script.push(0x6b, 0x02) // releaseall; end
  if (script.length !== scriptLength) throw new Error('The cutscene compiler length drifted.')
  const bytes = new Uint8Array(resourceCursor - start)
  bytes.set(script)
  resources.forEach((resource, index) => bytes.set(resource.bytes, resourceOffsets[index]! - start))
  return { bytes, scriptLength, resourceCount: resources.length }
}

/** Forks a compiled scene and attaches it to one existing ordinary object event. */
export function planCutsceneInstall(
  rom: RomImage,
  profile: MapProfileDefinition,
  target: CutsceneInstallTarget,
  document: CutsceneDocumentPayload,
  options: CutsceneInstallOptions
): CutsceneInstallPlan {
  if (document.map.group !== target.group || document.map.number !== target.number) {
    throw new Error('The trigger object must be on the scene’s stage map.')
  }
  const trigger = resolveExclusiveObjectEvent(rom, profile, target)
  if (trigger.kind !== 0 || trigger.trainerType !== 0) {
    throw new Error('V1 can attach scenes only to ordinary, non-trainer object events.')
  }
  const descriptor = readMapIndex(rom, profile).get({ group: target.group, number: target.number })!
  const mapLocalIds = new Set(
    readMapEvents(rom, descriptor.header).objects.map((event) => event.localId)
  )
  const actorLocalIds = new Set(
    document.actors.flatMap((actor) => (actor.localId === null ? [] : [actor.localId]))
  )
  for (const localId of actorLocalIds) {
    if (!mapLocalIds.has(localId)) {
      throw new Error(`Map-local actor ${localId} no longer exists on the scene’s stage.`)
    }
  }
  // Every map actor referenced by the document must still exist. Guest actors
  // are allowed only when no movement/facing cue asks the ROM to address them.
  const placeholder = compileCutsceneBundle(0x100, rom.size, document)
  const pointerScan = options.pointerScan ?? RomPointerScan.of(rom)
  const survey =
    options.survey ?? surveyFreeSpace(rom, { claims: options.claims, fillByte: 0xff, pointerScan })
  const proposal = new AllocationSession(survey).propose(
    placeholder.bytes.length,
    4,
    `Cutscene ${document.title} on map ${target.group}.${target.number}`
  )
  if (isRefusal(proposal)) {
    throw new Error(
      `No verified free-space run can hold this ${placeholder.bytes.length}-byte scene. ` +
        `Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }
  const allocation = proposal.allocation.span
  const compiled = compileCutsceneBundle(allocation.start, rom.size, document)
  const scriptPointer = new GbaAddressSpace(rom.size).toPointer(allocation.start)
  const changeSet = new ChangeSetBuilder(rom, `Install cutscene “${document.title}”`)
    .patch(allocation.start, compiled.bytes, 'Install forked cutscene script, movements, and text')
    .patch(
      trigger.recordOffset + OBJECT_SCRIPT_POINTER_OFFSET,
      Uint8Array.from(u32(scriptPointer)),
      `Point only object ${trigger.localId} at the installed scene`
    )
    .build()
  const candidate = applyChangeSet(rom, changeSet)
  const observed = resolveExclusiveObjectEvent(candidate, profile, {
    ...target,
    expectedScriptPointer: scriptPointer
  })
  const graph = walkScriptGraph(
    candidate,
    [{ pointer: observed.script, source: { kind: 'object-event', label: document.title } }],
    { stdScripts: resolveStdScripts(candidate) }
  )
  if (graph.blocks.size === 0 || graph.coverage.decodeFailures > 0) {
    throw new Error(graph.issues[0]?.detail ?? 'The installed scene did not decode cleanly.')
  }
  const movementPointers = [...graph.resources.values()].filter(
    (resource) => resource.domain === 'movement'
  )
  for (const resource of movementPointers) {
    const offset = new GbaAddressSpace(candidate.size).tryToOffset(resource.pointer)
    if (offset === null || !decodeMovementProgram(candidate, offset).terminated) {
      throw new Error('An installed movement program did not read back with a terminator.')
    }
  }
  if (actorLocalIds.size === 0 && movementPointers.length > 0) {
    throw new Error('The installed movement resources have no map-local actor owners.')
  }
  return {
    changeSet,
    allocation: { start: allocation.start, length: compiled.bytes.length },
    scriptPointer,
    originalScriptPointer: trigger.script,
    triggerLocalId: trigger.localId
  }
}
