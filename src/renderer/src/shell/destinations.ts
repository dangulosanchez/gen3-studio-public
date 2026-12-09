import { groupEditorDefinitions } from '@gen3/editor-catalog'
import type { EditorDefinition } from '@gen3/editor-core'

/**
 * Every place the app can go, as one list.
 *
 * The explorer tree, the command palette, the tab bar and the recent list all
 * need the same answer to "what destinations exist", and until now only the
 * tree had it — as JSX. Pulling it out is what lets three new surfaces agree
 * with the tree instead of drifting from it.
 *
 * The groups are also fixed here, and four items moved. Each had ended up
 * filed by which ROM table it touches rather than by what a person is doing:
 *
 * - **New Game** was under World, and it is not a place.
 * - **Text Search** was under Scripts, but most of what it finds — menus,
 *   battle strings, the options screen — is precisely the text that is *not*
 *   in a script.
 * - **Machines & Egg Moves** was under Pokémon while **Moves** was under Game
 *   Data, so "TM01 teaches Focus Punch" and "Focus Punch has 150 power" sat two
 *   groups apart.
 * - **Shops** was under Game Data, but a shop is a clerk on a map, found by
 *   walking that map's scripts.
 *
 * Three more moved once the backends stopped shadowing each other and it was
 * possible to see one list at a time:
 *
 * - **Migrate** was under World, and it is not a place either — it is how a
 *   project comes into existence, which is what Setup is.
 * - The **Moves** group is called **Game Data**, which is the catalog group it
 *   was drawing from. It had been named for the one entry that was moved into
 *   it deliberately, and then collected items, abilities, types and trades,
 *   none of which is a move.
 * - **World is ordered so each pair sits together** — Region Map beside Region
 *   Map, Overworld Studio beside Overworld Studio. Filtering keeps array
 *   position, so appending every project entry at the end had made the project
 *   list read in a different order from the ROM one.
 */

/** Which kind of open document a destination can read. */
export type DestinationBackend = 'binary' | 'expansion'

export interface Destination {
  readonly id: string
  readonly label: string
  readonly group: string
  /**
   * The backend this entry reads, when it only reads one.
   *
   * A subject a person edits -- sprites, text, the region map -- is one place
   * to go, whichever kind of document is open. Nine entries had been added
   * beside an existing one because a second backend learned to do the same
   * job, and the sidebar grew a shadow copy of itself with "(project)" in the
   * labels.
   *
   * Tagging both halves and rendering only the half that matches the open
   * document is what collapses them back to one visible entry. Absent means the
   * entry serves either -- `maps` already does, through the single session id
   * `App` derives, and that is the shape these pairs should converge on.
   */
  readonly backend?: DestinationBackend
  /**
   * Extra words the palette will match on but the tree will not show.
   *
   * Nobody types "Fly Destinations" to find where flying goes; they type
   * "fly", or "heal", or "respawn".
   */
  readonly keywords?: string
}

export interface DestinationGroup {
  readonly label: string
  readonly items: readonly Destination[]
}

/**
 * Catalog-driven editors, so a new CRUD table appears without touching this.
 *
 * **Live adapters only.** The catalog also holds blueprints — definitions whose
 * reader has not been built — and listing those puts fifteen entries in the tree
 * that open an editor which cannot read anything. Dropping this filter once
 * grew the tree by half in the same change that was meant to shrink it.
 */
/**
 * Catalog editors that still have no project answer.
 *
 * These read the ROM's tables — their schemas carry compiled addresses — so
 * with a project open each one renders "Open a ROM to view…". Walking the tree
 * with a project open is what established the list, and an entry leaves it when
 * a reader answers its four channels from a project's source.
 *
 * **Species, Items, Moves, Trainers, Abilities and Types have left.**
 * `ProjectTableReader` serves species, items and moves from
 * `src/data/pokemon/species_info`, `src/data/items.h` and
 * `src/data/moves_info.h`, and now abilities and types from
 * `src/data/abilities.h` and `src/data/types_info.h`; `ProjectTrainerReader`
 * serves trainers from the four `.party` files. All six entries open for
 * either document, which is what "one destination per subject" means.
 *
 * Trainers took its project-only twin with it. `project-trainers` was a second
 * entry with the same label, and once the catalog editor answered for a project
 * the tree offered "Trainers" twice — which `destinations.test.ts` fails on,
 * and rightly: the walk clicks by label and could only ever reach the first.
 * `ProjectTrainersPanel` and `ProjectDataTablesPanel` are gone: every table
 * they showed as text reads through the catalog editor now.
 */
const ROM_ONLY_CATALOG_EDITORS: ReadonlySet<string> = new Set()

function fromCatalog(group: string): readonly Destination[] {
  const definitions: readonly EditorDefinition[] = groupEditorDefinitions().get(group) ?? []
  return definitions
    .filter((definition) => definition.adapterStatus === 'live')
    .map((definition) => ({
      id: definition.id,
      label: definition.pluralLabel,
      group,
      keywords: definition.description,
      ...(ROM_ONLY_CATALOG_EDITORS.has(definition.id) ? { backend: 'binary' as const } : {})
    }))
}

