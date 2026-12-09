import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, type RomImage } from '@gen3/rom-core'
import {
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  type MapKey,
  type MapProfileDefinition,
  type ObjectEventTemplate
} from '@gen3/rom-maps'
import {
  hasNoScript,
  recogniseScriptArchetype,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptArchetype,
  type ScriptCommand
} from '@gen3/rom-scripts'

/**
 * Turning an object event into a cut tree, a boulder, a breakable rock.
 *
 * The insight that makes this cheap: **none of these are compiled.** All 25 cut
 * trees in a stock Emerald point at the same script, so "make this a cut tree"
 * is not an authoring problem at all — it is four fields on a record that
 * already exists. Graphics, movement, the script pointer, and a flag.
 *
 * ## Nothing here is hardcoded
 *
 * The obvious implementation is a table: `CUT_TREE_SCRIPT = 0x82906BB`. That
 * address is a fact about one build of one game, and this tool exists for
 * people editing hacks where it may be anything at all.
 *
 * So a recipe is **discovered from the ROM's own examples**. Every object event
 * is decoded and recognised (`archetypes.ts`); objects that recognise as the
 * same thing are grouped; and the recipe is the most common combination that
 * group actually uses. "Make this a cut tree" therefore means *make it like the
 * cut trees this ROM already has* — which is right by construction on vanilla,
 * on a hack that repointed everything, and on a hack that invented its own.
 *
 * A ROM with no cut tree in it offers no cut tree recipe, and says so, rather
 * than writing an address that means nothing here.
 *
 * ## The flag, which is the part that can actually hurt
 *
 * A wrong script is visibly broken in thirty seconds. A wrong flag is a door
 * that stops opening two hours into somebody's save, so the flag is chosen by
 * measurement rather than convention — and the convention is *also* discovered,
 * from what the donors do.
 *
 * Measured across a real hack: cut trees, breakable rocks and Strength boulders
 * all use flags **0x11–0x1F**. Those are the temporary flags, cleared on every
 * map change, which is why the same flag appears on a tree in one map and a
 * boulder in another with no conflict — and why the rule is *unique within this
 * map*, not globally. Across 27 maps that use them, **no map has two objects
 * sharing one**, and the busiest uses 14 of the 15 available. So the allocator
 * takes the lowest free one on this map and refuses when the map is full,
 * which is a real thing that can happen.
 */

export class EventRecipeError extends Error {}

/** Field offsets inside a 24-byte object event record. */
const OBJECT_GRAPHICS_ID = 1
const OBJECT_MOVEMENT_TYPE = 9
const OBJECT_SCRIPT = 16
const OBJECT_FLAG_ID = 20

/**
 * The temporary flag range.
 *
 * Cleared whenever the player changes map, which is what makes a cut tree grow
 * back and what makes these safe to reuse map by map.
 */
const TEMP_FLAG_FIRST = 0x11
const TEMP_FLAG_LAST = 0x1f

export type RecipeFlagPolicy =
  /** Donors use a temp flag: allocate the lowest free one on this map. */
  | 'temporary'
  /** Donors use no flag. The object is always visible. */
  | 'none'
  /**
   * Donors use permanent flags, which cannot be chosen safely from a map alone.
   *
   * The recipe still sets graphics, movement and script; the flag is left as it
   * was and the caller is told to choose one. Guessing a permanent flag is the
   * one mistake in this file that would be expensive.
   */
  | 'manual'

/**
 * Whether a recipe's script is generic or is one specific thing.
 *
 * The distinction is measured, not declared, and it decides whether applying a
 * recipe is safe or is a duplication somebody needs to know about.
 *
 * Measured in a real hack: **25 cut trees share 1 script** — the script asks
 * whether you have Cut and cuts the tree in front of you, so it works for any
 * tree anywhere, and copying it is exactly right. But **538 trainer battles
 * spread across many scripts**, the busiest covering 64, because a trainer's
 * script names *that trainer*. Copying it does not make "a trainer"; it makes a
 * second copy of one particular trainer — and two objects sharing a trainer id
 * share a defeat flag, so beating one marks both.
 *
 * The same is true of an item ball (the item is in the script), a shop (the
 * stock is in the script) and a static encounter (the species is in the
 * script). All still worth offering, all needing to say what they are.
 */
