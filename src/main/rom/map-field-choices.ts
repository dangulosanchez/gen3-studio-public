import { flagName, variableName } from '@gen3/rom-scripts'
import { MUS_NONE, MUS_SPLIT_BY_POSITION } from '@gen3/rom-maps'
import { emeraldOverworldLabel } from './overworld-labels'
import {
  MAP_BATTLE_SCENE_NAMES,
  MAP_TYPE_NAMES,
  MOVEMENT_TYPE_NAMES,
  TRAINER_TYPE_NAMES,
  type NamedValue
} from './map-constant-names'
import { VANILLA_WEATHER, type WeatherCatalogue } from './weather-catalogue'

/**
 * Names for the fields a person currently edits by typing a number.
 *
 * The map editor already *reads* semantically — the events list says `Twin`,
 * the palette filter names metatile behaviours — while every write is still
 * hexadecimal. This closes that asymmetry for the fields where a catalogue
 * exists.
 *
 * **A catalogue is a suggestion, never a constraint.** A hack may hold any
 * value in any of these fields, including one vanilla never used, so the
 * control built on this has to keep the raw number reachable and editable. That
 * is why these are returned as choices rather than as an enum: the moment a
 * picker cannot represent what is in the ROM, it is lying about the ROM.
 */

/** How many entries make a list worth searching rather than scrolling. */
export const SEARCHABLE_CHOICE_THRESHOLD = 40

export interface FieldChoiceContext {
  /** Resolves a species id to its name, when a table profile is available. */
  readonly speciesName?: (species: number) => string
  /** How many species the ROM defines, so the list stops somewhere real. */
  readonly speciesCount?: number
  /** A hack's own names for flags and variables, from the project sidecar. */
  readonly flags?: ReadonlyMap<number, string>
  readonly variables?: ReadonlyMap<number, string>
  /** Playable music decoded from this ROM's song table. */
  readonly songs?: readonly NamedValue[]
  /** Region sections decoded from the open ROM's live section table. */
  readonly regionSections?: readonly NamedValue[]
  /** Items decoded from the open ROM, for the things buried around a map. */
  readonly items?: readonly NamedValue[]
  /** The weather numbering of the project behind this document; vanilla's otherwise. */
  readonly weather?: WeatherCatalogue
}

/** Every id in `[from, to)` that resolves to a name, as choices. */
function named(
  from: number,
  to: number,
  resolve: (id: number) => string | null | undefined
): NamedValue[] {
  const choices: NamedValue[] = []
  for (let id = from; id < to; id += 1) {
    const label = resolve(id)
    if (label) choices.push({ value: id, label })
  }
  return choices
}

/**
 * The choices for one field, or undefined when it is genuinely just a number.
 *
 * Coordinates, elevations, levels, and offsets are numbers and are left alone —
 * dressing them up as a picker would be worse than the number field.
 */
export function choicesFor(
  key: string,
  context: FieldChoiceContext = {}
): readonly NamedValue[] | undefined {
  switch (key) {
    case 'music':
      return [
        { value: MUS_NONE, label: 'None — keep whatever is already playing' },
        { value: MUS_SPLIT_BY_POSITION, label: 'Route 118 — choose by player position' },
        ...(context.songs ?? [])
      ]

    case 'regionMapSectionId':
      return context.regionSections

    // A hidden item's whole content is the item. The events list has shown its
    // name and its icon since the day that panel was built, while editing one
    // meant typing 13 — the row knew and the editor did not.
    case 'itemId':
      return context.items

    case 'graphicsId':
      // 239 vanilla graphics. Ids past the catalogue belong to hacks that added
      // their own, and stay reachable as numbers.
      return named(0, 239, (id) => {
        const label = emeraldOverworldLabel(id)
        return label.startsWith('Graphics ') ? null : label
      })

    case 'movementType':
      return MOVEMENT_TYPE_NAMES

    case 'trainerType':
      return TRAINER_TYPE_NAMES

    case 'weather':
      return (context.weather ?? VANILLA_WEATHER).header

    // What a weather trigger on the map sets. A numbering of its own: never the
    // header's list, where the same number can mean another weather.
    case 'coordWeather':
      return (context.weather ?? VANILLA_WEATHER).coord

    case 'mapType':
      return MAP_TYPE_NAMES

    // The map header calls it `battleType`; the game calls the constants
    // MAP_BATTLE_SCENE_*, and they are the same field.
    case 'battleType':
      return MAP_BATTLE_SCENE_NAMES

    case 'flagId':
      // Zero is not an unnamed flag, it is the absence of one: a person with no
      // visibility flag is simply always there. Saying "not a name this ROM
      // knows" about the commonest value in the field would be wrong.
      //
      // Past that, a hack's own name wins over the vanilla one: if somebody has
      // renamed FLAG_UNUSED_0x2F1 to "met the professor", that is what it means.
      return [
        { value: 0, label: 'None — always visible' },
        ...named(1, 0x1000, (id) => context.flags?.get(id) ?? flagName(id))
      ]

    case 'triggerVariable':
      return [
        { value: 0, label: 'None — never fires' },
        ...named(0x4000, 0x4200, (id) => context.variables?.get(id) ?? variableName(id))
      ]

    case 'species': {
      if (!context.speciesName || !context.speciesCount) return undefined
      return named(1, context.speciesCount, (id) => {
        const label = context.speciesName?.(id)
        // The resolver falls back to `#N` when it cannot name one, which is not
        // a name and should not fill a picker.
        return label && !label.startsWith('#') ? label : null
      })
    }

    default:
      return undefined
  }
}
