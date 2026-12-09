import type { MapEdit } from './map-write'
import { resolve, resolveValue, speciesGraphicsName, type SymbolRegistry } from './symbols'

/**
 * Editing a map's events, in a project's own vocabulary.
 *
 * The editor sends numbers — `{ graphicsId: 7, x: 12 }` — because that is what
 * a ROM stores and what every control was built around. A project stores names:
 * `"graphics_id": "OBJ_EVENT_GFX_TWIN"`. So the job here is the reverse of what
 * the readers do, and it is not symmetrical with them.
 *
 * **Reversing a symbol is lossy and this is where that bites.** Several names
 * can share a value, and `SymbolRegistry.names` keeps whichever it saw first.
 * Writing the wrong one compiles to the same number and reads as a different
 * thing to a person — the file would say `OBJ_EVENT_GFX_RIVAL_BRENDAN_NORMAL`
 * where the author wrote `OBJ_EVENT_GFX_BRENDAN_NORMAL`. So two rules:
 *
 * 1. A field whose value has not actually changed is left **exactly** as it
 *    was, untouched, whatever it says. Most edits change one field; the other
 *    dozen keep their original text rather than being round-tripped through a
 *    number and back.
 * 2. When a value has changed, the replacement name is chosen from the prefix
 *    that field uses, not from the global namespace. Failing that, the number
 *    is written as a decimal string — which the build accepts, and which is
 *    honest about not having found a name rather than guessing at one.
 */

/** Contract field key, mapped to its `map.json` key and how it is written. */
interface FieldRule {
  readonly jsonKey: string
  /** Prefix a replacement symbol must have, or null for a plain number. */
  readonly prefix: string | null
  /**
   * True where the file states a JSON `true`/`false` rather than a symbol or a
   * number.
   *
   * A map's five permissions are written this way — `requires_flash`,
   * `allow_cycling`, `allow_escaping`, `allow_running`, `show_map_name` — and
   * writing `1` into one would leave a map.json the project's own tools read as
   * a type error rather than a yes.
   */
  readonly boolean?: true
  /**
   * True where the value is already the text the file should hold.
   *
   * A warp's destination is the one field whose two backends do not share a
   * vocabulary: a ROM stores a group and a number, a project stores
   * `MAP_GRANITE_CAVE_1F`. The caller resolves one into the other — only it
   * knows the project's map table — and hands the constant straight through.
   */
  readonly text?: true
}

const OBJECT_FIELDS: Readonly<Record<string, FieldRule>> = {
  graphicsId: { jsonKey: 'graphics_id', prefix: 'OBJ_EVENT_GFX_' },
  x: { jsonKey: 'x', prefix: null },
  y: { jsonKey: 'y', prefix: null },
  elevation: { jsonKey: 'elevation', prefix: null },
  movementType: { jsonKey: 'movement_type', prefix: 'MOVEMENT_TYPE_' },
  movementRangeX: { jsonKey: 'movement_range_x', prefix: null },
  movementRangeY: { jsonKey: 'movement_range_y', prefix: null },
  trainerType: { jsonKey: 'trainer_type', prefix: 'TRAINER_TYPE_' },
  trainerRangeOrBerryTreeId: { jsonKey: 'trainer_sight_or_berry_tree_id', prefix: null },
  flagId: { jsonKey: 'flag', prefix: 'FLAG_' },
  localId: { jsonKey: 'local_id', prefix: 'LOCALID_' }
}

const WARP_FIELDS: Readonly<Record<string, FieldRule>> = {
  x: { jsonKey: 'x', prefix: null },
  y: { jsonKey: 'y', prefix: null },
  elevation: { jsonKey: 'elevation', prefix: null },
  destinationWarpId: { jsonKey: 'dest_warp_id', prefix: null },
  destinationMap: { jsonKey: 'dest_map', prefix: null, text: true }
}

const COORD_FIELDS: Readonly<Record<string, FieldRule>> = {
  x: { jsonKey: 'x', prefix: null },
  y: { jsonKey: 'y', prefix: null },
  elevation: { jsonKey: 'elevation', prefix: null },
  triggerVariable: { jsonKey: 'var', prefix: 'VAR_' },
  comparisonValue: { jsonKey: 'var_value', prefix: null },
  // A `"type": "weather"` entry's one value. Its own prefix: COORD_EVENT_WEATHER_
  // numbers differ from the header's WEATHER_ ones, so the header's names
  // would write the wrong weather.
  coordWeather: { jsonKey: 'weather', prefix: 'COORD_EVENT_WEATHER_' }
}

