import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type {
  ChangeSetPreview,
  TrainerCreateAndInstallRequest,
  TrainerCreationOptions,
  TrainerEventLogicInstallRequest
} from '@gen3/contracts'
import {
  appendStatement,
  decodeCharmapText,
  readCharmap,
  splitTextLines,
  type Charmap,
  loadSymbolRegistry,
  planTrainerCreate,
  declarationOrderMatchesIds,
  readTrainerDeclarationOrder,
  readTrainerReferences,
  readTrainerRoster,
  readTrainerVocabulary,
  suggestConstant,
  type TrainerCreatePlan,
  planMapWrite,
  planPoryFileWrite,
  readMapScriptFile,
  readProjectScriptLabels,
  renderTopLevel,
  setEventScript,
  type MapEdit,
  type PoryText,
  type PoryTopLevel
} from '@gen3/expansion'
import { encodeGen3Text } from '@gen3/rom-text'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * "Turn this object event into a trainer", answered from a project's source.
 *
 * The ROM version (`event-logic-install.ts`) allocates free space and writes
 * a compiled script bundle at a chosen address. A project has neither
 * concept — a script is a label in `scripts.pory`, and there is no allocator
 * to satisfy, so this is two ordinary file edits: the map gains a
 * `trainerbattle_single` script and three text blocks, and its `map.json`
 * points the chosen object event at that script and turns on its trainer
 * fields. Both land as one staged batch, so a caller applies or undoes them
 * together.
 *
 * `expectedScriptPointer` is a ROM-only optimistic-concurrency token and has
 * no project equivalent; it is accepted by the shared contract and ignored
 * here. `trainerId` is the trainer's numeric id — the enum value a `.pory`
 * script cannot use directly — and is resolved back to its `TRAINER_*` name
 * through `opponents.h` before anything is written, exactly as the ROM path
 * resolves it through the ROM's trainer table.
 */
export function previewProjectTrainerEventLogicInstall(
  session: ExpansionDocumentSession,
  request: TrainerEventLogicInstallRequest
): ChangeSetPreview {
  return installTrainer(session, request, resolveTrainerName(session, request.trainerId), [])
}

/**
 * Mint a trainer and give it to this NPC, as one action.
 *
 * Separate from the install above because the two answer different questions.
 * That one asks *which existing battle* — and in this project the honest answer
 * is none: all 856 records are referenced by a map script, a rematch table or
 * `battle_setup.c`, so every reuse quietly shares a defeat flag with somebody
 * else. Beating the new NPC marks the old one beaten. This one asks for a
 * trainer that did not exist, which is the thing a decomp can do and a ROM
 * cannot without repointing its table.
 *
 * The trainer's two file edits join the script and map.json edits in the same
 * batch, so a half-made trainer is not a state this can leave behind.
 */
export function previewProjectTrainerCreateAndInstall(
  session: ExpansionDocumentSession,
  request: TrainerCreateAndInstallRequest
): ChangeSetPreview {
  const directory = session.groups.groups[request.group]?.[request.number]
  if (directory === undefined) {
    throw new Error(`Map ${request.group}.${request.number} is not in this project.`)
  }
  const roster = readTrainerRoster(session.rootPath)
  const constant =
    request.constant && request.constant.trim() !== ''
      ? request.constant.trim().toUpperCase()
      : suggestConstant(roster, directory, request.trainerName)

  const created = planTrainerCreate(session.rootPath, {
    constant,
    name: request.trainerName,
    trainerClass: request.trainerClass,
    pic: request.pic,
    gender: request.gender,
    music: request.music,
    ai: request.ai,
    party: request.party
  })

  return installTrainer(
    session,
    { ...request, trainerId: created.id },
    created.constant,
    created.plans
  )
}

