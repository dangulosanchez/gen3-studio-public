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
import {
  readMapEvents,
  readMapIndex,
  type MapProfileDefinition,
  type ObjectEventTemplate
} from '@gen3/rom-maps'
import { resolveStdScripts, TrainerBattleType, walkScriptGraph } from '@gen3/rom-scripts'
import { encodeGen3Text } from '@gen3/rom-text'

export interface TrainerEventLogicRecipe {
  readonly trainerId: number
  readonly introText: string
  readonly defeatText: string
  readonly afterText: string
  readonly sightRange: number
}

export interface TrainerEventLogicTarget {
  readonly group: number
  readonly number: number
  readonly eventIndex: number
  readonly expectedScriptPointer: number
}

export interface EventLogicInstallPlan {
  readonly changeSet: ChangeSet
  readonly allocation: { readonly start: number; readonly length: number }
  readonly scriptPointer: number
  readonly originalScriptPointer: number
  readonly localId: number
}

export interface EventLogicInstallOptions {
  readonly claims: readonly ClaimedSpan[]
  readonly survey?: FreeSpaceReport
  readonly pointerScan?: RomPointerScan
}

const SCRIPT_LENGTH = 26
const OBJECT_TRAINER_FIELDS_OFFSET = 12
const OBJECT_SCRIPT_POINTER_OFFSET = 16
const TRAINER_TYPE_NORMAL = 1

function u16(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff]
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
}

function scriptText(value: string): Uint8Array {
  return encodeGen3Text(value.replaceAll("'", '’').replace(/\r\n|\r|\n/gu, '{FA}'), {
    terminate: true
  })
}

/** Compiles one position-independent recipe after the allocator chooses its address. */
export function compileTrainerEventBundle(
  start: number,
  romSize: number,
  recipe: TrainerEventLogicRecipe
): Uint8Array {
  const intro = scriptText(recipe.introText)
  const defeat = scriptText(recipe.defeatText)
  const after = scriptText(recipe.afterText)
  const space = new GbaAddressSpace(romSize)
  const introPointer = space.toPointer(start + SCRIPT_LENGTH)
  const defeatPointer = space.toPointer(start + SCRIPT_LENGTH + intro.length)
  const afterPointer = space.toPointer(start + SCRIPT_LENGTH + intro.length + defeat.length)
  const script = Uint8Array.from([
    0x6a, // lock
    0x5a, // faceplayer
    0x5c, // trainerbattle
    TrainerBattleType.Single,
    ...u16(recipe.trainerId),
    ...u16(0), // ordinary single battles do not use the local-id operand
    ...u32(introPointer),
    ...u32(defeatPointer),
    0x0f, // loadword 0, afterText
    0x00,
    ...u32(afterPointer),
    0x09, // callstd MSGBOX_NPC
    0x02,
    0x6c, // release
    0x02 // end
  ])
  if (script.length !== SCRIPT_LENGTH) throw new Error('The trainer script compiler drifted')

  const bundle = new Uint8Array(script.length + intro.length + defeat.length + after.length)
  bundle.set(script)
  bundle.set(intro, script.length)
  bundle.set(defeat, script.length + intro.length)
  bundle.set(after, script.length + intro.length + defeat.length)
  return bundle
}

function validateRecipe(recipe: TrainerEventLogicRecipe): void {
  if (!Number.isInteger(recipe.trainerId) || recipe.trainerId < 1 || recipe.trainerId > 0xffff) {
    throw new Error('Choose an existing trainer.')
  }
  if (!Number.isInteger(recipe.sightRange) || recipe.sightRange < 1 || recipe.sightRange > 15) {
    throw new Error('Trainer sight range must be between 1 and 15 tiles.')
  }
  for (const [label, text] of [
    ['Intro', recipe.introText],
    ['Defeat', recipe.defeatText],
    ['After-battle', recipe.afterText]
  ] as const) {
    if (text.trim().length === 0) throw new Error(`${label} dialogue cannot be empty.`)
    if (text.length > 512) throw new Error(`${label} dialogue is limited to 512 characters.`)
  }
}

function resolveObject(
  rom: RomImage,
  profile: MapProfileDefinition,
  target: TrainerEventLogicTarget
): ObjectEventTemplate {
  const descriptor = readMapIndex(rom, profile).get({ group: target.group, number: target.number })
  if (!descriptor) throw new Error(`Map ${target.group}.${target.number} is not in this ROM.`)
  const events = readMapEvents(rom, descriptor.header)
  if (events.issues.length > 0) throw new Error(events.issues[0].detail)
  const object = events.objects[target.eventIndex]
  if (!object) throw new Error(`Object event ${target.eventIndex} no longer exists on this map.`)
  if (object.script !== target.expectedScriptPointer) {
    throw new Error(
      'This NPC’s script changed since it was selected. Choose it again before installing.'
    )
  }
  return object
}