export type RecipeReuse =
  /** One script serves every instance. Copying it is the intended use. */
  | 'generic'
  /** The script names one specific thing, so applying it duplicates that. */
  | 'duplicates-an-example'

export interface EventRecipe {
  /** Stable across reads of the same ROM: the archetype label, slugged. */
  readonly id: string
  /** What a mapper calls it — "Cut tree", "Strength boulder". */
  readonly label: string
  readonly reuse: RecipeReuse
  /** Objects sharing the winning script, which is the evidence for `reuse`. */
  readonly sharedBy: number
  readonly script: number
  readonly graphicsId: number
  readonly movementType: number
  readonly flagPolicy: RecipeFlagPolicy
  /** How many objects in this ROM already are this. The evidence for it. */
  readonly examples: number
  /** One of them, to go and look at. */
  readonly exampleMap: string
}

interface Candidate {
  readonly label: string
  readonly combinations: Map<string, { count: number; object: ObjectEventTemplate; map: string }>
  readonly flags: number[]
  total: number
}

/** Reads an object's archetype, caching per script pointer. */
function archetypeReader(rom: RomImage): (pointer: number) => ScriptArchetype | null {
  const cache = new Map<number, ScriptArchetype | null>()
  let stdScripts: ReturnType<typeof resolveStdScripts> | undefined

  return (pointer) => {
    if (hasNoScript(pointer)) return null
    const cached = cache.get(pointer)
    if (cached !== undefined) return cached

    let archetype: ScriptArchetype | null = null
    try {
      stdScripts ??= resolveStdScripts(rom)
      const graph = walkScriptGraph(rom, [{ pointer, source: { kind: 'manual' } }], { stdScripts })
      const commands: ScriptCommand[] = []
      for (const block of graph.blocks.values()) commands.push(...block.commands)
      archetype = commands.length === 0 ? null : recogniseScriptArchetype(commands)
    } catch {
      archetype = null
    }
    cache.set(pointer, archetype)
    return archetype
  }
}

export function slugFor(label: string): string {
  return (
    label
      .normalize('NFD')
      // Pokémon is the reason: without this the id reads `gives-a-pok-mon`.
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '')
  )
}

/**
 * Which recipes this ROM can offer, and the evidence for each.
 *
 * Only archetypes whose recognition is `certain` become recipes. A `likely`
 * verdict is a reading of a shape, which is fine for labelling a row and not
 * nearly good enough to copy onto somebody's map — and "Conversation" is not a
 * thing you make an object into anyway, it is a thing you write.
 */
export function surveyEventRecipes(
  rom: RomImage,
  profile: MapProfileDefinition
): readonly EventRecipe[] {
  const index = readMapIndex(rom, profile)
  const archetypeOf = archetypeReader(rom)
  const candidates = new Map<string, Candidate>()

  for (const descriptor of index.maps) {
    for (const object of readMapEvents(rom, descriptor.header).objects) {
      const archetype = archetypeOf(object.script)
      if (!archetype || archetype.confidence !== 'certain') continue

      let candidate = candidates.get(archetype.label)
      if (!candidate) {
        candidate = { label: archetype.label, combinations: new Map(), flags: [], total: 0 }
        candidates.set(archetype.label, candidate)
      }

      // Grouped by the whole combination, because a recipe is the set of
      // fields that go together — a cut tree's sprite with a boulder's script
      // would be a chimera no map contains.
      const key = `${object.script}:${object.graphicsId}:${object.movementType}`
      const seen = candidate.combinations.get(key)
      if (seen) seen.count += 1
      else
        candidate.combinations.set(key, {
          count: 1,
          object,
          map: mapKeyToString(descriptor.key)
        })

      candidate.flags.push(object.flagId)
      candidate.total += 1
    }
  }

  const recipes: EventRecipe[] = []
  for (const candidate of candidates.values()) {
    const best = [...candidate.combinations.values()].sort((a, b) => b.count - a.count)[0]
    if (!best) continue

    // A script that serves most of its archetype is generic; one that serves a
    // handful of many is a particular trainer, item or shop.
    const share = best.count / candidate.total
    recipes.push({
      id: slugFor(candidate.label),
      label: candidate.label,
      reuse: share >= 0.5 ? 'generic' : 'duplicates-an-example',
      sharedBy: best.count,
      script: best.object.script,
      graphicsId: best.object.graphicsId,
      movementType: best.object.movementType,
      flagPolicy: flagPolicyFor(candidate.flags),
      examples: candidate.total,
      exampleMap: best.map
    })
  }

  return recipes.sort((a, b) => b.examples - a.examples)
}