function installTrainer(
  session: ExpansionDocumentSession,
  request: TrainerEventLogicInstallRequest,
  trainerName: string,
  extraPlans: readonly TrainerCreatePlan[]
): ChangeSetPreview {
  const directory = session.groups.groups[request.group]?.[request.number]
  if (directory === undefined) {
    throw new Error(`Map ${request.group}.${request.number} is not in this project.`)
  }
  const map = session.map(directory)

  const event = map.objectEvents[request.eventIndex] as Record<string, unknown> | undefined
  if (!event) {
    throw new Error(`${map.name} has no object event at index ${request.eventIndex}.`)
  }
  if (event.type === 'clone') {
    throw new Error(
      `Object event ${request.eventIndex} on ${map.name} is a clone object and has no script of its own.`
    )
  }
  if (typeof event.script !== 'string') {
    throw new Error(`Object event ${request.eventIndex} on ${map.name} has no script field.`)
  }
  if (!isTrainerTypeNone(event.trainer_type)) {
    throw new Error(
      `Object event ${request.eventIndex} on ${map.name} already has trainer metadata ` +
        `(trainer_type is ${String(event.trainer_type)}).`
    )
  }

  const file = readMapScriptFile(session.rootPath, map.name)
  if (file.source !== 'pory') {
    throw new Error(
      file.incPath
        ? `${map.name} only has ${file.incPath}, not scripts.pory. Convert it to poryscript ` +
            `first (Check & tidy's conversion), then install the trainer.`
        : `${map.name} has no scripts.pory to add a trainer script to.`
    )
  }
  const currentSource = readFileSync(join(session.rootPath, file.poryPath as string), 'utf8')

  const labels = readProjectScriptLabels(session.rootPath)
  const taken = (name: string): boolean => labels.byName.has(name) || file.declared.has(name)
  const names = mintNames(map.name, request.eventIndex, taken)

  const charmap = readCharmap(session.rootPath)
  const script: PoryTopLevel = {
    kind: 'script',
    name: names.script,
    body: [
      {
        kind: 'command',
        name: 'trainerbattle_single',
        args: [trainerName, names.intro, names.defeat]
      },
      { kind: 'command', name: 'msgbox', args: [names.after, 'MSGBOX_AUTOCLOSE'] },
      { kind: 'command', name: 'end', args: [] }
    ]
  }
  const introText: PoryText = {
    kind: 'text',
    name: names.intro,
    lines: poryLines(charmap, 'Before-battle', request.introText)
  }
  const defeatText: PoryText = {
    kind: 'text',
    name: names.defeat,
    lines: poryLines(charmap, 'Defeat', request.defeatText)
  }
  const afterText: PoryText = {
    kind: 'text',
    name: names.after,
    lines: poryLines(charmap, 'After-battle', request.afterText)
  }

  const block = [script, introText, defeatText, afterText].map(renderTopLevel).join('\n\n')
  const afterSource = appendStatement(currentSource, block)

  const poryPlan = planPoryFileWrite(
    session.rootPath,
    map.name,
    afterSource,
    `Add a trainer script for object event ${request.eventIndex} on ${map.name} (${trainerName})`
  )
  const mapJsonPlan = planMapWrite(
    map,
    combine([
      setEventScript('object', request.eventIndex, names.script),
      trainerFieldsEdit(request.eventIndex, request.sightRange)
    ])
  )

  const id = randomUUID()
  session.stage(
    id,
    batchPlan(`Make object event ${request.eventIndex} on ${map.name} a trainer (${trainerName})`, [
      ...extraPlans,
      poryPlan,
      mapJsonPlan
    ])
  )

  return {
    id,
    title: poryPlan.reason,
    changedByteCount:
      afterSource.length -
      (poryPlan.before ?? '').length +
      Math.abs(mapJsonPlan.after.length - mapJsonPlan.before.length),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: [
      {
        path: poryPlan.file,
        summary: poryPlan.reason,
        byteDelta: afterSource.length - (poryPlan.before ?? '').length
      },
      {
        path: relative(session.rootPath, mapJsonPlan.path),
        summary: mapJsonPlan.reason,
        byteDelta: mapJsonPlan.after.length - mapJsonPlan.before.length
      },
      ...extraPlans.map((plan) => ({
        path: relative(session.rootPath, plan.path),
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }))
    ]
  }
}

function resolveTrainerName(session: ExpansionDocumentSession, trainerId: number): string {
  const registry = loadSymbolRegistry(session.rootPath, { headers: ['opponents.h'] })
  const name = registry.names.get(trainerId)
  if (!name) {
    throw new Error(`No TRAINER_* constant in opponents.h has the value ${trainerId}.`)
  }
  return name
}

function isTrainerTypeNone(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === 'TRAINER_TYPE_NONE' ||
    value === '0' ||
    value === 0
  )
}

interface TrainerRecipeNames {
  readonly script: string
  readonly intro: string
  readonly defeat: string
  readonly after: string
}

/**
 * Names the four new symbols after the object's position on the map
 * (`Trainer1`, `Trainer2`, ...), falling back to a numbered suffix on the
 * rare project that already declares that name — the same collision shape
 * `expansion-scripts.ts` handles for its own generated labels.
 */
function mintNames(
  mapName: string,
  eventIndex: number,
  taken: (name: string) => boolean
): TrainerRecipeNames {
  const n = eventIndex + 1
  for (let attempt = 0; ; attempt += 1) {
    const suffix = attempt === 0 ? '' : `_${attempt + 1}`
    const names: TrainerRecipeNames = {
      script: `${mapName}_EventScript_Trainer${n}${suffix}`,
      intro: `${mapName}_Text_Trainer${n}${suffix}Intro`,
      defeat: `${mapName}_Text_Trainer${n}${suffix}Defeat`,
      after: `${mapName}_Text_Trainer${n}${suffix}After`
    }
    if (
      !taken(names.script) &&
      !taken(names.intro) &&
      !taken(names.defeat) &&
      !taken(names.after)
    ) {
      return names
    }
  }
}