const BACKGROUND_FIELDS: Readonly<Record<string, FieldRule>> = {
  x: { jsonKey: 'x', prefix: null },
  y: { jsonKey: 'y', prefix: null },
  elevation: { jsonKey: 'elevation', prefix: null },
  itemId: { jsonKey: 'item', prefix: 'ITEM_' },
  hiddenItemId: { jsonKey: 'flag', prefix: 'FLAG_' },
  secretBaseId: { jsonKey: 'secret_base_id', prefix: null }
}

export type EventKind = 'object' | 'warp' | 'coord' | 'background'

const ARRAYS: Readonly<Record<EventKind, string>> = {
  object: 'object_events',
  warp: 'warp_events',
  coord: 'coord_events',
  background: 'bg_events'
}

const RULES: Readonly<Record<EventKind, Readonly<Record<string, FieldRule>>>> = {
  object: OBJECT_FIELDS,
  warp: WARP_FIELDS,
  coord: COORD_FIELDS,
  background: BACKGROUND_FIELDS
}

export class EventEditError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EventEditError'
  }
}

export function editEvent(
  registry: SymbolRegistry,
  kind: EventKind,
  index: number,
  changes: Readonly<Record<string, number | string>>
): MapEdit {
  const described = Object.entries(changes)
    .map(([key, value]) => `${key}=${value}`)
    .join(', ')

  return {
    reason: `Edit ${kind} ${index} (${described})`,
    apply: (document) => {
      const events = document[ARRAYS[kind]]
      if (!Array.isArray(events) || index < 0 || index >= events.length) {
        throw new EventEditError(`This map has no ${kind} event at index ${index}`)
      }

      const event = events[index] as Record<string, unknown>
      const rules = RULES[kind]

      for (const [key, value] of Object.entries(changes)) {
        const rule = rules[key]
        if (!rule) {
          throw new EventEditError(`A ${kind} event has no field called ${key}`)
        }

        const current = event[rule.jsonKey]

        if (rule.text === true) {
          if (typeof value !== 'string') {
            throw new EventEditError(`${key} is written as text, and ${String(value)} is not`)
          }
          if (current === value) continue
          event[rule.jsonKey] = value
          continue
        }
        if (typeof value !== 'number') {
          throw new EventEditError(`${key} is written as a number, and ${value} is not`)
        }
        // Unchanged means untouched. Round-tripping a symbol through its number
        // and back can pick a different name for the same value.
        if (resolveValue(registry, current) === value) continue

        event[rule.jsonKey] = encode(registry, rule, value, current)
      }
    }
  }
}

/**
 * Removes an event, where removing it is safe.
 *
 * Two refusals, both learned from the build rather than from reading about it.
 *
 * **Warps cannot go at all.** They are addressed by index from other maps
 * through `dest_warp_id`, so removing one silently redirects every warp in the
 * project that pointed past it. The binary backend refuses for the same reason,
 * and warps are simply absent from this function's vocabulary.
 *
 * **An object that declares a `local_id` cannot go either.** The `LOCALID_*`
 * constants are generated from the object events themselves, so deleting the
 * object deletes the constant, and every script naming it fails to link:
 *
 * ```
 * undefined reference to `LOCALID_LITTLEROOT_BIRCH'
 * ```
 *
 * That is a link error rather than a silent corruption, which is the good case
 * — but it arrives long after the edit, in a build nobody connects to having
 * deleted an NPC. Refusing up front, and naming the constant, lets somebody
 * clear the references first. An object with no `local_id` is named by nothing
 * and goes freely.
 */
export function removeEvent(kind: Exclude<EventKind, 'warp'>, index: number): MapEdit {
  return {
    reason: `Remove ${kind} ${index}`,
    apply: (document) => {
      const events = document[ARRAYS[kind]]
      if (!Array.isArray(events) || index < 0 || index >= events.length) {
        throw new EventEditError(`This map has no ${kind} event at index ${index}`)
      }

      if (kind === 'object') {
        const localId = (events[index] as Record<string, unknown>).local_id
        if (typeof localId === 'string' && localId !== '' && localId !== '0') {
          throw new EventEditError(
            `This object is named ${localId}, and scripts refer to it by that name. ` +
              `Removing it would delete the constant and break every script that uses it. ` +
              `Clear those references first, or clear its local id.`
          )
        }
      }

      events.splice(index, 1)
    }
  }
}

