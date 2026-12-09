import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AuthoredRecipeApplyRequest,
  AuthoredRecipeList,
  AuthoredRecipePreview,
  AuthoredRecipeSummary,
  ChangeSetPreview,
  EventRecipeApplyRequest,
  EventRecipeList,
  EventRecipePreview,
  EventRecipeSummary
} from '@gen3/contracts'
import {
  appendStatement,
  compilePory,
  loadSymbolRegistry,
  readPartyFiles,
  planMapScriptConversion,
  planMapWrite,
  planPoryFileWrite,
  readMap,
  readMapGroupIndex,
  readMapScriptFile,
  readProjectScriptLabels,
  setEventScript,
  type ExpansionMap,
  type MapEdit
} from '@gen3/expansion'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * "Make this person a cut tree" and "…or write what they say", for a project.
 *
 * The ROM half of this (`event-recipes.ts`, `authored-recipes.ts`) is the
 * fastest thing in the app: a row of buttons in the inspector turns the
 * selected person into a trainer or a talker without leaving the map. A
 * project had none of it, so the same job meant opening the Scripts
 * workspace, writing poryscript by hand, and coming back — which is exactly
 * the tedium this exists to remove.
 *
 * Both halves answer here, so `EventRecipes.tsx` renders unchanged and the
 * renderer never learns there are two backends. What differs underneath is
 * only what a recipe *is*:
 *
 * - **A copied recipe** — cut tree, boulder, rock — is four fields on the
 *   object record, exactly as on a ROM. The difference is that a project
 *   spells them as constants rather than numbers, and the script is a label
 *   the project already declares (`EventScript_CutTree`). Which labels those
 *   are is **discovered from the project's own maps** rather than hard-coded:
 *   a hack that renamed its cut-tree script still gets a working offer, and
 *   one that has no boulders anywhere is not offered a boulder whose script
 *   nothing declares.
 * - **An authored recipe** — says something, gives an item, battles you — is
 *   a script that has to be written. On a ROM that means assembling bytes and
 *   finding free space. Here it is poryscript appended to the map's own
 *   `scripts.pory`, with the label written into `map.json` in the same staged
 *   change, and **compiled by the project's own `tools/poryscript` before it
 *   is offered** — so "Preview" already means "this builds".
 *
 * Dialogue goes through poryscript's `format()`, which fits the text to the
 * message box using the project's `font_config.json`. The ROM half has to ask
 * an author to keep it to two lines; here the compiler does it.
 */

/**
 * The map a person on `group.number` actually belongs to.
 *
 * A map declaring `shared_events_map` has no object array of its own: its
 * people live on the map it names, and so does the write that changes one.
 * Their scripts follow them, because a person and the script they run should
 * be readable in one file.
 */
function eventOwner(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): { readonly name: string; readonly map: ExpansionMap; readonly shared: string | null } {
  const name = session.groups.groups[group]?.[number]
  if (!name) throw new ProjectRecipeError(`No map at group ${group}, number ${number}`)
  const map = session.map(name)
  if (!map.sharedEventsMap) return { name, map, shared: null }
  return { name: map.sharedEventsMap, map: session.map(map.sharedEventsMap), shared: name }
}

export class ProjectRecipeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectRecipeError'
  }
}

/* -------------------------------------------------------------------------- */
/* Copied recipes, discovered from the project                                */
/* -------------------------------------------------------------------------- */

/**
 * The object shapes worth offering, recognised by their sprite.
 *
 * The sprite is what makes these recognisable at all: every cut tree in the
 * game is `OBJ_EVENT_GFX_CUTTABLE_TREE` pointing at one shared script, which
 * is why copying one is honest rather than a duplicate. Anything not on this
 * list is a person, and a person's behaviour is authored below rather than
 * copied from someone else.
 */
const COPIED_SHAPES: readonly {
  readonly match: string
  readonly label: string
  readonly flagPolicy: EventRecipeSummary['flagPolicy']
}[] = [
  { match: 'CUTTABLE_TREE', label: 'Cut tree', flagPolicy: 'temporary' },
  { match: 'BREAKABLE_ROCK', label: 'Smashable rock', flagPolicy: 'temporary' },
  { match: 'PUSHABLE_BOULDER', label: 'Strength boulder', flagPolicy: 'none' },
  { match: 'BERRY_TREE', label: 'Berry tree', flagPolicy: 'none' }
]