function assertExclusiveObjectOwner(
  rom: RomImage,
  profile: MapProfileDefinition,
  target: TrainerEventLogicTarget,
  object: ObjectEventTemplate
): void {
  const aliases: string[] = []
  for (const map of readMapIndex(rom, profile).maps) {
    readMapEvents(rom, map.header).objects.forEach((candidate, eventIndex) => {
      if (candidate.recordOffset !== object.recordOffset) return
      if (
        map.key.group === target.group &&
        map.key.number === target.number &&
        eventIndex === target.eventIndex
      ) {
        return
      }
      aliases.push(`${map.key.group}.${map.key.number} object ${eventIndex}`)
    })
  }
  if (aliases.length > 0) {
    throw new Error(
      `This object-event record is shared by ${aliases.join(', ')}. ` +
        'Installing here would repoint more than the selected NPC.'
    )
  }
}

export function resolveExclusiveObjectEvent(
  rom: RomImage,
  profile: MapProfileDefinition,
  target: TrainerEventLogicTarget
): ObjectEventTemplate {
  const object = resolveObject(rom, profile, target)
  assertExclusiveObjectOwner(rom, profile, target, object)
  return object
}

/** Forks new logic and retargets exactly one existing object-event owner. */
export function planTrainerEventLogicInstall(
  rom: RomImage,
  profile: MapProfileDefinition,
  target: TrainerEventLogicTarget,
  recipe: TrainerEventLogicRecipe,
  options: EventLogicInstallOptions
): EventLogicInstallPlan {
  validateRecipe(recipe)
  const object = resolveExclusiveObjectEvent(rom, profile, target)
  if (object.kind !== 0) {
    throw new Error('Only ordinary object events can be converted into trainers in v1.')
  }
  if (object.trainerType !== 0) {
    throw new Error('This object already has trainer or special-object metadata.')
  }
  // Text encoding determines the allocation size; pointers are filled after placement.
  const placeholder = compileTrainerEventBundle(0x100, rom.size, recipe)
  const pointerScan = options.pointerScan ?? RomPointerScan.of(rom)
  const survey =
    options.survey ?? surveyFreeSpace(rom, { claims: options.claims, fillByte: 0xff, pointerScan })
  const proposal = new AllocationSession(survey).propose(
    placeholder.length,
    4,
    `Trainer event logic for map ${target.group}.${target.number} object ${object.localId}`
  )
  if (isRefusal(proposal)) {
    throw new Error(
      `No verified free-space run can hold the ${placeholder.length}-byte trainer script bundle. ` +
        `Largest available is ${proposal.refusal.largestAvailable} bytes.`
    )
  }

  const allocation = proposal.allocation.span
  const bundle = compileTrainerEventBundle(allocation.start, rom.size, recipe)
  const space = new GbaAddressSpace(rom.size)
  const scriptPointer = space.toPointer(allocation.start)
  const builder = new ChangeSetBuilder(
    rom,
    `Make map ${target.group}.${target.number} object ${object.localId} a trainer`
  )
  builder.patch(allocation.start, bundle, 'Install forked trainer script and dialogue bundle')
  builder.patch(
    object.recordOffset + OBJECT_TRAINER_FIELDS_OFFSET,
    Uint8Array.from([...u16(TRAINER_TYPE_NORMAL), ...u16(recipe.sightRange)]),
    'Enable normal trainer sight behavior and set its range'
  )
  builder.patch(
    object.recordOffset + OBJECT_SCRIPT_POINTER_OFFSET,
    Uint8Array.from(u32(scriptPointer)),
    'Point only this object event at the new trainer script'
  )
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)

  const observed = resolveObject(candidate, profile, {
    ...target,
    expectedScriptPointer: scriptPointer
  })
  if (
    observed.trainerType !== TRAINER_TYPE_NORMAL ||
    observed.trainerRangeOrBerryTreeId !== recipe.sightRange
  ) {
    throw new Error('Candidate verification failed: trainer sight metadata did not read back.')
  }
  if (
    !candidate
      .readBytes(allocation.start, bundle.length)
      .every((byte, index) => byte === bundle[index])
  ) {
    throw new Error('Candidate verification failed: the allocated script bundle did not read back.')
  }
  const graph = walkScriptGraph(
    candidate,
    [
      {
        pointer: observed.script,
        source: { kind: 'object-event', label: `object ${object.localId}` }
      }
    ],
    { stdScripts: resolveStdScripts(candidate) }
  )
  if (graph.blocks.size === 0 || graph.coverage.decodeFailures > 0) {
    throw new Error(
      graph.issues[0]?.detail ?? 'Candidate verification could not decode the new script.'
    )
  }
  const commands = [...graph.blocks.values()].flatMap((block) => block.commands)
  const battle = commands.find((command) => command.mnemonic === 'trainerbattle')
  if (battle?.operands.find((operand) => operand.key === 'trainer')?.value !== recipe.trainerId) {
    throw new Error('Candidate verification followed the event but found the wrong trainer.')
  }

  return {
    changeSet,
    allocation: { start: allocation.start, length: bundle.length },
    scriptPointer,
    originalScriptPointer: object.script,
    localId: object.localId
  }
}