const WORLD: readonly Destination[] = [
  { id: 'maps', label: 'Maps', group: 'World', keywords: 'tiles layout events warps connections' },
  {
    id: 'region-map',
    label: 'Region Map',
    group: 'World',
    keywords: 'hoenn overview sections'
  },
  {
    id: 'project-region-art',
    label: 'Region Map Artwork',
    group: 'World',
    keywords: 'region map picture tiles palette tilemap redraw project pokenav',
    backend: 'expansion'
  },
  {
    id: 'overworld-studio',
    label: 'Overworld Studio',
    group: 'World',
    keywords: 'npc sprites walking',
  },
  {
    id: 'project-sprites',
    label: 'Overworld Artwork',
    group: 'World',
    keywords: 'sprite png sheet frame overworld npc graphics palette project incgfx',
    backend: 'expansion'
  },
  {
    id: 'cutscene-director',
    label: 'Cutscene Director',
    group: 'World',
    keywords: 'scene timeline camera',
    backend: 'binary'
  },
  {
    id: 'fly-destinations',
    label: 'Fly Destinations',
    group: 'World',
    keywords: 'heal respawn arrive pokemon center teleport',
    backend: 'binary'
  },
  {
    id: 'project-fly',
    label: 'Fly Destinations',
    group: 'World',
    keywords: 'fly region map mapsec heal respawn teleport project region_map.c',
    backend: 'expansion'
  },
  {
    id: 'project-heal-locations',
    label: 'Heal Locations',
    group: 'World',
    keywords: 'respawn blackout faint pokemon center arrive project heal_locations',
    backend: 'expansion'
  },
  {
    id: 'project-encounters',
    label: 'Wild Encounters',
    group: 'World',
    keywords: 'grass water fishing rock smash species project wild_encounters',
    backend: 'expansion'
  },
  { id: 'shops', label: 'Shops', group: 'World', keywords: 'pokemart clerk stock buy sell items' }
]

const SCRIPTS: readonly Destination[] = [
  {
    id: 'project-scripts',
    label: 'Scripts',
    group: 'Scripts',
    keywords: 'poryscript pory scripts.inc npc dialogue map scripts import rom project',
    backend: 'expansion'
  },
  {
    id: 'script-debugger',
    label: 'Script Debugger',
    group: 'Scripts',
    backend: 'binary',
    keywords: 'trace commands'
  },
  {
    id: 'script-creator',
    label: 'Script Creator',
    group: 'Scripts',
    backend: 'binary',
    keywords: 'new script'
  },
  {
    id: 'dialogue-creator',
    label: 'Dialogue Creator',
    group: 'Scripts',
    keywords: 'msgbox talk npc',
    backend: 'binary'
  },
  {
    id: 'symbol-budget',
    label: 'Flags & Variables',
    group: 'Scripts',
    keywords: 'free spare unused budget census',
  }
]

const BATTLES: readonly Destination[] = [
  {
    id: 'trainer-workspace',
    label: 'Trainer Workspace',
    group: 'Battles',
    keywords: 'party ai'
  },
  {
    id: 'battle-backgrounds',
    label: 'Move Backgrounds',
    group: 'Battles',
    keywords: 'animation backdrop'
  },
  {
    id: 'trainer-classes',
    label: 'Trainer Classes',
    group: 'Battles',
    keywords: 'prize money name class constant'
  }
]

const POKEMON: readonly Destination[] = [
  {
    id: 'project-species-sprites',
    label: 'Pokémon Sprites',
    group: 'Pokémon',
    keywords: 'front back icon palette shiny battle sprite png project graphics',
    backend: 'expansion'
  },
  {
    id: 'sprite-studio',
    label: 'Sprite Studio',
    group: 'Pokémon',
    keywords: 'front back shiny portrait icon',
  },
  {
    id: 'flavours',
    label: 'Berries & Natures',
    group: 'Pokémon',
    keywords: 'growth yield flavour spicy pokeblock contest stat nature berry'
  }
]

/** Moves and the machines that teach them, together. */
const GAME_DATA: readonly Destination[] = [
  {
    id: 'machines',
    label: 'Machines & Egg Moves',
    group: 'Game Data',
    keywords: 'tm hm breeding egg'
  },
  {
    id: 'item-sources',
    label: 'Item Sources',
    group: 'Game Data',
    keywords: 'where get find obtain pickup lottery hidden gift shop roamer latios latias',
    backend: 'binary'
  }
]

const TEXT: readonly Destination[] = [
  {
    id: 'project-text',
    label: 'Text',
    group: 'Text',
    keywords: 'strings dialogue message charmap source decomp search rewrite',
    backend: 'expansion'
  },
  {
    id: 'text-search',
    label: 'Text Search',
    group: 'Text',
    keywords: 'strings menus battle messages find words',
    backend: 'binary'
  }
]