/** The temporary flags a map may spend, as the decomp names them. */
const TEMPORARY_FLAGS: readonly string[] = Array.from(
  { length: 15 },
  (_, index) => `FLAG_TEMP_${(0x11 + index).toString(16).toUpperCase()}`
)

interface DiscoveredRecipe {
  readonly id: string
  readonly label: string
  readonly graphicsId: string
  readonly script: string
  readonly movementType: string
  readonly flagPolicy: EventRecipeSummary['flagPolicy']
  readonly examples: number
  readonly exampleMap: string
}

const discoveryCache = new Map<string, readonly DiscoveredRecipe[]>()

/**
 * Every map directory, following symlinks.
 *
 * `listMapNames` asks `readdirSync` whether an entry is a directory, and a
 * symlink to one says no. A project may legitimately be assembled that way —
 * every test harness here builds its scratch project out of links — and a
 * discovery that silently found nothing would report "this project has no cut
 * trees" instead of failing.
 */
function mapDirectories(rootPath: string): readonly string[] {
  const directory = join(rootPath, 'data/maps')
  let entries: string[]
  try {
    entries = readdirSync(directory)
  } catch {
    return []
  }
  return entries
    .filter((entry) => {
      try {
        return statSync(join(directory, entry)).isDirectory()
      } catch {
        return false
      }
    })
    .sort()
}

/**
 * Every copied shape the project actually contains, most common first.
 *
 * Read once per project: it opens every `map.json`, and the answer only
 * changes when a map is added. A recipe is offered only where the project has
 * a working example, because the example *is* the recipe — its script label,
 * its sprite and its movement type are what gets copied.
 */
export function discoverCopiedRecipes(rootPath: string): readonly DiscoveredRecipe[] {
  const cached = discoveryCache.get(rootPath)
  if (cached) return cached

  const counts = new Map<
    string,
    {
      graphicsId: string
      script: string
      /** How each resting direction is spelt, so the commonest can be copied. */
      movements: Map<string, number>
      count: number
      /** Which maps use it — how a shared script is told from one map's own. */
      maps: Set<string>
      map: string
    }
  >()
  const index = readMapGroupIndex(rootPath)

  for (const name of mapDirectories(rootPath)) {
    let map: ExpansionMap
    try {
      map = readMap(rootPath, name, index)
    } catch {
      continue
    }
    for (const raw of map.objectEvents) {
      const graphicsId = String(raw.graphics_id ?? '')
      const script = String(raw.script ?? '')
      if (script === '' || script === '0x0' || script === '0') continue
      if (!COPIED_SHAPES.some((shape) => graphicsId.includes(shape.match))) continue

      // Keyed by what the recipe *is* — a sprite and the script it runs — and
      // not by movement type: a boulder pushed from a different resting
      // direction is the same recipe, and keying on it put "Strength boulder"
      // in the list three times.
      const key = `${graphicsId}|${script}`
      const movementType = String(raw.movement_type ?? 'MOVEMENT_TYPE_NONE')
      const held = counts.get(key)
      if (held) {
        held.count += 1
        held.maps.add(name)
        held.movements.set(movementType, (held.movements.get(movementType) ?? 0) + 1)
      } else {
        counts.set(key, {
          graphicsId,
          script,
          movements: new Map([[movementType, 1]]),
          count: 1,
          maps: new Set([name]),
          map: name
        })
      }
    }
  }

  const recipes: DiscoveredRecipe[] = []
  for (const [key, entry] of counts) {
    const shape = COPIED_SHAPES.find((candidate) => entry.graphicsId.includes(candidate.match))
    if (!shape) continue
    // Shared across maps, not merely repeated on one. That is what makes a
    // recipe generic — the whole game's cut trees run `EventScript_CutTree`,
    // so copying it is the intended use. Four trees on one route running that
    // route's own script are one map's business, and offering it would put
    // somebody's one-off in a list of things a mapper reaches for.
    if (entry.maps.size < 3) continue
    recipes.push({
      id: key,
      // The FireRed variants are a different sprite for the same idea, and a
      // Kanto map wants that one. Named rather than filtered out.
      label: entry.graphicsId.endsWith('_FRLG') ? `${shape.label} (FireRed)` : shape.label,
      graphicsId: entry.graphicsId,
      script: entry.script,
      movementType:
        [...entry.movements].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'MOVEMENT_TYPE_NONE',
      flagPolicy: shape.flagPolicy,
      examples: entry.count,
      exampleMap: entry.map
    })
  }

  recipes.sort((a, b) => b.examples - a.examples)
  discoveryCache.set(rootPath, recipes)
  return recipes
}