/**
 * Writes a value in whatever form that field uses.
 *
 * A field the file currently holds as a plain number stays a number; one it
 * holds as a name gets a name, chosen from that field's own prefix. Where no
 * name matches, a decimal string — the build accepts it, and it is visibly a
 * number rather than a symbol that means something else.
 */
function encode(
  registry: SymbolRegistry,
  rule: FieldRule,
  value: number,
  current: unknown
): string | number {
  if (rule.prefix === null) return value

  // A Pokémon is written as the macro the project itself uses, never as the
  // 16,000-odd number it compiles to.
  const species = rule.prefix === 'OBJ_EVENT_GFX_' ? speciesGraphicsName(registry, value) : null
  if (species) return species

  const named = nameWithPrefix(registry, rule.prefix, value)
  if (named) return named

  // Keep the shape the field already had, so a numeric field does not become a
  // string and vice versa purely because no symbol was found.
  return typeof current === 'number' ? value : String(value)
}

function nameWithPrefix(registry: SymbolRegistry, prefix: string, value: number): string | null {
  for (const [name, held] of registry.values) {
    if (held === value && name.startsWith(prefix)) return name
  }
  return null
}

/** Whether a symbol is one this registry knows, for validating an edit early. */
export function knowsSymbol(registry: SymbolRegistry, name: string): boolean {
  return resolve(registry, name) !== null
}

/**
 * The header fields a project's map exposes, and how each is written.
 *
 * Deliberately the same five keys `expansion-map-render.ts` puts in
 * `headerFields`. One list would be better than two; they live apart because
 * the reader is in the main process and this is in the package, and a shared
 * constant would drag the contracts dependency across that line for five
 * strings. If a sixth is ever added, both change.
 */
const HEADER_FIELDS: Readonly<Record<string, FieldRule>> = {
  music: { jsonKey: 'music', prefix: 'MUS_' },
  weather: { jsonKey: 'weather', prefix: 'WEATHER_' },
  mapType: { jsonKey: 'map_type', prefix: 'MAP_TYPE_' },
  battleType: { jsonKey: 'battle_scene', prefix: 'MAP_BATTLE_SCENE_' },
  // Named as the ROM names it, so one renderer control writes on both backends.
  regionMapSectionId: { jsonKey: 'region_map_section', prefix: 'MAPSEC_' },
  // The five a person actually toggles: can you bike here, can you run, does
  // Escape Rope work, is it dark until you Flash, does the name card show.
  cave: { jsonKey: 'requires_flash', prefix: null, boolean: true },
  allowCycling: { jsonKey: 'allow_cycling', prefix: null, boolean: true },
  allowEscaping: { jsonKey: 'allow_escaping', prefix: null, boolean: true },
  allowRunning: { jsonKey: 'allow_running', prefix: null, boolean: true },
  showMapName: { jsonKey: 'show_map_name', prefix: null, boolean: true }
}

export function editMapHeader(
  registry: SymbolRegistry,
  changes: Readonly<Record<string, number>>
): MapEdit {
  const described = Object.keys(changes).join(', ')

  return {
    reason: `Edit map header (${described})`,
    apply: (document) => {
      for (const [key, value] of Object.entries(changes)) {
        const rule = HEADER_FIELDS[key]
        if (!rule) throw new EventEditError(`A map header has no field called ${key}`)

        const current = document[rule.jsonKey]

        if (rule.boolean === true) {
          const wanted = value !== 0
          if (current === wanted) continue
          document[rule.jsonKey] = wanted
          continue
        }

        if (resolveValue(registry, current) === value) continue

        document[rule.jsonKey] = encode(registry, rule, value, current)
      }
    }
  }
}

/**
 * Appends an event, never inserts one.
 *
 * The rule the binary backend states for warps holds here for the same reason,
 * and is applied to all four arrays rather than only the one that needs it:
 * `dest_warp_id` addresses warps by position, so a record placed anywhere but
 * the end silently redirects every warp pointing past it. One rule across four
 * arrays is easier to keep than four rules.
 *
 * Field order follows what Porymap emits, so an added event looks like the ones
 * around it rather than announcing which tool wrote it.
 */