const SETUP: readonly Destination[] = [
  {
    id: 'project-migration',
    label: 'Migrate',
    group: 'Setup',
    keywords: 'import rom decomp expansion project check normalize migration ledger',
    backend: 'expansion'
  },
  {
    id: 'project-engine-config',
    label: 'Engine Config',
    group: 'Setup',
    keywords: 'config toggles GEN_LATEST define battle overworld pokemon expansion',
    backend: 'expansion'
  },
  {
    id: 'new-game',
    label: 'New Game',
    group: 'Setup',
    // Untagged since 2026-09-18: the panel renders the ROM's tables and
    // compiled immediates for a ROM, and `src/new_game.c` / `src/starter_choose.c`
    // for a project, through `readProjectNewGame`. Where a new game starts is
    // one subject, so it is one entry.
    keywords: 'starters birch speech opening money truck preset names start warp'
  },
  { id: 'title-screen', label: 'Title Screen', group: 'Setup', keywords: 'logo intro' }
]

const SYSTEM: readonly Destination[] = [
  { id: 'rom-profile', label: 'ROM Profile', group: 'System', backend: 'binary', keywords: 'header checksum identity' }
]

export function destinationGroups(
  backend?: DestinationBackend | null
): readonly DestinationGroup[] {
  const groups: readonly DestinationGroup[] = [
    { label: 'World', items: [...WORLD, ...fromCatalog('World Events')] },
    { label: 'Scripts', items: [...SCRIPTS, ...fromCatalog('Scripts')] },
    { label: 'Text', items: TEXT },
    { label: 'Battles', items: [...BATTLES, ...fromCatalog('Battles')] },
    { label: 'Pokémon', items: [...POKEMON, ...fromCatalog('Pokémon')] },
    { label: 'Game Data', items: [...GAME_DATA, ...fromCatalog('Game Data')] },
    {
      label: 'Audio',
      items: [
        ...fromCatalog('Audio'),
        // On a project this page only makes new songs: a MIDI import has no project writer yet.
        { id: 'music-import', label: 'Import music', group: 'Audio', keywords: 'midi song new' }
      ]
    },
    { label: 'Setup', items: SETUP },
    { label: 'System', items: [...fromCatalog('System'), ...SYSTEM] }
  ]

  // Nothing open yet: show the whole tree rather than an empty one.
  if (!backend) return groups

  return groups
    .map((group) => ({
      label: group.label,
      items: group.items.filter((item) => item.backend === undefined || item.backend === backend)
    }))
    .filter((group) => group.items.length > 0)
}

const flattened = new Map<string, readonly Destination[]>()

export function allDestinations(backend?: DestinationBackend | null): readonly Destination[] {
  const key = backend ?? 'all'
  const cached = flattened.get(key)
  if (cached) return cached
  const list = destinationGroups(backend).flatMap((group) => group.items)
  flattened.set(key, list)
  return list
}

/**
 * Looks up one destination by id, across both backends.
 *
 * Unfiltered on purpose: the tab bar and the window title name whatever is
 * open, and a tab stays open while its label is being read. Filtering here
 * would blank the title of the very panel it describes.
 */
export function findDestination(id: string): Destination | undefined {
  return allDestinations().find((entry) => entry.id === id)
}

/**
 * Ranks destinations against what has been typed.
 *
 * Subsequence matching rather than substring, because "flyd" should find Fly
 * Destinations and "ovst" should find Overworld Studio — which is how anyone
 * who has used a palette expects to type. A match on the label outranks one
 * that only came from the hidden keywords, and an earlier match outranks a
 * later one, so the thing whose name you started typing stays on top.
 */
export function rankDestinations(
  query: string,
  destinations: readonly Destination[] = allDestinations()
): readonly Destination[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return destinations

  const scored: Array<{ entry: Destination; score: number }> = []
  for (const entry of destinations) {
    const label = subsequenceScore(entry.label.toLowerCase(), needle)
    const keyword =
      entry.keywords === undefined
        ? null
        : subsequenceScore(`${entry.group} ${entry.keywords}`.toLowerCase(), needle)

    if (label !== null) scored.push({ entry, score: label })
    else if (keyword !== null) scored.push({ entry, score: keyword + 1000 })
  }

  scored.sort((left, right) => left.score - right.score)
  return scored.map((hit) => hit.entry)
}

/**
 * How well a haystack matches, or null when it does not.
 *
 * Lower is better: the score is where the match started plus how far it had to
 * spread, so a tight match near the front wins.
 */
function subsequenceScore(haystack: string, needle: string): number | null {
  let index = 0
  let first = -1
  let last = 0
  for (const character of needle) {
    const found = haystack.indexOf(character, index)
    if (found === -1) return null
    if (first === -1) first = found
    last = found
    index = found + 1
  }
  return first + (last - first) * 0.5
}