/** Temporary flags this map's own objects have already taken. */
function temporaryFlagsUsedOn(map: ExpansionMap): ReadonlySet<string> {
  const used = new Set<string>()
  for (const raw of map.objectEvents) {
    const flag = String(raw.flag ?? '')
    if (TEMPORARY_FLAGS.includes(flag)) used.add(flag)
  }
  return used
}

export function listProjectEventRecipes(
  session: ExpansionDocumentSession,
  group: number,
  number: number
): EventRecipeList {
  const { map } = eventOwner(session, group, number)
  const used = temporaryFlagsUsedOn(map)

  return {
    recipes: discoverCopiedRecipes(session.rootPath).map((recipe) => ({
      id: recipe.id,
      label: recipe.label,
      // Every one of these shares a script with every other instance, which is
      // what makes copying it the intended use rather than a duplicate.
      reuse: 'generic' as const,
      sharedBy: recipe.examples,
      examples: recipe.examples,
      exampleMap: recipe.exampleMap,
      // A project names things; the numeric fields the ROM contract carries
      // have no meaning here, and zero is the honest answer rather than a
      // number invented to fill them.
      graphicsId: 0,
      script: 0,
      flagPolicy: recipe.flagPolicy
    })),
    temporaryFlagsFree: TEMPORARY_FLAGS.length - used.size,
    temporaryFlagsTotal: TEMPORARY_FLAGS.length
  }
}

/** Sets several named fields on one object event, leaving everything else alone. */
function setObjectFields(index: number, fields: Readonly<Record<string, string>>): MapEdit {
  return {
    reason: `Set object ${index + 1}`,
    apply: (document) => {
      const events = document.object_events
      if (!Array.isArray(events) || index < 0 || index >= events.length) {
        throw new ProjectRecipeError(`This map has no person ${index + 1}`)
      }
      const event = events[index] as Record<string, unknown>
      for (const [key, value] of Object.entries(fields)) event[key] = value
    }
  }
}

export function previewProjectEventRecipe(
  session: ExpansionDocumentSession,
  request: EventRecipeApplyRequest
): EventRecipePreview {
  const recipe = discoverCopiedRecipes(session.rootPath).find(
    (candidate) => candidate.id === request.recipeId
  )
  if (!recipe) throw new ProjectRecipeError(`There is no "${request.recipeId}" recipe.`)

  // A copied recipe is a sprite plus four fields on an object record — a cut
  // tree *is* a person with a tree for a sprite. There is no sign-shaped or
  // trigger-shaped version of one, which is why only the authored recipes
  // reach the other two kinds.
  if ((request.kind ?? 'object') !== 'object') {
    throw new ProjectRecipeError(
      `A ${KIND_NOUN[request.kind ?? 'object']} cannot be a ${recipe.label.toLowerCase()} — those are people with a particular sprite.`
    )
  }

  const { name: mapName, map } = eventOwner(session, request.group, request.number)
  const object = map.objectEvents[request.index]
  if (!object) throw new ProjectRecipeError(`${mapName} has no person ${request.index + 1}.`)

  let flag = '0'
  let caution = ''
  if (recipe.flagPolicy === 'temporary') {
    const used = temporaryFlagsUsedOn(map)
    const free = TEMPORARY_FLAGS.find(
      (candidate) => !used.has(candidate) || candidate === String(object.flag ?? '')
    )
    if (!free) {
      throw new ProjectRecipeError(
        `${mapName} has spent all ${TEMPORARY_FLAGS.length} temporary flags. Two objects sharing one would vanish together.`
      )
    }
    flag = free
  }

  const fields: Record<string, string> = {
    graphics_id: recipe.graphicsId,
    movement_type: recipe.movementType,
    script: recipe.script,
    flag
  }
  // A person who was a trainer stops being one; leaving the trainer type set
  // makes a cut tree that walks up to the player.
  if (String(object.trainer_type ?? '') !== 'TRAINER_TYPE_NONE') {
    fields.trainer_type = 'TRAINER_TYPE_NONE'
    fields.trainer_sight_or_berry_tree_id = '0'
  }

  const wasLabel = describeObject(object)
  const previousScript = String(object.script ?? '')
  if (previousScript !== '' && previousScript !== '0x0' && previousScript !== '0') {
    const declaredHere = readMapScriptFile(session.rootPath, mapName).declared.has(previousScript)
    if (declaredHere) {
      caution = `${previousScript} stays in ${mapName}'s scripts.pory with nothing pointing at it. Delete it there if it was only for this person.`
    }
  }

  const plan = planMapWrite(map, {
    reason: `Make ${mapName} person ${request.index + 1} a ${recipe.label.toLowerCase()}`,
    apply: (document) => setObjectFields(request.index, fields).apply(document)
  })
  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That person is already exactly this' : null,
    patches: [],
    files: [
      {
        path: relative(session, plan.path),
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ],
    label: recipe.label,
    wasLabel,
    // Named flags, not numbers, are what a project stores — so the number here
    // is only the marker the renderer uses to decide whether to mention one.
    flagId: recipe.flagPolicy === 'temporary' ? Number.parseInt(flag.slice(-2), 16) : null,
    needsFlag: recipe.flagPolicy === 'temporary',
    caution
  }
}