export function addEvent(
  registry: SymbolRegistry,
  kind: EventKind,
  values: Readonly<Record<string, number>>,
  /**
   * Which kind of background event, where that is a choice.
   *
   * A sign, a buried item and a secret base entrance are three different
   * records that live in the same array, and they do not share a field set —
   * a hidden item has `item`, `flag`, `quantity` and `underfoot` where a sign
   * has `player_facing_dir` and `script`. Ignoring this produced a sign every
   * time, which parses and is silently the wrong thing.
   */
  bgKind?: number,
  /**
   * An event in the same array to start from, for duplicating it.
   *
   * The record is copied as the file holds it, so the script label, the flag
   * and every constant keep the spelling their author gave them rather than
   * being round-tripped through numbers. `local_id` is the exception and is
   * dropped: the build turns each one into a `LOCALID_` constant, and two
   * objects declaring the same name do not compile. The copy is then known by
   * its position, as most objects are.
   */
  copyOf?: number
): MapEdit {
  return {
    reason: copyOf === undefined ? `Add ${kind} event` : `Duplicate ${kind} ${copyOf}`,
    apply: (document) => {
      const rules = RULES[kind]
      const events = Array.isArray(document[ARRAYS[kind]]) ? document[ARRAYS[kind]] : []
      let record: Record<string, unknown>
      if (copyOf !== undefined) {
        const original = (events as unknown[])[copyOf]
        if (typeof original !== 'object' || original === null) {
          throw new EventEditError(`This map has no ${kind} event at index ${copyOf} to copy`)
        }
        record = structuredClone(original) as Record<string, unknown>
        delete record.local_id
      } else {
        record =
          kind === 'background' && bgKind !== undefined
            ? { ...backgroundDefaults(bgKind) }
            : { ...DEFAULTS[kind] }
      }
      for (const [key, value] of Object.entries(values)) {
        const rule = rules[key]
        if (!rule) throw new EventEditError(`A ${kind} event has no field called ${key}`)
        record[rule.jsonKey] = encode(registry, rule, value, record[rule.jsonKey])
      }

      ;(events as unknown[]).push(record)
      document[ARRAYS[kind]] = events
    }
  }
}

/**
 * What a new event holds before the caller's values are applied.
 *
 * Keyed by the file's own field names, in the order Porymap writes them, so an
 * added event is indistinguishable from the ones already there.
 *
 * Two details that are easy to get wrong and produce a file that still parses.
 * `script` has no numeric form and so no entry in the field rules above, but
 * every real event has the key — omitting it writes an event the build does not
 * recognise as complete. And `"0"` rather than `0` for the string-typed fields
 * is not cosmetic: the build reads those as text.
 */
const DEFAULTS: Readonly<Record<EventKind, Readonly<Record<string, unknown>>>> = {
  object: {
    graphics_id: 'OBJ_EVENT_GFX_NINJA_BOY',
    x: 0,
    y: 0,
    elevation: 3,
    movement_type: 'MOVEMENT_TYPE_FACE_DOWN',
    movement_range_x: 0,
    movement_range_y: 0,
    trainer_type: 'TRAINER_TYPE_NONE',
    trainer_sight_or_berry_tree_id: '0',
    script: '0x0',
    flag: '0'
  },
  warp: { x: 0, y: 0, elevation: 0, dest_map: 'MAP_NONE', dest_warp_id: '0' },
  coord: { type: 'trigger', x: 0, y: 0, elevation: 3, var: '0', var_value: '0', script: '0x0' },
  background: {
    type: 'sign',
    x: 0,
    y: 0,
    elevation: 0,
    player_facing_dir: 'BG_EVENT_PLAYER_FACING_ANY',
    script: '0x0'
  }
}

/**
 * The three shapes a background event takes, measured across the project.
 *
 * 1,052 signs and 183 hidden items in this checkout, and they share only their
 * first four keys. `quantity` and `underfoot` exist on a hidden item and
 * nowhere else, which is why one default record cannot serve all three.
 */
function backgroundDefaults(bgKind: number): Record<string, unknown> {
  const base = { x: 0, y: 0, elevation: 0 }

  if (bgKind === 7) {
    return {
      type: 'hidden_item',
      ...base,
      item: 'ITEM_NONE',
      flag: '0',
      quantity: 1,
      underfoot: false
    }
  }
  if (bgKind === 8) {
    return { type: 'secret_base', ...base, secret_base_id: '0' }
  }

  return { ...DEFAULTS.background, ...base }
}
