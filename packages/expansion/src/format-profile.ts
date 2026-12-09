/** Data formats and paths used by the pokeemerald-expansion 1.17.1 profile. */
export const PROFILE_MEASURED_AT = { version: '1.17.1' } as const

export const PATHS = {
  mapGroups: 'data/maps/map_groups.json',
  mapDirectory: 'data/maps',
  layoutIndex: 'data/layouts/layouts.json',
  layoutDirectory: 'data/layouts',
  tilesetDirectory: 'data/tilesets',
  wildEncounters: 'src/data/wild_encounters.json',
  regionMapSections: 'src/data/region_map/region_map_sections.json',
  objectEventPics: 'graphics/object_events/pics',
  titleScreen: 'graphics/title_screen',
  songs: 'sound/songs/midi',
  voicegroups: 'sound/voicegroups',
  constants: 'include/constants'
} as const

/**
 * Every key seen across all 939 maps.
 *
 * Fields past the vanilla set are why unknown-field preservation is a rule and
 * not an aspiration: a reader that models only what it recognises would drop
 * `shared_events_map` on write and silently detach two maps that shared their
 * events.
 */
export const MAP_KEYS = {
  /** Present on effectively every map. */
  core: [
    'id',
    'name',
    'layout',
    'music',
    'region_map_section',
    'requires_flash',
    'weather',
    'map_type',
    'allow_cycling',
    'allow_escaping',
    'allow_running',
    'show_map_name',
    'battle_scene',
    'connections',
    'object_events',
    'warp_events',
    'coord_events',
    'bg_events'
  ],
  /** Seen on some maps only. `region` is expansion's addition over pret. */
  optional: [
    'region',
    'floor_number',
    'shared_events_map',
    'shared_scripts_map',
    'connections_no_include',
    'write_specialvar_iseffect'
  ]
} as const

export const EVENT_KEYS = {
  object: [
    'local_id',
    'graphics_id',
    'x',
    'y',
    'elevation',
    'movement_type',
    'movement_range_x',
    'movement_range_y',
    'trainer_type',
    'trainer_sight_or_berry_tree_id',
    'script',
    'flag',
    // Clone objects — an object that mirrors another map's object rather than
    // declaring its own graphics.
    'type',
    'target_local_id',
    'target_map'
  ],
  warp: ['x', 'y', 'elevation', 'dest_map', 'dest_warp_id'],
  coord: ['type', 'x', 'y', 'elevation', 'var', 'var_value', 'script', 'weather'],
  background: [
    'type',
    'x',
    'y',
    'elevation',
    'player_facing_dir',
    'script',
    'item',
    'flag',
    'quantity',
    'underfoot',
    'secret_base_id'
  ],
  connection: ['direction', 'map', 'offset']
} as const

/**
 * `layout_version`, `border_width` and `border_height` are expansion's
 * additions; the rest match pret.
 *
 * The border dimensions matter more than they look. Vanilla borders are always
 * 2x2 and the format has no field for anything else, so a reader carried over
 * from pret infers the size from the file's length. Expansion declares it —
 * which means a non-square border is representable, and inferring would get it
 * wrong with no error.
 */
export const LAYOUT_KEYS = [
  'id',
  'name',
  'width',
  'height',
  'primary_tileset',
  'secondary_tileset',
  'border_filepath',
  'blockdata_filepath',
  'layout_version',
  'border_width',
  'border_height'
] as const

/**
 * Where each tileset keeps its parts, relative to its own directory.
 *
 * Identical to pret. Tilesets are the domain expansion has moved least, which
 * is part of why the map path is the one the go/no-go milestone runs through.
 */
export const TILESET_FILES = {
  tiles: 'tiles.png',
  metatiles: 'metatiles.bin',
  attributes: 'metatile_attributes.bin',
  palettes: 'palettes',
  animations: 'anim'
} as const