function describeObject(raw: Readonly<Record<string, unknown>>): string {
  const graphics = String(raw.graphics_id ?? '')
  const shape = COPIED_SHAPES.find((candidate) => graphics.includes(candidate.match))
  if (shape) return shape.label
  if (String(raw.trainer_type ?? 'TRAINER_TYPE_NONE') !== 'TRAINER_TYPE_NONE') return 'Trainer'
  const script = String(raw.script ?? '')
  return script === '' || script === '0x0' || script === '0' ? '' : 'Person with a script'
}

function relative(session: ExpansionDocumentSession, path: string): string {
  return path.startsWith(session.rootPath) ? path.slice(session.rootPath.length + 1) : path
}

/* -------------------------------------------------------------------------- */
/* Authored recipes, written as poryscript                                    */
/* -------------------------------------------------------------------------- */

const TEXT_NOTE = 'Shown in a message box. Write it as one paragraph; the box is fitted for you.'

type EventKind = 'object' | 'coord' | 'background'

/**
 * How a script takes and gives back control, which is not the same for the
 * three things that can run one.
 *
 * A person is talked to: the player is stopped, the person turns to face them,
 * and both are released afterwards. A sign is read: nobody turns, nothing is
 * locked, and the box it draws is the sign-shaped one. A trigger fires while
 * the player is walking, so it stops everything — `lockall` — and there is
 * nobody to face. Writing a person's framing into a sign is how a sign ends up
 * making the player face a tile.
 */
interface Framing {
  readonly before: readonly string[]
  readonly after: readonly string[]
  /** The message call, including whichever box type this kind draws. */
  msgbox(text: string): string
}

function framingFor(kind: EventKind): Framing {
  if (kind === 'background') {
    return { before: [], after: ['end'], msgbox: (text) => `msgbox(${text}, MSGBOX_SIGN)` }
  }
  if (kind === 'coord') {
    return {
      before: ['lockall'],
      after: ['releaseall', 'end'],
      msgbox: (text) => `msgbox(${text})`
    }
  }
  return {
    before: ['lock', 'faceplayer'],
    after: ['release', 'end'],
    msgbox: (text) => `msgbox(${text})`
  }
}

/** Lines into a script, indented as poryscript writes them. */
function script(label: string, lines: readonly string[]): string {
  return `script ${label} {\n${lines.map((line) => `    ${line}`).join('\n')}\n}`
}

/** What an event of this kind is called on the row, for a label and a message. */
const KIND_NOUN: Readonly<Record<EventKind, string>> = {
  object: 'person',
  coord: 'trigger',
  background: 'sign'
}

const KIND_STEM: Readonly<Record<EventKind, string>> = {
  object: 'Npc',
  coord: 'Trigger',
  background: 'Sign'
}

interface ProjectAuthoredRecipe extends AuthoredRecipeSummary {
  /** Fields the object record needs for the script to behave. */
  readonly objectFields?: Readonly<Record<string, string>>
}