/**
 * What the existing examples do about flags, taken as the rule.
 *
 * A majority rather than a unanimity: a hack that gave one of its forty cut
 * trees a story flag has not changed what a cut tree is.
 */
function flagPolicyFor(flags: readonly number[]): RecipeFlagPolicy {
  if (flags.length === 0) return 'none'
  const temporary = flags.filter((flag) => flag >= TEMP_FLAG_FIRST && flag <= TEMP_FLAG_LAST).length
  const absent = flags.filter((flag) => flag === 0).length
  if (temporary * 2 > flags.length) return 'temporary'
  if (absent * 2 > flags.length) return 'none'
  return 'manual'
}

/** Temporary flags already spoken for on one map. */
export function temporaryFlagsUsedOn(
  rom: RomImage,
  profile: MapProfileDefinition,
  key: MapKey,
  exceptIndex?: number
): ReadonlySet<number> {
  const descriptor = readMapIndex(rom, profile).get(key)
  if (!descriptor) return new Set()

  const used = new Set<number>()
  readMapEvents(rom, descriptor.header).objects.forEach((object, index) => {
    // The object being changed does not compete with itself for its own flag.
    if (index === exceptIndex) return
    if (object.flagId >= TEMP_FLAG_FIRST && object.flagId <= TEMP_FLAG_LAST) used.add(object.flagId)
  })
  return used
}

export interface EventRecipeApplyRequest {
  readonly key: MapKey
  /** Index into the map's object array. Only people can become these things. */
  readonly index: number
  readonly recipeId: string
}

export interface PlannedEventRecipe {
  readonly changeSet: ChangeSet
  readonly recipe: EventRecipe
  /** The flag it took, or null when the recipe wants none or leaves it alone. */
  readonly flagId: number | null
  /** What the object recognised as before, so the row can say what changed. */
  readonly wasLabel: string | null
  /** Set when the recipe cannot choose a flag and the author must. */
  readonly needsFlag: boolean
  /**
   * What the author needs to know before applying, or an empty string.
   *
   * Never a blocking refusal: duplicating a trainer is a legitimate thing to
   * want. It is only a surprise if nobody says so.
   */
  readonly caution: string
}