/**
 * The dialogue editor's text, as this project's poryscript.
 *
 * The editor writes `{XX}` byte escapes — `{FD}{01}` for the player's name,
 * `{FA}` to scroll — because that is what its preview lays out against the
 * game's glyph widths. Encoding it and decoding the bytes through the
 * project's own `charmap.txt` is what makes the preview a promise: the
 * `.pory` names exactly the bytes that were measured, as `{PLAYER}` and `\l`,
 * and a byte the charmap has no name for is refused rather than guessed.
 *
 * A raw newline scrolls, the same as the ROM installer's `scriptText`, so a
 * pasted paragraph means the same thing on either backend.
 */
function poryLines(charmap: Charmap, label: string, text: string): string[] {
  let bytes: Uint8Array
  try {
    bytes = encodeGen3Text(text.replace(/\r\n|\r|\n/gu, '{FA}'), { terminate: true })
  } catch (cause) {
    throw new Error(`${label} dialogue: ${cause instanceof Error ? cause.message : String(cause)}`)
  }
  const decoded = decodeCharmapText(charmap, bytes)
  if (decoded.unknownBytes.length > 0) {
    throw new Error(
      `${label} dialogue uses ${decoded.unknownBytes
        .map((byte) => `{${byte.toString(16).toUpperCase().padStart(2, '0')}}`)
        .join(', ')}, which this project's charmap.txt has no name for.`
    )
  }
  return splitTextLines(decoded.text)
}

/** Several edits to one map as a single edit, so the map is written once. */
function combine(edits: readonly MapEdit[]): MapEdit {
  return {
    reason: edits.map((edit) => edit.reason).join('; '),
    apply: (document) => {
      for (const edit of edits) edit.apply(document)
    }
  }
}

/** The two fields the ROM planner sets on the object record, in `map.json`'s own terms. */
function trainerFieldsEdit(eventIndex: number, sightRange: number): MapEdit {
  return {
    reason: `Set object event ${eventIndex} as a normal trainer with a ${sightRange}-tile sight range`,
    apply: (document) => {
      const events = document.object_events
      if (!Array.isArray(events) || eventIndex < 0 || eventIndex >= events.length) {
        throw new Error(`This map has no object event at index ${eventIndex}`)
      }
      const event = events[eventIndex] as Record<string, unknown>
      event.trainer_type = 'TRAINER_TYPE_NORMAL'
      event.trainer_sight_or_berry_tree_id = String(sightRange)
    }
  }
}

/**
 * What this project can offer when making a trainer.
 *
 * Every list is harvested from the project's own `trainers.party`, so nothing
 * offered here can fail `trainerproc` at build time — the failure mode that
 * turns a choice in a picker into a compiler error twenty minutes later.
 */
export function readProjectTrainerCreationOptions(
  session: ExpansionDocumentSession
): TrainerCreationOptions {
  const roster = readTrainerRoster(session.rootPath)
  const vocabulary = readTrainerVocabulary(session.rootPath)
  const references = readTrainerReferences(session.rootPath)
  // The editors address a trainer by its position among the party files; the
  // constants are numbered by hand in another file. They agree, and nothing
  // enforces it — so this checks, and offers no constant at all rather than one
  // belonging to a different trainer.
  const order = readTrainerDeclarationOrder(session.rootPath)
  const trustIds = declarationOrderMatchesIds(roster, order)
  return {
    available: roster.headroom > 0,
    unavailableReason:
      roster.headroom > 0
        ? null
        : `This project declares ${roster.nextId} trainers and its ceiling is ${roster.maxId}. ` +
          `Raising the ceiling moves SYSTEM_FLAGS, which renumbers every flag after the trainer ` +
          `block and invalidates existing saves.`,
    nextId: roster.nextId,
    headroom: roster.headroom,
    classes: [...vocabulary.classes],
    pics: [...vocabulary.pics],
    music: [...vocabulary.music],
    ai: [...vocabulary.ai],
    genders: [...vocabulary.genders],
    species: [...vocabulary.species],
    records: trustIds
      ? [...roster.constants]
          .map(([constant, id]) => ({
            id,
            constant,
            usedOn: [...(references.get(constant)?.battledOn ?? [])],
            alsoIn: [...(references.get(constant)?.alsoIn ?? [])]
          }))
          .sort((left, right) => left.id - right.id)
      : []
  }
}