function authoredRecipes(
  items: readonly Choice[],
  trainers: readonly Choice[]
): readonly ProjectAuthoredRecipe[] {
  return [
    {
      id: 'says-something',
      label: 'Says something',
      becomes: 'Conversation',
      summary: 'Talks to the player. Repeats every time, and spends no flag.',
      usesPermanentFlag: false,
      appliesTo: ['object', 'coord', 'background'],

      parameters: [{ key: 'text', label: 'What they say', kind: 'paragraph', note: TEXT_NOTE }]
    },
    {
      id: 'says-something-once',
      label: 'Says something once',
      becomes: 'Happens once',
      summary: 'Says one thing the first time, something else forever after.',
      usesPermanentFlag: true,
      appliesTo: ['object', 'coord', 'background'],

      parameters: [
        { key: 'text', label: 'The first time', kind: 'paragraph', note: TEXT_NOTE },
        { key: 'repeatText', label: 'Every time after', kind: 'paragraph', note: TEXT_NOTE }
      ]
    },
    {
      id: 'gives-an-item-once',
      label: 'Gives an item',
      becomes: 'Gives an item',
      summary: 'Hands over an item the first time, and remembers having done it.',
      usesPermanentFlag: true,
      appliesTo: ['object', 'coord', 'background'],

      parameters: [
        { key: 'text', label: 'What they say', kind: 'paragraph', note: TEXT_NOTE },
        {
          key: 'itemId',
          label: 'Item',
          kind: 'item',
          note: 'What the player receives.',
          choices: [...items]
        },
        { key: 'quantity', label: 'How many', kind: 'quantity', note: 'Usually one.' },
        { key: 'repeatText', label: 'After giving it', kind: 'paragraph', note: TEXT_NOTE }
      ]
    },
    {
      id: 'battles-the-player',
      label: 'Battles the player',
      becomes: 'Trainer',
      summary:
        'A trainer who notices the player, battles once, and talks afterwards. Which trainer decides the party — edit that under Trainers.',
      usesPermanentFlag: false,
      // Somebody has to be standing there to notice the player.
      appliesTo: ['object'],
      parameters: [
        {
          key: 'trainerId',
          label: 'Trainer',
          kind: 'trainer',
          note: 'Whose party they battle with.',
          choices: [...trainers]
        },
        { key: 'text', label: 'Before the battle', kind: 'paragraph', note: TEXT_NOTE },
        { key: 'defeatText', label: 'On losing', kind: 'paragraph', note: TEXT_NOTE },
        { key: 'repeatText', label: 'Afterwards', kind: 'paragraph', note: TEXT_NOTE },
        {
          key: 'sightRange',
          label: 'Sees this far',
          kind: 'quantity',
          note: 'Tiles ahead, 0 to only battle when spoken to.'
        }
      ],
      objectFields: {
        trainer_type: 'TRAINER_TYPE_NORMAL',
        movement_type: 'MOVEMENT_TYPE_FACE_DOWN'
      }
    }
  ]
}

interface Choice {
  readonly value: string
  readonly label: string
}

const vocabularyCache = new Map<string, { items: readonly Choice[]; trainers: readonly Choice[] }>()

function vocabulary(rootPath: string): { items: readonly Choice[]; trainers: readonly Choice[] } {
  const cached = vocabularyCache.get(rootPath)
  if (cached) return cached

  const registry = loadSymbolRegistry(rootPath, {
    headers: ['items.h', 'opponents.h'].filter((header) =>
      existsSync(join(rootPath, 'include/constants', header))
    )
  })
  // `opponents.h` names the trainers; `trainers.party` names the people. A
  // constant is fixed when a trainer is created and the display name is
  // renamed freely afterwards, so the two drift apart — and a list of
  // constants alone asks somebody to remember which one they renamed to
  // "Jada". Missing names are not an error: TRAINER_NONE declares an empty one
  // on purpose.
  const named = new Map<string, string>()
  for (const document of readPartyFiles(rootPath)) {
    for (const trainer of document.trainers) {
      if (trainer.name) named.set(trainer.id, trainer.name)
    }
  }

  const items: Choice[] = []
  const trainers: Choice[] = []
  for (const name of registry.values.keys()) {
    if (name.startsWith('ITEM_') && !name.startsWith('ITEM_USE_') && !name.startsWith('ITEM_B_')) {
      // An item constant says what it is; there is nothing to add.
      items.push({ value: name, label: name })
    } else if (name.startsWith('TRAINER_') && !name.startsWith('TRAINER_CLASS_')) {
      if (!name.startsWith('TRAINER_PIC_') && !name.startsWith('TRAINER_ENCOUNTER_')) {
        const display = named.get(name)
        trainers.push({ value: name, label: display ? `${display} · ${name}` : name })
      }
    }
  }
  const byLabel = (a: Choice, b: Choice): number => a.label.localeCompare(b.label)
  const answer = {
    items: items.sort(byLabel) as readonly Choice[],
    // Sorted by what is on screen, so scrolling to a name works.
    trainers: trainers.sort(byLabel) as readonly Choice[]
  }
  vocabularyCache.set(rootPath, answer)
  return answer
}