export function planEventRecipe(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: EventRecipeApplyRequest
): PlannedEventRecipe {
  const index = readMapIndex(rom, profile)
  const descriptor = index.get(request.key)
  if (!descriptor) {
    throw new EventRecipeError(`Map ${mapKeyToString(request.key)} is not in this ROM.`)
  }

  const recipes = surveyEventRecipes(rom, profile)
  const recipe = recipes.find((candidate) => candidate.id === request.recipeId)
  if (!recipe) {
    throw new EventRecipeError(
      `This ROM has no "${request.recipeId}" to copy. A recipe is built from the objects that ` +
        'already exist here, so one this ROM contains no example of cannot be offered.'
    )
  }

  const events = readMapEvents(rom, descriptor.header)
  const object = events.objects[request.index]
  if (!object) {
    throw new EventRecipeError(`Map ${mapKeyToString(request.key)} has no person ${request.index}.`)
  }

  const recordOffset = object.recordOffset

  const archetypeOf = archetypeReader(rom)
  const before = archetypeOf(object.script)

  let flagId: number | null = null
  let needsFlag = false
  if (recipe.flagPolicy === 'temporary') {
    const used = temporaryFlagsUsedOn(rom, profile, request.key, request.index)
    for (let candidate = TEMP_FLAG_FIRST; candidate <= TEMP_FLAG_LAST; candidate += 1) {
      if (!used.has(candidate)) {
        flagId = candidate
        break
      }
    }
    if (flagId === null) {
      throw new EventRecipeError(
        `Every one of the ${TEMP_FLAG_LAST - TEMP_FLAG_FIRST + 1} temporary flags is already ` +
          `used on ${mapKeyToString(request.key)}. These are the flags a ${recipe.label} needs ` +
          'to remember it has been dealt with until the player leaves the map, and they cannot ' +
          'be shared. Free one by removing an object that holds it, or put this on another map.'
      )
    }
  } else if (recipe.flagPolicy === 'none') {
    flagId = 0
  } else {
    // A permanent flag is a global resource and picking one from a map's
    // contents alone would be a guess. The rest of the recipe still applies.
    needsFlag = true
  }

  const builder = new ChangeSetBuilder(
    rom,
    `Make ${mapKeyToString(request.key)} person ${request.index} a ${recipe.label.toLowerCase()}`
  )
  builder.patch(recordOffset + OBJECT_GRAPHICS_ID, Uint8Array.from([recipe.graphicsId]), 'Graphics')
  builder.patch(
    recordOffset + OBJECT_MOVEMENT_TYPE,
    Uint8Array.from([recipe.movementType]),
    'Movement'
  )
  builder.patch(
    recordOffset + OBJECT_SCRIPT,
    new BinaryWriter(4).pointer(recipe.script).toBytes(),
    'Script'
  )
  if (flagId !== null) {
    builder.patch(
      recordOffset + OBJECT_FLAG_ID,
      new BinaryWriter(2).u16(flagId).toBytes(),
      'Visibility flag'
    )
  }
  const changeSet = builder.build()

  // Verified through the recogniser rather than by re-reading the bytes this
  // file just wrote. The claim being made is "this is now a cut tree", and the
  // only honest check is to ask the thing that decides what a cut tree is.
  const applied = applyChangeSet(rom, changeSet)
  const after = readMapEvents(applied, descriptor.header).objects[request.index]
  if (!after) throw new EventRecipeError('The edited event could not be read back.')

  const became = archetypeReader(applied)(after.script)
  if (became?.label !== recipe.label) {
    throw new EventRecipeError(
      `Verification failed: after the change this reads as ` +
        `${became?.label ?? 'nothing recognisable'} rather than ${recipe.label}.`
    )
  }
  if (after.x !== object.x || after.y !== object.y || after.localId !== object.localId) {
    throw new EventRecipeError(
      'Verification failed: something other than the recipe fields changed.'
    )
  }

  const cautions: string[] = []
  if (recipe.reuse === 'duplicates-an-example') {
    cautions.push(
      `This copies the script of one particular ${recipe.label.toLowerCase()} — the one on map ` +
        `${recipe.exampleMap} — because in this ROM ${recipe.label.toLowerCase()}s do not share ` +
        `a script (${recipe.sharedBy} of ${recipe.examples} use this one). Whatever that script ` +
        'names is now named twice.'
    )
  }
  if (needsFlag) {
    cautions.push(
      `${recipe.label}s in this ROM use a permanent flag, which cannot be chosen from a map's ` +
        'contents alone. The flag has been left as it was — set one in the field editor, using ' +
        'Flags & Variables to find one nothing else has spent.'
    )
  }

  return {
    changeSet,
    recipe,
    flagId,
    wasLabel: before?.label ?? null,
    needsFlag,
    caution: cautions.join(' ')
  }
}