/**
 * Domains expansion rebuilt, which this backend must not model from vanilla.
 *
 * Recorded because the shape of the mistake is predictable: read `trainers.h`,
 * find designated initialisers, conclude one C reader serves every table. In
 * expansion `trainers.h` is *generated* from `trainers.party`, so a reader
 * pointed at it would parse a build artefact and write edits that the next
 * build overwrites.
 */
export const DIVERGENT_FROM_VANILLA = {
  trainers: {
    authoritative: ['src/data/trainers.party', 'src/data/trainers_frlg.party'],
    generated: ['src/data/trainers.h', 'src/data/trainers_frlg.h'],
    note: 'Showdown-style text. A separate reader from the C initialiser one; never edit the .h.'
  },
  battlePartners: {
    authoritative: ['src/data/battle_partners.party'],
    generated: [],
    note: 'Same .party syntax. This is what backs expansion-native partner battles.'
  },
  species: {
    authoritative: ['src/data/pokemon/species_info'],
    generated: [],
    note: 'gSpeciesInfo split across gen_N_families.h; far richer than the retail struct.'
  }
} as const

export interface ProfileDrift {
  readonly kind: 'missing-path' | 'unknown-map-key' | 'unknown-event-key' | 'unknown-layout-key'
  readonly detail: string
}

/**
 * Reports where a checkout disagrees with the recorded measurement.
 *
 * Returns drift rather than throwing: an added field is usually harmless (the
 * readers preserve what they do not recognise) and a missing path usually is
 * not, so the caller decides. What matters is that the difference is *stated*
 * somewhere rather than discovered as a corrupted write three domains later.
 */
export function describeProfileDrift(observed: {
  readonly presentPaths: readonly string[]
  readonly mapKeys: readonly string[]
  readonly objectEventKeys: readonly string[]
  readonly layoutKeys: readonly string[]
}): ProfileDrift[] {
  const drift: ProfileDrift[] = []
  const known = new Set<string>([...MAP_KEYS.core, ...MAP_KEYS.optional])

  for (const path of Object.values(PATHS)) {
    if (!observed.presentPaths.includes(path)) {
      drift.push({ kind: 'missing-path', detail: path })
    }
  }
  for (const key of observed.mapKeys) {
    if (!known.has(key)) drift.push({ kind: 'unknown-map-key', detail: key })
  }
  for (const key of observed.objectEventKeys) {
    if (!(EVENT_KEYS.object as readonly string[]).includes(key)) {
      drift.push({ kind: 'unknown-event-key', detail: `object_events.${key}` })
    }
  }
  for (const key of observed.layoutKeys) {
    if (!(LAYOUT_KEYS as readonly string[]).includes(key)) {
      drift.push({ kind: 'unknown-layout-key', detail: key })
    }
  }

  return drift
}

/**
 * The drift check the app runs when a project opens.
 *
 * Deliberately cheap. The full check in `describeProfileDrift` reads every map
 * to collect field names, which is right for a test and far too slow for an
 * open. This looks at the two things that actually invalidate the readers —
 * whether the paths still exist, and whether the engine is the version the
 * profile was measured against — and says so in one line a person can act on.
 *
 * Written because the plan claimed drift was surfaced and it was not: the
 * function existed, the test called it, and nothing in the running app ever
 * did. A safeguard nobody invokes is documentation, not a safeguard.
 */
export function checkProfileOnOpen(observed: {
  readonly presentPaths: readonly string[]
  readonly version: string
}): string[] {
  const notes: string[] = []

  for (const path of Object.values(PATHS)) {
    if (!observed.presentPaths.includes(path)) {
      notes.push(`${path} is missing; readers that need it will report it as unavailable`)
    }
  }

  if (observed.version !== PROFILE_MEASURED_AT.version) {
    notes.push(
      `This project is expansion ${observed.version}; the format profile was measured against ` +
        `${PROFILE_MEASURED_AT.version}. Some file formats may have changed.`
    )
  }

  return notes
}