/**
 * Flags the project declares unused and nothing has claimed.
 *
 * `FLAG_UNUSED_*` is the pool expansion leaves for a hack, but a hack that has
 * started its story has taken some of them, and taking one twice is a door
 * that stops opening hours into somebody's save. So the pool is read from the
 * header and then every reference to one anywhere under `data/` or `src/` is
 * subtracted — the same test the flag panel applies, done here because
 * allocation is what spends them.
 */
const flagCache = new Map<string, string[]>()

export function spareProjectFlags(rootPath: string): readonly string[] {
  const cached = flagCache.get(rootPath)
  if (cached) return cached

  const header = join(rootPath, 'include/constants/flags.h')
  const declared: string[] = []
  if (existsSync(header)) {
    for (const match of readFileSync(header, 'utf8').matchAll(/#define\s+(FLAG_UNUSED_\w+)/gu)) {
      declared.push(match[1])
    }
  }

  const used = new Set<string>()
  const scan = (path: string, depth: number): void => {
    if (depth > 6) return
    let entries: string[]
    try {
      entries = readdirSync(path)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      const child = join(path, entry)
      let isDirectory = false
      try {
        isDirectory = statSync(child).isDirectory()
      } catch {
        continue
      }
      if (isDirectory) {
        scan(child, depth + 1)
        continue
      }
      if (!/\.(pory|inc|json|c|h|s)$/u.test(entry)) continue
      // The header itself declares every one of them; it is not a use.
      if (child === header) continue
      for (const match of readFileSync(child, 'utf8').matchAll(/\b(FLAG_UNUSED_\w+)\b/gu)) {
        used.add(match[1])
      }
    }
  }
  scan(join(rootPath, 'data'), 0)
  scan(join(rootPath, 'src'), 0)

  const spare = declared.filter((name) => !used.has(name))
  flagCache.set(rootPath, spare)
  return spare
}

/** Takes one, so two recipes written in a row cannot be handed the same flag. */
function claimFlag(rootPath: string): string {
  const spare = spareProjectFlags(rootPath)
  const flag = spare[0]
  if (flag === undefined) {
    throw new ProjectRecipeError(
      'This project declares no unused flags. Add more FLAG_UNUSED_ ids to include/constants/flags.h.'
    )
  }
  flagCache.set(rootPath, spare.slice(1))
  return flag
}

/** Forget what was read from disk, after a write that could change it. */
export function invalidateProjectRecipes(rootPath: string): void {
  discoveryCache.delete(rootPath)
  flagCache.delete(rootPath)
}

export function listProjectAuthoredRecipes(session: ExpansionDocumentSession): AuthoredRecipeList {
  const { items, trainers } = vocabulary(session.rootPath)
  return {
    // `objectFields` is how a recipe reaches the object record; the contract
    // carries only what the renderer draws, so it does not travel.
    recipes: authoredRecipes(items, trainers).map((recipe) => ({
      id: recipe.id,
      label: recipe.label,
      becomes: recipe.becomes,
      summary: recipe.summary,
      usesPermanentFlag: recipe.usesPermanentFlag,
      appliesTo: recipe.appliesTo,
      parameters: recipe.parameters
    })),
    spareFlags: spareProjectFlags(session.rootPath).length,
    textForm: 'format'
  }
}

/** Text as poryscript: `format()` fits it to the box using the project's font metrics. */
function formatted(
  values: AuthoredRecipeApplyRequest['values'],
  key: string,
  label: string
): string {
  const raw = values[key]
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') throw new ProjectRecipeError(`${label} is empty.`)

  // Straight double quotes become the typographic pair the game actually
  // draws, which vanilla dialogue already uses. That is also the only
  // spelling that survives: poryscript 3.6.1 stops parsing a `format()` at an
  // escaped quote, so one inside would be a compile error, not a quote mark.
  let open = true
  const quoted = text.replace(/"/gu, () => {
    const mark = open ? '\u201c' : '\u201d'
    open = !open
    return mark
  })
  // A newline someone typed is a paragraph break; `format` decides the rest.
  // The editor writes poryscript's own breaks — `\p`, and `\N` for "break
  // here, you spell it" — which `poryQuote` would double into text.
  const paragraphs = quoted.replace(/\r?\n+/gu, '\\p')
  return `format("${paragraphs.replace(/\\(?![nlpN])/gu, '\\\\')}")`
}

function chosen(
  values: AuthoredRecipeApplyRequest['values'],
  key: string,
  label: string,
  allowed: readonly Choice[]
): string {
  const raw = values[key]
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (name === '') throw new ProjectRecipeError(`No ${label.toLowerCase()} was chosen.`)
  // Matched on the value: the label carries a display name that is not what
  // gets written, and is renamed whenever the author feels like it.
  if (!allowed.some((choice) => choice.value === name)) {
    throw new ProjectRecipeError(`${name} is not a ${label.toLowerCase()} this project declares.`)
  }
  return name
}

function counted(
  values: AuthoredRecipeApplyRequest['values'],
  key: string,
  fallback: number
): number {
  const raw = values[key]
  const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

interface WrittenScript {
  readonly body: string
  readonly flag: string | null
  readonly objectFields: Readonly<Record<string, string>>
  readonly summary: string
}

function writeRecipe(
  session: ExpansionDocumentSession,
  recipe: ProjectAuthoredRecipe,
  label: string,
  request: AuthoredRecipeApplyRequest
): WrittenScript {
  const { items, trainers } = vocabulary(session.rootPath)
  const values = request.values

  const kind = request.kind ?? 'object'
  const framing = framingFor(kind)

  if (recipe.id === 'says-something') {
    return {
      body: script(label, [
        ...framing.before,
        framing.msgbox(formatted(values, 'text', 'What they say')),
        ...framing.after
      ]),
      flag: null,
      objectFields: {},
      summary: 'Says the same thing every time.'
    }
  }

  if (recipe.id === 'says-something-once') {
    const flag = claimFlag(session.rootPath)
    return {
      body: script(label, [
        ...framing.before,
        `if (flag(${flag})) {`,
        `    ${framing.msgbox(formatted(values, 'repeatText', 'Every time after'))}`,
        ...framing.after.map((line) => `    ${line}`),
        '}',
        framing.msgbox(formatted(values, 'text', 'The first time')),
        `setflag(${flag})`,
        ...framing.after
      ]),
      flag,
      objectFields: {},
      summary: `Says one thing until ${flag} is set, and another after.`
    }
  }

  if (recipe.id === 'gives-an-item-once') {
    const item = chosen(values, 'itemId', 'Item', items)
    const quantity = Math.max(1, counted(values, 'quantity', 1))
    const flag = claimFlag(session.rootPath)
    return {
      body: script(label, [
        ...framing.before,
        `if (flag(${flag})) {`,
        `    ${framing.msgbox(formatted(values, 'repeatText', 'After giving it'))}`,
        ...framing.after.map((line) => `    ${line}`),
        '}',
        framing.msgbox(formatted(values, 'text', 'What they say')),
        `giveitem(${item}, ${quantity})`,
        `setflag(${flag})`,
        ...framing.after
      ]),
      flag,
      objectFields: {},
      summary: `Gives ${quantity === 1 ? 'one' : quantity} ${item}, once, remembered by ${flag}.`
    }
  }

  if (recipe.id === 'battles-the-player') {
    // Refused rather than written badly: a trainer battle needs somebody
    // standing there to notice the player, and a sign notices nothing.
    if (kind !== 'object') {
      throw new ProjectRecipeError(
        `A ${KIND_NOUN[kind]} cannot challenge the player — only somebody standing on the map can.`
      )
    }
    const trainer = chosen(values, 'trainerId', 'Trainer', trainers)
    const sight = counted(values, 'sightRange', 3)
    return {
      body: script(label, [
        `trainerbattle_single(${trainer}, ${formatted(values, 'text', 'Before the battle')}, ${formatted(values, 'defeatText', 'On losing')})`,
        `${framing.msgbox(formatted(values, 'repeatText', 'Afterwards'))}`.replace(
          /\)$/u,
          ', MSGBOX_AUTOCLOSE)'
        ),
        'end'
      ]),
      flag: null,
      objectFields: {
        ...(recipe.objectFields ?? {}),
        trainer_sight_or_berry_tree_id: String(sight)
      },
      // The trainer's own defeat flag is the engine's, not one spent here.
      summary: `Battles as ${trainer}, once — the engine remembers the defeat itself.`
    }
  }

  throw new ProjectRecipeError(`There is no "${recipe.id}" recipe.`)
}

export function previewProjectAuthoredRecipe(
  session: ExpansionDocumentSession,
  request: AuthoredRecipeApplyRequest
): AuthoredRecipePreview {
  const root = session.rootPath
  const { items, trainers } = vocabulary(root)
  const recipe = authoredRecipes(items, trainers).find(
    (candidate) => candidate.id === request.recipeId
  )
  if (!recipe) throw new ProjectRecipeError(`There is no "${request.recipeId}" recipe.`)

  const kind = request.kind ?? 'object'
  if (!recipe.appliesTo.includes(kind)) {
    throw new ProjectRecipeError(`"${recipe.label}" is not something a ${KIND_NOUN[kind]} can be.`)
  }

  const { name: mapName, map } = eventOwner(session, request.group, request.number)
  const events =
    kind === 'object' ? map.objectEvents : kind === 'coord' ? map.coordEvents : map.bgEvents
  if (!events[request.index]) {
    throw new ProjectRecipeError(`${mapName} has no ${KIND_NOUN[kind]} ${request.index + 1}.`)
  }
  // Only a sign runs a script; a hidden item's fields are an item and a flag,
  // and `setEventScript` refuses the rest for the same reason.
  if (
    kind === 'background' &&
    String((events[request.index] as { type?: string }).type) !== 'sign'
  ) {
    throw new ProjectRecipeError(
      `That background event is a ${String((events[request.index] as { type?: string }).type)}, and only signs run scripts.`
    )
  }

  const file = readMapScriptFile(root, mapName)
  if (file.source === 'asm' && !file.stub) {
    throw new ProjectRecipeError(
      `${file.incPath} is hand-written assembly. Convert it to poryscript in the Scripts workspace first.`
    )
  }
  // A map still on the importer's stub gets its `.pory` created here, holding
  // the empty map-scripts table the header still needs.
  const base =
    file.source === 'pory'
      ? (planMapScriptConversion(root, mapName).before ?? '')
      : `mapscripts ${mapName}_MapScripts {}\n`

  const labels = readProjectScriptLabels(root)
  const stem = `${mapName}_EventScript_${KIND_STEM[kind]}${request.index + 1}`
  let label = stem
  for (let suffix = 2; labels.byName.has(label) || file.declared.has(label); suffix += 1) {
    label = `${stem}_${suffix}`
  }

  const written = writeRecipe(session, recipe, label, request)
  const text = appendStatement(base, written.body)

  // The project's own compiler, before anything is staged: "Preview" has to
  // mean "this builds", or it is a promise the build breaks later.
  const compiled = compilePory(root, text)
  if (!compiled.ok) {
    throw new ProjectRecipeError(
      compiled.line === null
        ? `poryscript refused this: ${compiled.message}`
        : `poryscript refused this at line ${compiled.line}: ${compiled.message}`
    )
  }

  const pory = planPoryFileWrite(root, mapName, text, `Write ${label}`)
  // Only an object has these, and only `battles-the-player` sets any.
  const fields = kind === 'object' ? { ...written.objectFields } : {}
  const mapJson = planMapWrite(map, {
    reason: `Make ${mapName} ${KIND_NOUN[kind]} ${request.index + 1} ${recipe.becomes.toLowerCase()}`,
    apply: (document) => {
      setEventScript(kind, request.index, label).apply(document)
      if (Object.keys(fields).length > 0) setObjectFields(request.index, fields).apply(document)
    }
  })

  const id = randomUUID()
  session.stage(id, batchPlan(mapJson.reason, [pory, mapJson]))
  const poryDelta = text.length - (pory.before ?? '').length

  return {
    id,
    title: mapJson.reason,
    changedByteCount: poryDelta + Math.abs(mapJson.after.length - mapJson.before.length),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: [
      { path: pory.file, summary: `${label} written`, byteDelta: poryDelta },
      {
        path: relative(session, mapJson.path),
        summary: mapJson.reason,
        byteDelta: mapJson.after.length - mapJson.before.length
      }
    ],
    label: recipe.label,
    becameLabel: recipe.becomes,
    // A label, not an address. Zero says "no pointer" honestly rather than
    // naming a place in a ROM this project does not have.
    scriptPointer: 0,
    flagId: written.flag === null ? null : 1,
    flagName: written.flag ?? '',
    flagsRemaining: spareProjectFlags(root).length,
    summary: written.summary
  }
}

/** Both preview paths stage a plan; applying it invalidates what was read. */
export function noteProjectRecipeApplied(session: ExpansionDocumentSession): void {
  invalidateProjectRecipes(session.rootPath)
}

export type { ChangeSetPreview }
