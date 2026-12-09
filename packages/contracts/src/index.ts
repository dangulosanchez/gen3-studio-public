import type { ProjectBuildApi } from './project-build-api'
export * from './project-build-api'
import { z } from 'zod'

export { IPC_CHANNELS } from './ipc-channels'
export * from './project-build'

export const profileMatchSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  confidence: z.enum(['unsupported', 'header-only', 'verified']),
  editable: z.boolean(),
  reasons: z.array(z.string())
})

export const romSummarySchema = z.object({
  sessionId: z.string().uuid(),
  fileName: z.string(),
  fileSize: z.number().int().nonnegative(),
  gameTitle: z.string(),
  gameCode: z.string(),
  makerCode: z.string(),
  revision: z.number().int().nonnegative(),
  profile: profileMatchSchema
})

export type RomSummary = z.infer<typeof romSummarySchema>

/**
 * What the app holds after opening a source project.
 *
 * Parallel to `RomSummary`, not a variant of it. A ROM summary is mostly
 * cartridge-header facts — game code, maker code, revision — which a project
 * does not have and should not be asked to invent. The two things a window
 * genuinely needs are here: what to call this, and what engine it is.
 */
export const projectSummarySchema = z.object({
  sessionId: z.string().uuid(),
  kind: z.literal('expansion'),
  rootPath: z.string(),
  displayName: z.string(),
  engineVersion: z.string(),
  /** False when the checkout carries unreleased changes past its last tag. */
  taggedRelease: z.boolean(),
  mapCount: z.number().int().nonnegative(),
  /**
   * What the backend noticed about this project when it opened.
   *
   * A missing path, or an engine version the format profile was not measured
   * against. Empty is the normal case. Surfaced rather than logged because the
   * consequence — a reader quietly returning less than it should — is not
   * something a person would otherwise connect to their engine having moved.
   */
  notes: z.array(z.string())
})
export type ProjectSummary = z.infer<typeof projectSummarySchema>

export const projectTrainerFileKeySchema = z.enum([
  'trainers',
  'trainersFrlg',
  'battlePartners',
  'debugTrainers'
])

export const projectTrainerPokemonSchema = z.object({
  species: z.string(),
  nickname: z.string().nullable(),
  gender: z.string().nullable(),
  level: z.number().int().nullable(),
  heldItem: z.string().nullable(),
  ability: z.string().nullable(),
  nature: z.string().nullable(),
  ball: z.string().nullable(),
  teraType: z.string().nullable(),
  shiny: z.boolean().nullable(),
  /**
   * Empty for three quarters of the game's Pokemon, which take their level-up
   * moveset. A panel that drew this as a bare empty list would look broken on
   * most of what it shows, so the absence is worth naming rather than rendering.
   */
  moves: z.array(z.string()),
  ivs: z.string().nullable(),
  evs: z.string().nullable(),
  tags: z.array(z.string())
})

export const projectTrainerSummarySchema = z.object({
  /** `<file>:<id>`. `TRAINER_NONE` is declared in two files and they differ. */
  key: z.string(),
  id: z.string(),
  file: projectTrainerFileKeySchema,
  line: z.number().int().positive(),
  name: z.string().nullable(),
  trainerClass: z.string().nullable(),
  pic: z.string().nullable(),
  gender: z.string().nullable(),
  music: z.string().nullable(),
  mugshot: z.string().nullable(),
  battleType: z.string().nullable(),
  doubleBattle: z.boolean().nullable(),
  items: z.array(z.string()),
  aiFlags: z.array(z.string()),
  partySize: z.number().int().nonnegative(),
  declaredPartySize: z.number().int().nullable(),
  copyPool: z.string().nullable(),
  poolRules: z.string().nullable(),
  isZeroEntry: z.boolean(),
  party: z.array(projectTrainerPokemonSchema)
})

export const projectTrainerFileSummarySchema = z.object({
  key: projectTrainerFileKeySchema,
  label: z.string(),
  path: z.string(),
  kind: z.enum(['trainers', 'partners', 'debug']),
  trainerCount: z.number().int().nonnegative(),
  pokemonCount: z.number().int().nonnegative(),
  defaultLevel: z.number().int(),
  defaultIv: z.number().int(),
  pokemonWithoutMoves: z.number().int().nonnegative(),
  /** Set when the file could not be read; the other three still load. */
  problem: z.string().nullable()
})

export const projectTrainerNoteSchema = z.object({ scope: z.string(), detail: z.string() })

export const projectTrainersViewSchema = z.object({
  files: z.array(projectTrainerFileSummarySchema),
  trainers: z.array(projectTrainerSummarySchema),
  notes: z.array(projectTrainerNoteSchema),
  issues: z.array(projectTrainerNoteSchema)
})
export type ProjectTrainersView = z.infer<typeof projectTrainersViewSchema>

/**
 * Migration: a ROM on one side, the open project on the other.
 *
 * These five channels are the harness commands `map:import`, `project:check`
 * and `project:normalize` with a surface on them. The shapes stay close to what
 * those commands print, because the thing being made reachable is the judgement
 * they already support — see the plan before it lands, read the notes, decide.
 */

export const migrationSourceMapSchema = z.object({
  group: z.number(),
  number: z.number(),
  /** The ROM's region-map name for it, which is all a ROM has. May be empty. */
  name: z.string(),
  width: z.number(),
  height: z.number(),
  /** The directory an earlier import gave it, or null if it has never come across. */
  importedAs: z.string().nullable()
})
export type MigrationSourceMap = z.infer<typeof migrationSourceMapSchema>

export const migrationSourceSchema = z.object({
  romPath: z.string(),
  romSha1: z.string(),
  title: z.string(),
  maps: z.array(migrationSourceMapSchema),
  /** What the map index reported about this image, unfiltered. */
  warnings: z.array(z.string())
})
export type MigrationSource = z.infer<typeof migrationSourceSchema>

export const mapImportFileSchema = z.object({
  path: z.string(),
  bytes: z.number(),
  /** `rewrite` files are project index files the import re-emits whole. */
  mode: z.enum(['create', 'rewrite']),
  /** Whether something is already at that path. */
  exists: z.boolean()
})
export type MapImportFile = z.infer<typeof mapImportFileSchema>

export const mapImportPlanViewSchema = z.object({
  group: z.number(),
  number: z.number(),
  id: z.string(),
  directory: z.string(),
  /** False when the ledger already held a name for this map. */
  minted: z.boolean(),
  files: z.array(mapImportFileSchema),
  notes: z.array(z.string()),
  /** `create` files already on disk. Non-empty means the import needs overwrite. */
  collisions: z.array(z.string())
})
export type MapImportPlanView = z.infer<typeof mapImportPlanViewSchema>

export const mapImportResultSchema = z.object({
  id: z.string(),
  directory: z.string(),
  written: z.array(z.string()),
  overwritten: z.array(z.string()),
  notes: z.array(z.string())
})
export type MapImportResult = z.infer<typeof mapImportResultSchema>

export const projectCheckFindingSchema = z.object({
  severity: z.enum(['error', 'warning']),
  subject: z.string(),
  detail: z.string(),
  consequence: z.string()
})

export const projectCheckViewSchema = z.object({
  rootPath: z.string(),
  mapsChecked: z.number(),
  scriptsScanned: z.number(),
  findings: z.array(projectCheckFindingSchema),
  /** Reported apart from the findings: not a defect, and long. */
  unusedTilesets: z.array(z.string())
})
export type ProjectCheckView = z.infer<typeof projectCheckViewSchema>

export const projectNormalizeViewSchema = z.object({
  scanned: z.number(),
  /** Repo-relative paths whose bytes would change, or did. */
  reformatted: z.array(z.string()),
  /** Left alone: unparseable, or a rewrite would have altered a value. */
  unreadable: z.array(z.string()),
  applied: z.boolean()
})
export type ProjectNormalizeView = z.infer<typeof projectNormalizeViewSchema>

/**
 * A project's wild encounters, for browsing.
 *
 * The reader's records minus the two parts that cannot cross the bridge: the
 * `raw` documents, which exist so a write can merge into them, and the `byMap`
 * index, which is a `Map`. Entries come flat in file order and the panel joins
 * by map itself.
 */

/**
 * Editing a trainer in a project's `.party` files.
 *
 * Three-valued throughout, matching the writer: a field **absent** is left
 * alone, **null** removes its line, and a value writes it. That distinction is
 * the whole reason this is not a plain record — "set this to nothing" and
 * "don't touch this" are different edits, and a format where a missing line
 * means "ask the engine" cannot express the difference any other way.
 *
 * Values go through as written. `Choice Specs` and `ITEM_CHOICE_SPECS` are both
 * correct in these files and only the caller knows which vocabulary its project
 * speaks, so nothing here resolves a symbol.
 */
const nullableText = z.string().nullable()

export const projectStatChangeSchema = z.object({
  hp: z.number().int().nullable().optional(),
  attack: z.number().int().nullable().optional(),
  defense: z.number().int().nullable().optional(),
  spAttack: z.number().int().nullable().optional(),
  spDefense: z.number().int().nullable().optional(),
  speed: z.number().int().nullable().optional()
})

export const projectPokemonChangeSchema = z.object({
  species: z.string().optional(),
  nickname: nullableText.optional(),
  gender: nullableText.optional(),
  heldItem: nullableText.optional(),
  level: z.number().int().nullable().optional(),
  ability: nullableText.optional(),
  nature: nullableText.optional(),
  ball: nullableText.optional(),
  happiness: z.number().int().nullable().optional(),
  shiny: z.boolean().nullable().optional(),
  teraType: nullableText.optional(),
  tags: z.array(z.string()).nullable().optional(),
  ivs: projectStatChangeSchema.nullable().optional(),
  evs: projectStatChangeSchema.nullable().optional(),
  /**
   * The move list, replaced whole. An empty array clears it, which is not the
   * same as leaving it alone: a Pokémon with no move lines asks the engine for
   * the last four it learns by level-up, and that is a real thing to want.
   */
  moves: z.array(z.string()).optional()
})

export const projectTrainerChangeSchema = z.object({
  name: nullableText.optional(),
  trainerClass: nullableText.optional(),
  pic: nullableText.optional(),
  gender: nullableText.optional(),
  music: nullableText.optional(),
  items: z.array(z.string()).nullable().optional(),
  aiFlags: z.array(z.string()).nullable().optional(),
  doubleBattle: z.boolean().nullable().optional(),
  battleType: nullableText.optional(),
  mugshot: nullableText.optional(),
  partySize: z.number().int().nullable().optional()
})

export const projectTrainerEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** `TRAINER_BRENDAN_ROUTE_103_TREECKO`. */
  trainerId: z.string().min(1),
  /**
   * Which `.party` file, when the id alone does not say.
   *
   * `TRAINER_NONE` is declared in both `trainers.party` and
   * `trainers_frlg.party` — one id in 1,482, and enough to make "find the
   * first match" the wrong rule. Optional because it is unambiguous for
   * everything else; when it is absent and the id is not, the request is
   * refused rather than guessed at.
   */
  file: z.enum(['trainers', 'trainersFrlg', 'battlePartners', 'debugTrainers']).optional(),
  /** Exactly one of these four, so a preview describes one act. */
  edit: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('trainer'), changes: projectTrainerChangeSchema }),
    z.object({
      kind: z.literal('pokemon'),
      index: z.number().int().nonnegative(),
      changes: projectPokemonChangeSchema
    }),
    z.object({
      kind: z.literal('add-pokemon'),
      /** Only the species is required, as in the format itself. */
      pokemon: projectPokemonChangeSchema.extend({ species: z.string().min(1) })
    }),
    z.object({ kind: z.literal('remove-pokemon'), index: z.number().int().nonnegative() })
  ])
})
export type ProjectTrainerEditRequest = z.infer<typeof projectTrainerEditRequestSchema>
export type ProjectPokemonChange = z.infer<typeof projectPokemonChangeSchema>
export type ProjectTrainerChange = z.infer<typeof projectTrainerChangeSchema>

/**
 * Editing one header's wild encounters.
 *
 * Addressed by `entryKey` — the group's label and the entry's index, which the
 * read view already hands out — rather than by map. Several headers can share
 * one map position (Altering Cave has nine, chosen at run time), and the
 * frontier tables have no map at all, so a map-keyed edit would change
 * whichever one a selection rule happened to pick.
 *
 * `area` is the JSON's own type name, `land_mons`, not one of the four kinds
 * the map contract models. A file can hold a type this tool has no kind for,
 * and that type is still editable.
 */

/**
 * Editing one field of one species, item, move or ability.
 *
 * **A quarter of these fields are not values.** 21,249 of 84,640 field
 * statements in a real project are expressions the build evaluates —
 * `(P_UPDATED_EXP_YIELDS >= GEN_5) ? 62 : 65`, `PERCENT_FEMALE(12.5)`,
 * `MON_TYPES(TYPE_GRASS)` — and the dangerous ones are *mixed*: `baseHP` is a
 * plain number on 1,320 of 1,328 species and a ternary on the other eight.
 * Setting one of those eight to a number deletes a conditional the author wrote
 * and changes the value for one of two builds.
 *
 * So `asExpression` is a separate flag rather than a value that happens to
 * contain an operator: a routine "set this number" cannot reach that path by
 * accident, and a review can see which edits took it.
 */

/**
 * A project's heal locations — where the player wakes after a blackout.
 *
 * Read from `src/data/heal_locations.json`, which is JSON but not free-form:
 * **the build edits it.** `clean_heal_locations` in `mapjson.cpp` reads the
 * file line by line and rewrites a `LOCALID_*` to `"0"` when the `respawn_map`
 * above it names a map that no longer exists. So a diff after `make` may be the
 * build's rather than the tool's, and the two-space pretty form is load-bearing
 * rather than cosmetic — a compact re-emit would compile and quietly defeat it.
 */
export const projectHealLocationSchema = z.object({
  /** Position in the file, which is also the constant's value minus one. */
  index: z.number().int().nonnegative(),
  id: z.string(),
  map: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  respawnMap: z.string().nullable(),
  respawnNpc: z.string().nullable(),
  /** Declared, which is not the same as effective. */
  respawnX: z.number().int().nullable(),
  respawnY: z.number().int().nullable(),
  /**
   * What the build will use.
   *
   * An absent `respawn_x` means `DEFAULT_POKEMON_CENTER_X`, not zero — the
   * template says so. Kept apart from the declared value because writing 7
   * where nothing was declared reads as a no-op and actually pins a number
   * that used to follow the template.
   */
  effectiveRespawnX: z.number().int(),
  effectiveRespawnY: z.number().int()
})
export type ProjectHealLocation = z.infer<typeof projectHealLocationSchema>

export const projectHealLocationsViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  sourcePath: z.string(),
  locations: z.array(projectHealLocationSchema)
})
export type ProjectHealLocationsView = z.infer<typeof projectHealLocationsViewSchema>

/**
 * One `#define NAME VALUE // comment` line from `include/config/*.h`.
 *
 * `valueKind` is what decides the control a panel offers: `generation` and
 * `boolean` are closed sets (`GEN_1`…`GEN_9`/`GEN_LATEST`, `TRUE`/`FALSE`),
 * `number` is a plain integer, and `expression` is everything else — a
 * parenthesised expression, an arithmetic sum, or another `#define`'s name
 * used as a value. An `expression` row is shown as source and refused for
 * edit, the same call the catalog editor makes for a species field it cannot
 * safely turn into a box.
 */
export const engineConfigRowSchema = z.object({
  name: z.string(),
  value: z.string(),
  valueKind: z.enum(['generation', 'boolean', 'number', 'expression']),
  comment: z.string(),
  /** 1-based line number in the header, for display only — a write looks the
   *  name up fresh rather than trusting a line number that may have moved. */
  line: z.number().int().positive()
})
export type EngineConfigRow = z.infer<typeof engineConfigRowSchema>

export const engineConfigHeaderSchema = z.object({
  /** The file name, `battle.h`, not a path — all 22 live in one directory. */
  header: z.string(),
  /** A human title derived from the file name, `Battle`, `DexNav`. */
  title: z.string(),
  rows: z.array(engineConfigRowSchema)
})
export type EngineConfigHeader = z.infer<typeof engineConfigHeaderSchema>

export const engineConfigViewSchema = z.object({
  headers: z.array(engineConfigHeaderSchema)
})
export type EngineConfigView = z.infer<typeof engineConfigViewSchema>

/**
 * A project's scripts, which are poryscript.
 *
 * A map's scripts live in `data/maps/<Map>/scripts.pory` and are compiled to
 * `scripts.inc` by the project's own build (`tools/poryscript`). Hand-written
 * assembly maps still exist and are shown as such; a stub is the importer's
 * empty table. The views say which of the three a map is, because the edits
 * available differ: a `.pory` is edited whole, an assembly file is converted
 * first, and a generated `.inc` is never touched.
 */
export const projectScriptSourceSchema = z.enum(['pory', 'asm', 'none'])
export type ProjectScriptSource = z.infer<typeof projectScriptSourceSchema>

export const poryscriptInstallViewSchema = z.object({
  complete: z.boolean(),
  version: z.string().nullable(),
  missing: z.array(z.string())
})
export type PoryscriptInstallView = z.infer<typeof poryscriptInstallViewSchema>

export const projectScriptMapSummarySchema = z.object({
  /** `OldaleTown`, the directory. */
  name: z.string(),
  id: z.string(),
  /** Where the map sits in `map_groups.json`, which is how the map canvas names it. */
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  source: projectScriptSourceSchema,
  stub: z.boolean(),
  /** Objects, triggers and signs on the map. */
  events: z.number().int().nonnegative(),
  /** Of those, how many name a script. */
  scripted: z.number().int().nonnegative(),
  /** Named scripts no scanned file declares — future link errors. */
  undeclared: z.number().int().nonnegative()
})
export type ProjectScriptMapSummary = z.infer<typeof projectScriptMapSummarySchema>

export const poryExampleSchema = z.object({
  title: z.string(),
  description: z.string(),
  /** Poryscript with `{{MAP}}` where the map's name goes. */
  text: z.string()
})
export type PoryExampleView = z.infer<typeof poryExampleSchema>

export const projectScriptsIndexViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  install: poryscriptInstallViewSchema,
  maps: z.array(projectScriptMapSummarySchema),
  /** Starting points a person can drop into a map's file. */
  examples: z.array(poryExampleSchema)
})
export type ProjectScriptsIndexView = z.infer<typeof projectScriptsIndexViewSchema>

export const projectScriptStatementSchema = z.object({
  kind: z.string(),
  name: z.string().nullable(),
  scope: z.enum(['global', 'local']),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  labels: z.array(z.string())
})
export type ProjectScriptStatement = z.infer<typeof projectScriptStatementSchema>

export const projectScriptReferenceSchema = z.object({
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative(),
  localId: z.string().nullable(),
  script: z.string(),
  /** False when no scanned file declares the label. */
  declared: z.boolean()
})
export type ProjectScriptReference = z.infer<typeof projectScriptReferenceSchema>

export const projectMapScriptsViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  map: z.string(),
  source: projectScriptSourceSchema,
  /** Project-relative path of the source file, when there is one. */
  file: z.string().nullable(),
  text: z.string(),
  stub: z.boolean(),
  /** True when a `scripts.inc` exists that the build regenerates from the `.pory`. */
  incGenerated: z.boolean(),
  statements: z.array(projectScriptStatementSchema),
  references: z.array(projectScriptReferenceSchema),
  /**
   * Every event on the map that can run a script — people, triggers, signs —
   * with or without one, so a script can be given to one from here.
   */
  events: z
    .array(
      z.object({
        kind: z.enum(['object', 'coord', 'background']),
        index: z.number().int().nonnegative(),
        localId: z.string().nullable(),
        /** What it is, in a few words: its graphics, or "trigger at 4, 7". */
        label: z.string(),
        /** Null when it runs none. */
        script: z.string().nullable()
      })
    )
    .optional(),
  problems: z.array(z.object({ line: z.number().int(), message: z.string() })),
  install: poryscriptInstallViewSchema
})
export type ProjectMapScriptsView = z.infer<typeof projectMapScriptsViewSchema>

/**
 * The words one event's script shows the player, editable where they are.
 *
 * Over half of everything on a map is a single `msgbox`, and changing what
 * somebody says is the commonest edit there is. Addressed by the event's
 * position, exactly as every other event write is, so the renderer never holds
 * a file offset or a label it has to keep in step.
 */
export const projectEventMessagesRequestSchema = z.object({
  sessionId: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative()
})
export type ProjectEventMessagesRequest = z.infer<typeof projectEventMessagesRequestSchema>

export const projectEventMessageSchema = z.object({
  /** Raw source form — `\n`, `\l`, `\p` and `{PLAYER}` exactly as written. */
  text: z.string(),
  /** The same words with the escapes drawn as the breaks they are. One way. */
  preview: z.string(),
  /** `msgbox`, `message`, `trainerbattle_single`… — what shows it. */
  command: z.string(),
  /**
   * The `text` block it lives in, when it is not written inline.
   *
   * Anything else naming that label shows the same words, so an edit reaches
   * all of them — which the editor says before it is made, not after.
   */
  sharedAs: z.string().nullable(),
  /**
   * How the build turns the words into lines: `plain` breaks where it says,
   * `format` is wrapped by poryscript at build time (with `format`'s
   * arguments), `auto` is a multi-line string whose breaks `text` already
   * spells as escapes. An editor previews `format` text as it will be wrapped.
   */
  form: z.enum(['plain', 'format', 'auto']),
  format: z
    .object({
      fontId: z.string().nullable(),
      maxLineLength: z.number().nullable(),
      numLines: z.number().nullable(),
      cursorOverlapWidth: z.number().nullable()
    })
    .nullable()
})

export const projectEventMessagesViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  /** Why there is nothing to edit, in words worth showing. */
  reason: z.string(),
  /** The script these came out of, for the heading. */
  label: z.string(),
  messages: z.array(projectEventMessageSchema)
})
export type ProjectEventMessagesView = z.infer<typeof projectEventMessagesViewSchema>

/**
 * Project source text as the bytes its build will emit.
 *
 * So a preview can measure `Hi, {PLAYER}!\n…` with the same glyph widths a
 * ROM's `{XX}` text is measured with. Encoded by main, through the project's
 * own `charmap.txt`, because the renderer cannot read it and a copy of
 * vanilla's would be wrong for any hack that adds a glyph.
 */
export const projectTextEncodeRequestSchema = z.object({
  sessionId: z.string(),
  texts: z.array(z.string()).max(64)
})
export type ProjectTextEncodeRequest = z.infer<typeof projectTextEncodeRequestSchema>

export const projectTextEncodingSchema = z.object({
  /** Terminator included. Up to the first problem when there is one. */
  bytes: z.array(z.number().int().min(0).max(255)),
  /** What the charmap cannot spell, in words worth showing; null when it all encodes. */
  problem: z.string().nullable()
})
export type ProjectTextEncoding = z.infer<typeof projectTextEncodingSchema>

export const projectEventMessageEditSchema = projectEventMessagesRequestSchema.extend({
  /** Which of the script's messages, as the view listed them. */
  messageIndex: z.number().int().nonnegative(),
  text: z.string()
})
export type ProjectEventMessageEdit = z.infer<typeof projectEventMessageEditSchema>

/**
 * One of a project's scripts, read where it is used.
 *
 * The map's events list says what a script does and lets its words be edited;
 * this is the script itself, in the row, for the ones that are more than a
 * message — a branch, a scene, a trainer with an approach. A ROM has had this
 * since the beginning and a project's button walked you out of the map, which
 * is the right way in when you mean to rewrite something and far too much when
 * you want to know what a branch checks.
 *
 * Addressed by the event, like every other event read — or by `label`, which is
 * how following a `goto` stays inside the same panel.
 */
export const projectScriptViewRequestSchema = z.object({
  sessionId: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'coord', 'background']).optional(),
  index: z.number().int().nonnegative().optional(),
  /** Follow this one instead of the event's own. */
  label: z.string().optional()
})
export type ProjectScriptViewRequest = z.infer<typeof projectScriptViewRequestSchema>

export const projectScriptViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  label: z.string(),
  /** Project-relative, so "open it properly" knows where to go. */
  file: z.string(),
  /** One-based, lining up with the editor and with a compiler's complaint. */
  line: z.number().int().nonnegative(),
  source: z.enum(['pory', 'asm']),
  /** Exactly as written. Nothing is decoded, because nothing was encoded. */
  text: z.string(),
  /**
   * Names in it that lead somewhere, so a branch can be followed without
   * leaving the map. Only ones the project actually declares: a name that
   * leads nowhere is a build failure, and it is reported as a problem rather
   * than offered as a journey.
   */
  reaches: z.array(
    z.object({
      label: z.string(),
      /** True when it is declared in this same file. */
      here: z.boolean(),
      /** `text` reads as words; everything else is somewhere to go. */
      isText: z.boolean()
    })
  )
})
export type ProjectScriptView = z.infer<typeof projectScriptViewSchema>

/** A draft compiled and nothing staged, for an editor checking as you type. */
export const projectScriptCheckRequestSchema = z.object({
  sessionId: z.string(),
  text: z.string()
})
export type ProjectScriptCheckRequest = z.infer<typeof projectScriptCheckRequestSchema>

export const projectScriptCheckViewSchema = z.object({
  ok: z.boolean(),
  /** 1-based line the compiler named, when it named one. */
  line: z.number().int().positive().nullable(),
  message: z.string()
})
export type ProjectScriptCheckView = z.infer<typeof projectScriptCheckViewSchema>

/**
 * Give one event a script: a fresh label, a skeleton in the map's `.pory`,
 * and the label written into `map.json`, as one staged change.
 */
export const projectScriptAssignRequestSchema = z.object({
  sessionId: z.string(),
  map: z.string(),
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative()
})
export type ProjectScriptAssignRequest = z.infer<typeof projectScriptAssignRequestSchema>

export const projectScriptAssignViewSchema = z.object({
  /** The label the event will run. */
  label: z.string(),
  /** The `.pory` as it will read once applied, so an editor can show it now. */
  text: z.string(),
  change: z.lazy(() => changeSetPreviewSchema)
})
export type ProjectScriptAssignView = z.infer<typeof projectScriptAssignViewSchema>

/** What a script may name in this project, for completion. */
export const projectScriptVocabularyViewSchema = z.object({
  /** Every command macro `event.inc` declares. */
  commands: z.array(z.string()),
  /** Constant families by prefix — `FLAG_`, `VAR_`, `ITEM_`, … — each sorted. */
  constants: z.array(z.object({ prefix: z.string(), names: z.array(z.string()) })),
  specials: z.array(z.string()),
  movementActions: z.array(z.string()),
  /**
   * Each command's parameters and the `@` comment above its macro in
   * `event.inc`, so a step can be offered as a form and a command explained,
   * from the project's own macros rather than a table that drifts from them.
   */
  signatures: z
    .array(
      z.object({
        command: z.string(),
        parameters: z.array(
          z.object({ name: z.string(), required: z.boolean(), defaultValue: z.string().nullable() })
        ),
        help: z.string()
      })
    )
    .optional()
})
export type ProjectScriptVocabularyView = z.infer<typeof projectScriptVocabularyViewSchema>

/**
 * How this project's build measures text: poryscript's `font_config.json`,
 * or the vanilla table when the project has none. The renderer measures with
 * it synchronously, so where a line cuts is answered while typing.
 */
export const projectTextMetricsViewSchema = z.object({
  source: z.enum(['project', 'vanilla']),
  /** The file read, relative to the project; null for the vanilla table. */
  path: z.string().nullable(),
  config: z.object({
    defaultFontId: z.string(),
    fonts: z.record(
      z.string(),
      z.object({
        widths: z.record(z.string(), z.number()),
        maxLineLength: z.number(),
        numLines: z.number(),
        cursorOverlapWidth: z.number()
      })
    ),
    textReplacements: z.array(
      z.object({ pattern: z.string(), replacement: z.string(), regex: z.boolean().optional() })
    )
  }),
  /** Why the project's own file was not used although it exists. */
  problem: z.string().nullable()
})
export type ProjectTextMetricsView = z.infer<typeof projectTextMetricsViewSchema>

/**
 * The project's message-box glyph sheet — `graphics/fonts/latin_normal.png` —
 * as palette indices, so a preview can draw text in the game's own lettering.
 */
export const projectFontViewSchema = z.object({
  path: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  /** Pixels per glyph cell, square; glyph n is cell n, row-major. */
  cell: z.number().int(),
  /** One palette index per pixel, row-major, base64. */
  indices: z.string(),
  palette: z.array(z.tuple([z.number(), z.number(), z.number()]))
})
export type ProjectFontView = z.infer<typeof projectFontViewSchema>

/** One event pointed at a script (or at none, `0x0`), in the map's own `map.json`. */
export const projectEventScriptSchema = z.object({
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative(),
  script: z.string()
})
export type ProjectEventScript = z.infer<typeof projectEventScriptSchema>

export const projectScriptWriteRequestSchema = z.object({
  sessionId: z.string(),
  map: z.string(),
  /** The whole `.pory` as it should read afterwards. */
  text: z.string(),
  /**
   * Events of the same map to point at scripts in the same staged change —
   * a script given to an event, or a rename followed — so the file and the
   * `map.json` that names its labels never disagree on disk.
   */
  events: z.array(projectEventScriptSchema).optional()
})
export type ProjectScriptWriteRequest = z.infer<typeof projectScriptWriteRequestSchema>

export const projectScriptUsesRequestSchema = z.object({
  sessionId: z.string(),
  label: z.string()
})
export type ProjectScriptUsesRequest = z.infer<typeof projectScriptUsesRequestSchema>

/** A place in the project's files, with the map it belongs to when it is a map's. */
const projectScriptPlaceSchema = z.object({
  /** Project-relative. */
  file: z.string(),
  /** 1-based; 0 for an event in a `map.json`. */
  line: z.number().int().nonnegative(),
  /** The line as written, or the event, trimmed. */
  text: z.string(),
  map: z.string().nullable()
})
export type ProjectScriptPlace = z.infer<typeof projectScriptPlaceSchema>

/** Where a label is declared, and every place that names it. */
export const projectScriptUsesViewSchema = z.object({
  label: z.string(),
  declared: projectScriptPlaceSchema.nullable(),
  uses: z.array(projectScriptPlaceSchema)
})
export type ProjectScriptUsesView = z.infer<typeof projectScriptUsesViewSchema>

export const projectScriptSearchRequestSchema = z.object({
  sessionId: z.string(),
  /** Matched case-insensitively, anywhere in a line: words said, a flag, a label. */
  query: z.string()
})
export type ProjectScriptSearchRequest = z.infer<typeof projectScriptSearchRequestSchema>

/** Lines of the project's scripts that contain some text, each with the script it is in. */
export const projectScriptSearchViewSchema = z.object({
  query: z.string(),
  places: z.array(
    projectScriptPlaceSchema.extend({
      /** The label of the script or text the line belongs to, when one is found above it. */
      script: z.string().nullable()
    })
  ),
  /** True when there were more than were returned. */
  truncated: z.boolean()
})
export type ProjectScriptSearchView = z.infer<typeof projectScriptSearchViewSchema>

export const projectScriptConvertRequestSchema = z.object({
  sessionId: z.string(),
  map: z.string()
})
export type ProjectScriptConvertRequest = z.infer<typeof projectScriptConvertRequestSchema>

export const projectScriptImportRequestSchema = z.object({
  sessionId: z.string(),
  romPath: z.string(),
  /** `"0.9"` keys, as the migration ledger records them. */
  mapKeys: z.array(z.string()).min(1),
  overwrite: z.boolean().optional()
})
export type ProjectScriptImportRequest = z.infer<typeof projectScriptImportRequestSchema>

export const projectScriptImportMapViewSchema = z.object({
  key: z.string(),
  mapName: z.string(),
  status: z.enum(['ready', 'refused']),
  reason: z.string(),
  /** The poryscript that would be written, for reading before applying. */
  source: z.string(),
  blocksLinked: z.number().int().nonnegative(),
  blocksEmitted: z.number().int().nonnegative(),
  commandsEmitted: z.number().int().nonnegative(),
  /** Events that would be pointed at a script. */
  events: z.number().int().nonnegative(),
  problems: z.array(z.string()),
  notes: z.array(z.string())
})
export type ProjectScriptImportMapView = z.infer<typeof projectScriptImportMapViewSchema>

export const projectScriptImportViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  maps: z.array(projectScriptImportMapViewSchema),
  alignment: z.array(
    z.object({
      label: z.string(),
      resolved: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      differentIndex: z.number().int().nonnegative()
    })
  ),
  notes: z.array(z.string()),
  /** True when vanilla scripts were linked to the labels the project has. */
  vanillaLinking: z.boolean(),
  /** The staged change covering every ready map, or null when none is. */
  change: z.lazy(() => changeSetPreviewSchema).nullable()
})
export type ProjectScriptImportView = z.infer<typeof projectScriptImportViewSchema>

export const projectHealLocationEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('move'),
      id: z.string().min(1),
      map: z.string().optional(),
      x: z.number().int().optional(),
      y: z.number().int().optional()
    }),
    z.object({
      kind: z.literal('respawn'),
      id: z.string().min(1),
      /** Null removes the field, which is not the same as writing its default. */
      respawnMap: z.string().nullable().optional(),
      respawnNpc: z.string().nullable().optional(),
      respawnX: z.number().int().nullable().optional(),
      respawnY: z.number().int().nullable().optional()
    }),
    z.object({
      kind: z.literal('add'),
      id: z.string().min(1),
      map: z.string().min(1),
      x: z.number().int(),
      y: z.number().int(),
      respawnMap: z.string().optional(),
      respawnNpc: z.string().optional()
    }),
    z.object({ kind: z.literal('remove'), id: z.string().min(1) })
  ])
})
export type ProjectHealLocationEditRequest = z.infer<typeof projectHealLocationEditRequestSchema>

/**
 * Sets one `#define`'s value in one `include/config/*.h` header.
 *
 * `value` crosses the wire as the literal text the writer places after the
 * name — `GEN_3`, `TRUE`, `12` — never as a parsed number or boolean, because
 * a generation picker's options are strings and a plain box's are decimal
 * text either way. The writer refuses anything that does not classify as
 * `generation`, `boolean` or `number`.
 */
export const engineConfigEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  header: z.string(),
  name: z.string(),
  value: z.string()
})
export type EngineConfigEditRequest = z.infer<typeof engineConfigEditRequestSchema>

/**
 * What a map's weather turns into, beyond the header value.
 *
 * Read from the project behind the document — the open project, or the one a
 * ROM was built in — because weather ids, selectors and the dynamic system are
 * all that project's own. `dynamic` is null where there is no `WEATHER_DYNAMIC`
 * (vanilla); `pools` is null where the project keeps no pools file the Studio
 * can read.
 */
export const mapWeatherViewSchema = z.object({
  /** Header values the engine resolves to another weather on load. */
  selectors: z.array(z.number().int()),
  /** Weathers the field draws as themselves: what a pool may hold. */
  effects: z.array(z.object({ value: z.number().int(), label: z.string() })),
  dynamic: z
    .object({
      value: z.number().int(),
      /** Mirrors `IsDynamicWeatherEligible`: these headers on these map types roll. */
      eligibleHeaderWeathers: z.array(z.number().int()),
      eligibleMapTypes: z.array(z.number().int()),
      pools: z
        .object({
          defaultPool: z.array(z.number().int()),
          regionalPools: z.array(
            z.object({
              regionMapSectionId: z.number().int(),
              weathers: z.array(z.number().int())
            })
          )
        })
        .nullable(),
      editable: z.boolean(),
      /** Where the pools come from, or why they cannot be edited here. */
      note: z.string()
    })
    .nullable()
})
export type MapWeatherView = z.infer<typeof mapWeatherViewSchema>

/** The whole pool set, replacing the file's: a region absent here uses the default. */
export const dynamicWeatherPoolsEditSchema = z.object({
  sessionId: z.string().uuid(),
  defaultPool: z.array(z.number().int()).min(1),
  regionalPools: z.array(
    z.object({
      regionMapSectionId: z.number().int(),
      weathers: z.array(z.number().int()).min(1)
    })
  )
})
export type DynamicWeatherPoolsEdit = z.infer<typeof dynamicWeatherPoolsEditSchema>

/**
 * What a new game does, on a project rather than in a ROM's compiled code.
 *
 * The start is not in `NewGameInitData` — it is `SetWarpDestination` inside
 * `WarpToTruck`, and there are **two** of them, guarded by `IS_FRLG`. Exactly
 * one is live per build and the other is dead text, so both cross with which
 * build each applies to rather than one being silently chosen.
 */
export const projectNewGameStartSchema = z.object({
  index: z.number().int().nonnegative(),
  /** The `#if` this call sits under, as written. */
  condition: z.string().nullable(),
  appliesTo: z.string(),
  /** True for the call this build compiles; null when that cannot be decided. */
  active: z.boolean().nullable(),
  mapId: z.string().nullable(),
  group: z.number().int().nullable(),
  number: z.number().int().nullable(),
  warpId: z.string(),
  /** As written — `-1` is a value, not a blank. See `positionMeaning`. */
  x: z.string(),
  y: z.string(),
  /** Where the player actually lands, in a sentence. */
  positionMeaning: z.string(),
  source: z.string(),
  line: z.number().int().positive()
})
export type ProjectNewGameStart = z.infer<typeof projectNewGameStartSchema>

export const projectNewGameViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  /** `GAME_VERSION ?= EMERALD` unless the Makefile was told otherwise. */
  gameVersion: z.string(),
  frlgBuild: z.boolean(),
  warpFunction: z.string(),
  starts: z.array(projectNewGameStartSchema),
  activeStartIndex: z.number().int().nullable(),
  money: z.number().int().nullable(),
  coins: z.number().int().nullable(),
  difficulty: z.string().nullable(),
  starters: z.array(
    z.object({
      slot: z.number().int().nonnegative(),
      /** The array element as written — often a macro, not a species. */
      entry: z.string(),
      /** The species this build compiles, resolved through the macro. */
      species: z.string().nullable(),
      /** The other arm of the macro's ternary, when there is one. */
      otherBuildSpecies: z.string().nullable(),
      editable: z.boolean(),
      /**
       * This slot's species drawn, or empty where the project has no art.
       *
       * Three pictures, not a catalogue: a ROM answers "what does this look
       * like" from a table the panel can hold all of, while a project decodes
       * a PNG per species and 1,328 of them cost four seconds. The picture
       * that matters is the one in the slot.
       */
      image: z.string()
    })
  ),
  /**
   * Every `SPECIES_` constant this project declares, for the picker.
   *
   * Names only — the same shape the map header's music and weather pickers
   * use — because what gets written to `starter_choose.c` is the constant, and
   * a project's species have no id the editor could send instead.
   */
  speciesChoices: z.array(z.string()),
  /** Every `MAP_` constant, for the "start on which map" box. */
  mapChoices: z.array(z.string()),
  /** Every `DIFFICULTY_` constant this project declares. */
  difficultyChoices: z.array(z.string()),
  maxMoney: z.number().int().nonnegative(),
  playerNameLength: z.number().int().nonnegative(),
  notes: z.array(z.string())
})
export type ProjectNewGameView = z.infer<typeof projectNewGameViewSchema>

export const projectNewGameEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('start'),
      /** A map constant. Group and number are the preprocessor's job. */
      startMapId: z.string().min(1).optional(),
      startX: z.number().int().optional(),
      startY: z.number().int().optional(),
      startWarpId: z.string().min(1).optional(),
      money: z.number().int().nonnegative().optional(),
      coins: z.number().int().nonnegative().optional(),
      difficulty: z.string().min(1).optional(),
      /** Which `SetWarpDestination` — omitted means the one this build compiles. */
      startIndex: z.number().int().nonnegative().optional()
    }),
    z.object({
      kind: z.literal('starters'),
      starters: z
        .array(z.object({ slot: z.number().int().min(0).max(2), species: z.string().min(1) }))
        .min(1)
    })
  ])
})
export type ProjectNewGameEditRequest = z.infer<typeof projectNewGameEditRequestSchema>

/**
 * One row of `gTrainerClasses`, which is name, prize money and a Poké Ball.
 *
 * **There is no music column.** `struct TrainerClass` is
 * `{ u8 name[13]; u8 money; u16 ball; }` — battle music is a per-trainer field,
 * the `Music:` line in a `.party` file, and belongs to the trainer editor.
 *
 * A column the row stops before is a **default, not a zero**: the game reads
 * `money ?: 5` and `ball ?: BALL_POKE`. 92 of this project's 116 rows write no
 * ball at all, so the distinction is the common case rather than an edge one.
 */
export const projectTrainerClassSchema = z.object({
  constant: z.string(),
  /** The enum value a compiled `.party` file stores. */
  id: z.number().int().nullable(),
  line: z.number().int().positive(),
  nameText: z.string(),
  name: z.string().nullable(),
  /** Bytes the name compiles to. `{PKMN}` is two, so this is not its length. */
  nameBytes: z.number().int().nullable(),
  moneyText: z.string().nullable(),
  money: z.number().int().nullable(),
  effectiveMoney: z.number().int().nullable(),
  ballText: z.string().nullable(),
  ball: z.string().nullable(),
  effectiveBall: z.string().nullable(),
  extraColumns: z.array(z.string()),
  /** False where a column is an expression the build decides. */
  canonical: z.boolean(),
  partyLabel: z.string(),
  trainers: z.array(z.string())
})
export type ProjectTrainerClass = z.infer<typeof projectTrainerClassSchema>

export const projectTrainerClassesViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  sourcePath: z.string(),
  rows: z.array(projectTrainerClassSchema),
  /** The widths `struct TrainerClass` declares, read rather than assumed. */
  nameCapacity: z.number().int().nonnegative(),
  moneyMax: z.number().int().nonnegative(),
  notes: z.array(z.string())
})
export type ProjectTrainerClassesView = z.infer<typeof projectTrainerClassesViewSchema>

export const projectTrainerClassEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  constant: z.string().min(1),
  name: z.string().optional(),
  money: z.number().int().nonnegative().optional(),
  ball: z.string().min(1).optional(),
  /** Overwrite a value the build decides. Deliberate, never a default. */
  replaceConditionalValues: z.boolean().default(false)
})
export type ProjectTrainerClassEditRequest = z.infer<typeof projectTrainerClassEditRequestSchema>

/** One of a species' five graphics assets, as the project declares it. */
export const projectSpeciesSheetSchema = z.object({
  species: z.string(),
  /** The species-entry field, spelled as the C source spells it. */
  field: z.string(),
  symbol: z.string(),
  path: z.string(),
  sheetWidth: z.number().int().positive(),
  sheetHeight: z.number().int().positive(),
  frameWidth: z.number().int().positive(),
  frameHeight: z.number().int().positive(),
  frameCount: z.number().int().positive(),
  /** 4 or 8 — 838 of these PNGs are 8-bit, most of gen 9's front pics among them. */
  bitDepth: z.number().int().positive(),
  paletteSize: z.number().int().nonnegative(),
  /** `MON_COORDS_SIZE(w, h)` — the drawn rectangle, not the data size. */
  drawnWidth: z.number().int().nullable(),
  drawnHeight: z.number().int().nullable(),
  /** Species naming the same symbol; more than one means sibling forms share art. */
  usedBy: z.array(z.string()),
  notes: z.array(z.string())
})
export type ProjectSpeciesSheet = z.infer<typeof projectSpeciesSheetSchema>

export const projectSpeciesPaletteSchema = z.object({
  species: z.string(),
  field: z.string(),
  symbol: z.string(),
  path: z.string(),
  /** Eight-bit triples exactly as the `.pal` lines write them. */
  colors: z.array(
    z.object({ red: z.number().int(), green: z.number().int(), blue: z.number().int() })
  ),
  usedBy: z.array(z.string()),
  notes: z.array(z.string())
})
export type ProjectSpeciesPalette = z.infer<typeof projectSpeciesPaletteSchema>

export const projectSpeciesGraphicsViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  /** Why this species cannot be described. 243 of them are macro-written. */
  reason: z.string(),
  species: z.string(),
  sourcePath: z.string(),
  sheets: z.array(projectSpeciesSheetSchema),
  palettes: z.array(projectSpeciesPaletteSchema),
  /**
   * Every `SPECIES_` constant this project declares, for the box above.
   *
   * Sent with the view rather than fetched separately because the box is the
   * only way into this panel: getting the constant wrong is not a bad edit,
   * it is a blank screen.
   */
  speciesChoices: z.array(z.string())
})
export type ProjectSpeciesGraphicsView = z.infer<typeof projectSpeciesGraphicsViewSchema>

export const projectSpeciesSheetDataSchema = z.object({
  sheet: projectSpeciesSheetSchema,
  /** One palette index per pixel, base64 of one byte each. */
  indicesBase64: z.string(),
  /** The colours to draw them with, from the species' own palette file. */
  colors: z.array(
    z.object({ red: z.number().int(), green: z.number().int(), blue: z.number().int() })
  )
})
export type ProjectSpeciesSheetData = z.infer<typeof projectSpeciesSheetDataSchema>

export const projectSpeciesGraphicsRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.string().min(1),
  /** `frontPic`, `backPic`, `iconSprite`. */
  field: z.string().min(1).optional()
})
export type ProjectSpeciesGraphicsRequest = z.infer<typeof projectSpeciesGraphicsRequestSchema>

export const projectSpeciesGraphicsEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.string().min(1),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('sheet'),
      field: z.string().min(1),
      /** Null replaces the whole sheet; a number replaces that frame only. */
      frameIndex: z.number().int().nonnegative().nullable(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      indicesBase64: z.string()
    }),
    z.object({
      kind: z.literal('palette'),
      field: z.string().min(1),
      colors: z.array(
        z.object({ red: z.number().int(), green: z.number().int(), blue: z.number().int() })
      )
    })
  ])
})
export type ProjectSpeciesGraphicsEditRequest = z.infer<
  typeof projectSpeciesGraphicsEditRequestSchema
>

/**
 * How far a ROM's numbering can be trusted for one kind of value.
 *
 * Measured per import rather than assumed. Against vanilla and expansion:
 * species resolve 386 of 386 by name but **134 sit at a different number**,
 * and items are worse — 305 of 306 differ, because `ITEM_POTION` is 13 in a
 * Gen 3 ROM and 28 in expansion. Any disagreement at all disables using the
 * index, so a name lookup is never skipped on the strength of a number.
 */
export const projectVocabularyAlignmentSchema = z.object({
  label: z.string(),
  resolved: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  sameIndex: z.number().int().nonnegative(),
  differentIndex: z.number().int().nonnegative(),
  indexUsable: z.boolean()
})
export type ProjectVocabularyAlignment = z.infer<typeof projectVocabularyAlignmentSchema>

export const projectTrainerImportPlanSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  file: z.string(),
  path: z.string(),
  trainers: z.array(
    z.object({
      romTrainerId: z.number().int().nonnegative(),
      id: z.string(),
      name: z.string(),
      partySize: z.number().int().nonnegative(),
      /** True when this overwrites a trainer the project already declares. */
      replaces: z.boolean(),
      /** False when something the .party format requires could not be resolved. */
      importable: z.boolean(),
      problems: z.array(z.string())
    })
  ),
  created: z.array(z.string()),
  replaced: z.array(z.string()),
  alignment: z.array(projectVocabularyAlignmentSchema),
  /**
   * Fields the ROM has no name for — picture, class, encounter music, AI —
   * learned by pairing the two 855-row tables and keeping only rows whose
   * names still agree. Vanilla's Hiker picture is 0 and the project's is 11,
   * so this is not optional.
   */
  calibration: z.object({
    pairedRows: z.number().int().nonnegative(),
    agreeingRows: z.number().int().nonnegative(),
    fields: z.array(
      z.object({
        label: z.string(),
        learned: z.number().int().nonnegative(),
        conflicts: z.array(z.string())
      })
    )
  }),
  problems: z.array(z.object({ scope: z.string(), detail: z.string() })),
  notes: z.array(z.string())
})
export type ProjectTrainerImportPlan = z.infer<typeof projectTrainerImportPlanSchema>

export const projectTrainerImportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  romPath: z.string().min(1),
  /** Rows of the ROM's trainer table, by index. */
  romTrainerIds: z.array(z.number().int().nonnegative()).min(1),
  file: z.enum(['trainers', 'trainersFrlg', 'battlePartners', 'debugTrainers']).optional()
})
export type ProjectTrainerImportRequest = z.infer<typeof projectTrainerImportRequestSchema>

export const projectTrainerImportReportSchema = z.object({
  path: z.string(),
  written: z.array(z.string()),
  skipped: z.array(z.string()),
  unchanged: z.boolean(),
  notes: z.array(z.string())
})
export type ProjectTrainerImportReport = z.infer<typeof projectTrainerImportReportSchema>

/**
 * What importing a ROM's wild encounters into the project would write.
 *
 * `numberingAligned` is the field worth reading first. A Gen 3 ROM numbers
 * species in National Dex order with 25 "Old Unown" placeholders at 252–276;
 * expansion deleted them, so ROM 286 is Poochyena and the project's constant
 * worth 286 is `SPECIES_BRELOOM`. An importer that copied numbers would build
 * cleanly and put the wrong Pokémon in every route. False here says the import
 * is a translation by name rather than a copy.
 */
export const projectEncounterImportPlanSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  targets: z.array(
    z.object({
      group: z.number().int().nonnegative(),
      number: z.number().int().nonnegative(),
      mapId: z.string(),
      directory: z.string(),
      entryKey: z.string().nullable(),
      baseLabel: z.string(),
      /** True when this overwrites a table the project already had. */
      replaces: z.boolean(),
      areas: z.array(
        z.object({
          type: z.string(),
          encounterRate: z.number().int(),
          slots: z.number().int().nonnegative()
        })
      ),
      /** Types the project holds that this import leaves alone. */
      untouched: z.array(z.string()),
      notes: z.array(z.string())
    })
  ),
  /** Maps and areas not imported, each saying what was found. */
  refusals: z.array(z.string()),
  notes: z.array(z.string()),
  unresolvedSpecies: z.array(z.number().int()),
  numberingAligned: z.boolean()
})
export type ProjectEncounterImportPlan = z.infer<typeof projectEncounterImportPlanSchema>

export const projectEncounterImportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** The ROM on disk — the map correspondence lives in the ledger beside it. */
  romPath: z.string().min(1),
  maps: z
    .array(
      z.object({ group: z.number().int().nonnegative(), number: z.number().int().nonnegative() })
    )
    .optional(),
  /** For a map the project holds several headers for: which base_label to write. */
  headers: z.record(z.string(), z.string()).optional()
})
export type ProjectEncounterImportRequest = z.infer<typeof projectEncounterImportRequestSchema>

export const projectEncounterImportReportSchema = z.object({
  written: z.array(z.string()),
  added: z.number().int().nonnegative(),
  replaced: z.number().int().nonnegative()
})
export type ProjectEncounterImportReport = z.infer<typeof projectEncounterImportReportSchema>

/**
 * The three files one region map's artwork is made of.
 *
 * Unlike an overworld sprite's palette, each of these `.pal` files is named by
 * exactly one declaration in `region_map.c` — so writing it recolours nothing
 * else and the panel offers it.
 */
export const projectRegionArtSchema = z.object({
  variant: z.string(),
  tilesPath: z.string(),
  tilemapPath: z.string(),
  palettePath: z.string(),
  sheetWidth: z.number().int().positive(),
  sheetHeight: z.number().int().positive(),
  /** Whole 8×8 tiles in the file. */
  sheetTileCount: z.number().int().nonnegative(),
  /**
   * `-num_tiles N` from the INCGFX line, or null where the build states none.
   *
   * Hoenn's sheet holds 240 tiles and the build ships 233. Pixels in the other
   * seven are pixels the game never reads.
   */
  declaredTileCount: z.number().int().nonnegative().nullable(),
  tileCount: z.number().int().nonnegative(),
  unusedTileCount: z.number().int().nonnegative(),
  maxTileId: z.number().int().nonnegative(),
  tilemapWidth: z.number().int().nonnegative(),
  tilemapHeight: z.number().int().nonnegative(),
  paletteColorCount: z.number().int().nonnegative(),
  /** Absolute BG palette index the first colour loads at. */
  paletteBaseIndex: z.number().int().nonnegative(),
  bitDepth: z.number().int().positive(),
  /** True when the sheet's own PLTE holds the colours the `.pal` does. */
  sheetPaletteMirrorsPalette: z.boolean(),
  /** The Pokédex area screen's separate sheet, which this does not touch. */
  pokedexCounterpart: z.string().nullable(),
  notes: z.array(z.string())
})
export type ProjectRegionArt = z.infer<typeof projectRegionArtSchema>

export const projectRegionArtViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  variants: z.array(z.object({ key: z.string(), label: z.string() })),
  art: projectRegionArtSchema.nullable(),
  /** One palette index per pixel, base64 of one byte each. */
  indicesBase64: z.string(),
  /** `paletteColorCount` BGR555 words, base64 of two bytes each. */
  paletteBase64: z.string(),
  /** One tile id per cell, base64 of one byte each. */
  tilemapBase64: z.string()
})
export type ProjectRegionArtView = z.infer<typeof projectRegionArtViewSchema>

export const projectRegionArtEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  variant: z.string().min(1).optional(),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('tiles'),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      indicesBase64: z.string()
    }),
    z.object({
      kind: z.literal('palette'),
      /** Every colour, BGR555, base64 of two bytes each. */
      colorsBase64: z.string()
    }),
    z.object({
      kind: z.literal('tilemap'),
      cells: z.array(
        z.object({
          x: z.number().int().nonnegative(),
          y: z.number().int().nonnegative(),
          tile: z.number().int().nonnegative()
        })
      )
    })
  ])
})
export type ProjectRegionArtEditRequest = z.infer<typeof projectRegionArtEditRequestSchema>

/** How one section sits on the region map: the cells it holds and its rectangle. */
export const projectRegionLayoutCoverageSchema = z.object({
  mapSec: z.string(),
  /** Cells on the grid holding this section's id. Zero means unselectable. */
  cells: z.number().int().nonnegative(),
  boundsX: z.number().int().nullable(),
  boundsY: z.number().int().nullable(),
  boundsWidth: z.number().int().nullable(),
  boundsHeight: z.number().int().nullable(),
  /** False when the painted cells do not fill their own bounding box. */
  fillsBounds: z.boolean(),
  rectangleX: z.number().int().nullable(),
  rectangleY: z.number().int().nullable(),
  rectangleWidth: z.number().int().nullable(),
  rectangleHeight: z.number().int().nullable(),
  /**
   * How the grid and the JSON disagree, when they do.
   *
   * They drive different things — the grid decides what the cursor finds, the
   * rectangle decides where the fly icon is drawn — so a mismatch puts the icon
   * somewhere the cursor selects nothing.
   */
  disagreement: z.string().nullable()
})
export type ProjectRegionLayoutCoverage = z.infer<typeof projectRegionLayoutCoverageSchema>

export const projectRegionLayoutViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  sourcePath: z.string(),
  variant: z.string(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  /** Row-major MAPSEC names, `width * height` of them. */
  cells: z.array(z.string()),
  coverage: z.array(projectRegionLayoutCoverageSchema),
  /** MAPSEC ids left before a grid cell would overflow its element type. */
  remainingSectionIds: z.number().int().nonnegative()
})
export type ProjectRegionLayoutView = z.infer<typeof projectRegionLayoutViewSchema>

export const projectPlaceOnRegionMapRequestSchema = z.object({
  sessionId: z.string().uuid(),
  mapSec: z.string().min(1),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Which grid — Hoenn unless said otherwise. */
  variant: z.string().min(1).optional()
})
export type ProjectPlaceOnRegionMapRequest = z.infer<typeof projectPlaceOnRegionMapRequestSchema>

/** One of the things a place needs before the game will fly the player there. */
export const projectFlyRequirementSchema = z.object({
  id: z.enum([
    'tableRow',
    'mapsecTypeCase',
    'unlockFlag',
    'flyIcon',
    'healLocation',
    'regionMapPosition'
  ]),
  label: z.string(),
  satisfied: z.boolean(),
  /** What was actually found, in a sentence. Never "invalid" or "missing". */
  detail: z.string(),
  /** The writer that supplies it, or null when nothing in this domain can. */
  planner: z.string().nullable()
})
export type ProjectFlyRequirement = z.infer<typeof projectFlyRequirementSchema>

export const projectFlyableRequirementsSchema = z.object({
  mapSec: z.string(),
  mapSecId: z.number().int().nonnegative(),
  requirements: z.array(projectFlyRequirementSchema),
  missing: z.array(z.string()),
  /** True when everything a writer here could supply is supplied. */
  complete: z.boolean(),
  /** True when the game would let the player fly here right now. */
  flyable: z.boolean(),
  notes: z.array(z.string())
})
export type ProjectFlyableRequirements = z.infer<typeof projectFlyableRequirementsSchema>

/**
 * Make one place flyable: the row, the case, the icon and the flag at once.
 *
 * `flag` is optional and the difference is the whole choice. With one, the
 * place unlocks the way vanilla towns do and something has to set it — a
 * `setflag` in the town's map script, which this backend does not write yet.
 * Without one, the place is flyable from the first minute of a new save, which
 * needs nothing further and is the option that works end to end today.
 */
export const projectMakeFlyableRequestSchema = z.object({
  sessionId: z.string().uuid(),
  mapSec: z.string().min(1),
  /** A map constant. Group and number are the preprocessor's job. */
  mapId: z.string().min(1),
  healLocation: z.string().min(1).optional(),
  flag: z.string().min(1).optional(),
  /** Renames a free FLAG_UNUSED slot rather than inserting, so saves survive. */
  declareFlag: z.boolean().default(false),
  regionMapType: z.string().min(1).optional(),
  /** For a heal location being added in the same change set. */
  allowUndeclaredHealLocation: z.boolean().default(false)
})
export type ProjectMakeFlyableRequest = z.infer<typeof projectMakeFlyableRequestSchema>

/**
 * Which PNG holds an overworld sprite's pixels, and how they sit in it.
 *
 * A sprite usually draws from one sheet. Six in this project draw from more
 * than one — berry trees pull growth stages from a dirt pile, a sprout and a
 * tree — so this is a list and an edit names the sheet it means.
 */
export const projectSpriteSheetSchema = z.object({
  graphicsId: z.number().int().nonnegative(),
  infoSymbol: z.string(),
  picTable: z.string(),
  sheetSymbol: z.string(),
  /** Repo-relative, as the `INCGFX` call spells it. */
  sheetPath: z.string(),
  frameWidth: z.number().int().positive(),
  frameHeight: z.number().int().positive(),
  sheetWidth: z.number().int().positive(),
  sheetHeight: z.number().int().positive(),
  columns: z.number().int().positive(),
  rows: z.number().int().positive(),
  frameCount: z.number().int().positive(),
  paletteTag: z.string(),
  palettePath: z.string().nullable(),
  /**
   * How many graphics-info structs name this palette tag.
   *
   * The palette behind a tag is shared — 65 sprites name
   * `OBJ_EVENT_PAL_TAG_NPC_1` — so writing it to suit one recolours the rest.
   * That is why a palette is never written and this number is reported.
   */
  paletteSharedBy: z.number().int().nonnegative(),
  /** Pic tables naming this sheet; more than one means the art is shared. */
  usedBy: z.array(z.string()),
  /** True where the pic index is also the sheet index. */
  ascending: z.boolean(),
  notes: z.array(z.string())
})
export type ProjectSpriteSheet = z.infer<typeof projectSpriteSheetSchema>

export const projectSpriteSheetsViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  /** Why this sprite cannot be described, when it cannot. Never a bare "no". */
  reason: z.string(),
  graphicsId: z.number().int().nonnegative(),
  sheets: z.array(projectSpriteSheetSchema)
})
export type ProjectSpriteSheetsView = z.infer<typeof projectSpriteSheetsViewSchema>

export const projectSpriteImageSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** One palette index per pixel, row-major. Base64 of one byte each. */
  indicesBase64: z.string()
})
export type ProjectSpriteImage = z.infer<typeof projectSpriteImageSchema>

export const projectSpriteReadRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative(),
  /** Which sheet, for the sprites that draw from more than one. */
  sheetSymbol: z.string().optional()
})
export type ProjectSpriteReadRequest = z.infer<typeof projectSpriteReadRequestSchema>

export const projectSpriteSheetDataSchema = z.object({
  sheet: projectSpriteSheetSchema,
  image: projectSpriteImageSchema,
  /** Sixteen BGR555 colours, base64 of two bytes each, or null when unresolved. */
  paletteBase64: z.string().nullable()
})
export type ProjectSpriteSheetData = z.infer<typeof projectSpriteSheetDataSchema>

export const projectSpriteEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative(),
  sheetSymbol: z.string().optional(),
  /** Null replaces the whole sheet; a number replaces that frame only. */
  frameIndex: z.number().int().nonnegative().nullable(),
  image: projectSpriteImageSchema
})
export type ProjectSpriteEditRequest = z.infer<typeof projectSpriteEditRequestSchema>

/**
 * One section's fly destination, as a project's `region_map.c` declares it.
 *
 * A row per *declared section*, not per table row, and the difference is the
 * point. `sMapHealLocations` is a C array indexed by MAPSEC, and a section can
 * miss it two different ways: a hole inside the array, which the compiler zero
 * fills — group 0, number 0, a real map — or an id past the end, which the game
 * reads off the end of the array entirely. Only the first is fixable by editing
 * a line, so `declared` and `withinArray` are separate answers.
 */
export const projectFlyDestinationSchema = z.object({
  mapSecId: z.number().int().nonnegative(),
  mapSec: z.string(),
  /** Empty is a real answer — `MAPSEC_DYNAMIC` shows no name. */
  sectionName: z.string(),
  shape: z.enum(['pair', 'split', 'literal', 'absent']),
  /** The map both macros name, or null unless `shape` is `pair`. */
  mapId: z.string().nullable(),
  groupMap: z.string().nullable(),
  numberMap: z.string().nullable(),
  group: z.number().int().nullable(),
  number: z.number().int().nullable(),
  /** `HEAL_LOCATION_NONE` is a value meaning "warp to the map", not an absence. */
  healLocation: z.string(),
  healLocationId: z.number().int().nullable(),
  /** False when the array has no entry for this section. */
  declared: z.boolean(),
  /** False when the section's id is past the end of the array. */
  withinArray: z.boolean(),
  notFlyable: z.string().nullable(),
  unlockFlag: z.string().nullable(),
  mapsecType: z.string().nullable(),
  codeOverride: z.string().nullable(),
  codeOverrideExpression: z.string().nullable(),
  source: z.string().nullable(),
  line: z.number().int().nullable(),
  notes: z.array(z.string())
})
export type ProjectFlyDestination = z.infer<typeof projectFlyDestinationSchema>

export const projectFlyDestinationsViewSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  sourcePath: z.string(),
  rows: z.array(projectFlyDestinationSchema),
  /** One past the highest MAPSEC with a row — not the number of rows. */
  arrayLength: z.number().int().nonnegative(),
  declaredRows: z.number().int().nonnegative(),
  /** The `MAPSECTYPE_*` values the fly map's A button accepts, read from source. */
  flyableTypes: z.array(z.string()),
  /**
   * Every `MAP_` and `HEAL_LOCATION_` constant this project declares.
   *
   * Both boxes below take a constant and nothing else, and without the list a
   * person has to spell one of a thousand names exactly right with no way to
   * see what is on offer.
   */
  mapChoices: z.array(z.string()),
  healLocationChoices: z.array(z.string()),
  undeclaredSections: z.array(z.string()),
  notes: z.array(z.string())
})
export type ProjectFlyDestinationsView = z.infer<typeof projectFlyDestinationsViewSchema>

export const projectFlyDestinationEditRequestSchema = z
  .object({
    sessionId: z.string().uuid(),
    mapSec: z.string().min(1),
    /** A map constant. Group and number are the preprocessor's job, not a caller's. */
    mapId: z.string().min(1).optional(),
    healLocation: z.string().min(1).optional()
  })
  .refine((request) => request.mapId !== undefined || request.healLocation !== undefined, {
    message: 'A fly destination edit has to change the map, the heal location, or both'
  })
export type ProjectFlyDestinationEditRequest = z.infer<
  typeof projectFlyDestinationEditRequestSchema
>

/**
 * One string the project declares, in the form a panel can show and edit.
 *
 * `text` is the **raw source**, escapes untouched, and that is deliberate:
 * `charmap.txt` defines three of them — `\n` new line, `\l` scroll, `\p` new
 * box — and all three would render as "a line break" in any decoded form. A
 * decoded round trip would have to guess which, and would be wrong about two
 * times in three. `preview` is the decoded form for reading only, and is
 * documented as one-way for exactly that reason.
 */
export const projectTextStringSchema = z.object({
  /** `file:line:column`. A relocation key, re-verified before any write. */
  id: z.string(),
  file: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  endLine: z.number().int().positive(),
  form: z.enum(['_', '__', 'COMPOUND_STRING', '.string', '.braille']),
  /** Null for the half of them written as struct fields or content-addressed. */
  symbol: z.string().nullable(),
  /** What the source says just before it, when there is no symbol to show. */
  declaration: z.string().nullable(),
  text: z.string(),
  /** Laid out roughly as a text box shows it. Display only, never written back. */
  preview: z.string(),
  terminated: z.boolean(),
  /**
   * True when the `$` has to be in the source rather than added by the build.
   *
   * `_()` and `COMPOUND_STRING()` get theirs from preproc; `__()`, `.string`
   * and `.braille` do not, and a text written without one runs off the end of
   * the string at run time.
   */
  terminatorIsWritten: z.boolean(),
  /** Set when the file declares itself generated; names the source to edit. */
  generatedFrom: z.string().nullable(),
  /** Split across a build conditional, so the source holds more than one text. */
  conditional: z.boolean(),
  /** How many literals it is written as; more than one means several lines. */
  partCount: z.number().int().positive()
})
export type ProjectTextString = z.infer<typeof projectTextStringSchema>

export const projectTextSearchRequestSchema = z.object({
  sessionId: z.string().uuid(),
  query: z.string(),
  caseSensitive: z.boolean().default(false),
  /** Generated files are searched by default; a write to one is still refused. */
  includeGenerated: z.boolean().default(true),
  limit: z.number().int().positive().max(500).default(200)
})
export type ProjectTextSearchRequest = z.infer<typeof projectTextSearchRequestSchema>

export const projectTextSearchResultSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  query: z.string(),
  /** Matches found, which may exceed the number returned. */
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  strings: z.array(projectTextStringSchema),
  /** Strings the project declares in total, for a sense of the haystack. */
  indexed: z.number().int().nonnegative(),
  filesScanned: z.number().int().nonnegative(),
  generated: z.array(z.object({ file: z.string(), source: z.string() }))
})
export type ProjectTextSearchResult = z.infer<typeof projectTextSearchResultSchema>

export const projectTextEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** The `file:line:column` the search returned. */
  id: z.string(),
  /** Raw source text, escapes written as the file writes them. */
  text: z.string()
})
export type ProjectTextEditRequest = z.infer<typeof projectTextEditRequestSchema>

export const projectDataTableEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  kind: z.enum(['species', 'items', 'moves', 'abilities', 'types']),
  /** `SPECIES_TREECKO`. */
  entry: z.string().min(1),
  /** `baseHP`, without the leading dot. */
  field: z.string().min(1),
  /** The new text. A number or a symbol unless `asExpression`. */
  value: z.string().min(1),
  /**
   * Replace the whole field text, expression and all.
   *
   * Deliberate, and never a default. The panel should only offer it where
   * `editable` is already false and the person can see what they are replacing.
   */
  asExpression: z.boolean().default(false)
})
export type ProjectDataTableEditRequest = z.infer<typeof projectDataTableEditRequestSchema>

export const projectDataFieldInspectionSchema = z.object({
  kind: z.enum(['species', 'items', 'moves', 'abilities', 'types']),
  entry: z.string(),
  field: z.string(),
  sourcePath: z.string(),
  /** The value exactly as the file writes it. */
  text: z.string(),
  line: z.number().int().nonnegative(),
  /**
   * What the text is, and when it is not editable, why.
   *
   * `computed` names a build flag or a macro the file defines; `expression` is
   * anything that is not a single token. The last three are the field being
   * unreachable rather than unsuitable — stated nowhere, stated only inside a
   * `#if`, or stated more than once so that nothing can say which the build
   * means. They are members here rather than thrown errors so a panel gets one
   * answer through one channel.
   */
  valueKind: z.enum([
    'number',
    'symbol',
    'computed',
    'expression',
    'absent',
    'branchOnly',
    'ambiguous'
  ]),
  /** True when a plain edit would be accepted. */
  editable: z.boolean(),
  /** Why not, when it is not. Empty when it is. */
  reason: z.string(),
  /** True when the entry carries a preprocessor branch somewhere. */
  entryHasBranch: z.boolean()
})
export type ProjectDataFieldInspection = z.infer<typeof projectDataFieldInspectionSchema>

export const projectEncounterEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** `gWildMonHeaders:12`. */
  entryKey: z.string().min(1),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('rate'),
      area: z.string().min(1),
      encounterRate: z.number().int().min(0)
    }),
    z.object({
      kind: z.literal('slot'),
      area: z.string().min(1),
      slot: z.number().int().nonnegative(),
      changes: z.object({
        /**
         * Written as given, the way the file spells it.
         *
         * Not resolved to a number and back: the file holds `SPECIES_ZIGZAGOON`
         * and a tool that rewrote every edited slot as a number would leave one
         * unreadable line among a thousand readable ones.
         */
        species: z.string().optional(),
        minLevel: z.number().int().nonnegative().optional(),
        maxLevel: z.number().int().nonnegative().optional()
      })
    }),
    z.object({
      kind: z.literal('add-area'),
      area: z.string().min(1),
      /**
       * What every new slot holds. Required, and not defaulted.
       *
       * An area cannot be added empty. `ChooseWildMonIndex_Land` picks an index
       * from 0 to 11 unconditionally and then reads `mons[index]` — so a table
       * with no entries compiles (a zero-length array is a GNU extension) and
       * reads past its end in game. The new area gets exactly as many slots as
       * its `fields` block declares: 12 for land, 5 for water and rock smash,
       * 10 for fishing.
       *
       * Asked for rather than invented, because "which Pokémon lives here" is
       * the one thing about a new table that is entirely the author's.
       */
      species: z.string().min(1),
      minLevel: z.number().int().nonnegative().default(2),
      maxLevel: z.number().int().nonnegative().default(2)
    }),
    z.object({ kind: z.literal('remove-area'), area: z.string().min(1) })
  ])
})
export type ProjectEncounterEditRequest = z.infer<typeof projectEncounterEditRequestSchema>

export const projectEncounterSlotSchema = z.object({
  slot: z.number().int().nonnegative(),
  /** The species as the project writes it, `SPECIES_ZIGZAGOON`. */
  species: z.string(),
  /**
   * Its number, or null when this project's headers do not resolve it.
   *
   * Null rather than zero: the map canvas's conversion coerces an unresolvable
   * species to zero because it has to draw something, and here that would
   * render a name the project does not define as an empty slot.
   */
  speciesNumber: z.number().int().nonnegative().nullable(),
  /**
   * What the project calls it, from `.speciesName` in `species_info/`.
   *
   * Falls back to the symbol, which is a true answer where the project states
   * no name. The symbol alone was what this panel showed, and a list of
   * SPECIES_WURMPLE is a list nobody reads as Pokémon.
   */
  speciesName: z.string(),
  /** A picture, or '' where the project has no art for it. */
  speciesSprite: z.string(),
  minLevel: z.number().int().nonnegative(),
  maxLevel: z.number().int().nonnegative(),
  /** Chance of this slot being chosen, from the file's own `fields` block. */
  weight: z.number(),
  /** `Old Rod` on a fishing slot, null on every other kind. */
  group: z.string().nullable()
})

export const projectEncounterAreaSchema = z.object({
  /** The JSON's own name for this kind of encounter, `land_mons`. */
  type: z.string(),
  /** Null for a type the map contract has no kind for. Kept, not hidden. */
  kind: z.enum(['land', 'water', 'rockSmash', 'fishing']).nullable(),
  encounterRate: z.number(),
  slots: z.array(projectEncounterSlotSchema)
})

export const projectEncounterEntrySchema = z.object({
  /** Group label and header index, stable across a re-read. */
  key: z.string(),
  groupLabel: z.string(),
  index: z.number().int().nonnegative(),
  /** `MAP_ROUTE101`, or null in a group that is not keyed by map. */
  map: z.string().nullable(),
  /**
   * The map directory and its position, where the constant resolves.
   *
   * The list showed `MAP_ROUTE101` and nothing else, so picking a header meant
   * reading constants — and two headers on one map (day and night) read as the
   * same row twice. The map editor names a map `Route 126 · 0.41`; this is the
   * same fact so the two lists can be read the same way. Empty where the
   * constant resolves to no map in this project.
   */
  mapDirectory: z.string(),
  mapKey: z.string(),
  baseLabel: z.string(),
  sharedLabel: z.string(),
  timeOfDay: z.string().nullable(),
  version: z.enum(['emerald', 'firered', 'leafgreen']),
  areas: z.array(projectEncounterAreaSchema)
})

export const projectEncountersViewSchema = z.object({
  /** `unavailable` on a ROM session, where there is no JSON to read. */
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  sourcePath: z.string(),
  groups: z.array(
    z.object({
      label: z.string(),
      forMaps: z.boolean(),
      declaresFields: z.boolean(),
      entryCount: z.number().int().nonnegative()
    })
  ),
  fields: z.array(
    z.object({
      type: z.string(),
      kind: z.enum(['land', 'water', 'rockSmash', 'fishing']).nullable(),
      rates: z.array(z.number()),
      groups: z.array(z.string().nullable())
    })
  ),
  entries: z.array(projectEncounterEntrySchema),
  /** Species symbols the project's own headers do not resolve, once each. */
  unresolvedSpecies: z.array(z.string())
})
export type ProjectEncountersView = z.infer<typeof projectEncountersViewSchema>
export type ProjectEncounterEntry = z.infer<typeof projectEncounterEntrySchema>
export type ProjectEncounterArea = z.infer<typeof projectEncounterAreaSchema>
export type ProjectEncounterSlot = z.infer<typeof projectEncounterSlotSchema>
/** The four kinds a map may have. Null where the JSON names a type nothing maps to. */
export type EncounterAreaKind = 'land' | 'water' | 'rockSmash' | 'fishing'
export type EncounterVersion = 'emerald' | 'firered' | 'leafgreen'

export const projectDataFieldSchema = z.object({
  name: z.string(),
  /** Verbatim source: `45`, `PERCENT_FEMALE(12.5)`, `MON_TYPES(TYPE_GRASS, ...)`. */
  text: z.string(),
  /** Null wherever the build computes the value, never a guess at one. */
  value: z.number().nullable()
})

export const projectDataEntrySchema = z.object({
  key: z.string(),
  name: z.string(),
  summary: z.string(),
  sourcePath: z.string(),
  fields: z.array(projectDataFieldSchema),
  /**
   * Text inside the entry that no field name owns.
   *
   * Preprocessor branches assigning a field two values, and entry-filling
   * macros like `VIVILLON_MISC_INFO(...)`. Shown rather than dropped: an entry
   * that looks empty is a worse answer than one that shows what it could not
   * take apart.
   */
  unattributed: z.array(z.string())
})

export const projectDataTableSchema = z.object({
  kind: z.enum(['species', 'items', 'moves', 'abilities', 'types']),
  label: z.string(),
  entries: z.array(projectDataEntrySchema),
  sources: z.array(z.string()),
  headline: z.array(z.string()),
  fields: z.array(
    z.object({
      name: z.string(),
      declaredBy: z.number().int().nonnegative(),
      statedAsNumber: z.number().int().nonnegative()
    })
  ),
  notes: z.array(z.string())
})

export const projectDataTablesSchema = z.object({
  status: z.enum(['ready', 'unavailable']),
  reason: z.string(),
  tables: z.array(projectDataTableSchema)
})
export type ProjectDataTablesView = z.infer<typeof projectDataTablesSchema>

export const openProjectRequestSchema = z.object({ rootPath: z.string().optional() })
export type OpenProjectRequest = z.infer<typeof openProjectRequestSchema>

const byteSchema = z.number().int().min(0).max(0xff)

export const headerFieldSchema = z.object({
  key: z.enum([
    'game-title',
    'game-code',
    'maker-code',
    'fixed-value',
    'main-unit-code',
    'device-type',
    'revision',
    'header-checksum'
  ]),
  label: z.string(),
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive(),
  value: z.string(),
  hex: z.string()
})

export const hexRowSchema = z.object({
  offset: z.number().int().nonnegative(),
  hex: z.string(),
  ascii: z.string()
})

export const romInspectionSchema = z.object({
  sessionId: z.string().uuid(),
  header: z.object({
    fields: z.array(headerFieldSchema),
    rows: z.array(hexRowSchema),
    checksum: z.object({
      offset: z.number().int().nonnegative(),
      stored: byteSchema,
      computed: byteSchema,
      valid: z.boolean()
    }),
    fixedValue: z.object({
      offset: z.number().int().nonnegative(),
      stored: byteSchema,
      expected: byteSchema,
      valid: z.boolean()
    })
  })
})

export type RomInspection = z.infer<typeof romInspectionSchema>

export const changeSetPreviewSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  changedByteCount: z.number().int().nonnegative(),
  canApply: z.boolean(),
  blockedReason: z.string().nullable(),
  patches: z.array(
    z.object({
      offset: z.number().int().nonnegative(),
      length: z.number().int().positive(),
      beforeHex: z.string(),
      afterHex: z.string(),
      reason: z.string()
    })
  ),
  /**
   * Files this change rewrites, for a source project.
   *
   * The other arm of the same idea as `patches`: a ROM edit is bytes at an
   * offset, a project edit is a file. Both are "what this will change, before
   * you commit to it", and the panel that lists them is the same panel.
   *
   * Absent on a ROM change, empty never — a project edit that touched no file
   * is an edit that did nothing, and says so through `changedByteCount`.
   */
  files: z
    .array(
      z.object({
        path: z.string(),
        /** What changed, in the project's own terms: "Paint 3 tiles". */
        summary: z.string(),
        byteDelta: z.number().int()
      })
    )
    .optional()
})

export type ChangeSetPreview = z.infer<typeof changeSetPreviewSchema>

/**
 * The staged change, plus what it deliberately did not do.
 *
 * `notes` is not decoration here. Two of the things a fly point needs are
 * outside this backend — a `setflag` in the town's script, and a rectangle on
 * the region map — and a preview that showed only the files it rewrites would
 * read as "done" when the player still cannot fly there.
 */
export const projectMakeFlyablePreviewSchema = changeSetPreviewSchema.extend({
  notes: z.array(z.string())
})
export type ProjectMakeFlyablePreview = z.infer<typeof projectMakeFlyablePreviewSchema>

export const editorValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string())
])

export const updateEntityCommandSchema = z.object({
  kind: z.literal('update'),
  editorId: z.string().min(1),
  entityId: z.string().min(1),
  baseRevision: z.string().min(1),
  changes: z.record(
    z.string().min(1),
    z.object({
      before: editorValueSchema,
      after: editorValueSchema
    })
  )
})

export interface UpdateEntityCommandInput {
  readonly kind: 'update'
  readonly editorId: string
  readonly entityId: string
  readonly baseRevision: string
  readonly changes: Readonly<
    Record<
      string,
      {
        readonly before: string | number | boolean | null | readonly string[]
        readonly after: string | number | boolean | null | readonly string[]
      }
    >
  >
}

export const savedRomSchema = z.object({
  filePath: z.string().min(1),
  fileName: z.string().min(1)
})

export type SavedRom = z.infer<typeof savedRomSchema>

export const editorEntitySummarySchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  badges: z.array(z.string()).optional(),
  /** The enum value, for entries whose id names a constant rather than an index. */
  numericId: z.number().int().nonnegative().optional()
})

export const entityPageSchema = z.object({
  items: z.array(editorEntitySummarySchema),
  total: z.number().int().nonnegative()
})

export type EntityPageResult = z.infer<typeof entityPageSchema>

export const editorEntitySchema = z.object({
  id: z.string(),
  revision: z.string(),
  values: z.record(z.string(), editorValueSchema)
})

export type EditorEntityResult = z.infer<typeof editorEntitySchema>

export const editorAvailabilitySchema = z.object({
  editorId: z.string(),
  profileId: z.string().nullable(),
  status: z.enum(['unavailable', 'probe-failed', 'ready']),
  entityCount: z.number().int().nonnegative(),
  writableFields: z.array(z.string()),
  reason: z.string(),
  probes: z.array(
    z.object({
      id: z.string(),
      description: z.string(),
      passed: z.boolean(),
      expected: editorValueSchema,
      actual: editorValueSchema
    })
  )
})

export type EditorAvailability = z.infer<typeof editorAvailabilitySchema>

/** A field the editor may write without moving anything. */
export const eventFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  value: z.number().int(),
  minimum: z.number().int(),
  maximum: z.number().int(),
  note: z.string().nullable(),
  /**
   * Known values for this field, when a catalogue names them.
   *
   * Suggestions, never a constraint: a hack may hold any value in any of these
   * fields, so the control keeps the raw number editable. A picker that cannot
   * represent what is in the ROM is lying about the ROM. Absent for fields that
   * are genuinely just numbers — coordinates, levels, offsets.
   */
  choices: z
    .array(
      z.object({
        value: z.number().int(),
        label: z.string(),
        /**
         * The constant this value is written as, when the label is not it.
         *
         * A project's movement types read "Wander around" because that is what
         * the ROM editor has always called byte 2 — but somebody working in a
         * decomp thinks in `MOVEMENT_TYPE_WANDER_AROUND` and types that to
         * find it. Carrying both means the search matches either without the
         * label growing back into something too long for the panel.
         */
        symbol: z.string().optional()
      })
    )
    .optional(),
  /**
   * How to show the number, when its range does not say.
   *
   * `flag` is a byte the game reads as a yes or no even though it can hold
   * 0–255, so the control is a switch — and a value the switch cannot
   * represent is shown as itself rather than rounded into one.
   */
  presentation: z.enum(['flag']).optional()
})

export const mapDiagnosticSchema = z.object({
  root: z.string(),
  detail: z.string()
})

export const mapSummarySchema = z.object({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** Display name from the region map section; may be empty by design. */
  regionName: z.string(),
  /** The map's own name (a project's map folder, `SunsetCity`); absent on a ROM, which has none. */
  name: z.string().optional(),
  regionSectionId: z.number().int().nonnegative(),
  layoutId: z.number().int().nonnegative(),
  width: z.number().int(),
  height: z.number().int(),
  /**
   * Where the map header lives, or null when it has no address.
   *
   * A ROM's maps sit at fixed offsets; a source project's are placed by the
   * linker and have none until it runs. Nullable rather than zero so "no
   * address" cannot be mistaken for "address zero" — every reader of this
   * field is inside the binary backend's repointing code, which must not treat
   * a project's map as though it could be repointed.
   */
  headerAddress: z.number().int().nonnegative().nullable(),
  music: z.number().int().nonnegative(),
  weather: z.number().int().nonnegative(),
  mapType: z.number().int().nonnegative(),
  allowCycling: z.boolean(),
  allowEscaping: z.boolean(),
  allowRunning: z.boolean(),
  showMapName: z.boolean(),
  /** How many maps share this layout. Editing it changes all of them. */
  layoutSharedBy: z.number().int().positive()
})

export const mapGroupSummarySchema = z.object({
  index: z.number().int().nonnegative(),
  symbol: z.string(),
  label: z.string(),
  mapCount: z.number().int().nonnegative()
})

/**
 * One box that finds *things*, not only places.
 *
 * The palette has always ranked the app's thirty destinations, so "flyd"
 * reaches Fly Destinations and "Route 18" reaches nothing — in a document with
 * 976 maps and 861 trainers. Every one of those is already readable through a
 * table reader or the map index; the palette simply never asked.
 *
 * Deliberately one call rather than one per catalogue. A keystroke that fans
 * out to eight channels is eight chances to arrive out of order, and the main
 * side already holds every reader.
 */
export const searchEverythingRequestSchema = z.object({
  sessionId: z.string(),
  query: z.string(),
  limit: z.number().int().positive().max(60).default(30)
})
export type SearchEverythingRequest = z.infer<typeof searchEverythingRequestSchema>

export const foundThingSchema = z.object({
  /** What kind of thing this is, for the row to say so. */
  kind: z.enum(['map', 'species', 'item', 'move', 'trainer', 'ability', 'type']),
  label: z.string(),
  /** Where it sits or what it is — the second line of the row. */
  detail: z.string(),
  /** The workspace that opens it. */
  destinationId: z.string(),
  /**
   * What that workspace should look for once it is open.
   *
   * A catalogue editor already accepts an opening search, which is how picking
   * a trainer lands on that trainer rather than on the top of a list of 861.
   */
  search: z.string().default(''),
  /** `group.number`, for the one destination that is not a catalogue. */
  mapKey: z.string().default('')
})
export type FoundThing = z.infer<typeof foundThingSchema>

export const searchEverythingResultSchema = z.object({
  things: z.array(foundThingSchema),
  /** True when the cap cut the list, so the box can say there are more. */
  truncated: z.boolean().default(false)
})
export type SearchEverythingResult = z.infer<typeof searchEverythingResultSchema>

export const mapListSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  profileId: z.string().nullable(),
  groups: z.array(mapGroupSummarySchema),
  maps: z.array(mapSummarySchema),
  issues: z.array(mapDiagnosticSchema),
  warnings: z.array(mapDiagnosticSchema)
})

export type MapSummary = z.infer<typeof mapSummarySchema>
export type MapGroupSummary = z.infer<typeof mapGroupSummarySchema>
export type MapList = z.infer<typeof mapListSchema>

/**
 * One fact about the open ROM that deserves a mapper's attention.
 *
 * Problems are observations, never repair instructions. A one-way connection
 * may be deliberate, while a reserved local ID is unsafe; severity keeps that
 * distinction without pretending the tool knows the author's intent.
 */
export const mapProblemSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(['error', 'warning']),
  code: z.string().min(1),
  title: z.string().min(1),
  detail: z.string().min(1),
  subject: z.enum([
    'map',
    'layout',
    'region',
    'events',
    'object',
    'warp',
    'connection',
    'encounters',
    'scripts'
  ]),
  index: z.number().int().nonnegative().nullable(),
  map: z
    .object({
      group: z.number().int().nonnegative(),
      number: z.number().int().nonnegative(),
      name: z.string()
    })
    .nullable()
})

export const mapProblemsReportSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  scannedMaps: z.number().int().nonnegative(),
  problems: z.array(mapProblemSchema)
})

export type MapProblem = z.infer<typeof mapProblemSchema>
export type MapProblemsReport = z.infer<typeof mapProblemsReportSchema>

/**
 * A tileset's decoded graphics, as base64.
 *
 * Bytes cross the process boundary as base64 rather than arrays: a tileset is
 * tens of kilobytes, and validating that many numbers per map switch is far
 * more expensive than decoding one string.
 */
export const tilesetPayloadSchema = z.object({
  tilesBase64: z.string(),
  palettesBase64: z.string(),
  /** Metatile definitions: eight 16-bit tile entries each. */
  metatilesBase64: z.string(),
  /** One 16-bit attribute word per metatile: behavior and layer type. */
  attributesBase64: z.string(),
  metatileCount: z.number().int().nonnegative(),
  isCompressed: z.boolean(),
  isSecondary: z.boolean(),
  animationCallback: z.number().int().nonnegative(),
  /**
   * How the catalog identifies this tileset — a hex address, or a symbol.
   *
   * The handle everything that selects or compares a tileset uses, so the
   * picker works the same on both backends. `address` below stays the ROM's
   * own fact.
   */
  key: z.string(),
  /** `gTileset_ExampleTown`, or empty for a ROM, which names nothing. */
  symbol: z.string(),
  /** Where the tileset header lives, so the viewer can name what it is showing. */
  address: z.number().int().nonnegative(),
  /** Maps that load this tileset. Editing a metatile reaches every one of them. */
  sharedByMapCount: z.number().int().nonnegative()
})

/**
 * The region map: a graphical background and a semantic MAPSEC grid.
 *
 * The two halves are independent in the ROM — the artwork never consults the
 * grid and the cursor never consults the artwork — so either may be null while
 * the other is shown. Blobs cross the boundary as base64 like tilesets do.
 */
export const regionMapGraphicsSchema = z.object({
  /** 8bpp pixels, 64 bytes per tile, indices into BG palette memory. */
  tilesBase64: z.string(),
  tileCount: z.number().int().nonnegative(),
  /** One byte per entry: a plain tile id, no flip or palette bits. */
  tilemapBase64: z.string(),
  tilemapWidth: z.number().int().positive(),
  tilemapHeight: z.number().int().positive(),
  /** Raw little-endian BGR555 pairs. */
  paletteBase64: z.string(),
  /** Absolute BG palette index of the palette's first colour. */
  paletteBaseIndex: z.number().int().nonnegative()
})

export const regionMapLayoutSchema = z.object({
  /** One MAPSEC id per cell, row-major. */
  gridBase64: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Background tiles between the screen origin and cell (0, 0). */
  cursorOffsetX: z.number().int().nonnegative(),
  cursorOffsetY: z.number().int().nonnegative()
})

export const regionMapSectionSummarySchema = z.object({
  id: z.number().int().nonnegative(),
  /** Display name; may legitimately be empty. */
  name: z.string(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  /**
   * False when nobody has given this section a place yet.
   *
   * Always true for a ROM, whose table has four bytes per section and no way
   * to say "none". A project can omit the rectangle, and does for every map an
   * import brings across — so the four numbers above are zeroes that mean
   * nothing, and this is the field that says so. Without it they read as a
   * position in the map's top-left corner.
   */
  declaresRectangle: z.boolean()
})

export const regionMapSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  graphics: regionMapGraphicsSchema.nullable(),
  layout: regionMapLayoutSchema.nullable(),
  /** MAPSEC metadata, indexed by id; unresolvable entries are absent. */
  sections: z.array(regionMapSectionSummarySchema),
  issues: z.array(mapDiagnosticSchema)
})

export type RegionMapGraphicsPayload = z.infer<typeof regionMapGraphicsSchema>
export type RegionMapLayoutPayload = z.infer<typeof regionMapLayoutSchema>
export type RegionMapSectionSummary = z.infer<typeof regionMapSectionSummarySchema>
export type RegionMapPayload = z.infer<typeof regionMapSchema>

/** A validator finding. Severity decides whether it blocks a write. */
export const tilesetDiagnosticSchema = z.object({
  severity: z.enum(['hardware', 'format', 'convention', 'advisory']),
  code: z.string(),
  message: z.string(),
  /** Why the hardware or the format cares. */
  reason: z.string(),
  where: z.string()
})

export const tilesetEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** Which half of the map's pair the edit addresses. */
  tileset: z.enum(['primary', 'secondary']),
  edit: z.discriminatedUnion('target', [
    z.object({
      target: z.literal('metatile'),
      /** Index within the chosen tileset, not the combined id space. */
      index: z.number().int().nonnegative(),
      entries: z
        .array(
          z.object({
            slot: z.number().int().min(0).max(7),
            tileId: z.number().int().min(0).max(0x3ff),
            palette: z.number().int().min(0).max(15),
            flipHorizontal: z.boolean(),
            flipVertical: z.boolean()
          })
        )
        .max(8),
      behavior: z.number().int().min(0).max(0xff).optional(),
      layerType: z.number().int().min(0).max(0xf).optional()
    }),
    z.object({
      target: z.literal('tile'),
      /** Absolute tile id across the pair, as a metatile entry names it. */
      tileId: z.number().int().min(0).max(0x3ff),
      /** 64 palette indices, row-major, each 0-15. */
      pixels: z.array(z.number().int().min(0).max(15)).length(64)
    }),
    z.object({
      target: z.literal('colour'),
      paletteBank: z.number().int().min(0).max(15),
      index: z.number().int().min(0).max(15),
      /** BGR555. */
      color: z.number().int().min(0).max(0xffff)
    })
  ]),
  /** Required when more than one map loads the tileset. */
  acceptShared: z.boolean()
})

/** Where an import may be placed, measured across every map that shares the tileset. */
export const tilesetCapacitySchema = z.object({
  tilesetAddress: z.number().int().nonnegative(),
  mapsUsing: z.number().int().nonnegative(),
  metatileCount: z.number().int().nonnegative(),
  metatileBase: z.number().int().nonnegative(),
  tileCount: z.number().int().nonnegative(),
  isCompressed: z.boolean(),
  freeTileRuns: z.array(z.object({ start: z.number().int(), length: z.number().int() })),
  freeMetatileRuns: z.array(z.object({ start: z.number().int(), length: z.number().int() })),
  freePaletteBanks: z.array(z.number().int())
})
export type TilesetCapacity = z.infer<typeof tilesetCapacitySchema>

export const tilesetCapacityRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  tileset: z.enum(['primary', 'secondary'])
})

/**
 * What each painted block of a tileset is, for the map editor's Understanding
 * view: its material, its role inside that material and what a player can do
 * there. `source` says whether the answers are the verified retail table or
 * learned live from the maps that load the tileset.
 */
export const tilesetSenseSchema = z.object({
  /** Tileset identity on either backend: a hex address on a ROM, a symbol on a project. */
  key: z.string(),
  source: z.enum(['verified', 'learned']),
  /** Blocks answered from the verified table (all of them when verified; the unchanged ones of a reworked copy otherwise). */
  inherited: z.number().int().nonnegative(),
  materials: z.array(z.object({ name: z.string(), color: z.string() })),
  tiles: z.array(
    z.object({
      id: z.number().int().nonnegative(),
      material: z.number().int().nonnegative(),
      role: z.string(),
      tree: z.string(),
      tag: z.string(),
      /** Water a player surfs on. Optional: readings from before it existed lack it. */
      surf: z.boolean().optional(),
      /** A tree or cliff piece, blocked whatever the maps say. Optional: older readings lack it. */
      wall: z.boolean().optional(),
      uses: z.number().nonnegative(),
      walk: z.number().min(0).max(1),
      collision: z.number().int().min(0).max(3),
      elevation: z.number().int().min(0).max(15),
      /** Per side (N S W E NW NE SW SE): [material, times]; -1 is outside the tileset. */
      neighbours: z.array(z.array(z.tuple([z.number().int(), z.number().nonnegative()])))
    })
  ),
  mapsRead: z.number().int().nonnegative(),
  cellsRead: z.number().int().nonnegative(),
  /** Tile-to-tile joins: [left, right, times] and [above, below, times]. */
  pairs: z.object({
    right: z.array(z.tuple([z.number().int(), z.number().int(), z.number().nonnegative()])),
    down: z.array(z.tuple([z.number().int(), z.number().int(), z.number().nonnegative()])),
    /**
     * The diagonals: [above-left, below-right, times], [above-right,
     * below-left, times]. Optional: the coast reads joins by them when given.
     */
    downRight: z
      .array(z.tuple([z.number().int(), z.number().int(), z.number().nonnegative()]))
      .optional(),
    downLeft: z
      .array(z.tuple([z.number().int(), z.number().int(), z.number().nonnegative()]))
      .optional()
  }),
  /**
   * Placements by which of the eight neighbours are the block's own material:
   * [block, mask (bit k = side k, N S W E NW NE SW SE), times]. Optional:
   * readings from before it existed lack it, and the brush then does without.
   */
  contexts: z
    .array(z.tuple([z.number().int(), z.number().int().min(0).max(255), z.number().nonnegative()]))
    .optional()
})
export type TilesetSense = z.infer<typeof tilesetSenseSchema>

export const mapTileSenseSchema = z.object({
  primary: tilesetSenseSchema.nullable(),
  secondary: tilesetSenseSchema.nullable()
})
export type MapTileSense = z.infer<typeof mapTileSenseSchema>

export const mapTileSenseRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})

/**
 * Rough joins: squares whose cliff or coast piece has a join (water-aware,
 * eight sides) the document's other maps on the tileset draw too rarely.
 */
export const mapRoughJoinsSchema = z.object({
  squares: z.array(z.number().int().nonnegative())
})
export type MapRoughJoins = z.infer<typeof mapRoughJoinsSchema>

const paintCatalogIdSchema = z.number().int().min(0).max(511)
export const paintCatalogSchema = z.array(z.object({
  cls: z.string(),
  family: z.string(),
  part: z.string(),
  name: z.string(),
  tierQuads: z.array(z.string()).length(4),
  phaseCol: z.number().int().min(-1).max(511),
  phaseRow: z.number().int().min(-1).max(511),
  role: z.number().int().min(-1).max(511),
  canon: paintCatalogIdSchema,
  background: z.string(),
  sameTopLayerAs: z.array(paintCatalogIdSchema).max(512),
  tlLipN: z.boolean(),
  status: z.string()
})).length(512)

/** A project-owned primary tileset catalog and the layouts used to learn placement. */
export const paintSolverMapsSchema = z.object({
  catalog: paintCatalogSchema,
  skip: z.string(),
  maps: z.array(
    z.object({
      name: z.string(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      blocksBase64: z.string()
    })
  )
})
export type PaintSolverMaps = z.infer<typeof paintSolverMapsSchema>

/**
 * Land a player cannot walk to (`findReach`): areas that need Surf, and areas
 * nothing reaches, each at least `REACH_MIN_AREA` squares, largest first.
 * `wallsCutOff` is how many such areas blocking the walkable trees and cliffs
 * would make out of ground walked to now.
 */
export const mapReachReportSchema = z.object({
  areas: z.array(
    z.object({
      kind: z.enum(['surf', 'none']),
      squares: z.array(z.number().int().nonnegative())
    })
  ),
  wallsCutOff: z.number().int().nonnegative(),
  /** The squares of those areas, for the editor to watch once Block has sealed them. */
  wallsCutOffSquares: z.array(z.number().int().nonnegative()),
  /** Nothing leads onto the map yet, so it was walked from its largest stretch of ground. */
  fromLargestGround: z.boolean()
})
export type MapReachReport = z.infer<typeof mapReachReportSchema>

export const mapReachRequestSchema = mapTileSenseRequestSchema.extend({
  /** Squares Block cut off: their areas are reported whatever their size. */
  watch: z.array(z.number().int().nonnegative()).optional()
})

/** A cell the map editor holds unapplied, laid over the grid before reading heights. */
const heightsPendingCellSchema = z.object({
  index: z.number().int().nonnegative(),
  metatileId: z.number().int().nonnegative(),
  collision: z.number().int().min(0).max(3),
  elevation: z.number().int().min(0).max(15)
})

export const mapHeightsRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** The editor's unapplied paint: heights are read from the map as shown. */
  pending: z.array(heightsPendingCellSchema).optional(),
  /**
   * The document version the editor shows. What Heights learned is kept per
   * map and learned again only when this changes (a commit, an undo).
   */
  revision: z.number().int().optional()
})
export type MapHeightsRequest = z.infer<typeof mapHeightsRequestSchema>

/**
 * A map read as terraces, for the Heights view: a level per square (row
 * major), which squares hold cliff and stairs, which existing cliff Heights
 * will not redraw (it could not read it), the clusters it could not read
 * and where to ask about them, and the person's stored answers.
 */
export const mapHeightsSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  levels: z.array(z.number().int()),
  cliff: z.array(z.number().int().min(0).max(1)),
  stairs: z.array(z.number().int().min(0).max(1)),
  locked: z.array(z.number().int().min(0).max(1)),
  /** Trees and rocks: a level change may run through them unseen, so no contour is drawn between two. */
  keeper: z.array(z.number().int().min(0).max(1)),
  ambiguities: z.array(
    z.object({
      kind: z.string(),
      note: z.string(),
      squares: z.array(z.number().int().nonnegative()),
      ask: z.object({ at: z.number().int().nonnegative(), axis: z.enum(['ns', 'we']) }).optional()
    })
  ),
  answers: z.array(
    z.object({ x: z.number().int(), y: z.number().int(), high: z.enum(['N', 'S', 'W', 'E']) })
  )
})
export type MapHeights = z.infer<typeof mapHeightsSchema>

export const mapHeightsGestureRequestSchema = mapHeightsRequestSchema.extend({
  gesture: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('raise'),
      /** Every square the stroke covers. */
      squares: z.array(z.number().int().nonnegative()),
      /** Where the stroke began: its level, one up, is the terrace drawn. */
      start: z.number().int().nonnegative()
    }),
    z.object({
      kind: z.literal('lower'),
      squares: z.array(z.number().int().nonnegative()),
      start: z.number().int().nonnegative()
    }),
    z.object({ kind: z.literal('stairs'), at: z.number().int().nonnegative() })
  ])
})
export type MapHeightsGestureRequest = z.infer<typeof mapHeightsGestureRequestSchema>

/**
 * The cells one Heights gesture changes (blocks with walls-only permissions)
 * and what it could not draw well, for the canvas to outline. Applied through
 * the ordinary paint path, so undo removes cliffs and permissions together.
 */
export const mapHeightsGestureSchema = z.object({
  cells: z.array(heightsPendingCellSchema),
  problems: z.array(
    z.object({
      kind: z.string(),
      note: z.string(),
      squares: z.array(z.number().int().nonnegative())
    })
  )
})
export type MapHeightsGesture = z.infer<typeof mapHeightsGestureSchema>

/** A person's answer for an ambiguous cliff; `high: null` forgets the answer there. */
export const mapHeightsSettleRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  high: z.enum(['N', 'S', 'W', 'E']).nullable(),
  pending: z.array(heightsPendingCellSchema).optional(),
  revision: z.number().int().optional(),
  /** What the history calls it: "Settled cliff side on Example Route". */
  title: z.string().max(200).optional()
})
export type MapHeightsSettleRequest = z.infer<typeof mapHeightsSettleRequestSchema>

export const tilesetImportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  tileset: z.enum(['primary', 'secondary']),
  /** Local index of the first tile to overwrite. */
  tileBase: z.number().int().nonnegative(),
  /** Local index of the first metatile to overwrite. */
  metatileBase: z.number().int().nonnegative(),
  /** Absolute palette bank the imported banks start at. */
  paletteBase: z.number().int().min(0).max(15),
  /** 4bpp tiles, base64. */
  tilesBase64: z.string(),
  /** Imported palette banks, sixteen colours each, base64 little-endian. */
  palettesBase64: z.string(),
  /** One entry per imported tile position, row-major. */
  entries: z.array(
    z.object({
      tileId: z.number().int().nonnegative(),
      palette: z.number().int().min(0).max(15),
      flipHorizontal: z.boolean(),
      flipVertical: z.boolean()
    })
  ),
  tilesWide: z.number().int().positive(),
  tilesTall: z.number().int().positive(),
  acceptShared: z.boolean()
})
export type TilesetImportRequest = z.infer<typeof tilesetImportRequestSchema>

/** A map drawn small, for a list. */
export const mapThumbnailRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  maxSize: z.number().int().min(8).max(512)
})

export const mapThumbnailSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** PNG data URL, or empty when unavailable. */
  imageUrl: z.string(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative()
})
export type MapThumbnail = z.infer<typeof mapThumbnailSchema>

/** Renders one map's tiles at full resolution and saves it as PNG. */
export const mapExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type MapExportRequest = z.infer<typeof mapExportRequestSchema>

export const mapExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type MapExportFileResult = z.infer<typeof mapExportFileSchema>

export const regionSectionEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  sectionId: z.number().int().min(0).max(0xff),
  x: z.number().int().min(0).max(0xff),
  y: z.number().int().min(0).max(0xff),
  width: z.number().int().min(0).max(0xff),
  height: z.number().int().min(0).max(0xff)
})
export type RegionSectionEditRequest = z.infer<typeof regionSectionEditRequestSchema>

/**
 * Renaming a place.
 *
 * The name is a pointer to encoded text, and 7 of Emerald's 213 sections share
 * one — eleven share the word UNDERWATER — so the scope is not a detail. Use
 * the lossless `{XX}` escape form, matching what the reader returns.
 */
export const regionSectionRenameRequestSchema = z.object({
  sessionId: z.string().uuid(),
  sectionId: z.number().int().min(0).max(0xff),
  name: z.string().min(1).max(64),
  /** `this-one` gives the section a private name; `all-sharing` renames them together. */
  scope: z.enum(['this-one', 'all-sharing'])
})
export type RegionSectionRenameRequest = z.infer<typeof regionSectionRenameRequestSchema>

/** A rename, with what it touched besides the section that was asked for. */
export const regionSectionRenamePreviewSchema = changeSetPreviewSchema.extend({
  /** Section ids sharing this name's storage, the renamed one included. */
  sharedWith: z.array(z.number().int().nonnegative()),
  /** True when the new name is longer than anything vanilla draws. */
  longerThanVanilla: z.boolean()
})
export type RegionSectionRenamePreview = z.infer<typeof regionSectionRenamePreviewSchema>

/** A saved rectangle of map cells, stamped by name. */
export const mapPrefabSchema = z.object({
  name: z.string().min(1).max(60),
  width: z.number().int().positive().max(64),
  height: z.number().int().positive().max(64),
  cells: z.array(
    z.object({
      metatileId: z.number().int().nonnegative().optional(),
      collision: z.number().int().nonnegative().optional(),
      elevation: z.number().int().nonnegative().optional()
    })
  ),
  /**
   * What it was lifted from. Metatile ids mean different things under a
   * different pair, so stamping one elsewhere is reported rather than refused.
   */
  primaryTileset: z.number().int().nonnegative(),
  secondaryTileset: z.number().int().nonnegative()
})
export type MapPrefab = z.infer<typeof mapPrefabSchema>

export const savePrefabRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** Null removes the prefab of that name. */
  prefab: mapPrefabSchema.nullable(),
  name: z.string().min(1).max(60)
})
export type SavePrefabRequest = z.infer<typeof savePrefabRequestSchema>

/** One place the player wakes up after a whiteout, or arrives at when flying. */
export const healLocationSchema = z.object({
  index: z.number().int().nonnegative(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** The map's name, so the panel can say where rather than which numbers. */
  mapName: z.string(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative()
})
export type HealLocationSummary = z.infer<typeof healLocationSchema>

/**
 * Moving where the player wakes up.
 *
 * Six bytes over an existing record. Adding one is not offered: the table's
 * length is a compile-time constant in the shipped code, so growing it means
 * patching instructions rather than data.
 */
export const healLocationEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  index: z.number().int().nonnegative(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  x: z.number().int().min(0).max(0xffff),
  y: z.number().int().min(0).max(0xffff)
})
export type HealLocationEditRequest = z.infer<typeof healLocationEditRequestSchema>

export const healLocationEditPreviewSchema = changeSetPreviewSchema.extend({
  /** True when the tile is outside the destination map. Reported, not refused. */
  outsideMap: z.boolean()
})
export type HealLocationEditPreview = z.infer<typeof healLocationEditPreviewSchema>

/** One block this map treats differently from the rest of the game. */
export const permissionFindingSchema = z.object({
  metatileId: z.number().int().nonnegative(),
  /** What the rest of the game gives this block. */
  expected: z.number().int().nonnegative(),
  /** What this map gives it, on the cells that disagree. */
  found: z.number().int().nonnegative(),
  /** How one-sided the evidence is, 0 to 1. */
  share: z.number(),
  /** How many painted cells across the ROM that rests on. */
  samples: z.number().int().nonnegative(),
  cells: z.number().int().nonnegative(),
  examples: z.array(z.object({ x: z.number().int(), y: z.number().int() }))
})
export type PermissionFindingView = z.infer<typeof permissionFindingSchema>

/**
 * Where a map's permissions disagree with the game's own habits.
 *
 * Read-only. The disagreements are not all mistakes — the plain ground block is
 * walkable in 96% of its uses and the rest are deliberate invisible walls — so
 * this reports and leaves the judgement where it belongs.
 */
export const permissionAuditSchema = z.object({
  findings: z.array(permissionFindingSchema),
  unknownCells: z.number().int().nonnegative(),
  ambiguousCells: z.number().int().nonnegative(),
  checkedCells: z.number().int().nonnegative(),
  /** How much of the world the answers rest on, for saying so out loud. */
  learnedFromMaps: z.number().int().nonnegative(),
  learnedFromCells: z.number().int().nonnegative()
})
export type PermissionAuditView = z.infer<typeof permissionAuditSchema>

export const regionCellEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  edits: z
    .array(
      z.object({
        x: z.number().int().nonnegative(),
        y: z.number().int().nonnegative(),
        sectionId: z.number().int().min(0).max(0xff)
      })
    )
    .min(1)
    .max(4096)
})
export type RegionCellEditRequest = z.infer<typeof regionCellEditRequestSchema>

/**
 * Replacing the region map's graphical background wholesale.
 *
 * Carries the import pipeline's output rather than an image: quantization,
 * palette fitting, and deduplication all happen in the renderer where the
 * decoded pixels already live, so what crosses IPC is the proposal the user
 * was shown a preview of.
 *
 * Pixels are *local* indices into `palette`. The main process rebases them onto
 * the absolute BG palette window the profile names, which is the one
 * translation this format needs.
 */
export const regionMapImportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** 8bpp pixels, 64 per tile, as indices into `palette`. */
  tiles: z.array(z.number().int().min(0).max(0xff)).max(256 * 64),
  /** One byte per cell of the imported block, row-major. */
  tilemap: z.array(z.number().int().min(0).max(0xff)).max(64 * 64),
  tilemapWidth: z.number().int().positive().max(64),
  tilemapHeight: z.number().int().positive().max(64),
  palette: z.array(z.number().int().min(0).max(0x7fff)).max(256),
  /** Where the block's top-left tile lands in the affine screen. */
  originX: z.number().int().min(0).max(63),
  originY: z.number().int().min(0).max(63),
  /** What every cell outside the block becomes. */
  fillTileId: z.number().int().min(0).max(0xff).optional()
})
export type RegionMapImportRequest = z.infer<typeof regionMapImportRequestSchema>

/** One LZ77 stream's re-encoding, and whether it fits where it came from. */
export const streamFitSchema = z.object({
  changed: z.boolean(),
  encoded: z.number().int().nonnegative(),
  span: z.number().int().nonnegative().nullable(),
  /** Bytes needed beyond the span. Zero when it fits. */
  shortfall: z.number().int().nonnegative()
})
export type StreamFitPayload = z.infer<typeof streamFitSchema>

/**
 * Editing the region map's artwork in place, rather than replacing it.
 *
 * Batched, because both graphics streams are LZ77: a change anywhere re-encodes
 * the whole stream, so a stroke of thirty cells costs exactly what one cell
 * costs and should be one reviewable change rather than thirty.
 */
export const regionMapEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  edits: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('cell'),
          x: z.number().int().min(0).max(63),
          y: z.number().int().min(0).max(63),
          tileId: z.number().int().min(0).max(0xff)
        }),
        z.object({
          kind: z.literal('colour'),
          index: z.number().int().min(0).max(255),
          color: z.number().int().min(0).max(0x7fff)
        })
      ])
    )
    .min(1)
    // Every cell of the screen plus every colour of the palette: a shift moves
    // nearly the whole tilemap at once, and it arrives as one batch.
    .max(64 * 64 + 256)
})
export type RegionMapEditRequest = z.infer<typeof regionMapEditRequestSchema>

export const regionMapImportResultSchema = z.object({
  status: z.enum(['blocked', 'ready']),
  diagnostics: z.array(tilesetDiagnosticSchema),
  tiles: streamFitSchema,
  tilemap: streamFitSchema,
  changedColors: z.number().int().nonnegative(),
  preview: changeSetPreviewSchema.nullable()
})
export type RegionMapImportResult = z.infer<typeof regionMapImportResultSchema>

/**
 * Importing the region map background from another .gba.
 *
 * The donor is chosen in a native dialog and read through the same profile
 * matching and anchored readers as the open ROM, so the transfer is exact or
 * refused — no quantization or palette fitting is involved. Only artwork
 * moves; the MAPSEC grid the cursor reads stays as it is, and `notes` say how
 * the donor's semantic half compares so that choice is an informed one.
 */
export const regionMapRomImportResultSchema = z.object({
  status: z.enum(['cancelled', 'unavailable', 'blocked', 'ready']),
  /** Why nothing was staged, when cancelled or unavailable. */
  reason: z.string(),
  fileName: z.string(),
  /** The donor background, so the panel can draw what would replace the art. */
  donor: regionMapGraphicsSchema.nullable(),
  notes: z.array(z.string()),
  diagnostics: z.array(tilesetDiagnosticSchema),
  tiles: streamFitSchema.nullable(),
  tilemap: streamFitSchema.nullable(),
  changedColors: z.number().int().nonnegative(),
  preview: changeSetPreviewSchema.nullable()
})
export type RegionMapRomImportResult = z.infer<typeof regionMapRomImportResultSchema>

/** Saves the region map background as a portable zip bundle. */
export const regionMapExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string()
})
export type RegionMapExportFileResult = z.infer<typeof regionMapExportFileSchema>

/** Visual resources that make up Emerald's runtime title scene. */
export const titleScreenAssetIdSchema = z.enum([
  'pokemon-logo',
  'rayquaza',
  'clouds',
  'emerald-version',
  'press-start',
  'logo-shine'
])
export type TitleScreenAssetId = z.infer<typeof titleScreenAssetIdSchema>

export const titleScreenPaletteIdSchema = z.enum(['backgrounds', 'version', 'prompt'])
export type TitleScreenPaletteId = z.infer<typeof titleScreenPaletteIdSchema>

export const titleScreenSourceSchema = z.object({
  offset: z.number().int().nonnegative(),
  length: z.number().int().positive(),
  compressed: z.boolean(),
  /** Stored-pointer sites that let a growing stream be relocated safely. */
  ownerOffsets: z.array(z.number().int().nonnegative())
})

export const titleScreenPaletteSchema = z.object({
  id: titleScreenPaletteIdSchema,
  label: z.string(),
  colorsBase64: z.string(),
  colorCount: z.number().int().positive().max(256),
  source: titleScreenSourceSchema
})
export type TitleScreenPalettePayload = z.infer<typeof titleScreenPaletteSchema>

export const titleScreenAssetSchema = z.object({
  id: titleScreenAssetIdSchema,
  label: z.string(),
  kind: z.enum(['affine-bg', 'text-bg', 'sprite-sheet', 'window-mask']),
  bitsPerPixel: z.union([z.literal(4), z.literal(8)]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  tileCount: z.number().int().positive(),
  maxTiles: z.number().int().positive(),
  tilesBase64: z.string(),
  tilemapBase64: z.string().nullable(),
  tilemapWidth: z.number().int().nonnegative(),
  tilemapHeight: z.number().int().nonnegative(),
  paletteId: titleScreenPaletteIdSchema,
  /** Absolute palette index used by the first local colour for this layer. */
  paletteBaseIndex: z.number().int().nonnegative().max(255),
  tilesSource: titleScreenSourceSchema,
  tilemapSource: titleScreenSourceSchema.nullable()
})
export type TitleScreenAssetPayload = z.infer<typeof titleScreenAssetSchema>

export const titleScreenSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  profileId: z.string().nullable(),
  /** Absent on older payloads; current readers always state their backend. */
  backend: z.enum(['rom', 'project']).optional(),
  /**
   * Source truth for a project title screen. ROM payloads leave this empty:
   * their equivalent evidence is the offset/owner metadata on each asset.
   */
  sourceFiles: z
    .array(
      z.object({
        path: z.string().min(1),
        role: z.enum(['authoritative', 'generated']),
        generatedFrom: z.string().nullable(),
        generatedBy: z.string().nullable(),
        declaredBy: z.array(z.string())
      })
    )
    .optional(),
  assets: z.array(titleScreenAssetSchema),
  palettes: z.array(titleScreenPaletteSchema),
  issues: z.array(mapDiagnosticSchema)
})
export type TitleScreenPayload = z.infer<typeof titleScreenSchema>

/**
 * A batched direct-ROM title-screen draft.
 *
 * Tiny edits stay semantic so the main process can bound-check them. Image
 * import carries already-indexed GBA bytes as base64, matching the preview the
 * renderer showed without paying JSON validation cost for tens of thousands
 * of individual byte values.
 */
export const titleScreenEditSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('tile-pixel'),
    assetId: titleScreenAssetIdSchema,
    tileId: z.number().int().nonnegative().max(511),
    x: z.number().int().min(0).max(7),
    y: z.number().int().min(0).max(7),
    paletteIndex: z.number().int().min(0).max(255)
  }),
  z.object({
    kind: z.literal('tilemap-cell'),
    assetId: titleScreenAssetIdSchema,
    x: z.number().int().min(0).max(31),
    y: z.number().int().min(0).max(31),
    entry: z.number().int().min(0).max(0xffff)
  }),
  z.object({
    kind: z.literal('palette-colour'),
    paletteId: titleScreenPaletteIdSchema,
    index: z.number().int().min(0).max(255),
    color: z.number().int().min(0).max(0x7fff)
  }),
  z.object({
    kind: z.literal('replace-asset'),
    assetId: titleScreenAssetIdSchema,
    tilesBase64: z.string().max(128 * 1024),
    tilemapBase64: z
      .string()
      .max(16 * 1024)
      .nullable(),
    /** Replacement for the asset's complete shared palette, if any. */
    paletteBase64: z.string().max(2048).nullable()
  })
])
export type TitleScreenEdit = z.infer<typeof titleScreenEditSchema>

export const titleScreenEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  edits: z.array(titleScreenEditSchema).min(1).max(8192)
})
export type TitleScreenEditRequest = z.infer<typeof titleScreenEditRequestSchema>

/**
 * One battle-move background layer: the same 4bpp-tiles + 16-bit-tilemap +
 * palette shape as a title-screen text asset, but always exactly this one
 * kind, so there is no `kind`/`bitsPerPixel` variant to carry. Read-only —
 * there is no edit-request schema, since this is a viewer, not an editor.
 */
export const battleBackgroundIssueSchema = z.object({
  symbol: z.string(),
  detail: z.string()
})

export const battleBackgroundEntrySchema = z.object({
  id: z.number().int().nonnegative(),
  symbol: z.string(),
  label: z.string(),
  usedByMoves: z.array(z.string()),
  tilesBase64: z.string(),
  tilemapBase64: z.string(),
  tilemapWidth: z.number().int().positive(),
  tilemapHeight: z.number().int().positive(),
  paletteBase64: z.string(),
  backend: z.enum(['rom', 'project']).optional(),
  sheetWidth: z.number().int().positive().optional(),
  sheetHeight: z.number().int().positive().optional(),
  sourceFiles: z
    .array(
      z.object({
        path: z.string(),
        role: z.string(),
        declaredBy: z.string(),
        sharedWithIds: z.array(z.number().int().nonnegative()).optional()
      })
    )
    .optional()
})
export type BattleBackgroundEntryPayload = z.infer<typeof battleBackgroundEntrySchema>

export const battleBackgroundsSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  backend: z.enum(['rom', 'project']).optional(),
  backgrounds: z.array(battleBackgroundEntrySchema),
  issues: z.array(battleBackgroundIssueSchema)
})
export type BattleBackgroundsPayload = z.infer<typeof battleBackgroundsSchema>

export const battleBackgroundEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  id: z.number().int().nonnegative(),
  edit: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('sheet'),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      indicesBase64: z.string()
    }),
    z.object({ kind: z.literal('tilemap'), tilemapBase64: z.string() }),
    z.object({ kind: z.literal('palette'), paletteBase64: z.string() })
  ]),
  acceptShared: z.boolean().default(false)
})
export type BattleBackgroundEditRequest = z.infer<typeof battleBackgroundEditRequestSchema>

/** The three named phases of the stock title-screen animation timeline. */
export const titleScreenSceneIdSchema = z.enum(['logo-shine', 'version-drop', 'final-loop'])
export type TitleScreenSceneId = z.infer<typeof titleScreenSceneIdSchema>

/**
 * Renders one named phase at a caller-chosen frame, with any unapplied draft
 * edits layered on top of the live ROM art, and saves it as a 240x160 PNG.
 */
export const titleSceneExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  scene: titleScreenSceneIdSchema,
  frame: z.number().int().nonnegative().max(100_000),
  edits: z.array(titleScreenEditSchema).max(8192)
})
export type TitleSceneExportRequest = z.infer<typeof titleSceneExportRequestSchema>

export const titleSceneExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  scene: titleScreenSceneIdSchema
})
export type TitleSceneExportFileResult = z.infer<typeof titleSceneExportFileSchema>

/**
 * Saves one title asset's currently loaded art — including any unsaved draft
 * edits, since the renderer composes the pixels — at its native exact size,
 * the same size the per-asset "Choose exact-size image…" importer accepts.
 * Reusable straight into another ROM's title screen through that same tool.
 */
export const titleAssetExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  assetId: titleScreenAssetIdSchema,
  label: z.string().min(1).max(160),
  width: z.number().int().positive().max(512),
  height: z.number().int().positive().max(512),
  rgbaBase64: z.string().max(2 * 1024 * 1024)
})
export type TitleAssetExportRequest = z.infer<typeof titleAssetExportRequestSchema>

export const titleAssetExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  assetId: titleScreenAssetIdSchema
})
export type TitleAssetExportFileResult = z.infer<typeof titleAssetExportFileSchema>

export const titleScreenStreamResultSchema = z.object({
  assetId: titleScreenAssetIdSchema.nullable(),
  part: z.enum(['tiles', 'tilemap', 'palette']),
  changed: z.boolean(),
  encoded: z.number().int().nonnegative(),
  originalSpan: z.number().int().nonnegative(),
  destinationOffset: z.number().int().nonnegative(),
  strategy: z.enum(['unchanged', 'in-place', 'relocated', 'source-file'])
})

export const titleScreenEditResultSchema = z.object({
  status: z.enum(['blocked', 'ready']),
  diagnostics: z.array(tilesetDiagnosticSchema),
  streams: z.array(titleScreenStreamResultSchema),
  preview: changeSetPreviewSchema.nullable()
})
export type TitleScreenEditResult = z.infer<typeof titleScreenEditResultSchema>

export const layoutAssignmentRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** One-based index into the layout table. */
  layoutId: z.number().int().positive()
})
export type LayoutAssignmentRequest = z.infer<typeof layoutAssignmentRequestSchema>

/**
 * The corner or edge of a map that stays put when it is resized; the rest of
 * the change happens on the far side. `center` splits it, and an odd row or
 * column goes to the bottom or right edge, growing or cropping alike.
 */
export const mapResizeAnchorSchema = z.enum([
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right'
])
export type MapResizeAnchor = z.infer<typeof mapResizeAnchorSchema>

export const mapLayoutResizeRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** 4096 matches the implausibility bound `readGridAt` already refuses past. */
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  /** What newly added cells read. Absent fields default to metatile 0, walkable, ground. */
  fillMetatileId: z.number().int().min(0).max(0x03ff).optional(),
  fillCollision: z.number().int().min(0).max(3).optional(),
  fillElevation: z.number().int().min(0).max(15).optional(),
  /**
   * Required when this layout is shared with other maps, so resizing every one
   * of them at once is a deliberate act rather than a surprise.
   */
  acceptShared: z.boolean(),
  /**
   * Which part of the map stays where it is. Absent is the original behaviour —
   * the top-left corner stays and nothing else is checked — so a caller written
   * before anchors existed is unchanged. Any anchor, `top-left` included, also
   * moves every event, heal point and connection with the content and refuses a
   * crop that would leave one of them off the map.
   */
  anchor: mapResizeAnchorSchema.optional()
})
export type MapLayoutResizeRequest = z.infer<typeof mapLayoutResizeRequestSchema>

/** Adding one person, warp, sign, or trigger to a map that already has an event header. */
export const mapEventAddRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'warp', 'coord', 'background']),
  /**
   * Field values for the new record, by the same keys the field editor uses.
   * Anything omitted stays zero, which is a valid record for every kind.
   */
  values: z.record(z.string(), z.number().int()),
  /** Which background-event shape to write, when adding one of those. */
  bgKind: z.number().int().min(0).max(0xff).optional(),
  /** Required when the event bundle is shared, which is rare but possible. */
  acceptShared: z.boolean(),
  /**
   * Start the new record as a copy of this one, an index in the same array.
   *
   * Duplicating. `values` then overrides the copy — in practice its position.
   * Each backend copies its own record whole, so what a field list cannot
   * carry comes along too: a ROM's script pointer and sign-kind byte, a
   * project's script label and the constants exactly as the file spells them.
   * A person's identity is the one thing not copied — the ROM gives the copy
   * a free local id, and a project's `local_id` name is dropped, since a
   * `LOCALID_` constant names exactly one object.
   */
  copyOf: z.number().int().nonnegative().optional()
})
export type MapEventAddRequest = z.infer<typeof mapEventAddRequestSchema>

/**
 * Pointing an event at a script.
 *
 * Separate from `previewEventEdit` because a pointer is not an ordinary field:
 * any number is in range and almost every number is wrong, so the operation
 * decodes the address before writing it.
 */
export const eventScriptEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** A warp has no script, so it is not offered here. */
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative(),
  /** Zero means "no script", which is a real and meaningful value. */
  script: z.number().int().nonnegative().optional(),
  /**
   * The script to run, where scripts are named. A project's answer.
   *
   * The empty string means "run nothing", the same way `script: 0` does for a
   * ROM — a real value rather than an absent one.
   */
  label: z.string().optional()
})
export type EventScriptEditRequest = z.infer<typeof eventScriptEditRequestSchema>

/** Adding one level script to a map. Every map has a table, so this always grows one. */
export const mapScriptAddRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** Zero is the terminator and is refused; so are the two condition-table types. */
  type: z.number().int().min(1).max(0xff),
  /** The script the entry runs, where scripts are addressed. A ROM's answer. */
  pointer: z.number().int().nonnegative().optional(),
  /**
   * The script the entry runs, where scripts are named. A project's answer.
   *
   * Absent on a document that can author one means "write a new one and point
   * this at it" — the common case for a story beat, which has no script to
   * reuse because it does not exist yet.
   */
  label: z.string().optional(),
  acceptShared: z.boolean()
})
export type MapScriptAddRequest = z.infer<typeof mapScriptAddRequestSchema>

/** Joining one map to another. Creates the connection list when the map has none. */
export const mapConnectionAddRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** 1 south, 2 north, 3 west, 4 east, 5 dive, 6 emerge. */
  direction: z.number().int().min(1).max(6),
  /** Shift along the shared edge, in metatiles. Ignored for dive and emerge. */
  offset: z.number().int(),
  destinationGroup: z.number().int().nonnegative(),
  destinationNumber: z.number().int().nonnegative(),
  acceptShared: z.boolean(),
  /**
   * Write the far map's connection back in the same operation.
   *
   * A connection is one-directional in the data and two-directional to a
   * player, so both halves are written together or the map is inconsistent
   * with itself. False makes a one-way join on purpose.
   */
  mirror: z.boolean().default(true)
})
export type MapConnectionAddRequest = z.infer<typeof mapConnectionAddRequestSchema>

/**
 * Giving a map an encounter area it lacks.
 *
 * Only for maps that already have a row in the encounter table. A map with no
 * row needs the table itself lengthened, which is a different operation.
 */
export const encounterAreaAddRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['land', 'water', 'rockSmash', 'fishing']),
  encounterRate: z.number().int().min(0).max(255)
})
export type EncounterAreaAddRequest = z.infer<typeof encounterAreaAddRequestSchema>

/**
 * Giving a map its first row in the wild-encounter table.
 *
 * The table is global and every map reads it, so this moves 2,500 bytes and
 * rewrites thirteen references in the game's code. A row alone gives a map
 * nothing; areas are added to it separately.
 */
export const encounterEntryAddRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type EncounterEntryAddRequest = z.infer<typeof encounterEntryAddRequestSchema>

/**
 * Taking one person, sign, or trigger off a map.
 *
 * Warps are not offered. A warp is addressed from other maps by its position in
 * this array, so removing one silently redirects every door that pointed past
 * it — that needs an inbound sweep and a decision, not a delete button.
 */
export const mapEventRemoveRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'coord', 'background']),
  index: z.number().int().nonnegative(),
  /** Which background-event shape the record has, when removing one of those. */
  bgKind: z.number().int().min(0).max(0xff).optional(),
  acceptShared: z.boolean()
})
export type MapEventRemoveRequest = z.infer<typeof mapEventRemoveRequestSchema>

/** Taking one level script off a map. The table has no count, so this is the payload alone. */
export const mapScriptRemoveRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  acceptShared: z.boolean()
})
export type MapScriptRemoveRequest = z.infer<typeof mapScriptRemoveRequestSchema>

/**
 * Taking one kind of wild encounter off a map.
 *
 * One pointer set back to null. The map keeps its row in the encounter table —
 * a row with all four areas null is exactly what a freshly created one is.
 */
export const encounterAreaRemoveRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['land', 'water', 'rockSmash', 'fishing'])
})
export type EncounterAreaRemoveRequest = z.infer<typeof encounterAreaRemoveRequestSchema>

/**
 * Unjoining two maps.
 *
 * Removing the last connection leaves a **zero-count list** rather than nulling
 * the map header's pointer. `InitBackupMapLayoutConnections` clears
 * `sMapConnectionFlags` only *after* its `if (!mapHeader->connections) return`,
 * so a null pointer inherits the previous map's edge flags and can reach a null
 * dereference the shipped ROM does not guard.
 */
export const mapConnectionRemoveRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  acceptShared: z.boolean(),
  /** Break the far map's half in the same operation. */
  mirror: z.boolean().default(true)
})
export type MapConnectionRemoveRequest = z.infer<typeof mapConnectionRemoveRequestSchema>

/**
 * Taking a warp off a map.
 *
 * The only removal whose strategy is chosen rather than fixed, because a warp's
 * position in its array is its address from every map that leads there.
 */
export const mapWarpRemoveRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  acceptShared: z.boolean()
})
export type MapWarpRemoveRequest = z.infer<typeof mapWarpRemoveRequestSchema>

/**
 * Giving one map its own copy of a layout that several maps share.
 *
 * Claims a new id in `gMapLayouts`, which the table grows by one slot to
 * provide. Both of the map header's references to its layout move together —
 * the pointer at +0x00 and the `u16 mapLayoutId` at +0x12 — because the running
 * game resolves through the id and a neighbouring map reads the pointer.
 */
export const mapLayoutDetachRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type MapLayoutDetachRequest = z.infer<typeof mapLayoutDetachRequestSchema>

/** A detach, plus what it means for the maps that kept the original. */
export const layoutDetachPreviewSchema = changeSetPreviewSchema.extend({
  /** The id written into the map header, and the table's new length. */
  layoutId: z.number().int().positive(),
  /** Maps that still share the layout this one left. */
  stillSharing: z.array(z.object({ group: z.number().int(), number: z.number().int() }))
})
export type LayoutDetachPreview = z.infer<typeof layoutDetachPreviewSchema>

/**
 * One tileset a map could draw with.
 *
 * There is no tileset table in a Gen 3 ROM and no names in the image, so a
 * tileset is identified by its address and recognised by a map that uses it.
 * `usedByLabel` is that handle — "the one 0.9 uses" — because a bare pointer
 * asks the mapper to remember 68 hexadecimal numbers.
 */
export const tilesetCatalogEntrySchema = z.object({
  /**
   * How this tileset is identified, whichever kind of document it came from.
   *
   * A ROM has no name for a tileset — it has an address — and a project has no
   * address, only a symbol. Everything that selects, compares or keys a tileset
   * uses this; `address` and `symbol` are each a fact about one backend and
   * null on the other.
   */
  key: z.string(),
  /**
   * Where it lives, or null in a source project.
   *
   * Nullable rather than zero, so "no address" cannot be read as "address
   * zero" — the same rule `MapSummary.address` follows and for the same reason.
   */
  address: z.number().int().nonnegative().nullable(),
  /** `gTileset_ExampleTown`, or empty for a ROM, which names nothing. */
  symbol: z.string(),
  isSecondary: z.boolean(),
  isCompressed: z.boolean(),
  metatileCount: z.number().int().nonnegative(),
  /** Layouts naming it: the count that decides how far a change reaches. */
  layoutCount: z.number().int().nonnegative(),
  mapCount: z.number().int().nonnegative(),
  usedByLabel: z.string(),
  usedByName: z.string(),
  issues: z.array(z.string())
})
export type TilesetCatalogEntry = z.infer<typeof tilesetCatalogEntrySchema>

export const tilesetCatalogSchema = z.object({
  primary: z.array(tilesetCatalogEntrySchema),
  secondary: z.array(tilesetCatalogEntrySchema),
  issues: z.array(z.string())
})
export type TilesetCatalogResult = z.infer<typeof tilesetCatalogSchema>

export const tilesetCatalogRequestSchema = z.object({ sessionId: z.string().uuid() })
export type TilesetCatalogRequest = z.infer<typeof tilesetCatalogRequestSchema>

/** A metatile id the proposed pair of tilesets cannot supply. */
export const unavailableMetatileSchema = z.object({
  metatileId: z.number().int().nonnegative(),
  slot: z.enum(['primary', 'secondary']),
  localIndex: z.number().int().nonnegative(),
  cells: z.number().int().nonnegative(),
  firstX: z.number().int().nonnegative(),
  firstY: z.number().int().nonnegative()
})

/** What re-tiling would cost, measured against the map's own cells. */
export const tilesetSwapAnalysisSchema = z.object({
  cells: z.number().int().nonnegative(),
  primaryCells: z.number().int().nonnegative(),
  secondaryCells: z.number().int().nonnegative(),
  distinctPrimary: z.number().int().nonnegative(),
  distinctSecondary: z.number().int().nonnegative(),
  highestPrimaryLocal: z.number().int(),
  highestSecondaryLocal: z.number().int(),
  unavailable: z.array(unavailableMetatileSchema),
  unavailableCells: z.number().int().nonnegative()
})
export type TilesetSwapAnalysisPayload = z.infer<typeof tilesetSwapAnalysisSchema>

export const mapTilesetChangeRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /**
   * The catalog `key` to switch to. Absent leaves that half alone.
   *
   * A key rather than an address, because a project's tilesets have none.
   */
  primary: z.string().optional(),
  secondary: z.string().optional(),
  /**
   * Required when the layout serves more than one map, because tilesets belong
   * to the layout: every map on it is re-tiled together or none is.
   */
  acceptShared: z.boolean().optional()
})
export type MapTilesetChangeRequest = z.infer<typeof mapTilesetChangeRequestSchema>

/**
 * One thing an object event can be turned into, discovered from this ROM.
 *
 * Never a fixed table: the addresses that make a cut tree a cut tree are facts
 * about one build, so a recipe is built from the objects the open ROM already
 * has. `examples` is the evidence and belongs on screen beside the offer.
 */
export const eventRecipeSchema = z.object({
  id: z.string(),
  label: z.string(),
  /**
   * `generic` means one script serves every instance, so copying it is the
   * intended use. `duplicates-an-example` means the script names one particular
   * trainer, item or shop, and applying it makes a second of that exact thing.
   */
  reuse: z.enum(['generic', 'duplicates-an-example']),
  sharedBy: z.number().int().nonnegative(),
  examples: z.number().int().nonnegative(),
  exampleMap: z.string(),
  graphicsId: z.number().int().nonnegative(),
  script: z.number().int().nonnegative(),
  /** `temporary` is allocated per map; `manual` must be chosen by the author. */
  flagPolicy: z.enum(['temporary', 'none', 'manual'])
})
export type EventRecipeSummary = z.infer<typeof eventRecipeSchema>

export const eventRecipeListSchema = z.object({
  recipes: z.array(eventRecipeSchema),
  /** Temporary flags still free on the map being edited, and the ceiling. */
  temporaryFlagsFree: z.number().int().nonnegative(),
  temporaryFlagsTotal: z.number().int().nonnegative()
})
export type EventRecipeList = z.infer<typeof eventRecipeListSchema>

export const eventRecipeListRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type EventRecipeListRequest = z.infer<typeof eventRecipeListRequestSchema>

export const eventRecipeApplyRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /**
   * Which array the index is in.
   *
   * A sign and a coord trigger run a script exactly as a person does, and the
   * commonest thing anybody wants of either is to say something — so the
   * offers are the same offers. Optional, and `object` when it is not said, so
   * every existing caller means what it always meant.
   */
  kind: z.enum(['object', 'coord', 'background']).optional(),
  index: z.number().int().nonnegative(),
  recipeId: z.string()
})
export type EventRecipeApplyRequest = z.infer<typeof eventRecipeApplyRequestSchema>

export const eventRecipePreviewSchema = changeSetPreviewSchema.extend({
  label: z.string(),
  /** What it was before, so the change can be described rather than announced. */
  wasLabel: z.string(),
  /** The temporary flag it took, or null. */
  flagId: z.number().int().nonnegative().nullable(),
  needsFlag: z.boolean(),
  /** Something the author should know before applying. Never a refusal. */
  caution: z.string()
})
export type EventRecipePreview = z.infer<typeof eventRecipePreviewSchema>

/**
 * A behaviour that is written rather than copied.
 *
 * `eventRecipeSchema` covers what a ROM already contains — a cut tree is one
 * shared script. These are the things it cannot contain, because the sentence
 * and the item *are* the script.
 */
export const authoredRecipeSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** What the events list will call the result once it is applied. */
  becomes: z.string(),
  summary: z.string(),
  usesPermanentFlag: z.boolean(),
  /**
   * The event kinds this one makes sense of.
   *
   * A sign cannot notice the player and challenge them, so "Battles the
   * player" is not among a sign's offers; almost everything else is, because
   * a sign and a trigger run a script exactly as a person does. Empty or
   * absent means objects only, which is what every ROM recipe is today.
   */
  appliesTo: z.array(z.enum(['object', 'coord', 'background'])).default(['object']),
  parameters: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      /**
       * `text` is a ROM's `{XX}` dialogue, laid out by whoever writes it;
       * `paragraph` is one a project's poryscript `format()` fits to the box.
       */
      kind: z.enum(['text', 'paragraph', 'item', 'quantity', 'trainer']),
      note: z.string(),
      /**
       * The values this parameter accepts, when they are a known set.
       *
       * A ROM offers none: its items are numbers and the editor takes one. A
       * project knows every `ITEM_` and `TRAINER_` its own headers declare, so
       * it sends them and the field becomes a list of names rather than an id
       * somebody has to look up. Absent means "type it".
       *
       * `value` is written to the script; `label` is what a person recognises.
       * They differ for trainers, whose constant is fixed at creation while
       * the name on screen is renamed freely — so a list of constants alone
       * asks somebody to remember what they called `TRAINER_ROUTE1_WILLY`
       * before they renamed her.
       */
      choices: z.array(z.object({ value: z.string(), label: z.string() })).optional()
    })
  )
})
export type AuthoredRecipeSummary = z.infer<typeof authoredRecipeSchema>

export const authoredRecipeListSchema = z.object({
  recipes: z.array(authoredRecipeSchema),
  /**
   * Flags this ROM's own source declares unused.
   *
   * The only grade an automatic allocation will spend, so it is the number that
   * actually constrains authoring and belongs beside the offer.
   */
  spareFlags: z.number().int().nonnegative(),
  /**
   * How a `text` parameter is spelled. A ROM's is `{XX}` escapes, placed by
   * the author; a project's is poryscript source that the recipe wraps in
   * `format()`, so the build places the line breaks. Absent means a ROM.
   */
  textForm: z.enum(['escapes', 'format']).optional()
})
export type AuthoredRecipeList = z.infer<typeof authoredRecipeListSchema>

export const authoredRecipeApplyRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'coord', 'background']).optional(),
  index: z.number().int().nonnegative(),
  recipeId: z.string(),
  values: z.record(z.string(), z.union([z.string(), z.number()]))
})
export type AuthoredRecipeApplyRequest = z.infer<typeof authoredRecipeApplyRequestSchema>

export const authoredRecipePreviewSchema = changeSetPreviewSchema.extend({
  label: z.string(),
  /** What the recogniser calls the result — the promise, checked not assumed. */
  becameLabel: z.string(),
  scriptPointer: z.number().int().nonnegative(),
  flagId: z.number().int().nonnegative().nullable(),
  flagName: z.string(),
  flagsRemaining: z.number().int().nonnegative(),
  /** One line naming what was written, item included where there is one. */
  summary: z.string()
})
export type AuthoredRecipePreview = z.infer<typeof authoredRecipePreviewSchema>

/** Where a new map's layout comes from. */
export const newMapLayoutSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('share'),
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('copy'),
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative()
  }),
  z.object({
    kind: z.literal('blank'),
    /** Whose tilesets and border it borrows, and what it is filled with. */
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative(),
    width: z.number().int().positive().max(1024),
    height: z.number().int().positive().max(1024)
  })
])

export const mapCreateRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** Which group the map joins. Its number will be that group's next index. */
  group: z.number().int().nonnegative(),
  /**
   * What to call it. Required for a source project, ignored for a ROM.
   *
   * A ROM's new map *is* `(group, next index)` and needs nothing else; a
   * project needs a directory and a `MAP_` constant, and neither can be derived
   * from a position. Optional here rather than in a second request type,
   * because everything else about the operation is the same.
   */
  name: z.string().optional(),
  layout: newMapLayoutSchema,
  music: z.number().int().nonnegative().optional(),
  regionMapSectionId: z.number().int().nonnegative().optional(),
  /** An existing warp to send here, so the map can be walked to. */
  reachableFrom: z
    .object({
      group: z.number().int().nonnegative(),
      number: z.number().int().nonnegative(),
      warpIndex: z.number().int().nonnegative()
    })
    .nullish()
})
export type MapCreateRequestPayload = z.infer<typeof mapCreateRequestSchema>

export const mapCreatePreviewSchema = changeSetPreviewSchema.extend({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  layoutId: z.number().int().nonnegative(),
  /**
   * The layout's name where the document names layouts — a project's
   * `LAYOUT_SUNSET_HARBOUR` — and empty on a ROM, where `layoutId` is the
   * identity. A project has no layout number to give, so its `layoutId` is 0.
   */
  layoutName: z.string(),
  layoutIsPrivate: z.boolean(),
  /** Empty when the map was left unreachable on purpose. */
  reachableFrom: z.string(),
  /**
   * The tile the player lands on, in the new map's own coordinates.
   *
   * Shown because it is the one thing about a new map that can be wrong in a
   * way nothing else catches: the arrival is a position in the map being made,
   * not in the map being left, and the two are easy to confuse.
   */
  arrivesAt: z.object({ x: z.number().int(), y: z.number().int() }).nullable(),
  /** True when the arrival tile is impassable. Reported, never refused. */
  arrivalIsBlocked: z.boolean(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative()
})
export type MapCreatePreview = z.infer<typeof mapCreatePreviewSchema>

/** Groups a new map could join, with how many maps each already holds. */
export const newMapGroupSchema = z.object({
  index: z.number().int().nonnegative(),
  label: z.string(),
  mapCount: z.number().int().nonnegative()
})
export const mapGroupListSchema = z.object({
  groups: z.array(newMapGroupSchema),
  /** False when the arrays are not packed and a map cannot be added at all. */
  canAddMaps: z.boolean(),
  reason: z.string(),
  /**
   * True when a new map must be given a name. A project's map is a directory
   * and a `MAP_` constant, neither of which a position can supply; a ROM's map
   * *is* its position and has nothing to name. Declared rather than inferred
   * from which kind of document is open, so the dialog asks only where asking
   * means something.
   */
  needsName: z.boolean()
})
export type MapGroupList = z.infer<typeof mapGroupListSchema>

/**
 * The project's allocation floor: offer nothing below this ROM offset.
 *
 * XSE's `#dynamic`, remembered rather than retyped. Null means no floor.
 */
export const allocationFloorSchema = z.object({
  floor: z.number().int().nonnegative().nullable(),
  /** Free bytes at or above the floor, so the setting can be judged. */
  freeAboveFloor: z.number().int().nonnegative(),
  freeTotal: z.number().int().nonnegative(),
  /** Of the total, how many came from spans earlier edits stopped using. */
  reclaimedBytes: z.number().int().nonnegative(),
  reclaimedSpans: z.number().int().nonnegative()
})
export type AllocationFloorView = z.infer<typeof allocationFloorSchema>

export const setAllocationFloorRequestSchema = z.object({
  sessionId: z.string().uuid(),
  floor: z.number().int().nonnegative().nullable()
})
export type SetAllocationFloorRequest = z.infer<typeof setAllocationFloorRequestSchema>

/** What the ROM still says about a map somebody wants to remove. */
export const connectionOffsetRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  offset: z.number().int()
})
export type ConnectionOffsetRequestPayload = z.infer<typeof connectionOffsetRequestSchema>

export const connectionOffsetPreviewSchema = changeSetPreviewSchema.extend({
  offset: z.number().int(),
  /** The far map moved with it, when it has a connection back. */
  reciprocal: z
    .object({
      group: z.number().int().nonnegative(),
      number: z.number().int().nonnegative(),
      offset: z.number().int()
    })
    .nullable(),
  /** Set when the join is one-way, which is reported rather than repaired. */
  oneSided: z.string()
})
export type ConnectionOffsetPreview = z.infer<typeof connectionOffsetPreviewSchema>

/** The kinds a background event may take, named rather than numbered. */
export const bgEventKindKeySchema = z.enum([
  'sign-any',
  'sign-north',
  'sign-south',
  'sign-east',
  'sign-west',
  'hidden-item',
  'secret-base'
])
export type BgEventKindKey = z.infer<typeof bgEventKindKeySchema>

export const bgEventKindRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative(),
  /** The ROM's byte. A project reads `key` instead; the UI sends both. */
  kind: z.number().int().nonnegative(),
  key: bgEventKindKeySchema.optional()
})
export type BgEventKindRequestPayload = z.infer<typeof bgEventKindRequestSchema>

export const bgEventKindPreviewSchema = changeSetPreviewSchema.extend({
  fromLabel: z.string(),
  toLabel: z.string(),
  /** True when the four payload bytes had to be cleared. */
  payloadCleared: z.boolean(),
  /** What was in them, in the old kind's terms. */
  discarded: z.string()
})
export type BgEventKindPreview = z.infer<typeof bgEventKindPreviewSchema>

/** The kinds a background event may take, named. */
export const bgEventKindChoiceSchema = z.object({
  /** The ROM's own byte. Meaningless to a project, which names these instead. */
  value: z.number().int().nonnegative(),
  /**
   * The same kind, named rather than numbered — what the UI selects by.
   *
   * A project writes `"type": "hidden_item"` and, for a sign, a separate
   * `player_facing_dir`; there is no byte to compare. Keying the control on
   * the number meant a project's signs all read as kind 0 and changing one
   * called a handler that only a ROM has.
   */
  key: bgEventKindKeySchema,
  label: z.string(),
  family: z.enum(['sign', 'hidden-item', 'secret-base'])
})
export type BgEventKindChoice = z.infer<typeof bgEventKindChoiceSchema>

export const mapRemovalReportSchema = z.object({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  isLastInGroup: z.boolean(),
  groupCount: z.number().int().nonnegative(),
  references: z.array(
    z.object({
      kind: z.enum(['warp', 'heal-location', 'script', 'connection']),
      describedBy: z.string()
    })
  ),
  scriptsChecked: z.boolean(),
  canRemove: z.boolean(),
  blockedReason: z.string()
})
export type MapRemovalReportPayload = z.infer<typeof mapRemovalReportSchema>

export const mapKeyRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type MapKeyRequest = z.infer<typeof mapKeyRequestSchema>

export const mapRemovePreviewSchema = changeSetPreviewSchema.extend({
  report: mapRemovalReportSchema,
  /** Bytes the map leaves behind, reported rather than reclaimed. */
  abandonedBytes: z.number().int().nonnegative()
})
export type MapRemovePreview = z.infer<typeof mapRemovePreviewSchema>

export const mapTilesetChangePreviewSchema = changeSetPreviewSchema.extend({
  affectedMaps: z.array(
    z.object({ group: z.number().int(), number: z.number().int(), name: z.string() })
  ),
  analysis: tilesetSwapAnalysisSchema,
  borderAnalysis: tilesetSwapAnalysisSchema.nullable()
})
export type MapTilesetChangePreview = z.infer<typeof mapTilesetChangePreviewSchema>

/** One warp elsewhere that arrives at the map being edited. */
export const inboundWarpSchema = z.object({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** Its own index in that map's warp array. */
  warpIndex: z.number().int().nonnegative(),
  /** The warp number it arrives at here. */
  arrivesAt: z.number().int().nonnegative()
})
export type InboundWarp = z.infer<typeof inboundWarpSchema>

/**
 * A warp removal, with the reasoning the user needs to read.
 *
 * `shrunk` closed the gap, which was safe because nothing arrives past it.
 * `blanked` moved the warp off the map and left the array its length, because
 * something does — closing the gap would have redirected doors elsewhere.
 */
export const warpRemovePreviewSchema = changeSetPreviewSchema.extend({
  strategy: z.enum(['shrunk', 'blanked']),
  /** Warps that led to this exact warp and now lead nowhere. Never blocking. */
  broken: z.array(inboundWarpSchema),
  /** Warps that would have been silently redirected. Why `blanked` was chosen. */
  renumbered: z.array(inboundWarpSchema)
})
export type WarpRemovePreview = z.infer<typeof warpRemovePreviewSchema>

/** Where a connection's partner lives on the far map, so both halves can go. */
export const reciprocalConnectionSchema = z.object({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  index: z.number().int().nonnegative()
})
export type ReciprocalConnection = z.infer<typeof reciprocalConnectionSchema>

/**
 * A join or a break, and what happened to the other half.
 *
 * `reciprocal` used to mean "there is a second half still to deal with" — the
 * panel offered a follow-up button for it. It now means "this is the far map
 * whose half went with it", because both halves travel in one change set.
 */
export const projectTrainerEditPreviewSchema = changeSetPreviewSchema.extend({
  /** Things worth saying that are not reasons to refuse — a party over six, say. */
  notes: z.array(z.string()),
  /**
   * False when this trainer was not in the shape the tool would have written.
   *
   * Not a warning about *this* diff — the edit is surgical either way — but the
   * answer to "does this record already look like one we wrote", which is what
   * a panel needs before offering to tidy it.
   */
  wasCanonical: z.boolean()
})
export type ProjectTrainerEditPreview = z.infer<typeof projectTrainerEditPreviewSchema>

export const connectionPairPreviewSchema = changeSetPreviewSchema.extend({
  /** The far map whose half was written or removed alongside this one. */
  reciprocal: reciprocalConnectionSchema.nullable(),
  /** Why only one side was touched, when only one was. Empty when both were. */
  oneSided: z.string()
})
export type ConnectionPairPreview = z.infer<typeof connectionPairPreviewSchema>

export const connectionRemovePreviewSchema = connectionPairPreviewSchema.extend({
  /** True when this was the map's last connection and the list is now empty. */
  emptiedList: z.boolean()
})
export type ConnectionRemovePreview = z.infer<typeof connectionRemovePreviewSchema>

export const tilesetEditResultSchema = z.object({
  status: z.enum(['blocked', 'ready']),
  diagnostics: z.array(tilesetDiagnosticSchema),
  preview: changeSetPreviewSchema.nullable()
})

export type TilesetDiagnosticPayload = z.infer<typeof tilesetDiagnosticSchema>
export type TilesetEditRequest = z.infer<typeof tilesetEditRequestSchema>
export type TilesetEditResult = z.infer<typeof tilesetEditResultSchema>

export const mapConnectionSchema = z.object({
  direction: z.number().int().nonnegative(),
  directionLabel: z.string(),
  /** Signed shift along the shared edge, in metatiles. */
  offset: z.number().int(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  destinationName: z.string(),
  fields: z.array(eventFieldSchema),
  /** False for dive and emerge, which have no edge to draw on. */
  isEdge: z.boolean()
})

/** The four ways a person can look. `DIR_NONE` resolves to south, as in game. */
export const facingSchema = z.enum(['south', 'north', 'west', 'east'])
export type Facing = z.infer<typeof facingSchema>

export const mapEventSchema = z.object({
  /** Which array it came from; the canvas draws a different marker per kind. */
  kind: z.enum(['object', 'warp', 'coord', 'background']),
  x: z.number().int(),
  y: z.number().int(),
  elevation: z.number().int().nonnegative(),
  label: z.string(),
  detail: z.string(),
  /** Set for object events, so the canvas can draw the right overworld sprite. */
  graphicsId: z.number().int().nonnegative().nullable(),
  /**
   * Which way this person is looking when the map loads.
   *
   * From `gInitialMovementTypeFacingDirections[movementType]`, read out of the
   * ROM. Null for the three arrays that are not people. The canvas and the
   * event rows both use it, so they cannot disagree about a person's direction.
   */
  facing: facingSchema.nullable(),
  /**
   * What this event is *about*, in a few words, shown on the row itself.
   *
   * Where a warp goes, what a sign says, which item is buried. The row already
   * says what kind of thing it is; this says which one, which is the question
   * somebody scanning a list actually has. Truncated for display, so it is
   * written short rather than trimmed late.
   */
  secondary: z.string(),
  /**
   * A PNG data URL for events whose subject has a picture of its own — a
   * hidden item's icon. People get their overworld sprite through `graphicsId`
   * instead, because many events share one and it is decoded once for all.
   */
  icon: z.string(),
  /**
   * What kind of thing this event is, read from its script's shape.
   *
   * Distinct from `secondary`, which says what an event is *about*. This says
   * what it *is* — a cut tree, a trainer, a shop — which for a person is the
   * only question the row could not previously answer, because a person's
   * subject is their behaviour and their behaviour is a script.
   *
   * Null when nothing is claimed: recognition is conservative by design, and an
   * unrecognised script is shown as the script it is. Absent when the summary
   * was built somewhere with no ROM session to walk scripts with, which is a
   * quieter row rather than an error.
   */
  archetype: z
    .object({
      id: z.string(),
      label: z.string(),
      /** `likely` verdicts read a shape rather than one deciding command. */
      confidence: z.enum(['certain', 'likely']),
      detail: z.string()
    })
    .nullish(),
  /**
   * A background event's kind byte, which decides what it *is*.
   *
   * Absent on the other three arrays, which have no such choice.
   */
  bgKind: z.number().int().nonnegative().nullish(),
  /**
   * What that background event is, named rather than numbered.
   *
   * `bgKind` is the ROM's byte and a project has none — it resolved to zero for
   * every sign, hidden item and base entrance alike, so the control that
   * changes one always read "readable from any side". Empty on the other three
   * arrays, which have no such choice.
   */
  bgKindKey: z.string().default(''),
  /** Index within its own array, which is how an edit addresses it. */
  index: z.number().int().nonnegative(),
  fields: z.array(eventFieldSchema),
  /** Set for warps that name a real map, so the UI can offer navigation. */
  destination: z
    .object({ group: z.number().int().nonnegative(), number: z.number().int().nonnegative() })
    .nullable(),
  /**
   * The script this event runs, as a stored GBA pointer, or null when it has
   * none. Zero means "no script" in the ROM and arrives here as null, so the
   * UI never offers to open one that does not exist.
   */
  script: z.number().int().nonnegative().nullable(),
  /**
   * How that script is identified, whichever document this came from.
   *
   * `script` is the ROM's own fact and null in a project, whose events name a
   * label instead. Everything that *selects* or compares an event's script
   * uses this, so a list of scripts to reuse is not empty on a project — which
   * is exactly what keying on the address produced. Empty means none.
   */
  scriptKey: z.string().default(''),
  /**
   * Whether this event runs a script at all — which is not the same question
   * as whether it has one yet.
   *
   * A hidden item and a secret base entrance are handled by the engine, and
   * their four bytes are an item id and a base id; offering to point a script
   * at one would write a pointer over those. Every object, coord trigger and
   * sign can run one, whether or not it does today.
   *
   * It exists because the UI used to ask `script !== null` instead, which is
   * the ROM's fact and always null in a project — so the picker was hidden on
   * every project map and, had that been loosened, shown over a hidden item's
   * item id. Neither backend can answer this with a pointer.
   */
  canRunScript: z.boolean().default(false)
})

/** One overworld sprite, keyed by the graphics id objects refer to. */
/**
 * One overworld sprite, in one direction.
 *
 * Keyed by graphics id *and* facing, because a person facing north is a
 * different picture from the same person facing south, and a map draws only
 * the directions its people actually use — usually one or two per sprite.
 */
/** Asking for one sprite's four directions, for a graphics id a draft chose. */
export const objectSpriteRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative()
})
export type ObjectSpriteRequest = z.infer<typeof objectSpriteRequestSchema>

/**
 * Every sprite the open document can draw, for browsing rather than for one id.
 *
 * Choosing who stands on a tile was a search over 239 (a project: 389) names,
 * and a name does not say what somebody looks like — "Man 3" and "Man 4" are
 * the same word. A picture of each is the answer, so this asks for all of them
 * at once: one south-facing frame per graphics id, a few hundred small sheets.
 */
export const objectSpriteGalleryRequestSchema = z.object({
  sessionId: z.string().uuid()
})
export type ObjectSpriteGalleryRequest = z.infer<typeof objectSpriteGalleryRequestSchema>

export const objectSpriteSchema = z.object({
  graphicsId: z.number().int().nonnegative(),
  facing: facingSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  tilesBase64: z.string(),
  paletteBase64: z.string(),
  /**
   * Draw this frame mirrored.
   *
   * East is the west frame with `hFlip` set for almost every overworld rig, so
   * the flag travels with the pixels rather than the pixels being pre-mirrored
   * — which keeps the decoded frame identical to what the ROM holds.
   */
  hFlip: z.boolean(),
  /**
   * What the document calls this sprite, where the gallery is asked.
   *
   * The project's own `OBJ_EVENT_GFX_` constant, or the ROM's table name, so a
   * chooser that has no field of names to hand still says who each picture is
   * — in this hack's words, not vanilla's.
   */
  label: z.string().optional()
})

/**
 * One decoded `union AnimCmd` from a descriptor's animation table.
 *
 * `frame` shows one image-table frame for `duration` 60Hz ticks (flipped when
 * asked); `loop` repeats what follows; `jump` returns to an earlier command;
 * `end` stops. Enough to replay any overworld animation faithfully.
 */
export const overworldAnimationCommandSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('frame'),
    frameIndex: z.number().int().nonnegative(),
    duration: z.number().int().min(0).max(63),
    hFlip: z.boolean(),
    vFlip: z.boolean()
  }),
  z.object({ kind: z.literal('loop'), count: z.number().int().min(0).max(63) }),
  z.object({ kind: z.literal('jump'), target: z.number().int().min(0).max(63) }),
  z.object({ kind: z.literal('end') })
])

export const overworldAnimationSchema = z.object({
  index: z.number().int().nonnegative(),
  commands: z.array(overworldAnimationCommandSchema)
})

export type OverworldAnimationCommandPayload = z.infer<typeof overworldAnimationCommandSchema>
export type OverworldAnimationPayload = z.infer<typeof overworldAnimationSchema>

/** One source frame in an overworld graphic's safely established rig. */
export const overworldFrameSchema = z.object({
  index: z.number().int().nonnegative(),
  role: z.enum([
    'face-south',
    'face-north',
    'face-west',
    'walk-south-a',
    'walk-south-b',
    'walk-north-a',
    'walk-north-b',
    'walk-west-a',
    'walk-west-b',
    'frame'
  ]),
  tilesBase64: z.string(),
  /** Pose indices backed by the same ROM bytes, including this pose. */
  linkedFrameIndices: z.array(z.number().int().nonnegative()).min(1)
})

export const overworldUsageSchema = z.object({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  mapName: z.string(),
  localId: z.number().int().nonnegative()
})

/** A graphics descriptor plus only the frames whose extent is structurally known. */
export const overworldGraphicSchema = z.object({
  graphicsId: z.number().int().nonnegative(),
  label: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  frameSize: z.number().int().positive(),
  paletteTag: z.number().int().min(0).max(0xffff),
  paletteSlot: z.number().int().min(0).max(15),
  shadowSize: z.number().int().min(0).max(3),
  inanimate: z.boolean(),
  tracks: z.number().int().min(0).max(0xff),
  rig: z.enum(['standard-human-16x32', 'generic']),
  animations: z.array(overworldAnimationSchema),
  animationFrameSpan: z.number().int().nonnegative(),
  paletteAssignmentSupported: z.boolean(),
  /**
   * The files behind this graphic, present only when the document is a project.
   *
   * A ROM's palette is a slot in a fixed table, which is why the foundry offers
   * to *reassign* one; a project's is a `.pal` file some number of sprites
   * name, which is why the foundry offers to *edit* it. The panel needs to know
   * which world it is in and needs the file and the number to say so honestly —
   * this is that, and its absence is what says "ROM".
   */
  project: z
    .object({
      paletteTagName: z.string(),
      paletteFile: z.string(),
      paletteSharedBy: z.number().int().nonnegative(),
      sheetFile: z.string()
    })
    .optional(),
  frames: z.array(overworldFrameSchema).min(1),
  descriptorSharedByIds: z.array(z.number().int().nonnegative()),
  imageSharedByIds: z.array(z.number().int().nonnegative()),
  animationSharedByCount: z.number().int().positive(),
  usages: z.array(overworldUsageSchema)
})

/** One tag-addressed OBJ palette and every graphics descriptor that consumes it. */
export const overworldPaletteSchema = z.object({
  tableIndex: z.number().int().nonnegative(),
  tag: z.number().int().min(0).max(0xffff),
  colors: z.array(z.number().int().min(0).max(0x7fff)).length(16),
  assignableToStandardHuman: z.boolean(),
  graphicsIds: z.array(z.number().int().nonnegative()),
  paletteSlots: z.array(z.number().int().min(0).max(15))
})

export const overworldAtlasSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  graphics: z.array(overworldGraphicSchema),
  palettes: z.array(overworldPaletteSchema),
  runtimeGraphicsIdBase: z.number().int().nonnegative(),
  issues: z.array(z.string())
})

export type OverworldFramePayload = z.infer<typeof overworldFrameSchema>
export type OverworldGraphicPayload = z.infer<typeof overworldGraphicSchema>
export type OverworldPalettePayload = z.infer<typeof overworldPaletteSchema>
export type OverworldAtlas = z.infer<typeof overworldAtlasSchema>

/**
 * A same-shape overworld replacement.
 *
 * Frame pixels remain palette indices. `paletteTag` selects which existing
 * palette interprets them, while `paletteColors` optionally changes that
 * palette itself. Sharing acknowledgements keep those two blast radii
 * independent and deliberate.
 */
export const overworldSpriteEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative(),
  paletteTag: z.number().int().min(0).max(0xffff),
  frames: z.array(z.array(z.number().int().min(0).max(15)).length(16 * 32)).length(9),
  paletteColors: z.array(z.number().int().min(0).max(0x7fff)).length(16),
  acceptSharedGraphics: z.boolean(),
  acceptSharedPalette: z.boolean()
})

export type OverworldSpriteEditRequest = z.infer<typeof overworldSpriteEditRequestSchema>

/**
 * A new character, made from an existing one.
 *
 * Only a project can answer this. A ROM's graphics ids are a fixed table of 239
 * u8 slots with a rationed palette table beside it, which is why the ROM
 * foundry says creating one "remains a separate allocation workflow"; the
 * expansion widened the id to u16 and made a palette a tag, a file and a table
 * row, so the whole thing is eight files and no allocation.
 *
 * `name` is the identifier the project will carry — `HERO_GUIDE` becomes
 * `OBJ_EVENT_GFX_HERO_GUIDE`, `gObjectEventGraphicsInfo_HeroGuide` and
 * `hero_guide.png`. `sourceGraphicsId` supplies everything the request does not
 * say: the OAM base, the shadow, the tracks, the animation table, the frame
 * size. `ownPalette` decides whether the new character shares the source's
 * `.pal` — repainting which would repaint every sprite on that tag — or gets a
 * file, a tag constant and a row in `sObjectEventSpritePalettes` of its own.
 */
export const overworldCharacterCreateRequestSchema = z.object({
  sessionId: z.string().uuid(),
  sourceGraphicsId: z.number().int().nonnegative(),
  /** SCREAMING_SNAKE, as the enum will spell it. */
  name: z.string().regex(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/),
  frames: z.array(z.array(z.number().int().min(0).max(15)).length(16 * 32)).length(9),
  paletteColors: z.array(z.number().int().min(0).max(0x7fff)).length(16),
  ownPalette: z.boolean()
})

export type OverworldCharacterCreateRequest = z.infer<typeof overworldCharacterCreateRequestSchema>

/**
 * Grow one character: a private, freshly allocated copy of its frames and its
 * animation table, with room for more of both.
 *
 * `frames` is the complete pixel state (existing frames first, appended ones
 * after); `animations` is the complete replacement table. Neither the old
 * image table nor the old animation table is touched, so characters sharing
 * them keep exactly what they had — only this descriptor is repointed, which
 * is why the only acknowledgement is for a shared descriptor.
 */
export const overworldFrameGrowthRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative(),
  frames: z
    .array(z.array(z.number().int().min(0).max(15)).max(64 * 64))
    .min(1)
    .max(64),
  animations: z
    .array(z.object({ commands: z.array(overworldAnimationCommandSchema).min(1).max(64) }))
    .min(1)
    .max(64),
  acceptSharedGraphics: z.boolean()
})

export type OverworldFrameGrowthRequest = z.infer<typeof overworldFrameGrowthRequestSchema>

export const OVERWORLD_STANDARD_FRAME_ROLES = [
  'face-south',
  'face-north',
  'face-west',
  'walk-south-a',
  'walk-south-b',
  'walk-north-a',
  'walk-north-b',
  'walk-west-a',
  'walk-west-b'
] as const

const overworldStandardFrameRoleSchema = z.enum(OVERWORLD_STANDARD_FRAME_ROLES)

export const OVERWORLD_COMPONENT_PALETTE_ROLES = [
  'transparent',
  'skin-highlight',
  'skin-light',
  'skin-mid',
  'skin-shadow',
  'material-a-light',
  'material-a-mid',
  'material-a-shadow',
  'material-b-light',
  'material-b-mid',
  'material-b-shadow',
  'material-c-light',
  'material-c-mid',
  'material-c-shadow',
  'neutral-light',
  'outline'
] as const

const overworldComponentPaletteRoleSchema = z.enum(OVERWORLD_COMPONENT_PALETTE_ROLES)

export const overworldComponentPaletteMetadataSchema = z
  .object({
    paletteMode: z.enum(['raw', 'semantic']),
    paletteRoles: z.array(overworldComponentPaletteRoleSchema.nullable()).length(16),
    sourcePaletteTag: z.number().int().min(0).max(0xffff).nullable(),
    sourcePaletteColors: z.array(z.number().int().min(0).max(0x7fff)).length(16).nullable(),
    grammarId: z.string().trim().min(1).max(96).nullable(),
    mappingSource: z.enum(['none', 'explicit', 'stock-opt-in'])
  })
  .strict()

/** Optional Part Lab metadata. Flattened frames remain the export authority. */
export const overworldComponentSelectionSchema = z
  .object({
    slot: z.string().trim().min(1).max(48),
    componentId: z.string().trim().min(1).max(96),
    label: z.string().trim().min(1).max(128).optional(),
    /** Stable painter's order. Larger layers draw over smaller layers. */
    layer: z.number().int().min(-128).max(127).optional(),
    /** Hidden parts stay in the recipe so Part Lab work is not discarded. */
    visible: z.boolean().optional(),
    provenance: z
      .object({
        kind: z.enum(['rom', 'built-in', 'recipe', 'custom']),
        sourceGraphicsId: z.number().int().nonnegative().optional(),
        sourceComponentId: z.string().trim().min(1).max(96).optional(),
        note: z.string().trim().max(256).optional()
      })
      .strict()
      .optional(),
    /** Explicit palette interpretation for this part; never inferred during recipe import. */
    palette: overworldComponentPaletteMetadataSchema.optional(),
    /** -1 owns no pixel; 0 is an explicit transparent write; 1-15 are visible indices. */
    layers: z
      .array(
        z
          .object({
            frameIndex: z.number().int().min(0).max(8),
            pixels: z.array(z.number().int().min(-1).max(15)).length(16 * 32)
          })
          .strict()
      )
      .max(9)
      .optional()
  })
  .strict()

export type OverworldComponentSelection = z.infer<typeof overworldComponentSelectionSchema>

/**
 * The renderer-owned part of an overworld character export.
 *
 * These are draft pixels and colours, not ROM addresses. The main process
 * resolves the selected graphic and palette again before attaching source
 * provenance or opening a save dialog.
 */
export const overworldCharacterExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  graphicsId: z.number().int().nonnegative(),
  paletteTag: z.number().int().min(0).max(0xffff),
  paletteSlot: z.number().int().min(0).max(15),
  frames: z.array(z.array(z.number().int().min(0).max(15)).length(16 * 32)).length(9),
  paletteColors: z.array(z.number().int().min(0).max(0x7fff)).length(16),
  /** Residual pixels beneath every component, when exporting editable Part Lab state. */
  residualFrames: z
    .array(z.array(z.number().int().min(0).max(15)).length(16 * 32))
    .length(9)
    .optional(),
  components: z.array(overworldComponentSelectionSchema).max(16).optional()
})

export type OverworldCharacterExportRequest = z.infer<typeof overworldCharacterExportRequestSchema>

/** A lossless, versioned interchange recipe for the proven standard-human rig. */
export const overworldCharacterRecipeSchema = z
  .object({
    schema: z.literal('gen3-studio.overworld-character'),
    version: z.literal(1),
    source: z
      .object({
        profileId: z.string().min(1).max(128),
        graphicsId: z.number().int().nonnegative(),
        graphicLabel: z.string().min(1).max(128),
        digest: z
          .object({
            algorithm: z.literal('sha256'),
            scope: z.literal('rom-image'),
            value: z.string().regex(/^[0-9a-f]{64}$/u)
          })
          .strict()
      })
      .strict(),
    rig: z.literal('standard-human-16x32'),
    dimensions: z
      .object({
        width: z.literal(16),
        height: z.literal(32)
      })
      .strict(),
    palette: z
      .object({
        tag: z.number().int().min(0).max(0xffff),
        slot: z.number().int().min(0).max(15),
        sourceTableIndex: z.number().int().nonnegative(),
        encoding: z.literal('bgr555'),
        colors: z.array(z.number().int().min(0).max(0x7fff)).length(16)
      })
      .strict(),
    frames: z
      .array(
        z
          .object({
            index: z.number().int().min(0).max(8),
            role: overworldStandardFrameRoleSchema,
            encoding: z.literal('row-major-4bpp-indices'),
            pixels: z.array(z.number().int().min(0).max(15)).length(16 * 32)
          })
          .strict()
      )
      .length(9),
    /** Exact underpainting retained so component visibility survives a recipe round trip. */
    residualFrames: z
      .array(z.array(z.number().int().min(0).max(15)).length(16 * 32))
      .length(9)
      .optional(),
    components: z.array(overworldComponentSelectionSchema).max(16).optional()
  })
  .strict()
  .superRefine((recipe, context) => {
    recipe.frames.forEach((frame, index) => {
      if (frame.index !== index) {
        context.addIssue({
          code: 'custom',
          path: ['frames', index, 'index'],
          message: `Frame ${index} must carry index ${index}`
        })
      }
      if (frame.role !== OVERWORLD_STANDARD_FRAME_ROLES[index]) {
        context.addIssue({
          code: 'custom',
          path: ['frames', index, 'role'],
          message: `Frame ${index} must carry role ${OVERWORLD_STANDARD_FRAME_ROLES[index]}`
        })
      }
    })
    recipe.components?.forEach((component, componentIndex) => {
      const frameIndices = new Set<number>()
      component.layers?.forEach((layer, layerIndex) => {
        if (frameIndices.has(layer.frameIndex)) {
          context.addIssue({
            code: 'custom',
            path: ['components', componentIndex, 'layers', layerIndex, 'frameIndex'],
            message: 'A component may only carry one layer per frame'
          })
        }
        frameIndices.add(layer.frameIndex)
      })
    })
  })

export type OverworldCharacterRecipe = z.infer<typeof overworldCharacterRecipeSchema>

/** Where a character artifact landed, or why no file was written. */
export const overworldCharacterExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  format: z.enum(['recipe', 'png', 'decomp-bundle', 'character-bundle']),
  width: z.literal(16),
  height: z.literal(32),
  frameCount: z.literal(9)
})

export type OverworldCharacterExportFileResult = z.infer<typeof overworldCharacterExportFileSchema>

/** Result of choosing and strictly parsing a v1 character recipe. */
export const overworldCharacterRecipeOpenSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'),
    reason: z.string(),
    filePath: z.string().min(1),
    recipe: overworldCharacterRecipeSchema
  }),
  z.object({
    status: z.literal('cancelled'),
    reason: z.string(),
    filePath: z.string(),
    recipe: z.null()
  }),
  z.object({
    status: z.literal('unavailable'),
    reason: z.string().min(1),
    filePath: z.string(),
    recipe: z.null()
  })
])

export type OverworldCharacterRecipeOpenResult = z.infer<typeof overworldCharacterRecipeOpenSchema>

const cutsceneDirectionSchema = z.enum(['south', 'north', 'west', 'east'])
const cutsceneActorSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  graphicsId: z.number().int().min(0).max(255),
  localId: z.number().int().min(1).max(255).nullable(),
  x: z.number().finite(),
  y: z.number().finite(),
  direction: cutsceneDirectionSchema,
  visible: z.boolean()
})
const cutsceneCueBase = { id: z.string().min(1).max(80), at: z.number().finite().nonnegative() }
export const cutsceneCueSchema = z.discriminatedUnion('kind', [
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('move'),
    actorId: z.string().min(1).max(80),
    duration: z.number().finite().positive(),
    toX: z.number().finite(),
    toY: z.number().finite()
  }),
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('face'),
    actorId: z.string().min(1).max(80),
    direction: cutsceneDirectionSchema
  }),
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('dialogue'),
    actorId: z.string().min(1).max(80).nullable(),
    duration: z.number().finite().positive(),
    text: z.string().min(1).max(4096)
  }),
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('music'),
    songId: z.number().int().min(0).max(0xffff)
  }),
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('flag'),
    flagId: z.number().int().min(0).max(0xffff),
    value: z.boolean()
  }),
  z.object({
    ...cutsceneCueBase,
    kind: z.literal('wait'),
    duration: z.number().finite().positive()
  })
])

export const cutsceneDocumentSchema = z.object({
  version: z.literal(1),
  title: z.string().min(1).max(160),
  map: z.object({
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative(),
    name: z.string().max(160)
  }),
  duration: z.number().finite().positive().max(3600),
  actors: z.array(cutsceneActorSchema).max(64),
  cues: z.array(cutsceneCueSchema).max(2048)
})

export type CutsceneDocumentPayload = z.infer<typeof cutsceneDocumentSchema>

export const cutsceneExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  format: z.enum(['director-json', 'pokeemerald-script']),
  document: cutsceneDocumentSchema
})
export type CutsceneExportRequest = z.infer<typeof cutsceneExportRequestSchema>

export const cutsceneInstallRequestSchema = z.object({
  sessionId: z.string().uuid(),
  eventIndex: z.number().int().nonnegative(),
  expectedScriptPointer: z.number().int().nonnegative(),
  document: cutsceneDocumentSchema
})
export type CutsceneInstallRequest = z.infer<typeof cutsceneInstallRequestSchema>

export const cutsceneExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string()
})
export type CutsceneExportFileResult = z.infer<typeof cutsceneExportFileSchema>

export const cutsceneScriptPreviewSchema = z.object({
  script: z.string(),
  lineCount: z.number().int().nonnegative()
})
export type CutsceneScriptPreview = z.infer<typeof cutsceneScriptPreviewSchema>

export const cutsceneOpenResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'),
    reason: z.string(),
    filePath: z.string().min(1),
    document: cutsceneDocumentSchema
  }),
  z.object({
    status: z.enum(['cancelled', 'unavailable']),
    reason: z.string(),
    filePath: z.string(),
    document: z.null()
  })
])
export type CutsceneOpenResult = z.infer<typeof cutsceneOpenResultSchema>

export const encounterSlotSchema = z.object({
  slot: z.number().int().nonnegative(),
  minLevel: z.number().int().nonnegative(),
  maxLevel: z.number().int().nonnegative(),
  species: z.number().int().nonnegative(),
  speciesName: z.string(),
  /** Front sprite as a PNG data URL, or `''` when this ROM cannot supply one. */
  speciesSprite: z.string(),
  /** Vanilla slot distribution, from the profile rather than from the ROM. */
  weight: z.number().int().nonnegative(),
  group: z.string().nullable(),
  /** Fishing rod item icon as a PNG data URL, or `''` for non-fishing slots/unavailable data. */
  groupSprite: z.string(),
  fields: z.array(eventFieldSchema)
})

export const encounterAreaSchema = z.object({
  kind: z.enum(['land', 'water', 'rockSmash', 'fishing']),
  encounterRate: z.number().int().nonnegative(),
  fields: z.array(eventFieldSchema),
  slots: z.array(encounterSlotSchema)
})

export const mapScriptSchema = z.object({
  type: z.number().int().positive(),
  typeLabel: z.string(),
  script: z.number().int().nonnegative().nullable(),
  /**
   * The name the entry runs, where a name is what it has.
   *
   * A ROM's map script is an address and `script` is the whole of it. A
   * project's is a label in `scripts.pory`, which has no address until the
   * linker runs — so `script` is null there and this carries the identity.
   * Empty for an entry whose body is written inline in the map-scripts block,
   * because the compiler mints that name and nothing else may claim it.
   */
  scriptLabel: z.string().default(''),
  /**
   * How this entry's script is identified, whichever document it came from.
   *
   * The same split `TilesetCatalogEntry.key` makes: `script` is the ROM's own
   * fact and `scriptLabel` the project's, and everything that *selects* or
   * compares one uses this. Empty means nothing runs — which is what a list of
   * scripts to reuse must be keyed on, or a project offers an empty list while
   * its own map-scripts block names three.
   */
  scriptKey: z.string().default(''),
  conditions: z.array(
    z.object({
      variable: z.number().int().nonnegative(),
      value: z.number().int().nonnegative(),
      script: z.number().int().nonnegative(),
      /** The same identity as `scriptLabel`, for one row of a condition table. */
      scriptLabel: z.string().default(''),
      scriptKey: z.string().default(''),
      /** `VAR_TEMP_1` as the project spells it; empty on a ROM. */
      variableLabel: z.string().default('')
    })
  )
})

/**
 * A neighbouring map, rendered around the edges of the open one.
 *
 * Carries its own tilesets: a connected map often uses a different secondary
 * set, so reusing the open map's would draw it in the wrong tiles entirely.
 */
export const connectedMapSchema = z.object({
  /**
   * Which connection this is in the map's list.
   *
   * Not its position among the neighbours: dive and emerge have no edge to draw
   * and an unresolvable destination is skipped, so the drawn order and the
   * stored order come apart. Anything editing a connection from the canvas
   * needs the stored one.
   */
  index: z.number().int().nonnegative(),
  /**
   * The compass name, which the canvas matches to place the neighbour.
   *
   * An enum rather than a string because it was a string: the project backend
   * sent `up`/`down`, the four `if` arms in `MapCanvas` matched none of them,
   * and the result was a connections editor that reserved no room and drew
   * nothing — silently, because every value was a perfectly good string. Two
   * backends agreeing on a vocabulary is exactly what a contract is for.
   */
  direction: z.enum(['North', 'South', 'West', 'East']),
  offset: z.number().int(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  name: z.string(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  cellsBase64: z.string(),
  primary: tilesetPayloadSchema.nullable(),
  secondary: tilesetPayloadSchema.nullable(),
  metatilesInPrimary: z.number().int().positive(),
  tilesInPrimary: z.number().int().positive(),
  palettesInPrimary: z.number().int().positive()
})

/**
 * One argument of a projected script line.
 *
 * `text` is what to show, `value` is what it means, kept apart so the UI can
 * offer the raw number without re-deriving it. `resolved` says whether a name
 * was found: an unresolved argument is honest output rather than an error, and
 * the view styles it differently instead of hiding it.
 */
export const scriptArgumentSchema = z.object({
  key: z.string(),
  domain: z.string(),
  value: z.number().int().nonnegative(),
  text: z.string(),
  resolved: z.boolean(),
  /** Set when this argument addresses another block in the same script. */
  blockLabel: z.string().nullable(),
  /**
   * The one command this value traces back to, and its operand key there —
   * present for every argument, idiom-collapsed or raw. What a scalar edit
   * (`previewScriptOperandEdit`) addresses; a pointer-shaped operand (a jump
   * target, a text pointer) still carries these, refused by the write
   * itself rather than hidden here.
   */
  commandOffset: z.number().int().nonnegative(),
  operandKey: z.string()
})

export const scriptStatementSchema = z.object({
  id: z.string(),
  mnemonic: z.string(),
  args: z.array(scriptArgumentSchema),
  /** Set when several commands were collapsed into this one line. */
  idiom: z.string().nullable(),
  /** How many commands this line stands for. */
  commandCount: z.number().int().positive(),
  /**
   * This statement as Script Creator source — every token spelled the way
   * the authoring parser reads it back, unlike the display text (which uses
   * `obj:255`, `FLAG_0x…` fallbacks, `¶` line breaks, and elided lists).
   * May span two lines for the one idiom flavour the creator can't spell
   * (`compare_var_to_var`), which sources as its raw pair.
   */
  source: z.string()
})

export const scriptBlockSchema = z.object({
  label: z.string(),
  /** Display only. The renderer addresses blocks by label, never by offset. */
  address: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative(),
  /** References this walk found. Never a claim about how many exist. */
  knownInbound: z.number().int().nonnegative(),
  statements: z.array(scriptStatementSchema)
})

export const scriptViewSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  entryLabel: z.string().nullable(),
  blocks: z.array(scriptBlockSchema),
  /**
   * How complete the graph is, from the walker's own coverage model. Shown
   * rather than implying the script is fully understood.
   */
  coverage: z.object({
    level: z.string(),
    pendingStdCalls: z.number().int().nonnegative(),
    unresolvableBranches: z.number().int().nonnegative(),
    decodeFailures: z.number().int().nonnegative()
  }),
  issues: z.array(z.string())
})

/**
 * One raw, un-collapsed command inside a block — mnemonic plus positional
 * operand values, in `definition.operands`' declaration order. What
 * `previewScriptBlockRecompile` takes back, and what a same-length recompile
 * edits: no idiom recognition, no resolved names, the same raw hex the
 * ordinary viewer already falls back to for anything unresolved.
 *
 * `text`, `labelRef`, `movements`, `texts`, and `martItems` are additive
 * exceptions, all `previewScriptCreate`-only: a `msgbox` line (or one of the
 * six single-text-pointer idioms — `message`, `braillemessage`,
 * `messageautoscroll`, `loadhelp`, `messageinstant`, `pokenavcall`) carries
 * its dialogue text in `text`, since `operands` has nowhere to put a
 * string; `goto`/`call`/`goto_if`/`call_if` carry the block label their
 * destination names in `labelRef`, resolved to a real pointer once every
 * block in the script has been allocated; an `applymovement` line carries
 * its movement action list in `movements`, each string exactly as typed (a
 * real action name or an XSE-style alias like `right`), resolved to bytes
 * and allocated the same way `text` is; a `trainerbattle_*` idiom line
 * carries its 1-3 dialogue strings in `texts`, in the same fixed order as
 * the mnemonic's own signature (e.g. `trainerbattle_double`: intro, defeat,
 * not-enough-mons) — `text` stays reserved for the single-string idioms
 * above, a spec never sets both; a `pokemart`/`pokemartdecoration`/
 * `pokemartdecoration2` line carries its bracketed item list in
 * `martItems`, resolved and allocated the same way `movements` is. Every
 * other mnemonic never sets any of these — `readScriptBlockCommands` never
 * emits them either, since the read side stays raw-only.
 */
export const scriptCommandSpecSchema = z.object({
  mnemonic: z.string().min(1),
  operands: z.array(z.number().int().nonnegative()),
  text: z.string().max(1024).optional(),
  labelRef: z.string().min(1).optional(),
  movements: z.array(z.string().min(1)).optional(),
  texts: z.array(z.string().max(1024)).optional(),
  martItems: z.array(z.number().int().nonnegative()).optional(),
  /**
   * 1-indexed physical line in the author's textarea, blank/comment lines
   * included — set by `parseCommandLines`/`parseScriptBlocks` so a
   * server-side error can point at what the author actually sees on screen,
   * rather than this command's position in the compacted (blanks/comments/
   * labels/`#dynamic` already stripped) list `expandIdiomCommands` works
   * over. Optional so a hand-built spec (an example, a test fixture) is
   * still valid without one.
   */
  sourceLine: z.number().int().positive().optional()
})
export type ScriptCommandSpec = z.infer<typeof scriptCommandSpecSchema>

/**
 * One labeled block of an authored script. A single-block script's only
 * block needs no label, since nothing can reference it — but the moment
 * any block has one, `previewScriptCreate` requires every block to,
 * starting with the first, rather than inferring which one is the entry.
 */
export const scriptBlockSpecSchema = z.object({
  label: z.string().min(1).optional(),
  commands: z.array(scriptCommandSpecSchema).min(1)
})
export type ScriptBlockSpec = z.infer<typeof scriptBlockSpecSchema>

export const scriptBlockCommandsSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  /** The block's own original encoded length — the recompile's target. */
  byteLength: z.number().int().nonnegative(),
  /** False when this block carries a pointer operand or a variant-shaped
   *  command — same-length recompile doesn't support either yet. */
  eligible: z.boolean(),
  ineligibleReason: z.string().nullable(),
  /**
   * A hint, not a promise — only what the locally-decoded graph can see. A
   * block that's fine here can still be refused once Preview actually
   * checks for a cross-script fallthrough or an undeclared referrer. False
   * only when this block is reached *solely* by falling through from the
   * block before it, since a same-length edit needs no ownership check at
   * all and stays eligible regardless.
   */
  resizeEligible: z.boolean(),
  resizeIneligibleReason: z.string().nullable(),
  commands: z.array(scriptCommandSpecSchema)
})
export type ScriptBlockCommandsView = z.infer<typeof scriptBlockCommandsSchema>

/**
 * A staged new script, on top of the ordinary `ChangeSetPreview` shape.
 *
 * `pointer` is only known once free space has been found for it, so it has
 * to travel back from the preview call itself — every other preview
 * consumer is unaffected, since this extends rather than changes the shared
 * schema.
 */
/** One script-ledger entry: a stored GBA pointer and the project's name for it. */
export const projectScriptEntrySchema = z.object({
  pointer: z.number().int().nonnegative(),
  name: z.string().min(1)
})
export type ProjectScriptEntry = z.infer<typeof projectScriptEntrySchema>

export const scriptCreatePreviewSchema = changeSetPreviewSchema.extend({
  /** The stored GBA pointer this script now lives at, once applied. */
  pointer: z.number().int().nonnegative(),
  /**
   * How many stored pointers to the script being rewritten (`rewriteOf`)
   * this change also updates to the new address — an event's script field,
   * a `goto` from another script, whatever the exact-match scan found.
   * Always 0 for a plain create.
   */
  repointedCount: z.number().int().nonnegative()
})
export type ScriptCreatePreview = z.infer<typeof scriptCreatePreviewSchema>

/**
 * `previewScriptBlockRecompile`'s response, on top of the ordinary
 * `ChangeSetPreview` shape.
 *
 * A same-length recompile never moves anything, so `strategy` is
 * `'in-place'` and `pointer` echoes the request's own `scriptPointer`. A
 * grow or shrink of a script's starting block may `'relocate'` it instead —
 * already repointed by the staged change, but `pointer` says where it moved
 * to so the caller can show it.
 */
export const scriptBlockRecompilePreviewSchema = changeSetPreviewSchema.extend({
  strategy: z.enum(['in-place', 'relocated']),
  pointer: z.number().int().nonnegative()
})
export type ScriptBlockRecompilePreview = z.infer<typeof scriptBlockRecompilePreviewSchema>

/**
 * A staged new dialogue block, on top of the ordinary `ChangeSetPreview`
 * shape — the text analogue of `scriptCreatePreviewSchema`. `pointer` is
 * only known once free space has been found; `decoded` travels back too, so
 * the caller can show a final confirmation without a second round trip.
 */
export const dialogueCreatePreviewSchema = changeSetPreviewSchema.extend({
  /** The stored GBA pointer this text now lives at, once applied. */
  pointer: z.number().int().nonnegative(),
  decoded: z.string()
})
export type DialogueCreatePreview = z.infer<typeof dialogueCreatePreviewSchema>

/**
 * `previewScriptPointerRetarget`'s response, on top of the ordinary
 * `ChangeSetPreview` shape.
 *
 * Never allocates and never moves the old or new target's bytes — only the
 * one operand naming which address this command points to. `target`
 * distinguishes what the UI should show as a preview: a msgbox/text
 * retarget shows what's actually at the new address; a goto/call retarget
 * shows whether anything becomes unreachable from this script's root as a
 * result — informational, never a refusal.
 */
export const scriptPointerRetargetPreviewSchema = changeSetPreviewSchema.extend({
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), decoded: z.string() }),
    z.object({
      kind: z.literal('script'),
      unreachable: z.array(z.number().int().nonnegative())
    })
  ])
})
export type ScriptPointerRetargetPreview = z.infer<typeof scriptPointerRetargetPreviewSchema>

export const storyExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  scope: z.enum(['map', 'location', 'rom']),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  includeInherited: z.boolean().default(false)
})

export type StoryExportRequest = z.infer<typeof storyExportRequestSchema>

export const storyDocumentSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  title: z.string(),
  markdown: z.string(),
  mapCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  dialogueCount: z.number().int().nonnegative(),
  warningCount: z.number().int().nonnegative(),
  authoredSceneCount: z.number().int().nonnegative(),
  inheritedSceneCount: z.number().int().nonnegative(),
  referenceUsed: z.boolean(),
  referenceFileName: z.string().default('')
})

export type StoryDocumentResult = z.infer<typeof storyDocumentSchema>

export const storyExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  mapCount: z.number().int().nonnegative(),
  sceneCount: z.number().int().nonnegative(),
  dialogueCount: z.number().int().nonnegative()
})

export type StoryExportFileResult = z.infer<typeof storyExportFileSchema>

export const storyReferenceSchema = z.object({
  status: z.enum(['ready', 'cancelled', 'unavailable']),
  reason: z.string(),
  fileName: z.string()
})

export type StoryReferenceResult = z.infer<typeof storyReferenceSchema>

export const mapRenderSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  /** Dimensions in metatiles, not pixels. */
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  cellsBase64: z.string(),
  border: z.object({
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
    cellsBase64: z.string()
  }),
  primary: tilesetPayloadSchema.nullable(),
  secondary: tilesetPayloadSchema.nullable(),
  tilesInPrimary: z.number().int().positive(),
  metatilesInPrimary: z.number().int().positive(),
  palettesInPrimary: z.number().int().positive(),
  connections: z.array(mapConnectionSchema),
  headerFields: z.array(eventFieldSchema),
  events: z.array(mapEventSchema),
  /**
   * Every direction of every sprite the map uses, not only the ones its people
   * face right now.
   *
   * Four facings per sprite costs 41 KB on the busiest map against 12 KB for
   * the ones in use, and buys the editor an answer without a round trip when a
   * draft turns somebody — which is the difference between seeing an edit and
   * applying one to find out.
   */
  objectSprites: z.array(objectSpriteSchema),
  /**
   * Which way each movement type looks, straight from the ROM's own table.
   *
   * Sent so a draft can resolve a *changed* movement type without asking the
   * main process. Indexed by movement type; short reads mean the type is past
   * the table, which the caller treats as south.
   */
  facingByMovementType: z.array(facingSchema),
  /**
   * Whether each movement type is one the wander box applies to.
   *
   * `sMovementTypeHasRange`, read from the ROM. Without it a range cannot be
   * drawn honestly: 1,294 objects in a stock Emerald carry a non-zero range
   * while only 311 have a movement type that consults it.
   */
  movementTypeHasRange: z.array(z.boolean()),
  encounters: z.array(encounterAreaSchema),
  scripts: z.array(mapScriptSchema),
  /**
   * Whether this document can be asked to *write* a script, rather than only
   * point at one that exists.
   *
   * A capability, deliberately not a backend name: what the level-script
   * control needs to know is whether "write a new one" is an offer it may
   * make, and a ROM cannot make it here — a new script there needs free space
   * found and bytes assembled, which is what Script Creator is for. A source
   * project answers yes when its poryscript compiler is installed, because
   * then a new trigger is a label and six lines appended to a file.
   */
  canAuthorScripts: z.boolean().default(false),
  /**
   * What the document calls this map's layout, where it has a name.
   *
   * A project's `map.json` names `LAYOUT_LITTLEROOT_TOWN`; a ROM numbers its
   * layouts and has nothing to say here. Empty rather than absent so a panel
   * can fall back to the number without asking which document it is on.
   */
  layoutName: z.string().default(''),
  /**
   * Whether this document can point the map at a different layout from here.
   *
   * A ROM rewrites two header fields together. A project's map names its
   * layout in `map.json` and nothing writes that yet, so the offer is
   * withheld rather than made and refused.
   */
  canReassignLayout: z.boolean().default(true),
  neighbours: z.array(connectedMapSchema),
  issues: z.array(mapDiagnosticSchema)
})

export type ConnectedMapPayload = z.infer<typeof connectedMapSchema>
export type MapScriptSummary = z.infer<typeof mapScriptSchema>
export type ScriptArgument = z.infer<typeof scriptArgumentSchema>
export type ScriptStatement = z.infer<typeof scriptStatementSchema>
export type ScriptBlockView = z.infer<typeof scriptBlockSchema>
export type ScriptView = z.infer<typeof scriptViewSchema>
export type EncounterAreaSummary = z.infer<typeof encounterAreaSchema>
export type ObjectSpritePayload = z.infer<typeof objectSpriteSchema>
export type MapEventSummary = z.infer<typeof mapEventSchema>
export type MapConnectionSummary = z.infer<typeof mapConnectionSchema>
export type TilesetPayload = z.infer<typeof tilesetPayloadSchema>
export const songAudioSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  symbol: z.string(),
  label: z.string(),
  trackCount: z.number().int().nonnegative(),
  notes: z.number().int().nonnegative(),
  notesRendered: z.number().int().nonnegative(),
  /** Notes skipped because their voice is a CGB channel, not a sample. */
  notesSkipped: z.number().int().nonnegative(),
  beatsPerMinute: z.number().int().nonnegative(),
  durationSeconds: z.number(),
  /** One full loop, before any render cap. */
  loopSeconds: z.number(),
  truncated: z.boolean(),
  /** A complete RIFF/WAVE file, base64 encoded. Empty when unavailable. */
  wavBase64: z.string()
})

export type SongAudioResult = z.infer<typeof songAudioSchema>

export const voiceSummarySchema = z.object({
  voice: z.number().int().nonnegative(),
  kind: z.string(),
  typeFlags: z.array(z.string()),
  baseKey: z.number().int(),
  panSweep: z.number().int(),
  attack: z.number().int(),
  decay: z.number().int(),
  sustain: z.number().int(),
  release: z.number().int(),
  sampleRate: z.number().nullable(),
  sampleCount: z.number().nullable(),
  looped: z.boolean(),
  /** 32 four-bit steps, for a programmable wave voice. */
  waveTable: z.array(z.number().int()).nullable(),
  /** 64-point peak envelope of the sample, normalised to 0..1. */
  samplePeaks: z.array(z.number()).nullable()
})

export const songVoicesSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  voicegroup: z.string(),
  /** Only the voices this song's tracks actually select. */
  voices: z.array(voiceSummarySchema)
})

export const voicePreviewSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  wavBase64: z.string()
})

/** Which note command an edit is aimed at: a block and an event inside it. */
export const noteSourceSchema = z.object({
  blockOffset: z.number().int(),
  eventIndex: z.number().int().nonnegative()
})

export const songTimelineSchema = z.object({
  arrangementKey: z.string().optional(),
  /**
   * Where the score's named section markers are kept, when that outlives the
   * arrangement: the same MIDI opened again, or a project song after a Save.
   */
  sectionKey: z.string().optional(),
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  loopTicks: z.number().int().nonnegative(),
  loopSeconds: z.number(),
  /** The score's own repeat semantics, separate from the player's repeat toggle. */
  loops: z.boolean(),
  loopLandingTick: z.number().int().nonnegative().nullable(),
  /** ROM-native MP2K reverb depth; zero is disabled. */
  reverb: z.number().int().min(0).max(127),
  /** Raw GBA pointer to the song's current instrument bank. */
  voicegroup: z.number().int().nonnegative(),
  /** A playable song sharing that bank, for the common bank picker. */
  voicegroupSongId: z.number().int().nonnegative().nullable(),
  ticksPerBeat: z.number().int().positive(),
  tempoChanges: z.array(z.object({ tick: z.number().int(), beatsPerMinute: z.number().int() })),
  tracks: z.array(
    z.object({
      track: z.number().int(),
      blockOffset: z.number().int(),
      voiceSource: noteSourceSchema.nullable(),
      voice: z.number().int().nullable(),
      /** First editable mixer commands in the track head, when present. */
      volumeSource: noteSourceSchema.nullable(),
      volume: z.number().int().min(0).max(127).nullable(),
      panSource: noteSourceSchema.nullable(),
      pan: z.number().int().min(-64).max(63).nullable(),
      voices: z.array(z.number().int()),
      kind: z.string(),
      noteCount: z.number().int(),
      lowKey: z.number().int(),
      highKey: z.number().int(),
      meanKey: z.number().int(),
      density: z.number()
    })
  ),
  trackCapacity: z.number().int().min(0).max(10),
  notes: z.array(
    z.object({
      track: z.number().int(),
      tick: z.number().int(),
      ticks: z.number().int(),
      key: z.number().int(),
      velocity: z.number().int(),
      voice: z.number().int(),
      /** Stable for the lifetime of this song's edit session. */
      eventId: z.string().min(1),
      source: noteSourceSchema
    })
  ),
  controls: z.array(
    z.object({
      track: z.number().int(),
      tick: z.number().int(),
      kind: z.string(),
      value: z.number(),
      source: noteSourceSchema.nullable()
    })
  ),
  lowKey: z.number().int(),
  highKey: z.number().int()
})

/**
 * A song as data the renderer can synthesise, rather than as finished audio.
 *
 * Deliberately loose about the interior shapes: this crosses the bridge and goes
 * straight into the synthesiser, which owns their meaning.
 */
export const songBundleSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  /** DirectSound voices the open ROM will mix concurrently. */
  maxDirectSoundVoices: z.number().int().min(1).max(12),
  bundle: z.unknown().nullable()
})

export type SongBundleResult = z.infer<typeof songBundleSchema>

/**
 * Notes the engine will cut, predicted from the song as it now stands, by the
 * playback code run without mixing. Only held notes cut before their end are
 * listed, by the note's identity; a tail cut while releasing is hardly heard,
 * so those are only counted.
 */
export const songVoiceCutsSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  maxDirectSoundVoices: z.number().int().min(1).max(12),
  cuts: z.array(
    z.object({
      tick: z.number().nonnegative(),
      track: z.number().int().nonnegative(),
      eventId: z.string(),
      incomingTrack: z.number().int().nonnegative(),
      /** -1: the DirectSound ceiling; 0–3: a PSG channel two parts share. */
      channel: z.number().int().min(-1).max(3),
      /**
       * Never played: no channel was free and none could be taken, because the
       * engine never takes one from an earlier part that is still sounding.
       */
      dropped: z.boolean()
    })
  ),
  tailCuts: z.number().int().nonnegative()
})

export type SongVoiceCutsResult = z.infer<typeof songVoiceCutsSchema>

/**
 * Shortenings that rescue one lost note, each already tried by predicting the
 * whole song again. `eventId` + `tick` name the note to shorten; every playing
 * of its command is shortened, as a length edit does.
 */
export const voiceCutFixesSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  fixes: z.array(
    z.object({
      eventId: z.string(),
      tick: z.number().int().nonnegative(),
      track: z.number().int().nonnegative(),
      gateTicks: z.number().int().positive(),
      newGateTicks: z.number().int().positive(),
      lostBefore: z.number().int().nonnegative(),
      lostAfter: z.number().int().nonnegative()
    })
  ),
  /** When no shortening helps, why (see `CutDiagnosis` in rom-audio). */
  diagnosis: z
    .object({
      kind: z.enum(['sameStart', 'stolen', 'busy']),
      track: z.number().int().nonnegative().optional()
    })
    .nullable()
})

export type VoiceCutFixesResult = z.infer<typeof voiceCutFixesSchema>

/** Resolves one score part's current instrument for manual keyboard audition. */
export const songAuditionRequestSchema = z.object({
  sessionId: z.string().min(1),
  songId: z.number().int().nonnegative(),
  track: z.number().int().nonnegative()
})

export type SongAuditionRequest = z.infer<typeof songAuditionRequestSchema>

export const songLevelsSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  buckets: z.number().int().nonnegative(),
  tracks: z.array(z.object({ track: z.number().int(), peaks: z.array(z.number()) }))
})

export type SongLevelsResult = z.infer<typeof songLevelsSchema>

/**
 * One pending change to a song.
 *
 * Editing addresses a *command*, not a performance, so changing a note inside a
 * pattern changes every repetition of it. Insertions instead name a block and a
 * tick within it, because a note that does not exist yet has no command to
 * point at.
 */
export const songEditRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    songId: z.number().int().nonnegative()
  })
  .and(
    z.union([
      z.object({
        operation: z.literal('edit'),
        source: noteSourceSchema,
        key: z.number().int().min(0).max(127).optional(),
        velocity: z.number().int().min(0).max(127).optional()
      }),
      /**
       * Shifts a note by a number of ticks, which may be negative.
       *
       * A delta rather than a destination, because a note inside a repeated
       * pattern is drawn at each repetition while the command that produces it
       * lives at the first. Only a delta moves that command the way the drag
       * looked — an absolute position would snap it to the wrong repetition.
       */
      z.object({
        operation: z.literal('move'),
        source: noteSourceSchema,
        deltaTicks: z.number().int()
      }),
      z.object({
        operation: z.literal('reassign'),
        source: noteSourceSchema,
        track: z.number().int().nonnegative(),
        localTick: z.number().int().nonnegative(),
        key: z.number().int().min(0).max(127),
        velocity: z.number().int().min(0).max(127),
        gateTicks: z.number().int().positive()
      }),
      z.object({
        operation: z.literal('length'),
        source: noteSourceSchema,
        ticks: z.number().int().positive()
      }),
      z.object({ operation: z.literal('delete'), source: noteSourceSchema }),
      /**
       * A new note, addressed by track rather than by block.
       *
       * A block's address changes the moment an edit makes it outgrow its home,
       * and the score is read back from where it landed. A track index does not
       * move, so this is the one address that stays true across an edit.
       */
      z.object({
        operation: z.literal('insert'),
        track: z.number().int().nonnegative(),
        localTick: z.number().int().nonnegative(),
        key: z.number().int().min(0).max(127),
        velocity: z.number().int().min(0).max(127),
        gateTicks: z.number().int().positive()
      }),
      /** Points a track at a different entry of the voicegroup it already uses. */
      z.object({
        operation: z.literal('voice'),
        source: noteSourceSchema,
        voice: z.number().int().min(0).max(127)
      }),
      z.object({
        operation: z.literal('control'),
        source: noteSourceSchema,
        value: z.number().int()
      }),
      z.object({
        operation: z.literal('insertControl'),
        track: z.number().int().nonnegative(),
        localTick: z.number().int().nonnegative(),
        kind: z.enum(['volume', 'pan', 'modulation', 'bend']),
        value: z.number().int()
      }),
      z.object({ operation: z.literal('deleteControl'), source: noteSourceSchema }),
      z.object({ operation: z.literal('addTrack') }),
      z.object({
        operation: z.literal('removeTrack'),
        track: z.number().int().nonnegative()
      }),
      z.object({
        operation: z.literal('loop'),
        startTick: z.number().int().nonnegative(),
        endTick: z.number().int().positive(),
        enabled: z.boolean()
      }),
      z.object({
        operation: z.literal('reverb'),
        value: z.number().int().min(0).max(127)
      }),
      z.object({
        operation: z.literal('tempo'),
        value: z.number().int().min(20).max(400)
      }),
      /** Borrows the instrument bank used by another playable song. */
      z.object({
        operation: z.literal('voicegroup'),
        donorSongId: z.number().int().nonnegative()
      }),
      /** Transposes every note command reachable from one part as one undo step. */
      z.object({
        operation: z.literal('transposeTrack'),
        track: z.number().int().nonnegative(),
        semitones: z.number().int().min(-127).max(127)
      }),
      /**
       * Several notes changed as one undoable step.
       *
       * Transposing a selection is one decision, and taking it back should be
       * one action rather than eleven.
       */
      z.object({
        operation: z.literal('batch'),
        historyGroup: z.string().min(1).max(100).optional(),
        label: z.string().min(1),
        edits: z
          .array(
            z.union([
              z.object({ operation: z.literal('deleteControl'), source: noteSourceSchema }),
              z.object({
                operation: z.literal('insertControl'),
                track: z.number().int().nonnegative(),
                localTick: z.number().int().nonnegative(),
                controller: z.enum(['volume', 'pan', 'modulation', 'bend']),
                value: z.number().int().min(-64).max(127)
              }),

              z.object({
                operation: z.literal('edit'),
                source: noteSourceSchema,
                key: z.number().int().min(0).max(127).optional(),
                velocity: z.number().int().min(0).max(127).optional()
              }),
              z.object({
                operation: z.literal('move'),
                source: noteSourceSchema,
                deltaTicks: z.number().int()
              }),
              z.object({
                operation: z.literal('reassign'),
                source: noteSourceSchema,
                track: z.number().int().nonnegative(),
                localTick: z.number().int().nonnegative(),
                key: z.number().int().min(0).max(127),
                velocity: z.number().int().min(0).max(127),
                gateTicks: z.number().int().positive()
              }),
              z.object({
                operation: z.literal('length'),
                source: noteSourceSchema,
                ticks: z.number().int().positive()
              }),
              z.object({ operation: z.literal('delete'), source: noteSourceSchema }),
              z.object({
                operation: z.literal('insert'),
                track: z.number().int().nonnegative(),
                localTick: z.number().int().nonnegative(),
                key: z.number().int().min(0).max(127),
                velocity: z.number().int().min(0).max(127),
                gateTicks: z.number().int().positive()
              })
            ])
          )
          .max(4096)
      }),
      z.object({ operation: z.literal('undo') }),
      z.object({ operation: z.literal('redo') }),
      z.object({ operation: z.literal('revert') })
    ])
  )

export type SongEditRequest = z.infer<typeof songEditRequestSchema>

/**
 * What a pending set of song edits would cost to write.
 *
 * Reported after every edit so the price of a change is visible while it is
 * being made, rather than at the moment someone tries to save. `bytesToReserve`
 * being zero is the common case: most edits replace a byte with another byte.
 */
export const songEditPlanSchema = z.object({
  status: z.enum(['unavailable', 'ready', 'rejected']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  hasChanges: z.boolean(),
  /** True when a song-level header setting such as reverb changed. */
  headerChanged: z.boolean(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  /** Stable musical history entries, shared by score and section marker Undo. */
  undoEntryIds: z.array(z.number().int()).optional(),
  redoEntryIds: z.array(z.number().int()).optional(),
  /**
   * Where the edited note ended up.
   *
   * A move is a removal and an insertion, so the address a caller sent is not
   * the address the note now has. Anything holding a selection needs this back.
   */
  source: noteSourceSchema.nullable(),
  /** Stable identity of `source`, when an edit leaves one note selected. */
  eventId: z.string().min(1).nullable(),
  /** Stable identities created by an atomic insertion batch, in request order. */
  eventIds: z.array(z.string().min(1)),
  /**
   * Edits that could not be placed anywhere.
   *
   * A block that outgrew its home and had nowhere to go is not written, so the
   * change is real in the model and inaudible in the song. Saying so beats
   * looking like the editor ignored the click.
   */
  refusals: z.array(z.string()),
  editedBlocks: z.number().int().nonnegative(),
  relocations: z.number().int().nonnegative(),
  bytesToReserve: z.number().int().nonnegative(),
  pointersToRewrite: z.number().int().nonnegative(),
  blocks: z.array(
    z.object({
      blockOffset: z.number().int(),
      originalLength: z.number().int().nonnegative(),
      encodedLength: z.number().int().nonnegative(),
      fitsInPlace: z.boolean()
    })
  )
})

export type SongEditPlanResult = z.infer<typeof songEditPlanSchema>

/**
 * What a note's key means, and who else an edit to it would reach.
 *
 * Both halves are things the piano roll cannot work out for itself and that a
 * person will otherwise discover by breaking something: a drum kit uses the key
 * to pick the drum, and a pattern body is often shared between tracks.
 */
export const songNoteContextSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  /** How the instrument reads this note's key. */
  keyRole: z.enum(['pitch', 'percussion', 'keySplit', 'unknown']),
  /** Whether the voice ignores pitch entirely. */
  fixedFrequency: z.boolean(),
  instrument: z.string(),
  /** What moving the note by one semitone, and by an octave, would do. */
  upOneEffect: z.enum(['pitch', 'instrument', 'silent', 'unknown']),
  upOctaveEffect: z.enum(['pitch', 'instrument', 'silent', 'unknown']),
  /** Tracks that reach the block this command lives in. */
  sharedWithTracks: z.array(z.number().int()),
  /** Pointers into that block, its own loop jump included. */
  referrerCount: z.number().int().nonnegative()
})

export type SongNoteContextResult = z.infer<typeof songNoteContextSchema>

/**
 * A MIDI file, as the import screen needs to describe it.
 *
 * The timing figures matter as much as the notes. MP2K has 24 ticks to a beat
 * and a MIDI file can have any resolution it likes, so whether a part survives
 * the conversion intact is the first thing anyone importing music wants to know
 * — before they spend an afternoon assigning instruments to it.
 */
export const midiImportSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  fileName: z.string(),
  /** Where the file lives on disk, so an edited copy can be reloaded in place. */
  filePath: z.string().default(''),
  beatsPerMinute: z.number(),
  beatsPerBar: z.number(),
  lengthBeats: z.number(),
  ticksPerBeat: z.number().int(),
  warnings: z.array(z.string()),
  tracks: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      name: z.string(),
      noteCount: z.number().int().nonnegative(),
      lowKey: z.number().int(),
      highKey: z.number().int(),
      /** MIDI channels the part used; 9 is the drum channel. */
      channels: z.array(z.number().int()),
      programs: z.array(z.number().int()),
      /** Last Program Change in effect when this part's first note begins. */
      initialProgram: z.number().int().min(0).max(127).nullable(),
      /** Program Change events in the source; more than one needs manual review. */
      programChanges: z.number().int().nonnegative(),
      /** Effective CC7 × CC11 value at the start of the part. */
      initialVolume: z.number().int().min(0).max(127),
      /** CC10 at the start, converted from MIDI's 0–127 to MP2K's -64–63. */
      initialPan: z.number().int().min(-64).max(63),
      /** Whether the source explicitly supplied CC7 or CC11. */
      sourceVolume: z.boolean(),
      /** Whether the source explicitly supplied CC10. */
      sourcePan: z.boolean(),
      /** Timed source-MIDI mix changes that will remain as score automation. */
      volumeChanges: z.number().int().nonnegative(),
      panChanges: z.number().int().nonnegative(),
      /** True when every onset lands exactly on an MP2K tick. */
      timingExact: z.boolean(),
      worstDriftTicks: z.number(),
      tooShort: z.number().int().nonnegative(),
      /** How many notes overlap, which one MP2K track can only partly play. */
      overlapping: z.number().int().nonnegative()
    })
  )
})

export type MidiImportResult = z.infer<typeof midiImportSchema>

/** How one imported part should be played, chosen in the import screen. */
export const importPartSchema = z.object({
  track: z.number().int().nonnegative(),
  voice: z.number().int().min(0).max(127),
  transpose: z.number().int().min(-48).max(48),
  volume: z.number().int().min(0).max(127),
  pan: z.number().int().min(-64).max(63)
})

export const importPreviewRequestSchema = z.object({
  sessionId: z.string().min(1),
  /** Silent parts to leave room for, so a melody has somewhere to be written. */
  extraTracks: z.number().int().min(0).max(8).optional(),
  /** The song whose voicegroup the preview borrows its instruments from. */
  songId: z.number().int().nonnegative(),
  parts: z.array(importPartSchema).max(16),
  quantiseBeats: z.number().nonnegative(),
  monophonic: z.boolean(),
  /** Overrides the file's own tempo; absent means play it as written. */
  beatsPerMinute: z.number().min(20).max(400).optional(),
  /** Loop length heard in preview and written to a scratch layout. */
  /** Zero means play once; a positive value is the loop length. */
  loopBeats: z.number().nonnegative().optional(),
  /** MP2K reverb depth, with its enable bit added by the main process. */
  reverb: z.number().int().min(0).max(127).optional()
})

export type ImportPreviewRequest = z.infer<typeof importPreviewRequestSchema>

/**
 * Writing the imported song into the cartridge for real.
 *
 * `songId` still names the voicegroup the instruments come from;
 * `destinationSongId` names the slot whose table entry is repointed. They are
 * different on purpose — a song can borrow one theme's instruments and replace
 * another theme entirely.
 */
export const commitImportRequestSchema = importPreviewRequestSchema.extend({
  /**
   * The editable score to write, when one exists.
   *
   * This is deliberately separate from `songId`: changing instrument banks
   * changes the donor song but must never change which scratch score owns the
   * notes the user edited.
   */
  scratchSongId: z.number().int().nonnegative().optional(),
  destinationSongId: z.number().int().nonnegative()
})

export type CommitImportRequest = z.infer<typeof commitImportRequestSchema>

/**
 * A new native MP2K score, with no MIDI standing behind it.
 *
 * The donor song supplies only the instrument bank. The returned scratch song
 * owns its own notes, mixer state, tempo, loop and edit history from then on.
 */
export const blankSongRequestSchema = z.object({
  sessionId: z.string().min(1),
  /** Song whose voicegroup the new score starts with, and the scratch slot id. */
  songId: z.number().int().nonnegative(),
  /** Initial instrument for each track; array length is the track count. */
  voices: z.array(z.number().int().min(0).max(127)).min(1).max(10),
  beatsPerMinute: z.number().min(20).max(400),
  /** Blank scores loop so their editable canvas has a real, audible duration. */
  loopBeats: z.number().positive().max(9999),
  /** MP2K reverb depth, with its enable bit added by the main process. */
  reverb: z.number().int().min(0).max(127),
  /** A project only: the new song's name, which becomes `mus_<name>` and `MUS_<NAME>`. */
  name: z.string().max(40).optional()
})

export type BlankSongRequest = z.infer<typeof blankSongRequestSchema>

/**
 * A project only: an outside MIDI file, chosen in a native picker, becomes a
 * new project song as written (see `prepareImportedMidi`), not re-exported.
 */
export const projectMidiImportRequestSchema = z.object({
  sessionId: z.string().min(1),
  /** Song whose voicegroup and mid2agb options the new song borrows. */
  songId: z.number().int().nonnegative(),
  /** Defaults to the file's name. */
  name: z.string().max(40).optional(),
  reverb: z.number().int().min(0).max(127),
  /** Add `[`/`]` around the whole song when the file has no loop markers. */
  loop: z.boolean()
})

export type ProjectMidiImportRequest = z.infer<typeof projectMidiImportRequestSchema>

/** Places an already-editable scratch score in a cartridge song slot. */
export const scratchSongCommitRequestSchema = z.object({
  sessionId: z.string().min(1),
  scratchSongId: z.number().int().nonnegative(),
  destinationSongId: z.number().int().nonnegative()
})

export type ScratchSongCommitRequest = z.infer<typeof scratchSongCommitRequestSchema>

/**
 * The instruments one voicegroup offers, described rather than numbered.
 *
 * Choosing an instrument by index is choosing blind: entry 0 of Littleroot's
 * bank is a drum kit, which is a surprising thing for a part named "Piano" to
 * turn into. What a musician needs is what each entry *is* — whether it is
 * pitched at all, what it is made of, and where on the keyboard it works.
 */
export const voicePaletteSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  /** Raw GBA pointer, used to keep a bank picker in sync through undo/redo. */
  voicegroup: z.number().int().nonnegative(),
  voices: z.array(
    z.object({
      voice: z.number().int(),
      /** 'directSound', 'square1', 'wave', 'noise', … */
      kind: z.string(),
      /** 'percussion', 'key split', 'fixed frequency', 'reversed'. */
      flags: z.array(z.string()),
      /** True when the key sets pitch — false for a drum kit or a fixed voice. */
      pitched: z.boolean(),
      /** Keys this voice is used at in the songs that select it, when known. */
      lowKey: z.number().int().nullable(),
      highKey: z.number().int().nullable(),
      /** True when a song in this ROM actually uses it. */
      used: z.boolean(),
      drums: z
        .array(z.object({ key: z.number().int().min(0).max(127), label: z.string() }))
        .optional(),
      label: z.string()
    })
  )
})

export type VoicePaletteResult = z.infer<typeof voicePaletteSchema>

/** Where an exported file ended up, or why it did not. */
export const exportedFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string(),
  /** Parts written, so the caller can say what left the building. */
  trackCount: z.number().int().nonnegative(),
  noteCount: z.number().int().nonnegative()
})

export type ExportedFileResult = z.infer<typeof exportedFileSchema>

/**
 * The outcome of laying an imported file out as a song.
 *
 * A scratch song is playable and editable but lives past the end of the ROM, so
 * it cannot be saved — which the result says plainly rather than leaving to be
 * discovered at the moment somebody tries.
 */
export const importToSongSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  songId: z.number().int().nonnegative(),
  trackCount: z.number().int().nonnegative(),
  noteCount: z.number().int().nonnegative(),
  /** Bytes the song occupies, which is what saving it would have to find. */
  bytes: z.number().int().nonnegative(),
  /** Notes shortened because one note command cannot exceed 223 ticks. */
  shortenedNotes: z.number().int().nonnegative()
})

export type ImportToSongResult = z.infer<typeof importToSongSchema>

export type SongTimelineResult = z.infer<typeof songTimelineSchema>

export type VoiceSummaryResult = z.infer<typeof voiceSummarySchema>
export type SongVoicesResult = z.infer<typeof songVoicesSchema>
export type VoicePreviewResult = z.infer<typeof voicePreviewSchema>

export type MapRender = z.infer<typeof mapRenderSchema>

/**
 * The session's edit history, and whether it has reached a file.
 *
 * Returned by undo, redo, and a plain read, so any surface can show accurate
 * controls without tracking edits of its own. `changed` names what just moved,
 * or is null when the call only reported state or had nothing to do — both
 * normal answers rather than errors.
 */
export const historyEntrySchema = z.object({
  title: z.string(),
  changedByteCount: z.number().int().nonnegative(),
  patches: z.array(
    z.object({
      offset: z.number().int().nonnegative(),
      length: z.number().int().positive(),
      beforeHex: z.string(),
      afterHex: z.string(),
      reason: z.string()
    })
  ),
  /**
   * Files this change rewrites, for a source project.
   *
   * The other arm of the same idea as `patches`: a ROM edit is bytes at an
   * offset, a project edit is a file. Both are "what this will change, before
   * you commit to it", and the panel that lists them is the same panel.
   *
   * Absent on a ROM change, empty never — a project edit that touched no file
   * is an edit that did nothing, and says so through `changedByteCount`.
   */
  files: z
    .array(
      z.object({
        path: z.string(),
        /** What changed, in the project's own terms: "Paint 3 tiles". */
        summary: z.string(),
        byteDelta: z.number().int()
      })
    )
    .optional()
})

/**
 * The project's git repository, as a place to put work.
 *
 * A decomp project *is* a git repository, and the editor writing into it is
 * unusually well placed to help keep a history: every write it makes already
 * carries a sentence. Without this, a week's work arrives as a hundred changed
 * files under one message that describes none of them.
 */
export const projectGitViewSchema = z.object({
  available: z.boolean(),
  /** Why there is nothing to offer, when there is not. */
  reason: z.string(),
  branch: z.string(),
  /** The last commit's subject, so "where am I" needs no second window. */
  headSubject: z.string(),
  /** `a merge`, `a rebase`… — set while committing would be the wrong move. */
  interrupted: z.string(),
  /** Everything git sees, so what is *not* being committed is visible too. */
  changed: z.array(z.object({ path: z.string(), status: z.string() })),
  /**
   * What this session wrote, with the reasons that reached each file.
   *
   * Only files git agrees have changed: a write matching what was already
   * there leaves nothing to commit, and offering it would make an empty one.
   */
  touched: z.array(z.object({ path: z.string(), reasons: z.array(z.string()) })),
  /** Reserved: files holding both the app's work and hand edits. */
  alsoEditedByHand: z.array(z.string())
})
export type ProjectGitView = z.infer<typeof projectGitViewSchema>

export const projectGitCommitRequestSchema = z.object({
  sessionId: z.string(),
  /** Project-relative, and never a wildcard: only what was named is committed. */
  paths: z.array(z.string()).min(1),
  message: z.string().min(1)
})
export type ProjectGitCommitRequest = z.infer<typeof projectGitCommitRequestSchema>

export const projectGitCommitResultSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  files: z.number().int().nonnegative()
})
export type ProjectGitCommitResult = z.infer<typeof projectGitCommitResultSchema>

export const historyStateSchema = z.object({
  changed: z.string().nullable(),
  undoDepth: z.number().int().nonnegative(),
  redoDepth: z.number().int().nonnegative(),
  /**
   * What the next undo would take back, in words ("Painted 34 squares on Route
   * 103"), or null when there is nothing to undo. Both backends fill it; the
   * Undo buttons' tooltips read it.
   */
  undoTitle: z.string().nullable(),
  /** What the next redo would put back, or null. */
  redoTitle: z.string().nullable(),
  hasUnsavedChanges: z.boolean(),
  /** Applied changes, oldest first. Present only when asked for. */
  entries: z.array(historyEntrySchema)
})
export type HistoryEntry = z.infer<typeof historyEntrySchema>
export type HistoryState = z.infer<typeof historyStateSchema>

/** Unsaved work the main window must protect before it is allowed to close. */
export const closeGuardStateSchema = z.object({
  sessionId: z.string().uuid().nullable(),
  hasDraftChanges: z.boolean(),
  hasUnsavedChanges: z.boolean()
})
export type CloseGuardState = z.infer<typeof closeGuardStateSchema>

export const mapPaintRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  edits: z
    .array(
      z
        .object({
          x: z.number().int().nonnegative(),
          y: z.number().int().nonnegative(),
          /** Each field is optional; absent means the cell keeps what it had. */
          metatileId: z.number().int().nonnegative().optional(),
          collision: z.number().int().min(0).max(3).optional(),
          elevation: z.number().int().min(0).max(15).optional()
        })
        .refine(
          (edit) =>
            edit.metatileId !== undefined ||
            edit.collision !== undefined ||
            edit.elevation !== undefined,
          { message: 'A cell edit must change at least one field' }
        )
    )
    .min(1)
    .max(20000),
  /** Which grid the edits address. The border is the block drawn beyond the edges. */
  target: z.enum(['map', 'border']),
  /**
   * Required when the layout is shared, so painting a layout used by other
   * maps is a deliberate act rather than a surprise.
   */
  acceptSharedLayout: z.boolean(),
  /**
   * What the change is called in the history and the Undo tooltip, in the
   * mapper's words ("Line of 12 squares on Route 103"). The renderer knows the
   * gesture and the map's name as shown; absent, a plainer title is made.
   */
  title: z.string().min(1).max(200).optional()
})

export type MapPaintRequest = z.infer<typeof mapPaintRequestSchema>

export const eventEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  kind: z.enum(['object', 'warp', 'coord', 'background']),
  index: z.number().int().nonnegative(),
  changes: z.record(z.string(), z.number().int()).refine((value) => Object.keys(value).length > 0, {
    message: 'An edit must change at least one field'
  })
})

export type EventEditRequest = z.infer<typeof eventEditRequestSchema>

/**
 * Several events moved to new squares, as one edit.
 *
 * A range selected on the map and dragged is one gesture and should be one
 * entry in the history. Done as a loop of single edits it was eight, and on a
 * project it did not work at all past the first: the writer refuses a plan
 * whose file has moved under it, which the previous write had just done.
 */
export const eventMovesRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  moves: z
    .array(
      z.object({
        kind: z.enum(['object', 'warp', 'coord', 'background']),
        index: z.number().int().nonnegative(),
        x: z.number().int().nonnegative(),
        y: z.number().int().nonnegative()
      })
    )
    .min(1),
  /**
   * What the change is called in the history and the Undo tooltip, in the
   * mapper's words ("Line of 12 squares on Route 103"). The renderer knows the
   * gesture and the map's name as shown; absent, a plainer title is made.
   */
  title: z.string().min(1).max(200).optional()
})
export type EventMovesRequest = z.infer<typeof eventMovesRequestSchema>

/**
 * Several events removed, as one edit.
 *
 * Warps are absent by the same rule that keeps them out of `removeEvent`: they
 * are addressed by index from other maps, so removing one silently redirects
 * every warp that pointed past it.
 */
export const eventRemovalsRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  removals: z
    .array(
      z.object({
        kind: z.enum(['object', 'coord', 'background']),
        index: z.number().int().nonnegative()
      })
    )
    .min(1),
  /** Same policy the single removal takes, for a map that shares its events. */
  acceptShared: z.boolean().default(false)
})
export type EventRemovalsRequest = z.infer<typeof eventRemovalsRequestSchema>
export type EventFieldSummary = z.infer<typeof eventFieldSchema>

/**
 * A deliberately small structural-script recipe.
 *
 * V1 does one complete, reviewable job: fork a selected object's script and
 * make that object use an existing trainer record. Raw commands and offsets do
 * not cross the bridge; the main process owns compilation and placement.
 */
/**
 * Mint a trainer and give it to an NPC, in one action.
 *
 * Separate from `trainerEventLogicInstallRequestSchema` because that one names
 * an existing record by id, and in a decomp project there is frequently no free
 * one to name — every id is referenced by a script, a rematch table or
 * `battle_setup.c`, so reuse shares a defeat flag with whoever had it.
 *
 * `constant` is optional: left out, the writer mints one from the map and the
 * trainer's name, because two Youngster Bens on two routes are two trainers.
 * The class, pic, music, AI and species are checked against the vocabulary the
 * project's own `trainers.party` already uses, so a choice here cannot become a
 * build failure later.
 */
/**
 * A trainer an NPC's script battles.
 *
 * `id` is what every editor keys on; `constant` is what a project's script
 * actually writes and is null on a ROM, where scripts name trainers by number.
 * Both are carried because the workspace needs to look a record up *and* tell
 * you what to type.
 */
export const scriptTrainerReferenceSchema = z.object({
  id: z.number().int().nonnegative().nullable(),
  constant: z.string().nullable()
})
export type ScriptTrainerReference = z.infer<typeof scriptTrainerReferenceSchema>

export const scriptTrainersRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  eventIndex: z.number().int().nonnegative()
})
export type ScriptTrainersRequest = z.infer<typeof scriptTrainersRequestSchema>

/**
 * The collision the rest of the game would give every square on one map.
 *
 * Returned for review, never applied on the way out. The counts are half the
 * answer: at 95% confidence this speaks for roughly 58% of a freshly drawn
 * map's squares and declines the rest, and a person deciding whether to take it
 * needs to know how much was left to them.
 */
export const collisionProposalSchema = z.object({
  edits: z.array(
    z.object({ index: z.number().int().nonnegative(), collision: z.number().int().min(0).max(3) })
  ),
  /** Squares the game already agrees with. */
  agreed: z.number().int().nonnegative(),
  /** Squares whose block the game never paints, so nothing can be said. */
  unknownCells: z.number().int().nonnegative(),
  /** Squares whose block is genuinely used both ways. */
  ambiguousCells: z.number().int().nonnegative(),
  checkedCells: z.number().int().nonnegative(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative()
})
export type CollisionProposalView = z.infer<typeof collisionProposalSchema>

export const collisionProposalRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
export type CollisionProposalRequest = z.infer<typeof collisionProposalRequestSchema>

export const trainerCreateAndInstallRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  eventIndex: z.number().int().nonnegative(),
  expectedScriptPointer: z.number().int().nonnegative(),
  /** `TRAINER_ROUTE1_BEN`; minted from the map and name when absent. */
  constant: z.string().trim().max(64).optional(),
  trainerName: z.string().trim().min(1).max(20),
  trainerClass: z.string().trim().min(1).max(40),
  pic: z.string().trim().min(1).max(40),
  gender: z.string().trim().max(16).optional(),
  music: z.string().trim().max(32).optional(),
  ai: z.string().trim().max(96).optional(),
  party: z
    .array(
      z.object({
        species: z.string().trim().min(1).max(40),
        level: z.number().int().min(1).max(100)
      })
    )
    .min(1)
    .max(6),
  introText: z.string().trim().min(1).max(512),
  defeatText: z.string().trim().min(1).max(512),
  afterText: z.string().trim().min(1).max(512),
  sightRange: z.number().int().min(1).max(15)
})
export type TrainerCreateAndInstallRequest = z.infer<typeof trainerCreateAndInstallRequestSchema>

/** What a project can offer when making a trainer, read from its own files. */
export const trainerCreationOptionsSchema = z.object({
  /** False on a ROM, where growing `gTrainers` means repointing the table. */
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  /** The id a new trainer would take, and how many more fit. */
  nextId: z.number().int().nonnegative(),
  headroom: z.number().int(),
  classes: z.array(z.string()),
  pics: z.array(z.string()),
  music: z.array(z.string()),
  ai: z.array(z.string()),
  genders: z.array(z.string()),
  species: z.array(z.string()),
  /**
   * Every trainer's identifier and where it already stands.
   *
   * The workspace used to show display names only. A display name is not what a
   * script references and is not unique — renaming a trainer left nothing on
   * screen connecting it to the `TRAINER_*` the map has to name, and two
   * trainers may share a name while never sharing a constant. `usedOn` is every
   * map whose script already battles this record: a second entry there means a
   * shared defeat flag, because the flag is derived from the id.
   *
   * `alsoIn` is everywhere else that names it — a rematch table,
   * `battle_setup.c`, a Match Call entry, a script outside `data/maps`. Those
   * are the claims that make a record look free while it is not, and they are
   * the half a map-only count misses: reclaiming `TRAINER_SAWYER_1`, which no
   * second map names, made the Mt Chimney hiker a Youngster and left him
   * halfway through a rematch chain, with a clean build either side of it.
   */
  records: z.array(
    z.object({
      id: z.number().int().nonnegative(),
      constant: z.string(),
      usedOn: z.array(z.string()),
      alsoIn: z.array(z.string())
    })
  )
})
export type TrainerCreationOptions = z.infer<typeof trainerCreationOptionsSchema>

export const trainerEventLogicInstallRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  eventIndex: z.number().int().nonnegative(),
  expectedScriptPointer: z.number().int().nonnegative(),
  trainerId: z.number().int().min(1).max(0xffff),
  introText: z.string().trim().min(1).max(512),
  defeatText: z.string().trim().min(1).max(512),
  afterText: z.string().trim().min(1).max(512),
  sightRange: z.number().int().min(1).max(15)
})

export type TrainerEventLogicInstallRequest = z.infer<typeof trainerEventLogicInstallRequestSchema>

/**
 * Six stats, each either a number or **unstated**.
 *
 * `null` is not zero. A `.party` file that omits a stat is asking `trainerproc`
 * for its default — 31 for an IV, 0 for an EV — and a spread that wrote six
 * numbers where the author wrote two would change four values nobody asked
 * about. Every key is present so a form can round-trip the whole spread; what
 * each key carries is the three-valued answer.
 */
export const trainerPartyStatSpreadSchema = z.object({
  hp: z.number().int().min(0).max(255).nullable(),
  attack: z.number().int().min(0).max(255).nullable(),
  defense: z.number().int().min(0).max(255).nullable(),
  spAttack: z.number().int().min(0).max(255).nullable(),
  spDefense: z.number().int().min(0).max(255).nullable(),
  speed: z.number().int().min(0).max(255).nullable()
})

/**
 * What a `.party` file states about a Pokémon that a compiled record cannot.
 *
 * Three-valued throughout, matching the writer beneath it: **absent** leaves
 * the line alone, **null** removes it so the game's default applies, and a
 * value writes it. That distinction is the whole reason this is not a plain
 * record — "give this Pokémon no nature" and "do not touch its nature" are
 * different edits to a format where a missing line means "ask the engine".
 *
 * Names arrive as either spelling. `ABILITY_KEEN_EYE` and `Keen Eye` are one
 * ability to `trainerproc`, so the write compares them normalised and keeps
 * whichever vocabulary the caller sent — a project that spells its file in
 * display names does not get constants injected into it by an edit two fields
 * away.
 */
export const trainerPartySourceEditSchema = z.object({
  nickname: z.string().max(10).nullable().optional(),
  gender: z.enum(['M', 'F']).nullable().optional(),
  /** An `ABILITY_*` constant or the display name; the write normalises. */
  ability: z.string().nullable().optional(),
  /** A `NATURE_*` constant or the display name. */
  nature: z.string().nullable().optional(),
  /**
   * A `BALL_*` constant or the display name.
   *
   * `BALL_`, not `ITEM_`: `trainerproc` prints this field through
   * `fprint_constant(f, "BALL", …)`, so `ITEM_ULTRA_BALL` here would compile to
   * `BALL_ITEM_ULTRA_BALL` and stop the build.
   */
  ball: z.string().nullable().optional(),
  happiness: z.number().int().min(0).max(255).nullable().optional(),
  shiny: z.boolean().nullable().optional(),
  /** A `TYPE_*` constant or the display name. */
  teraType: z.string().nullable().optional(),
  gigantamax: z.boolean().nullable().optional(),
  dynamaxLevel: z.number().int().min(0).max(10).nullable().optional(),
  ivs: trainerPartyStatSpreadSchema.nullable().optional(),
  evs: trainerPartyStatSpreadSchema.nullable().optional()
})

export const trainerPartyMemberEditSchema = z.object({
  iv: z.number().int().min(0).max(255),
  level: z.number().int().min(1).max(100),
  speciesId: z.number().int().positive(),
  heldItemId: z.number().int().nonnegative(),
  moveIds: z.tuple([
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative(),
    z.number().int().nonnegative()
  ]),
  /**
   * Which slot of the file as read this member *is*, one-based.
   *
   * Present, it pins the member to that block whatever position it now holds in
   * the list; absent, the member is a new Pokémon to append. A request where no
   * member carries one — a ROM party, or a client written before this field —
   * aligns by position as it always did.
   *
   * It exists because removal and edit travel together. Remove slot 2 and keep
   * 1 and 3, and the list the renderer sends is `[1, 3]`; aligned by position
   * that second member is compared against file slot 2, and slot 2 is rewritten
   * into a copy of slot 3 before being deleted.
   */
  fileSlot: z.number().int().min(1).max(6).optional(),
  source: trainerPartySourceEditSchema.optional()
})

export const trainerPartyEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  trainerId: z.number().int().nonnegative(),
  expectedPartyPointer: z.number().int().nonnegative(),
  expectedPartyFlags: z.number().int().min(0).max(0xff),
  expectedPartySize: z.number().int().min(0).max(6),
  hasCustomMoves: z.boolean(),
  hasHeldItems: z.boolean(),
  members: z.array(trainerPartyMemberEditSchema).min(1).max(6),
  /**
   * Slots of the file as read to delete, one-based.
   *
   * Applied after the edits, so these number the file the request was made
   * against rather than whatever the edits left behind. A slot named here may
   * not also be carried by a member as `fileSlot`: removing and editing the
   * same Pokémon in one request is a contradiction, not a sequence.
   */
  removeSlots: z.array(z.number().int().min(1).max(6)).optional(),
  /**
   * Trainer-level fields a `.party` file states and a compiled record derives.
   *
   * Same three values: absent leaves the line alone, null removes it, a string
   * writes it.
   */
  trainer: z
    .object({
      battleType: z.string().nullable(),
      mugshot: z.string().nullable(),
      startingStatus: z.string().nullable(),
      difficulty: z.string().nullable()
    })
    .partial()
    .optional()
})

export type TrainerPartyEditRequest = z.infer<typeof trainerPartyEditRequestSchema>
export type TrainerPartySourceEdit = z.infer<typeof trainerPartySourceEditSchema>
export type TrainerPartyStatSpread = z.infer<typeof trainerPartyStatSpreadSchema>

/**
 * Pictures for trainer and party values a person is *choosing*.
 *
 * Bounded on purpose. The trainer editor shows at most a party of six plus the
 * portrait beside it, and the renderer asks only for ids it has not already
 * cached, so a request stays a handful of small images rather than a way to ask
 * for every sprite in the ROM at once.
 */
export const trainerAssetRequestSchema = z.object({
  sessionId: z.string().uuid(),
  speciesIds: z.array(z.number().int().nonnegative()).max(24).default([]),
  itemIds: z.array(z.number().int().nonnegative()).max(24).default([]),
  portraitIds: z.array(z.number().int().nonnegative()).max(256).default([])
})

export type TrainerAssetRequest = z.infer<typeof trainerAssetRequestSchema>

export const trainerGraphicSchema = z.object({
  id: z.number().int().nonnegative(),
  image: z.string()
})

export const trainerAssetsSchema = z.object({
  species: z.array(trainerGraphicSchema),
  items: z.array(trainerGraphicSchema),
  portraits: z.array(trainerGraphicSchema)
})

export type TrainerAssetsResult = z.infer<typeof trainerAssetsSchema>

/**
 * One species, with what a picker filters and sorts on.
 *
 * Types and abilities come as each document spells them -- a ROM's own name
 * table (`FIGHT`, `PSYCHC`), a project's constants (`TYPE_FIGHTING`) -- and the
 * renderer owns turning them into one vocabulary. A stat is null where a
 * project states it as something other than a number.
 */
export const speciesRosterEntrySchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  /** `SPECIES_PIDGEY` on a project; absent on a ROM, which has no constants. */
  constant: z.string().optional(),
  types: z.array(z.string()),
  abilities: z.array(z.string()),
  /** HP, Attack, Defense, Sp. Atk, Sp. Def, Speed. */
  stats: z.array(z.number().int().nonnegative().nullable()).length(6),
  /** Something evolves into it. */
  evolvesFrom: z.boolean(),
  /** It evolves into something. */
  evolvesInto: z.boolean()
})

export type SpeciesRosterEntry = z.infer<typeof speciesRosterEntrySchema>

export const speciesRosterSchema = z.array(speciesRosterEntrySchema)

export const trainerNamedValueSchema = z.object({
  value: z.number().int().nonnegative(),
  label: z.string()
})

export const trainerFieldChoicesSchema = z.object({
  classes: z.array(trainerNamedValueSchema),
  encounterMusic: z.array(trainerNamedValueSchema),
  /** `value` is a bit position in the trainer's `aiFlags` word, not an id. */
  aiFlags: z.array(trainerNamedValueSchema),
  /** Portraits this ROM holds; 0 when the table could not be measured. */
  portraitCount: z.number().int().nonnegative()
})

export type TrainerFieldChoicesResult = z.infer<typeof trainerFieldChoicesSchema>

/**
 * One level-up learnset slot: the level a Pokémon reaches and the move it
 * learns there. Sent and received as a plain array in stored order — level
 * order is the domain's business, not this contract's.
 */
export const learnsetEntrySchema = z.object({
  level: z.number().int().min(0).max(100),
  move: z.number().int().min(1).max(0x1ff)
})

export type LearnsetEntry = z.infer<typeof learnsetEntrySchema>

export const learnsetConsumerSchema = z.object({
  id: z.string(),
  describedBy: z.string()
})

export const learnsetEntriesResultSchema = z.object({
  species: z.number().int().nonnegative(),
  entries: z.array(learnsetEntrySchema),
  /** Every species whose slot currently names this same learnset, including this one. */
  sharedWith: z.array(learnsetConsumerSchema)
})

export type LearnsetEntriesResult = z.infer<typeof learnsetEntriesResultSchema>

export const learnsetEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  entries: z.array(learnsetEntrySchema).max(63),
  /** Required once `sharedWith` names more than one species; see `learnsetConsumerSchema`. */
  acceptShared: z.boolean()
})

export type LearnsetEditRequest = z.infer<typeof learnsetEditRequestSchema>

export const previewLearnsetDetachRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative()
})

export type PreviewLearnsetDetachRequest = z.infer<typeof previewLearnsetDetachRequestSchema>

/** One evolution slot: a species has a fixed number of these, unused ones read method 0. */
export const evolutionSlotSchema = z.object({
  method: z.number().int().min(0).max(0xffff),
  parameter: z.number().int().min(0).max(0xffff),
  target: z.number().int().min(0).max(0xffff)
})

export type EvolutionSlot = z.infer<typeof evolutionSlotSchema>

export const evolutionEntriesResultSchema = z.object({
  species: z.number().int().nonnegative(),
  slotCount: z.number().int().nonnegative(),
  methodLabels: z.array(z.string()),
  slots: z.array(evolutionSlotSchema)
})

export type EvolutionEntriesResult = z.infer<typeof evolutionEntriesResultSchema>

export const evolutionEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  slots: z.array(evolutionSlotSchema)
})

export type EvolutionEditRequest = z.infer<typeof evolutionEditRequestSchema>

/**
 * One row of a species' `struct FormChange[]` — Mega Evolution, Gigantamax,
 * and every other form change this project's expansion adds, none of which a
 * ROM has any counterpart for. `method` is the `FORM_CHANGE_*` name itself,
 * not an index into a label list: unlike an evolution method, there is no
 * fixed enum position an id would mean the same thing at across projects that
 * add or drop config flags. `param1`/`param2` are the constant text the file
 * states — `ITEM_VENUSAURITE`, `HP_HIGHER_THAN` — resolved to a number only
 * where the reader can tell the token is `SPECIES_*`, `ITEM_*` or `MOVE_*`.
 */
export const formChangeRowSchema = z.object({
  method: z.string().min(1).max(64),
  targetSpecies: z.number().int().nonnegative(),
  param1: z.union([z.string(), z.number()]).optional(),
  param2: z.union([z.string(), z.number()]).optional()
})

export type FormChangeRow = z.infer<typeof formChangeRowSchema>

export const speciesFormsResultSchema = z.object({
  species: z.number().int().nonnegative(),
  /** `sVenusaurFormSpeciesIdTable`, or null where the species names none yet. */
  formSpeciesSymbol: z.string().nullable(),
  formSpecies: z.array(z.number().int().nonnegative()),
  /** `sVenusaurFormChangeTable`, or null where the species names none yet. */
  formChangeSymbol: z.string().nullable(),
  formChanges: z.array(formChangeRowSchema),
  /** Every other species whose entry names either of this species' tables. */
  sharedWith: z.array(z.string()),
  /** `FORM_CHANGE_*` in this project's own enum order, for the method picker. */
  methodOptions: z.array(z.string())
})

export type SpeciesFormsResult = z.infer<typeof speciesFormsResultSchema>

export const speciesFormsEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  formSpecies: z.array(z.number().int().nonnegative()).max(32),
  formChanges: z.array(formChangeRowSchema).max(32)
})

export type SpeciesFormsEditRequest = z.infer<typeof speciesFormsEditRequestSchema>

export const pokedexDescriptionEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  text: z.string().max(1024)
})

export type PokedexDescriptionEditRequest = z.infer<typeof pokedexDescriptionEditRequestSchema>

export const itemDescriptionEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  item: z.number().int().nonnegative(),
  text: z.string().max(1024)
})

export type ItemDescriptionEditRequest = z.infer<typeof itemDescriptionEditRequestSchema>

/**
 * Any fixed-width map record the editor can write.
 *
 * All of them are in place: none can grow, so none needs an allocator.
 */
export const mapRecordTargetSchema = z.discriminatedUnion('record', [
  z.object({ record: z.literal('header') }),
  z.object({ record: z.literal('connection'), index: z.number().int().nonnegative() }),
  z.object({
    record: z.literal('encounter-area'),
    area: z.enum(['land', 'water', 'rockSmash', 'fishing'])
  }),
  z.object({
    record: z.literal('encounter-slot'),
    area: z.enum(['land', 'water', 'rockSmash', 'fishing']),
    slot: z.number().int().nonnegative()
  })
])

export const mapRecordEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  target: mapRecordTargetSchema,
  changes: z.record(z.string(), z.number().int()).refine((value) => Object.keys(value).length > 0, {
    message: 'An edit must change at least one field'
  })
})

export type MapRecordTarget = z.infer<typeof mapRecordTargetSchema>
export type MapRecordEditRequest = z.infer<typeof mapRecordEditRequestSchema>

/**
 * Battle sprites — trainer portraits and species front/back pics — as the
 * Sprite Studio edits them.
 *
 * Graphics travel as base64 packed 4bpp tiles for the whole sheet (frames
 * stacked vertically; the height is measured from the stream, since Castform
 * is four frames tall and Deoxys two). Palettes travel as BGR555 colour
 * arrays in whole sixteen-colour banks. `sharedWithIds` names every asset id
 * whose table slot resolves to the same stream, self included, so the editor
 * can ask for the shared-impact acknowledgement before planning refuses it.
 */
export const spriteAssetKindSchema = z.enum(['trainer-portrait', 'species', 'species-icon'])
export const spriteGraphicPartSchema = z.enum(['front', 'back'])
export const spritePaletteVariantSchema = z.enum(['normal', 'shiny'])

export const spriteAssetSummarySchema = z.object({
  id: z.number().int().nonnegative(),
  label: z.string(),
  image: z.string()
})

export const spriteAssetListSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  kind: spriteAssetKindSchema,
  backend: z.enum(['rom', 'project']).optional(),
  assets: z.array(spriteAssetSummarySchema)
})

export const spriteAssetGraphicSchema = z.object({
  part: spriteGraphicPartSchema,
  /** Base64 packed 4bpp tiles for the whole sheet. */
  tiles: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  sharedWithIds: z.array(z.number().int().nonnegative())
})

export const spriteAssetPaletteSchema = z.object({
  variant: spritePaletteVariantSchema,
  colors: z.array(z.number().int().min(0).max(0x7fff)).min(16).max(256),
  sharedWithIds: z.array(z.number().int().nonnegative())
})

export const spriteAssetDetailSchema = z.object({
  status: z.enum(['unavailable', 'ready']),
  reason: z.string(),
  kind: spriteAssetKindSchema,
  id: z.number().int().nonnegative(),
  label: z.string(),
  backend: z.enum(['rom', 'project']).optional(),
  graphics: z.array(spriteAssetGraphicSchema),
  palettes: z.array(spriteAssetPaletteSchema),
  sourceFiles: z
    .array(
      z.object({
        path: z.string(),
        role: z.string(),
        declaredBy: z.string()
      })
    )
    .optional(),
  /**
   * False for party icons: their palettes are shared by a third of the dex
   * each, so the per-species edit is which palette, never its colours. The
   * palette entry then carries every shared palette as read-only banks.
   */
  paletteEditable: z.boolean().default(true),
  /** Which shared icon palette this species uses. Icons only. */
  iconPaletteIndex: z.number().int().nonnegative().optional(),
  iconPaletteCount: z.number().int().positive().optional()
})

export const spriteAssetEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  kind: spriteAssetKindSchema,
  id: z.number().int().nonnegative(),
  graphics: z.array(
    z.object({
      part: spriteGraphicPartSchema,
      /** Base64 packed 4bpp tiles; must decompress-match the sheet's size. */
      tiles: z.string()
    })
  ),
  palettes: z.array(
    z.object({
      variant: spritePaletteVariantSchema,
      colors: z.array(z.number().int().min(0).max(0x7fff)).min(16).max(256)
    })
  ),
  /** Reassigns which shared icon palette this species uses. Icons only. */
  iconPaletteIndex: z.number().int().nonnegative().optional(),
  acceptShared: z.boolean()
})

export const spriteAssetStreamSchema = z.object({
  part: z.string(),
  strategy: z.enum(['in-place', 'relocated', 'source-file']),
  encoded: z.number().int().nonnegative(),
  originalSpan: z.number().int().nonnegative(),
  destinationOffset: z.number().int().nonnegative(),
  sourcePath: z.string().optional()
})

export const spriteAssetEditResultSchema = z.object({
  streams: z.array(spriteAssetStreamSchema),
  preview: changeSetPreviewSchema
})

/**
 * Saving the sheet a person is looking at — draft pixels included — as an
 * indexed 4bpp PNG, the representation `gbagfx` and this app's own importer
 * both round-trip losslessly. The renderer supplies the exact tiles and the
 * sixteen colours on screen, so an unsaved edit exports as seen.
 */
export const spriteAssetExportRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** Suggested file name; path separators are stripped before use. */
  fileName: z.string().min(1).max(120),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Base64 packed 4bpp tiles for the whole sheet. */
  tiles: z.string(),
  colors: z.array(z.number().int().min(0).max(0x7fff)).length(16)
})

export const spriteAssetExportFileSchema = z.object({
  status: z.enum(['saved', 'cancelled', 'unavailable']),
  reason: z.string(),
  filePath: z.string()
})

export type SpriteAssetExportRequest = z.infer<typeof spriteAssetExportRequestSchema>
export type SpriteAssetExportFileResult = z.infer<typeof spriteAssetExportFileSchema>

export type SpriteAssetKind = z.infer<typeof spriteAssetKindSchema>
export type SpriteGraphicPart = z.infer<typeof spriteGraphicPartSchema>
export type SpritePaletteVariant = z.infer<typeof spritePaletteVariantSchema>
export type SpriteAssetSummary = z.infer<typeof spriteAssetSummarySchema>
export type SpriteAssetList = z.infer<typeof spriteAssetListSchema>
export type SpriteAssetGraphicPayload = z.infer<typeof spriteAssetGraphicSchema>
export type SpriteAssetPalettePayload = z.infer<typeof spriteAssetPaletteSchema>
export type SpriteAssetDetail = z.infer<typeof spriteAssetDetailSchema>
export type SpriteAssetEditRequest = z.infer<typeof spriteAssetEditRequestSchema>
export type SpriteAssetStream = z.infer<typeof spriteAssetStreamSchema>
export type SpriteAssetEditResult = z.infer<typeof spriteAssetEditResultSchema>

export interface AppInfo {
  readonly name: string
  readonly version: string
}

// ---------------------------------------------------------------------------
// Five editors for data that had no editor: shops, the flag and variable
// budget, fly destinations, ROM-wide text, and the opening.
// ---------------------------------------------------------------------------

/** One command that names a shop's stock list. */
export const shopReferenceSchema = z.object({
  commandOffset: z.number().int().nonnegative(),
  /** The four bytes a relocation would rewrite. */
  pointerOffset: z.number().int().nonnegative(),
  mnemonic: z.string(),
  /** The map and event the command belongs to. */
  source: z.string()
})
export type ShopReferenceSummary = z.infer<typeof shopReferenceSchema>

/** One shop, keyed by the address its commands point at. */
export const shopSchema = z.object({
  offset: z.number().int().nonnegative(),
  pointer: z.number().int().nonnegative(),
  kind: z.enum(['items', 'decorations']),
  items: z.array(z.number().int().nonnegative()),
  /** Rendered names for the ids above, so a panel shows stock not numbers. */
  itemNames: z.array(z.string()),
  byteLength: z.number().int().nonnegative(),
  terminated: z.boolean(),
  references: z.array(shopReferenceSchema),
  /**
   * The stock list's own name, set only for a project shop — `offset` and
   * `pointer` are a stable hash there, not an address, and a header that
   * printed one as `0x…` was printing a number that names nothing. A ROM
   * shop leaves this unset; its header keeps printing the real address.
   */
  label: z.string().optional()
})
export type ShopSummary = z.infer<typeof shopSchema>

/** Every item the ROM defines, so a shop can be stocked by name. */
export const shopCatalogEntrySchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  /** The item's own inventory icon as a PNG data URL, or '' when unreadable. */
  icon: z.string()
})
export type ShopCatalogEntry = z.infer<typeof shopCatalogEntrySchema>

export const shopListSchema = z.object({
  shops: z.array(shopSchema),
  /** Item ids and names, for choosing stock rather than typing numbers. */
  catalog: z.array(shopCatalogEntrySchema)
})
export type ShopList = z.infer<typeof shopListSchema>

export const shopEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  offset: z.number().int().nonnegative(),
  items: z.array(z.number().int().min(1).max(0xffff)).max(64),
  /** Required when more than one command names this list. */
  acceptShared: z.boolean().optional()
})
export type ShopEditRequest = z.infer<typeof shopEditRequestSchema>

export const shopEditPreviewSchema = changeSetPreviewSchema.extend({
  /** 'in-place' when nothing moved, 'relocated' when the list had to grow. */
  strategy: z.enum(['in-place', 'relocated']).nullable(),
  /** Where it ended up, when it moved. */
  destination: z.number().int().nonnegative().nullable(),
  /** Set when the edit was refused, in the words the user needs. */
  refusal: z.string().nullable()
})
export type ShopEditPreview = z.infer<typeof shopEditPreviewSchema>

/** How strong the evidence is that a flag or variable is spare. */
export const freedomGradeSchema = z.enum([
  'declared-unused',
  'unnamed-unreferenced',
  'named-unreferenced',
  'in-use'
])
export type FreedomGrade = z.infer<typeof freedomGradeSchema>

export const symbolUseSchema = z.object({
  kind: z.enum(['script', 'object-visibility', 'coord-trigger']),
  offset: z.number().int().nonnegative(),
  detail: z.string(),
  source: z.string()
})
export type SymbolUseSummary = z.infer<typeof symbolUseSchema>

export const symbolRecordSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().nullable(),
  grade: freedomGradeSchema,
  useCount: z.number().int().nonnegative(),
  /** Capped for transport; `useCount` is the true total. */
  uses: z.array(symbolUseSchema)
})
export type SymbolRecordSummary = z.infer<typeof symbolRecordSchema>

export const freeRunSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  length: z.number().int().positive(),
  grade: freedomGradeSchema
})
export type FreeRunSummary = z.infer<typeof freeRunSchema>

export const symbolCensusSchema = z.object({
  flags: z.array(symbolRecordSchema),
  variables: z.array(symbolRecordSchema),
  flagRuns: z.array(freeRunSchema),
  variableRuns: z.array(freeRunSchema),
  /** How complete the census is, in the terms that decide it. */
  scriptsWalked: z.number().int().nonnegative(),
  blocksWalked: z.number().int().nonnegative(),
  mapsRead: z.number().int().nonnegative()
})
export type SymbolCensusView = z.infer<typeof symbolCensusSchema>

/** One row of the fly table: which place on the region map goes where. */
export const flyDestinationSchema = z.object({
  mapSecId: z.number().int().nonnegative(),
  /** The name the game shows for this section, decoded from the ROM. */
  sectionName: z.string(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  mapName: z.string(),
  /** One-based, matching the game's ids. Zero warps to the map instead. */
  healLocationId: z.number().int().nonnegative(),
  healLocationName: z.string(),
  /**
   * Where the player actually lands, when a heal location is named.
   *
   * Its own map, which is not always the map on this row — and the tile on it,
   * so a panel can draw the arrival rather than print two numbers.
   */
  healGroup: z.number().int().nonnegative().nullable(),
  healNumber: z.number().int().nonnegative().nullable(),
  healX: z.number().int().nonnegative().nullable(),
  healY: z.number().int().nonnegative().nullable(),
  healMapName: z.string(),
  /**
   * The arrival map's size in metatiles.
   *
   * A rendered map is scaled to fit whatever size was asked for, so a tile
   * coordinate only becomes a pixel once the true width is known. Without this
   * a marker lands in the right place on a small map and the wrong one on a
   * large map, which is the worst kind of wrong.
   */
  healMapWidth: z.number().int().nonnegative(),
  healMapHeight: z.number().int().nonnegative(),
  /** Null when the section is flyable; otherwise why the game will not offer it. */
  notFlyable: z.string().nullable(),
  /** Set when the compiled fly switch decides this section for itself. */
  codeOverride: z.string().nullable()
})
export type FlyDestinationSummary = z.infer<typeof flyDestinationSchema>

export const flyDestinationEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  mapSecId: z.number().int().nonnegative(),
  group: z.number().int().min(0).max(0xff),
  number: z.number().int().min(0).max(0xff),
  healLocationId: z.number().int().min(0).max(0xff)
})
export type FlyDestinationEditRequest = z.infer<typeof flyDestinationEditRequestSchema>

export const flyDestinationEditPreviewSchema = changeSetPreviewSchema.extend({
  /** True when the fly code never reads this row. Reported, not refused. */
  overriddenByCode: z.boolean(),
  notFlyable: z.string().nullable(),
  /** True when the named map is not one this ROM has. */
  unknownMap: z.boolean()
})
export type FlyDestinationEditPreview = z.infer<typeof flyDestinationEditPreviewSchema>

/** One string the ROM points at. */
export const romTextSchema = z.object({
  offset: z.number().int().nonnegative(),
  pointer: z.number().int().nonnegative(),
  byteLength: z.number().int().positive(),
  /** For reading: line controls rendered as newlines. Not reversible. */
  text: z.string(),
  /** For editing: the reversible `{XX}`-escape form the encoder accepts. */
  source: z.string(),
  /** Every byte window holding this pointer, and the aligned subset. */
  referrers: z.number().int().nonnegative(),
  alignedReferrers: z.number().int().nonnegative(),
  hasControls: z.boolean(),
  /** True when it begins inside another indexed string. */
  interior: z.boolean()
})
export type RomTextSummary = z.infer<typeof romTextSchema>

export const romTextSearchRequestSchema = z.object({
  sessionId: z.string().uuid(),
  query: z.string().max(200),
  includeInterior: z.boolean().optional(),
  limit: z.number().int().positive().max(500).optional()
})
export type RomTextSearchRequest = z.infer<typeof romTextSearchRequestSchema>

export const romTextSearchResultSchema = z.object({
  matches: z.array(romTextSchema),
  /** How many strings the index holds, so a panel can say what it searched. */
  indexed: z.number().int().nonnegative(),
  /** Pointed-at offsets that did not decode as text. */
  rejected: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative()
})
export type RomTextSearchResult = z.infer<typeof romTextSearchResultSchema>

export const romTextEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** The string's own offset, as the index reported it. */
  offset: z.number().int().nonnegative(),
  text: z.string().max(4096)
})
export type RomTextEditRequest = z.infer<typeof romTextEditRequestSchema>

export const romTextEditPreviewSchema = changeSetPreviewSchema.extend({
  strategy: z.enum(['in-place', 'relocated']).nullable(),
  refusal: z.string().nullable()
})
export type RomTextEditPreview = z.infer<typeof romTextEditPreviewSchema>

/** One species in Birch's bag. */
export const starterSchema = z.object({
  slot: z.number().int().min(0).max(2),
  speciesId: z.number().int().nonnegative(),
  speciesName: z.string()
})
export type StarterSummary = z.infer<typeof starterSchema>

/** One line of the opening, with the pointer word that owns it. */
export const newGameTextSchema = z.object({
  symbol: z.string(),
  when: z.string(),
  offset: z.number().int().nonnegative(),
  pointer: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative().nullable(),
  text: z.string(),
  source: z.string()
})
export type NewGameTextSummary = z.infer<typeof newGameTextSchema>

export const presetNameSchema = z.object({
  index: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  name: z.string(),
  /** The reversible form, so the name can be edited like any other string. */
  source: z.string()
})
export type PresetNameSummary = z.infer<typeof presetNameSchema>

/** One value in the opening that lives inside a compiled instruction. */
export const codeValueSchema = z.object({
  id: z.string(),
  kind: z.enum(['map-group', 'map-number', 'money', 'species', 'spawn-x', 'spawn-y']),
  label: z.string(),
  detail: z.string(),
  value: z.number().int(),
  /**
   * What retail compiled, kept as provenance rather than as a requirement.
   * Null for values retail's own code shape does not carry, like the spawn
   * coordinates the explicit-coordinates WarpToTruck rewrite adds.
   */
  reference: z.number().int().nullable(),
  minimum: z.number().int(),
  maximum: z.number().int(),
  /**
   * What the value means in this ROM, when a number alone does not say.
   *
   * "25" and "40" are the truck; nobody knows that from the digits.
   */
  context: z.string(),
  /** Null when writable; otherwise why this ROM's code no longer matches. */
  blockedReason: z.string().nullable(),
  /** True when a multi-site value has been changed at one site only. */
  sitesDisagree: z.boolean()
})
export type CodeValueSummary = z.infer<typeof codeValueSchema>

/**
 * One region of opening code that can be put back to the reference build byte
 * for byte — the undo for an old tool's wholesale rewrite, offered only while
 * the code around the region still proves where it is.
 */
export const codeRestoreSchema = z.object({
  id: z.string(),
  label: z.string(),
  detail: z.string(),
  state: z.enum(['retail', 'edited', 'unrecognized']),
  /** How many bytes of the region differ from the reference build. */
  differingBytes: z.number().int().nonnegative(),
  /** Set when the state is unrecognized: why restoring refuses. */
  blockedReason: z.string().nullable()
})
export type CodeRestoreSummary = z.infer<typeof codeRestoreSchema>

export const codeRestoreRequestSchema = z.object({
  sessionId: z.string().uuid(),
  id: z.string()
})
export type CodeRestoreRequest = z.infer<typeof codeRestoreRequestSchema>

/** Play from here: New Game on this map at this cell, in a throwaway build. */
export const playFromHereRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative()
})
export type PlayFromHereRequest = z.infer<typeof playFromHereRequestSchema>

export const playFromHereResultSchema = z.object({
  /** True once mGBA's process started on the playtest ROM. */
  launched: z.boolean(),
  /** What happened, or why it was refused, in a sentence a person reads. */
  message: z.string(),
  /** The throwaway ROM mGBA was given; null when none was made. */
  romPath: z.string().nullable(),
  pid: z.number().int().nullable(),
  /** Copy, build and launch, end to end. */
  elapsedMs: z.number().int().nonnegative(),
  /** The end of the build log when a project build failed; empty otherwise. */
  logTail: z.string(),
  notes: z.array(z.string())
})
export type PlayFromHereResult = z.infer<typeof playFromHereResultSchema>

/**
 * The buildings a document already draws, learned from its doors, offered for
 * the open map's tileset pair. See `packages/rom-maps/src/buildings.ts`.
 */
export const buildingTemplateSchema = z.object({
  /** Stable for one document; what a placement names. */
  key: z.string(),
  name: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Raw map words, row-major; -1 where the box holds no part of the building. */
  cells: z.array(z.number().int().min(-1)),
  door: z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative() }),
  /** How many times the document draws it. */
  count: z.number().int().positive(),
  /** Up to three maps it is drawn on, by name. */
  examples: z.array(z.string()),
  /** The interior its doors lead to, which a new one is copied from. */
  interior: z.object({
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative(),
    name: z.string()
  }),
  /**
   * Whether its door opens on screen. A project matches a door's animation by
   * block number and tileset; null on a ROM, which matches by number alone, so
   * a copy animates exactly as the original does.
   */
  doorAnimates: z.boolean().nullable()
})
export type BuildingTemplatePayload = z.infer<typeof buildingTemplateSchema>

export const buildingCatalogueSchema = z.object({
  buildings: z.array(buildingTemplateSchema),
  /** Buildings found in the whole document, every tileset pair. */
  documentTotal: z.number().int().nonnegative()
})
export type BuildingCatalogue = z.infer<typeof buildingCatalogueSchema>

export const buildingPlaceRequestSchema = z.object({
  sessionId: z.string().uuid(),
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative(),
  building: z.string(),
  /** Where the building's top-left lands. */
  x: z.number().int(),
  y: z.number().int(),
  /** Make a private copy of the interior and wire both warps; else lead into the original. */
  makeInterior: z.boolean(),
  /**
   * What the change is called in the history and the Undo tooltip, in the
   * mapper's words ("Line of 12 squares on Route 103"). The renderer knows the
   * gesture and the map's name as shown; absent, a plainer title is made.
   */
  title: z.string().min(1).max(200).optional()
})
export type BuildingPlaceRequest = z.infer<typeof buildingPlaceRequestSchema>

export const buildingPlacePreviewSchema = changeSetPreviewSchema.extend({
  door: z.object({ x: z.number().int(), y: z.number().int() }),
  /** How the door was joined to the map. */
  joined: z.enum(['path', 'cleared', 'front-only']),
  /** Cells written on the map. */
  cellsChanged: z.number().int().nonnegative(),
  interior: z.object({
    group: z.number().int().nonnegative(),
    number: z.number().int().nonnegative(),
    name: z.string(),
    created: z.boolean()
  }),
  /** Things worth saying that do not stop the placement: a door that will not animate. */
  notes: z.array(z.string())
})
export type BuildingPlacePreview = z.infer<typeof buildingPlacePreviewSchema>

export const codeValueEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  id: z.string(),
  value: z.number().int().min(0).max(0xffffffff)
})
export type CodeValueEditRequest = z.infer<typeof codeValueEditRequestSchema>

export const newGameViewSchema = z.object({
  starters: z.array(starterSchema),
  texts: z.array(newGameTextSchema),
  maleNames: z.array(presetNameSchema),
  femaleNames: z.array(presetNameSchema),
  /** Anything the anchors could not resolve, said plainly. */
  issues: z.array(z.string()),
  /**
   * The neighbouring values that live in instructions rather than in tables.
   *
   * Editable, but only while the code around each one still matches what its
   * offset was measured against — `blockedReason` says so when it does not.
   */
  codeValues: z.array(codeValueSchema),
  /** Regions an old tool rewrote wholesale that can go back to retail. */
  codeRestores: z.array(codeRestoreSchema)
})
export type NewGameView = z.infer<typeof newGameViewSchema>

export const starterEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  slot: z.number().int().min(0).max(2),
  speciesId: z.number().int().min(0).max(0xffff)
})
export type StarterEditRequest = z.infer<typeof starterEditRequestSchema>

// ---------------------------------------------------------------------------
// Machines, egg moves, and trainer classes — the three tables Species and
// Trainers never covered.
// ---------------------------------------------------------------------------

export const machineMoveSchema = z.object({
  index: z.number().int().nonnegative(),
  /** TM01–TM50 then HM01–HM08. */
  label: z.string(),
  moveId: z.number().int().nonnegative(),
  moveName: z.string()
})
export type MachineMoveSummary = z.infer<typeof machineMoveSchema>

export const eggMoveSetSchema = z.object({
  species: z.number().int().nonnegative(),
  speciesName: z.string(),
  /** The species' party icon, so the list reads as Pokémon. */
  speciesIcon: z.string(),
  moves: z.array(z.number().int().nonnegative()),
  moveNames: z.array(z.string())
})
export type EggMoveSetSummary = z.infer<typeof eggMoveSetSchema>

export const trainerClassSchema = z.object({
  /**
   * The neutral handle everything selects and compares by.
   *
   * A ROM knows a class as an index into `gTrainerClassNames`; a project knows
   * it as `TRAINER_CLASS_HIKER` and may not be able to say which number that
   * is. Keyed on the index, the list would have been empty on a project — the
   * shape `MapEventSummary.scriptKey` already fixed once. Each backend still
   * reports its own fact below; nothing routes on those.
   */
  key: z.string().min(1),
  /** The index a compiled party record stores. Null when a project's enum omits it. */
  id: z.number().int().nonnegative().nullable(),
  /** What the source calls the class. Null on a ROM, which has only an index. */
  constant: z.string().nullable(),
  name: z.string(),
  /** How many bytes the name field holds, terminator included. */
  nameCapacity: z.number().int().positive(),
  /**
   * Whether `nameCapacity` can be spent as characters typed.
   *
   * True of a ROM, whose names are one byte per character in a fixed-width
   * array. False of a project, where `preproc` compiles `{PKMN}` to two bytes
   * from six characters — clamping the field at thirteen would stop a person
   * typing a name that fits. Only the writer can measure that, and it does.
   */
  nameCapacityIsCharacters: z.boolean(),
  /** Null when the source states no rate: a ROM's missing table row, a project's missing column. */
  money: z.number().int().nonnegative().nullable(),
  /**
   * What the game multiplies by when `money` is null.
   *
   * A project omits the column in 12 of 116 rows and the game reads
   * `money ?: 5`, so the number a person cares about is knowable. A ROM falls
   * through to the money table's sentinel, which this reader does not decode,
   * so there it is null and the row says only that nothing lists it.
   */
  effectiveMoney: z.number().int().nonnegative().nullable(),
  /**
   * Whether a rate can be written from here — declared by the backend, never
   * inferred from `money` being null.
   *
   * The two backends answer differently for the same null: a project's missing
   * money column is added inside that row's braces and affects nothing else,
   * while a ROM's missing table row is a scan `GetTrainerMoneyToGive` falls
   * through, so adding one changes what every unlisted class pays.
   */
  canSetMoney: z.boolean()
})
export type TrainerClassSummary = z.infer<typeof trainerClassSchema>

export const learnTablesSchema = z.object({
  machines: z.array(machineMoveSchema),
  eggMoves: z.array(eggMoveSetSchema),
  classes: z.array(trainerClassSchema),
  /** Every move the ROM defines, for picking one by name. */
  moveCatalog: z.array(z.object({ id: z.number().int().nonnegative(), name: z.string() })),
  issues: z.array(z.string())
})
export type LearnTablesView = z.infer<typeof learnTablesSchema>

export const machineMoveEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  index: z.number().int().min(0).max(255),
  moveId: z.number().int().min(0).max(0xffff)
})
export type MachineMoveEditRequest = z.infer<typeof machineMoveEditRequestSchema>

export const eggMoveEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  species: z.number().int().nonnegative(),
  /** Must keep the set's current length; the stream is shared. */
  moves: z.array(z.number().int().min(1).max(0xffff)).max(32)
})
export type EggMoveEditRequest = z.infer<typeof eggMoveEditRequestSchema>

export const trainerClassEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  /** `TrainerClassSummary.key`, which the handler resolves against its own backend. */
  key: z.string().min(1),
  name: z.string().max(32).optional(),
  money: z.number().int().min(0).max(255).optional()
})
export type TrainerClassEditRequest = z.infer<typeof trainerClassEditRequestSchema>

/** Open Recent passes a path; the ordinary Open ROM passes nothing. */
export const openRomRequestSchema = z.object({
  filePath: z.string().min(1).optional()
})
export type OpenRomRequest = z.infer<typeof openRomRequestSchema>

export const openEditorWindowRequestSchema = z.object({
  sessionId: z.string().uuid(),
  editorId: z.string().min(1),
  title: z.string().min(1).max(120)
})
export type OpenEditorWindowRequest = z.infer<typeof openEditorWindowRequestSchema>

export const berrySchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  nameCapacity: z.number().int().positive(),
  firmness: z.number().int().nonnegative(),
  firmnessName: z.string(),
  /** Tenths of a centimetre, as the Berry Master reports it. */
  size: z.number().int().nonnegative(),
  maxYield: z.number().int().nonnegative(),
  minYield: z.number().int().nonnegative(),
  /** Hours per growth stage; a berry passes through four of them. */
  stageDuration: z.number().int().nonnegative(),
  spicy: z.number().int().nonnegative(),
  dry: z.number().int().nonnegative(),
  sweet: z.number().int().nonnegative(),
  bitter: z.number().int().nonnegative(),
  sour: z.number().int().nonnegative(),
  smoothness: z.number().int().nonnegative()
})
export type BerrySummary = z.infer<typeof berrySchema>

export const natureSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string(),
  /** Five signed values: Attack, Defense, Speed, Sp. Attack, Sp. Defense. */
  modifiers: z.array(z.number().int().min(-128).max(127))
})
export type NatureSummary = z.infer<typeof natureSchema>

export const flavourTablesSchema = z.object({
  berries: z.array(berrySchema),
  natures: z.array(natureSchema),
  statLabels: z.array(z.string()),
  firmnessLabels: z.array(z.string()),
  /**
   * What `BerrySummary.stageDuration` counts, because it is not the same thing
   * on both backends.
   *
   * The ROM byte is hours per growth *stage*. A project's `.growthDuration` is
   * hours for the whole plant, which `GetStageDurationByBerryType` divides by
   * four — or by six under `OW_BERRY_SIX_STAGES`. Same berry, numbers four
   * times apart, and neither backend is converted into the other's units:
   * each states its own and this label says which is on screen.
   */
  stageDurationLabel: z.string(),
  /**
   * Whether this document can be asked to change these tables.
   *
   * Declared, not inferred from which backend answered — the shape
   * `MapRender.canAuthorScripts` settled on. A project's berry data is C with
   * build-configuration macros in it, so reading it and writing a number back
   * through it are separate jobs; the reader exists and the writer does not.
   */
  canEdit: z.boolean(),
  issues: z.array(z.string())
})
export type FlavourTablesView = z.infer<typeof flavourTablesSchema>

export const berryEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  id: z.number().int().nonnegative(),
  name: z.string().max(16).optional(),
  firmness: z.number().int().min(0).max(255).optional(),
  size: z.number().int().min(0).max(0xffff).optional(),
  maxYield: z.number().int().min(0).max(255).optional(),
  minYield: z.number().int().min(0).max(255).optional(),
  stageDuration: z.number().int().min(0).max(255).optional(),
  spicy: z.number().int().min(0).max(255).optional(),
  dry: z.number().int().min(0).max(255).optional(),
  sweet: z.number().int().min(0).max(255).optional(),
  bitter: z.number().int().min(0).max(255).optional(),
  sour: z.number().int().min(0).max(255).optional(),
  smoothness: z.number().int().min(0).max(255).optional()
})
export type BerryEditRequest = z.infer<typeof berryEditRequestSchema>

export const natureEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  id: z.number().int().nonnegative(),
  modifiers: z.array(z.number().int().min(-128).max(127)).length(5)
})
export type NatureEditRequest = z.infer<typeof natureEditRequestSchema>

export const itemSourceSchema = z.object({
  itemId: z.number().int().nonnegative(),
  kind: z.enum(['script-gift', 'hidden-item', 'shop', 'pickup', 'lottery', 'check']),
  where: z.string(),
  detail: z.string(),
  offset: z.number().int().nonnegative(),
  quantity: z.number().int().nullable()
})
export type ItemSourceSummary = z.infer<typeof itemSourceSchema>

export const itemRollSchema = z.object({
  index: z.number().int().nonnegative(),
  itemId: z.number().int().nonnegative(),
  itemName: z.string(),
  icon: z.string()
})
export type ItemRollSummary = z.infer<typeof itemRollSchema>

export const roamerSetSchema = z.object({
  index: z.number().int().nonnegative(),
  route: z.number().int().nonnegative(),
  routeName: z.string(),
  moves: z.array(z.number().int().nonnegative()),
  moveNames: z.array(z.string()),
  terminator: z.boolean()
})
export type RoamerSetSummary = z.infer<typeof roamerSetSchema>

export const itemSourcesSchema = z.object({
  /** One row per item that has at least one source, with its sources inline. */
  items: z.array(
    z.object({
      itemId: z.number().int().nonnegative(),
      name: z.string(),
      icon: z.string(),
      sources: z.array(itemSourceSchema)
    })
  ),
  pickup: z.array(itemRollSchema),
  rarePickup: z.array(itemRollSchema),
  lottery: z.array(itemRollSchema),
  lotteryLabels: z.array(z.string()),
  roamers: z.array(roamerSetSchema),
  /** How complete the walk was, in the terms that decide it. */
  scriptsWalked: z.number().int().nonnegative(),
  mapsRead: z.number().int().nonnegative()
})
export type ItemSourcesView = z.infer<typeof itemSourcesSchema>

export const itemRollEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  table: z.enum(['pickup', 'rare-pickup', 'lottery']),
  index: z.number().int().nonnegative(),
  itemId: z.number().int().min(0).max(0xffff)
})
export type ItemRollEditRequest = z.infer<typeof itemRollEditRequestSchema>

export const roamerSetEditRequestSchema = z.object({
  sessionId: z.string().uuid(),
  index: z.number().int().nonnegative(),
  route: z.number().int().min(0).max(0xfe),
  moves: z.array(z.number().int().min(0).max(0xfe)).max(5)
})
export type RoamerSetEditRequest = z.infer<typeof roamerSetEditRequestSchema>

/**
 * Flag and variable names, name-to-id, merged with a hack's own project
 * sidecar renames — for Script Creator's symbolic-name input (typing
 * `FLAG_BADGE01_GRANITE` instead of its number). Fetched once per session;
 * items/species/trainers are read live per-ROM through a differently-shaped
 * async catalogue and are not part of this — real, separate follow-up work.
 */
export const scriptNameTablesSchema = z.object({
  flags: z.record(z.string(), z.number().int().nonnegative()),
  variables: z.record(z.string(), z.number().int().nonnegative()),
  /**
   * Typeable entity identifiers, synthesized from this ROM's own name
   * tables (`ITEM_ORAN_BERRY` from the item table's `ORAN BERRY`) —
   * unique names only, so a name never resolves to a different id than
   * its display came from. Specials keep their registry names verbatim.
   */
  items: z.record(z.string(), z.number().int().nonnegative()),
  species: z.record(z.string(), z.number().int().nonnegative()),
  moves: z.record(z.string(), z.number().int().nonnegative()),
  trainers: z.record(z.string(), z.number().int().nonnegative()),
  specials: z.record(z.string(), z.number().int().nonnegative())
})
export type ScriptNameTables = z.infer<typeof scriptNameTablesSchema>

/**
 * Small pictures for the operand typeahead, keyed by the same typeable
 * identifiers `ScriptNameTables` resolves — item icons, species party
 * icons, trainer portraits, each a PNG data URL. A name with no picture is
 * simply absent; the dropdown shows text alone, exactly as before.
 */
export const scriptNameSpritesSchema = z.object({
  items: z.record(z.string(), z.string()),
  species: z.record(z.string(), z.string()),
  trainers: z.record(z.string(), z.string())
})
export type ScriptNameSprites = z.infer<typeof scriptNameSpritesSchema>

export interface StudioApi extends ProjectBuildApi {
  getAppInfo: () => Promise<AppInfo>
  openRom: (filePath?: string) => Promise<RomSummary | null>
  /** Opens a source project. Null when the directory picker is cancelled. */
  openProject: (rootPath?: string) => Promise<ProjectSummary | null>
  /** A project's trainers, from its .party files. Throws on a ROM session. */
  readProjectTrainers: (sessionId: string) => Promise<ProjectTrainersView>
  /** Species, items, moves and abilities. Unavailable, not an error, on a ROM. */
  readProjectDataTables: (sessionId: string) => Promise<ProjectDataTablesView>
  /** Heal locations from the project's JSON. Unavailable, not an error, on a ROM. */
  readProjectHealLocations: (sessionId: string) => Promise<ProjectHealLocationsView>
  /** Every map's script source kind and how many of its events name a script. */
  readProjectScriptsIndex: (sessionId: string) => Promise<ProjectScriptsIndexView>
  /** One map's `scripts.pory` (or its assembly), indexed. */
  readProjectMapScripts: (sessionId: string, map: string) => Promise<ProjectMapScriptsView>
  /** One of a project's scripts, read inline where it is used. */
  readProjectScriptView: (request: ProjectScriptViewRequest) => Promise<ProjectScriptView>
  /** Maps, species, items, moves, trainers, abilities and types, by name. */
  searchEverything: (request: SearchEverythingRequest) => Promise<SearchEverythingResult>
  /** The project's git repository, and a commit of what this session wrote. */
  readProjectGit: (sessionId: string) => Promise<ProjectGitView>
  commitProjectChanges: (request: ProjectGitCommitRequest) => Promise<ProjectGitCommitResult>
  /** What one event says, and the same words put back. */
  readProjectEventMessages: (
    request: ProjectEventMessagesRequest
  ) => Promise<ProjectEventMessagesView>
  previewProjectEventMessage: (request: ProjectEventMessageEdit) => Promise<ChangeSetPreview>
  /** Source text to bytes through the project's charmap, for measuring. */
  encodeProjectText: (request: ProjectTextEncodeRequest) => Promise<ProjectTextEncoding[]>
  /** Compiles the draft through the project's poryscript and stages the file if it passes. */
  previewProjectScriptWrite: (request: ProjectScriptWriteRequest) => Promise<ChangeSetPreview>
  /** Compiles a draft and stages nothing, for checking as you type. */
  checkProjectScript: (request: ProjectScriptCheckRequest) => Promise<ProjectScriptCheckView>
  /** Stages a new script for one event: label minted, skeleton written, map.json pointed. */
  previewProjectScriptAssign: (
    request: ProjectScriptAssignRequest
  ) => Promise<ProjectScriptAssignView>
  /** The constants, commands and specials a script in this project may name. */
  readProjectScriptVocabulary: (sessionId: string) => Promise<ProjectScriptVocabularyView>
  /** The widths and box shape this project's build wraps text with. */
  readProjectTextMetrics: (sessionId: string) => Promise<ProjectTextMetricsView>
  /**
   * Every label a script in this project can name — every map's scripts,
   * `data/scripts/`, and `.pory` files — so a `goto` to one that does not
   * exist is caught where it is typed.
   */
  readProjectScriptLabelNames: (sessionId: string) => Promise<string[]>
  /** Where a script label is declared and every file and event that names it. */
  findProjectScriptUses: (request: ProjectScriptUsesRequest) => Promise<ProjectScriptUsesView>
  /** Every line of the project's scripts containing some text, for "which script says…". */
  searchProjectScripts: (request: ProjectScriptSearchRequest) => Promise<ProjectScriptSearchView>
  /** The message box's glyph sheet, or null when the project has none. */
  readProjectFont: (sessionId: string) => Promise<ProjectFontView | null>
  /** Stages a map's move from hand-written assembly to poryscript. */
  previewProjectScriptConvert: (request: ProjectScriptConvertRequest) => Promise<ChangeSetPreview>
  /** Plans and stages bringing maps' scripts across from a ROM as poryscript. */
  planProjectScriptImport: (request: ProjectScriptImportRequest) => Promise<ProjectScriptImportView>
  /** Where a new game starts, its money, its difficulty and its starters. */
  readProjectNewGame: (sessionId: string) => Promise<ProjectNewGameView>
  /** Stages a change to the start, the money, the difficulty or a starter. */
  previewProjectNewGameEdit: (request: ProjectNewGameEditRequest) => Promise<ChangeSetPreview>
  /** The 116 trainer classes: name, prize money and default Poké Ball. */
  readProjectTrainerClasses: (
    sessionId: string,
    countUsage?: boolean
  ) => Promise<ProjectTrainerClassesView>
  /** Stages a change to one class's name, money or ball. */
  previewProjectTrainerClassEdit: (
    request: ProjectTrainerClassEditRequest
  ) => Promise<ChangeSetPreview>
  /** A species' front pic, back pic, icon and two palettes. */
  readProjectSpeciesGraphics: (
    request: ProjectSpeciesGraphicsRequest
  ) => Promise<ProjectSpeciesGraphicsView>
  /** One sheet's pixels, with the colours its own palette file holds. */
  readProjectSpeciesSheet: (
    request: ProjectSpeciesGraphicsRequest
  ) => Promise<ProjectSpeciesSheetData>
  /** Stages new pixels for a sheet or a frame, or new colours for a palette. */
  previewProjectSpeciesGraphicsEdit: (
    request: ProjectSpeciesGraphicsEditRequest
  ) => Promise<ChangeSetPreview>
  /** What importing a ROM's trainers would write. Writes nothing. */
  planProjectTrainerImport: (
    request: ProjectTrainerImportRequest
  ) => Promise<ProjectTrainerImportPlan>
  /** Applies it through the .party writer. */
  commitProjectTrainerImport: (
    request: ProjectTrainerImportRequest
  ) => Promise<ProjectTrainerImportReport>
  /** What importing a ROM's wild encounters would write. Writes nothing. */
  planProjectEncounterImport: (
    request: ProjectEncounterImportRequest
  ) => Promise<ProjectEncounterImportPlan>
  /** Applies it, as one undoable change. */
  commitProjectEncounterImport: (
    request: ProjectEncounterImportRequest
  ) => Promise<ProjectEncounterImportReport>
  /** A region map's artwork: the sheet, the tilemap and the palette. */
  readProjectRegionArt: (sessionId: string, variant?: string) => Promise<ProjectRegionArtView>
  /** Stages a rewrite of one of the three artwork files. */
  previewProjectRegionArtEdit: (request: ProjectRegionArtEditRequest) => Promise<ChangeSetPreview>
  /** The region map's grid of MAPSEC ids, and how each section sits on it. */
  readProjectRegionLayout: (sessionId: string, variant?: string) => Promise<ProjectRegionLayoutView>
  /** Stages the grid paint and the JSON rectangle as one change. */
  previewProjectPlaceOnRegionMap: (
    request: ProjectPlaceOnRegionMapRequest
  ) => Promise<ChangeSetPreview>
  /** What one place still needs before the game will fly the player there. */
  readProjectFlyableRequirements: (
    sessionId: string,
    mapSec: string
  ) => Promise<ProjectFlyableRequirements>
  /** Stages the row, the case, the fly icon and the flag as one change. */
  previewProjectMakeFlyable: (
    request: ProjectMakeFlyableRequest
  ) => Promise<ProjectMakeFlyablePreview>
  /** Which PNGs an overworld sprite's frames come from, and their geometry. */
  describeProjectSpriteSheets: (
    request: ProjectSpriteReadRequest
  ) => Promise<ProjectSpriteSheetsView>
  /** One sheet's pixels, as palette indices, for an editor to work on. */
  readProjectSpriteSheet: (request: ProjectSpriteReadRequest) => Promise<ProjectSpriteSheetData>
  /** Stages new pixels for a whole sheet or one frame of it. */
  previewProjectSpriteEdit: (request: ProjectSpriteEditRequest) => Promise<ChangeSetPreview>
  /** Where flying goes, as a project's region_map.c declares it. */
  readProjectFlyDestinations: (sessionId: string) => Promise<ProjectFlyDestinationsView>
  /** Stages a rewrite of one row's map, heal location, or both. */
  previewProjectFlyDestinationEdit: (
    request: ProjectFlyDestinationEditRequest
  ) => Promise<ChangeSetPreview>
  /** Substring search over every string the project declares. */
  searchProjectText: (request: ProjectTextSearchRequest) => Promise<ProjectTextSearchResult>
  /** Stages a rewrite of one string's text, surgically by line. */
  previewProjectTextEdit: (request: ProjectTextEditRequest) => Promise<ChangeSetPreview>
  /** Moves, re-points, adds or removes a heal location. Throws on a ROM. */
  previewProjectHealLocationEdit: (
    request: ProjectHealLocationEditRequest
  ) => Promise<ChangeSetPreview>
  /** Wild encounters from the project's JSON. Unavailable, not an error, on a ROM. */
  readProjectEncounters: (sessionId: string) => Promise<ProjectEncountersView>
  /** Every `#define` in `include/config/*.h`. Project-only; throws on a ROM. */
  readEngineConfig: (sessionId: string) => Promise<EngineConfigView>
  /** Stages a rewrite of one config toggle's value. Throws on a ROM session. */
  previewEngineConfigEdit: (request: EngineConfigEditRequest) => Promise<ChangeSetPreview>
  /** Either backend: the weather rules and pools of the project behind the document. */
  readMapWeather: (sessionId: string) => Promise<MapWeatherView>
  /** Project only: stages a rewrite of the dynamic weather pools file. */
  previewDynamicWeatherPoolsEdit: (request: DynamicWeatherPoolsEdit) => Promise<ChangeSetPreview>
  /**
   * What one field of a species, item, move or ability currently is, and
   * whether a plain edit would be accepted.
   *
   * Asked before typing, so a panel can grey a field out rather than let
   * somebody fill in a box and then be refused.
   */
  inspectProjectDataField: (
    sessionId: string,
    kind: 'species' | 'items' | 'moves' | 'abilities' | 'types',
    entry: string,
    field: string
  ) => Promise<ProjectDataFieldInspection>
  /** Edits one field of a species, item, move or ability. Throws on a ROM. */
  previewProjectDataTableEdit: (request: ProjectDataTableEditRequest) => Promise<ChangeSetPreview>
  /** Edits one header's wild encounters. Throws on a ROM session. */
  previewProjectEncounterEdit: (request: ProjectEncounterEditRequest) => Promise<ChangeSetPreview>
  /** Edits a trainer in a project's `.party` files. Throws on a ROM session. */
  previewProjectTrainerEdit: (
    request: ProjectTrainerEditRequest
  ) => Promise<ProjectTrainerEditPreview>
  /**
   * Picks a ROM to migrate from and lists its maps. Null when cancelled.
   *
   * The session stays the project's: an import reads a ROM as a file and does
   * not open it as a document, so the two are never both "the thing being
   * edited" — which is what would make it ambiguous where an edit lands.
   */
  openMigrationSource: (sessionId: string, romPath?: string) => Promise<MigrationSource | null>
  /** What an import would write. Writes nothing. */
  planProjectMapImport: (
    sessionId: string,
    romPath: string,
    group: number,
    number: number
  ) => Promise<MapImportPlanView>
  /** Writes the plan. Refuses on a collision unless `overwrite`. */
  commitProjectMapImport: (
    sessionId: string,
    romPath: string,
    group: number,
    number: number,
    overwrite: boolean
  ) => Promise<MapImportResult>
  /** What is wrong with the project, before a build has to say so. */
  checkProject: (sessionId: string) => Promise<ProjectCheckView>
  /** Canonicalises every map.json's formatting, changing no data. */
  normalizeProjectMaps: (sessionId: string, apply: boolean) => Promise<ProjectNormalizeView>
  inspectRom: (sessionId: string) => Promise<RomInspection>
  previewHeaderChecksumRepair: (sessionId: string) => Promise<ChangeSetPreview | null>
  previewEditorUpdate: (
    sessionId: string,
    command: UpdateEntityCommandInput
  ) => Promise<ChangeSetPreview>
  /** Null for a source project, which has no cartridge header to re-inspect. */
  applyChangeSet: (sessionId: string, changeSetId: string) => Promise<RomInspection | null>
  /** Decodes the script at a stored pointer into readable blocks. */
  readScript: (sessionId: string, pointer: number) => Promise<ScriptView>
  /** Flag/variable name→id tables, merged with this hack's own renames. */
  readScriptNameTables: (sessionId: string) => Promise<ScriptNameTables>
  /** Builds a dialogue-first Markdown document without writing a file. */
  readStoryDocument: (request: StoryExportRequest) => Promise<StoryDocumentResult>
  /** Builds the same document and asks where to save the Markdown file. */
  exportStoryDocument: (request: StoryExportRequest) => Promise<StoryExportFileResult>
  /** Chooses and verifies a clean Emerald image for inherited-scene comparison. */
  chooseStoryReferenceRom: (sessionId: string) => Promise<StoryReferenceResult>
  /**
   * Stages a rewrite of one line of dialogue.
   *
   * Both pointers are stored GBA addresses the renderer read out of a script
   * view, never offsets it computed. Returns the same preview shape every other
   * edit uses, so applying and undoing go through the paths that already exist.
   */
  previewScriptTextEdit: (request: {
    sessionId: string
    scriptPointer: number
    textPointer: number
    text: string
  }) => Promise<ChangeSetPreview>
  /**
   * Changes one scalar operand inside a decoded command — a species, a
   * level, a flag id — in place. Works the same whether that operand
   * belongs to a raw command or one collapsed into an idiom (`msgbox`,
   * `giveitem`, a flag/compare branch) — the view resolves either to the
   * same `commandOffset`/`operandKey` pair.
   */
  previewScriptOperandEdit: (request: {
    sessionId: string
    scriptPointer: number
    commandOffset: number
    operandKey: string
    value: number
  }) => Promise<ChangeSetPreview>
  /**
   * Points an existing `msgbox`/text command, or an existing `goto`/`call`,
   * at a *different* address that already exists — never the content at
   * either end, only which address this one operand names. `newTarget` is
   * parsed client-side the same way `previewScriptOperandEdit`'s `value` is,
   * not a wire-level hex string. `targetKind` travels explicitly rather
   * than being re-derived from the operand's own decoded domain, because
   * those disagree for `msgbox`: its text pointer decodes with the generic
   * `'raw-pointer'` domain until the idiom-projection layer relabels it
   * `'text'` for display — the caller already knows which one the clicked
   * argument was projected as.
   */
  previewScriptPointerRetarget: (request: {
    sessionId: string
    scriptPointer: number
    commandOffset: number
    operandKey: string
    targetKind: 'text' | 'script'
    newTarget: number
  }) => Promise<ScriptPointerRetargetPreview>
  /**
   * Sets or, with `name: null`, clears this project's own name for one flag,
   * variable, or special — not a ROM write, so it bypasses the `ChangeSet`
   * preview/apply/undo machinery entirely and takes effect immediately.
   * Persisted beside the ROM in its `.gen3studio.json` sidecar.
   */
  setProjectName: (request: {
    sessionId: string
    /** For `'script'`, `id` is the stored GBA pointer the script lives at. */
    kind: 'flag' | 'variable' | 'special' | 'script'
    id: number
    name: string | null
  }) => Promise<void>
  /**
   * The project's script ledger — every script named in the sidecar (Script
   * Creator records each one it creates or rewrites automatically), newest
   * pointer last. What makes a created script findable after the "Created."
   * panel is gone.
   */
  readProjectScripts: (sessionId: string) => Promise<readonly ProjectScriptEntry[]>
  /** Typeahead pictures keyed by typeable identifier — see `scriptNameSpritesSchema`. */
  readScriptNameSprites: (sessionId: string) => Promise<ScriptNameSprites>
  /**
   * The raw, un-collapsed commands behind one block, plus whether they're
   * eligible for `previewScriptBlockRecompile` — a block carrying a pointer
   * operand or a variant-shaped command isn't, and this says why before
   * anyone opens an editor over it.
   */
  readScriptBlockCommands: (request: {
    sessionId: string
    scriptPointer: number
    blockOffset: number
  }) => Promise<ScriptBlockCommandsView>
  /**
   * Reshapes one block — which commands it holds, in what order, and how
   * many bytes it takes.
   *
   * When the new commands re-encode to the block's original length, this
   * rewrites in place — works on any block, no allocation. When they don't,
   * this only works on a script's *starting* block (the one address its
   * owner points at directly): it allocates room, writes there, and
   * repoints the owner, same as `previewScriptCreate`'s allocation but for
   * an existing script instead of a new one. Refuses a pointer operand or a
   * non-continuing command anywhere but last, same as
   * `readScriptBlockCommands` reports up front.
   */
  previewScriptBlockRecompile: (request: {
    sessionId: string
    scriptPointer: number
    blockOffset: number
    commands: readonly ScriptCommandSpec[]
  }) => Promise<ScriptBlockRecompilePreview>
  /**
   * Authoring a script from nothing — one or more blocks, allocated and
   * verified independently, joined by real `goto`/`call`/`goto_if`/
   * `call_if` when a block carries a `labelRef` naming another one in the
   * same request. A single block needs no label. Allocates real free
   * space, writes every block (plus any `msgbox` text they author), and
   * verifies each by re-decoding. The returned `pointer` addresses the
   * *first* block — paste it into any event's Script field
   * (`previewEventScriptEdit` already accepts any pointer that decodes as
   * a script) to use it; wiring an event up automatically is real
   * follow-up work, not this call's job.
   *
   * `dynamicOffset`, when given, is XSE's own `#dynamic` convention: every
   * allocation this request makes (the script's own bytes, and any
   * resource an idiom needs — `msgbox` text, an `applymovement` list) is
   * offered only from that ROM offset onward, never before it, the same
   * way typing `#dynamic 0x800000` in XSE biases where its own free-space
   * search begins. `null`/omitted searches the whole survey, unbiased.
   */
  previewScriptCreate: (request: {
    sessionId: string
    blocks: readonly ScriptBlockSpec[]
    dynamicOffset?: number | null
    /**
     * Rewriting an existing script: the stored GBA pointer it currently
     * lives at. The new script is still written to fresh free space, but
     * every stored pointer to this address (found by exact u32 scan) is
     * repointed to the new one in the same ChangeSet, so the event — or
     * whatever else referenced it — follows the edit. The old bytes are
     * left in place, unreferenced.
     */
    rewriteOf?: number | null
  }) => Promise<ScriptCreatePreview>
  /**
   * Authoring dialogue text from nothing — the text analogue of
   * `previewScriptCreate`. Allocates real free space, writes the text, and
   * verifies by re-decoding. The returned `pointer` is an ordinary text
   * pointer, but nothing can reference it yet: `buildCommand` refuses every
   * pointer-domain operand by design, so a hand-typed text pointer cannot be
   * used inside Script Creator or block resize/recompile until idiom macros
   * (which will need to compute and validate one themselves) land.
   */
  previewDialogueCreate: (request: {
    sessionId: string
    text: string
  }) => Promise<DialogueCreatePreview>
  /** Forks one selected NPC's script into a bounded trainer-event recipe. */
  previewTrainerEventLogicInstall: (
    request: TrainerEventLogicInstallRequest
  ) => Promise<ChangeSetPreview>
  /**
   * Mints a new trainer and gives it to one NPC, as a single staged batch.
   *
   * Project-only. A ROM would have to grow and repoint `gTrainers`, which is a
   * different and far more dangerous operation than appending to a text file.
   */
  previewTrainerCreateAndInstall: (
    request: TrainerCreateAndInstallRequest
  ) => Promise<ChangeSetPreview>
  /**
   * What the rest of the game would give every square on one map.
   *
   * ROM only. The evidence is every painted cell in the image; a project's
   * equivalent corpus is its own map files, which nothing reads yet.
   */
  proposeMapCollision: (request: CollisionProposalRequest) => Promise<CollisionProposalView>
  /** What this document can offer when making a trainer, read from its own files. */
  readTrainerCreationOptions: (sessionId: string) => Promise<TrainerCreationOptions>
  /**
   * Which trainers one NPC's script battles.
   *
   * Dispatched, because the two documents answer it differently: a ROM decodes
   * an address, a project reads the script's own text and resolves the
   * `TRAINER_*` through `opponents.h`.
   */
  readScriptTrainers: (request: ScriptTrainersRequest) => Promise<ScriptTrainerReference[]>
  /** Allocates a replacement party and repoints one existing trainer record. */
  previewTrainerPartyEdit: (request: TrainerPartyEditRequest) => Promise<ChangeSetPreview>
  /** Front sprites, item icons, and trainer portraits by id, for pending edits. */
  readTrainerAssets: (request: TrainerAssetRequest) => Promise<TrainerAssetsResult>
  /** Trainer class and encounter-music names, so those fields stop being numbers. */
  readTrainerFieldChoices: (sessionId: string) => Promise<TrainerFieldChoicesResult>
  /** Every species with its types, abilities, stats and evolution stage, for pickers. */
  listSpeciesRoster: (sessionId: string) => Promise<SpeciesRosterEntry[]>
  /** Reads one species' level-up learnset in stored order, plus who else shares it. */
  readLearnsetEntries: (sessionId: string, species: number) => Promise<LearnsetEntriesResult>
  /** Replaces one species' level-up learnset, in place or forked and repointed. */
  previewLearnsetEdit: (request: LearnsetEditRequest) => Promise<ChangeSetPreview>
  /**
   * Gives one species its own copy of a shared learnset, leaving every other
   * sharer reading the original bytes unchanged.
   */
  previewLearnsetDetach: (request: PreviewLearnsetDetachRequest) => Promise<ChangeSetPreview>
  /** Reads one species' fixed evolution slots, plus the method label for each id. */
  readEvolutionSlots: (sessionId: string, species: number) => Promise<EvolutionEntriesResult>
  /** Replaces one species' evolution slots in place. */
  previewEvolutionEdit: (request: EvolutionEditRequest) => Promise<ChangeSetPreview>
  /**
   * Reads a project species' form tables — a ROM has no counterpart for
   * either, so this is project-only and throws for a ROM session.
   */
  readSpeciesForms: (sessionId: string, species: number) => Promise<SpeciesFormsResult>
  /** Replaces a project species' form species table and form change table together. */
  previewSpeciesFormsEdit: (request: SpeciesFormsEditRequest) => Promise<ChangeSetPreview>
  /** Rewrites a species' Pokédex description, in place or forked and repointed. */
  previewPokedexDescriptionEdit: (
    request: PokedexDescriptionEditRequest
  ) => Promise<ChangeSetPreview>
  /** Rewrites an item's description, in place or forked and repointed. */
  previewItemDescriptionEdit: (request: ItemDescriptionEditRequest) => Promise<ChangeSetPreview>
  /** Takes back the most recent applied change. */
  undoLastChange: (sessionId: string) => Promise<HistoryState>
  /** Re-applies the most recently undone change. */
  redoLastChange: (sessionId: string) => Promise<HistoryState>
  /** Reads the history without changing it. */
  readHistory: (sessionId: string) => Promise<HistoryState>
  /** Saves to the chosen working copy, asking for one on the first save. */
  saveRom: (sessionId: string) => Promise<SavedRom | null>
  /** Always asks for a new working-copy destination. */
  saveRomAs: (sessionId: string) => Promise<SavedRom | null>
  /** Releases a main-owned document session after another ROM replaces it. */
  closeRom: (sessionId: string) => Promise<void>
  /** Keeps the main process aware of renderer-only drafts for the close guard. */
  setCloseGuard: (state: CloseGuardState) => Promise<void>
  getEditorAvailability: (sessionId: string, editorId: string) => Promise<EditorAvailability>
  listEditorEntities: (
    sessionId: string,
    editorId: string,
    query: { readonly search: string; readonly offset: number; readonly limit: number }
  ) => Promise<EntityPageResult>
  listMaps: (sessionId: string) => Promise<MapList>
  /** Scans every map for structural and semantic problems without changing the ROM. */
  readMapProblems: (sessionId: string) => Promise<MapProblemsReport>
  /** Reads the complete overworld graphics and palette catalogue. */
  readOverworldAtlas: (sessionId: string) => Promise<OverworldAtlas>
  /** Stages a verified in-place replacement of a standard nine-frame human. */
  previewOverworldSpriteEdit: (request: OverworldSpriteEditRequest) => Promise<ChangeSetPreview>
  /** Stages a new project character copied from an existing one — project only. */
  previewOverworldCharacterCreate: (
    request: OverworldCharacterCreateRequest
  ) => Promise<ChangeSetPreview>
  /** Stages a grown private copy of one character's frames and animation table. */
  previewOverworldFrameGrowth: (request: OverworldFrameGrowthRequest) => Promise<ChangeSetPreview>
  /** Saves the current indexed draft as a lossless, versioned JSON recipe. */
  exportOverworldCharacterRecipe: (
    request: OverworldCharacterExportRequest
  ) => Promise<OverworldCharacterExportFileResult>
  /** Saves the current indexed draft as a deterministic 3x3 RGBA sheet. */
  exportOverworldCharacterPng: (
    request: OverworldCharacterExportRequest
  ) => Promise<OverworldCharacterExportFileResult>
  /** Saves an indexed, replacement-only ZIP shaped for a pret/pokeemerald checkout. */
  exportOverworldDecompBundle: (
    request: OverworldCharacterExportRequest
  ) => Promise<OverworldCharacterExportFileResult>
  /** Saves the engine-agnostic ZIP: per-frame indexed PNGs, sheet, .pal, and recipe. */
  exportOverworldCharacterBundle: (
    request: OverworldCharacterExportRequest
  ) => Promise<OverworldCharacterExportFileResult>
  /** Chooses and strictly parses a bounded v1 character recipe. */
  openOverworldCharacterRecipe: () => Promise<OverworldCharacterRecipeOpenResult>
  /** Saves a Director document or a readable pokeemerald script scaffold. */
  exportCutscene: (request: CutsceneExportRequest) => Promise<CutsceneExportFileResult>
  /** Compiles the same scaffold as export without touching the filesystem. */
  previewCutsceneScript: (request: CutsceneExportRequest) => Promise<CutsceneScriptPreview>
  /** Compiles and attaches a Director scene to one existing object event. */
  previewCutsceneInstall: (request: CutsceneInstallRequest) => Promise<ChangeSetPreview>
  /** Opens and validates a bounded Director document. */
  openCutscene: () => Promise<CutsceneOpenResult>
  readMapRender: (sessionId: string, group: number, number: number) => Promise<MapRender>
  /** A small PNG of one map, for the map list. `maxSize` bounds the long edge. */
  /** Renders one map's tiles at full resolution and saves it as PNG. */
  exportMapPng: (request: MapExportRequest) => Promise<MapExportFileResult>
  readMapThumbnail: (
    sessionId: string,
    group: number,
    number: number,
    maxSize: number
  ) => Promise<MapThumbnail>
  readRegionMap: (sessionId: string) => Promise<RegionMapPayload>
  /** Reads the title scene directly from the open ROM, following live anchors. */
  readTitleScreen: (sessionId: string) => Promise<TitleScreenPayload>
  /** Reads every battle-move background layer directly from the open ROM. */
  readBattleBackgrounds: (sessionId: string) => Promise<BattleBackgroundsPayload>
  /** Stages a source-native battle-background sheet, tilemap, or palette edit. */
  previewBattleBackgroundEdit: (request: BattleBackgroundEditRequest) => Promise<ChangeSetPreview>
  readSongAudio: (
    sessionId: string,
    songId: number,
    seconds?: number,
    interpolation?: 'linear' | 'hardware'
  ) => Promise<SongAudioResult>
  readSongVoices: (sessionId: string, songId: number) => Promise<SongVoicesResult>
  readSongTimeline: (sessionId: string, songId: number) => Promise<SongTimelineResult>
  readSongBundle: (sessionId: string, songId: number) => Promise<SongBundleResult>
  predictSongVoiceCuts: (sessionId: string, songId: number) => Promise<SongVoiceCutsResult>
  suggestVoiceCutFixes: (
    sessionId: string,
    songId: number,
    note: { readonly eventId: string; readonly tick: number }
  ) => Promise<VoiceCutFixesResult>
  readSongAuditionBundle: (
    sessionId: string,
    songId: number,
    track: number
  ) => Promise<SongBundleResult>
  readSongLevels: (sessionId: string, songId: number) => Promise<SongLevelsResult>
  /** Applies one note edit in memory. Nothing is written or staged. */
  editSong: (request: SongEditRequest) => Promise<SongEditPlanResult>
  readSongEditPlan: (sessionId: string, songId: number) => Promise<SongEditPlanResult>
  /** Freezes, verifies and stages the exact edited song currently being heard. */
  previewSongEditCommit: (sessionId: string, songId: number) => Promise<ChangeSetPreview>
  /** Writes a project song's MIDI source draft into its .mid, under the project write lease. */
  saveProjectSong: (sessionId: string, songId: number) => Promise<SongEditPlanResult>
  /** What a note's key means, and which tracks an edit to it would reach. */
  /** Opens a MIDI file and holds it against the session for previewing. */
  openMidiFile: (sessionId: string) => Promise<MidiImportResult>
  readImportedMidi: (sessionId: string) => Promise<MidiImportResult>
  /** Re-reads the opened MIDI from disk, for hearing an outside edit. */
  reloadImportedMidi: (sessionId: string) => Promise<MidiImportResult>
  readImportBundle: (request: ImportPreviewRequest) => Promise<SongBundleResult>
  /** The instruments a song's voicegroup offers, described for choosing. */
  readVoicePalette: (sessionId: string, songId: number) => Promise<VoicePaletteResult>
  /** Writes a song out as a MIDI file, pending edits included. */
  exportSongMidi: (sessionId: string, songId: number) => Promise<ExportedFileResult>
  /** Lays the opened MIDI out as a song, editable in the score view. */
  importToSong: (request: ImportPreviewRequest) => Promise<ImportToSongResult>
  /** Starts an editable score without requiring a MIDI file. */
  createBlankSong: (request: BlankSongRequest) => Promise<ImportToSongResult>
  /** A project only: picks a .mid and makes it a new project song. */
  importProjectMidi: (request: ProjectMidiImportRequest) => Promise<ImportToSongResult>
  /** Writes the imported song into ROM free space and repoints a song slot. */
  commitImportToRom: (request: CommitImportRequest) => Promise<ChangeSetPreview>
  /** Writes the exact editable scratch score currently being heard. */
  previewScratchSongCommit: (request: ScratchSongCommitRequest) => Promise<ChangeSetPreview>
  discardScratchSong: (sessionId: string, songId: number) => Promise<ImportToSongResult>
  /** Rebuilds a scratch song with one more empty track, keeping its music. */
  addScratchTrack: (sessionId: string, songId: number) => Promise<ImportToSongResult>
  describeSongNote: (request: {
    sessionId: string
    songId: number
    voice: number
    key: number
    blockOffset: number
  }) => Promise<SongNoteContextResult>
  readVoicePreview: (
    sessionId: string,
    songId: number,
    voice: number
  ) => Promise<VoicePreviewResult>
  previewMapPaint: (request: MapPaintRequest) => Promise<ChangeSetPreview>
  previewTilesetEdit: (request: TilesetEditRequest) => Promise<TilesetEditResult>
  previewLayoutAssignment: (request: LayoutAssignmentRequest) => Promise<ChangeSetPreview>
  /**
   * Resizes a map's layout grid, in place or forked and repointed. Refuses a
   * layout shared by other maps unless the request accepts changing them too.
   */
  previewMapLayoutResize: (request: MapLayoutResizeRequest) => Promise<ChangeSetPreview>
  previewMapEventAdd: (request: MapEventAddRequest) => Promise<ChangeSetPreview>
  previewEventScriptEdit: (request: EventScriptEditRequest) => Promise<ChangeSetPreview>
  previewMapScriptAdd: (request: MapScriptAddRequest) => Promise<ChangeSetPreview>
  previewMapConnectionAdd: (request: MapConnectionAddRequest) => Promise<ConnectionPairPreview>
  /** One sprite in all four directions, for a graphics id a draft picked. */
  readObjectSprite: (request: ObjectSpriteRequest) => Promise<ObjectSpritePayload[]>
  /** One south-facing frame for every graphics id the document can draw. */
  readObjectSpriteGallery: (request: ObjectSpriteGalleryRequest) => Promise<ObjectSpritePayload[]>
  previewEncounterAreaAdd: (request: EncounterAreaAddRequest) => Promise<ChangeSetPreview>
  previewEncounterEntryAdd: (request: EncounterEntryAddRequest) => Promise<ChangeSetPreview>
  /** Removes a person, sign, or trigger. Warps are refused — see the schema. */
  previewMapEventRemove: (request: MapEventRemoveRequest) => Promise<ChangeSetPreview>
  previewMapScriptRemove: (request: MapScriptRemoveRequest) => Promise<ChangeSetPreview>
  previewEncounterAreaRemove: (request: EncounterAreaRemoveRequest) => Promise<ChangeSetPreview>
  /** Removes a connection. Reports the partner on the far map rather than assuming. */
  previewMapConnectionRemove: (
    request: MapConnectionRemoveRequest
  ) => Promise<ConnectionRemovePreview>
  /** Removes a warp, shrinking or blanking as the inbound sweep requires. */
  previewMapWarpRemove: (request: MapWarpRemoveRequest) => Promise<WarpRemovePreview>
  /** Gives one map its own copy of a shared layout, growing the layout table. */
  previewMapLayoutDetach: (request: MapLayoutDetachRequest) => Promise<LayoutDetachPreview>
  listTilesets: (request: TilesetCatalogRequest) => Promise<TilesetCatalogResult>
  listEventRecipes: (request: EventRecipeListRequest) => Promise<EventRecipeList>
  previewEventRecipe: (request: EventRecipeApplyRequest) => Promise<EventRecipePreview>
  listAuthoredRecipes: (request: EventRecipeListRequest) => Promise<AuthoredRecipeList>
  listMapGroups: (sessionId: string) => Promise<MapGroupList>
  previewMapCreate: (request: MapCreateRequestPayload) => Promise<MapCreatePreview>
  describeMapRemoval: (request: MapKeyRequest) => Promise<MapRemovalReportPayload>
  previewMapRemove: (request: MapKeyRequest) => Promise<MapRemovePreview>
  listBgEventKinds: () => Promise<readonly BgEventKindChoice[]>
  previewBgEventKind: (request: BgEventKindRequestPayload) => Promise<BgEventKindPreview>
  previewConnectionOffset: (
    request: ConnectionOffsetRequestPayload
  ) => Promise<ConnectionOffsetPreview>
  readAllocationFloor: (sessionId: string) => Promise<AllocationFloorView>
  setAllocationFloor: (request: SetAllocationFloorRequest) => Promise<AllocationFloorView>
  previewAuthoredRecipe: (request: AuthoredRecipeApplyRequest) => Promise<AuthoredRecipePreview>
  previewMapTilesetChange: (request: MapTilesetChangeRequest) => Promise<MapTilesetChangePreview>
  previewRegionCellEdit: (request: RegionCellEditRequest) => Promise<ChangeSetPreview>
  previewRegionMapImport: (request: RegionMapImportRequest) => Promise<RegionMapImportResult>
  previewRegionMapEdit: (request: RegionMapEditRequest) => Promise<RegionMapImportResult>
  /** Picks a donor .gba in a dialog and stages its background for this ROM. */
  previewRegionMapRomImport: (sessionId: string) => Promise<RegionMapRomImportResult>
  /** Saves the region map background as a portable zip bundle. */
  exportRegionMapBundle: (sessionId: string) => Promise<RegionMapExportFileResult>
  /** Validates, re-encodes, relocates when needed, and stages title artwork. */
  previewTitleScreenEdit: (request: TitleScreenEditRequest) => Promise<TitleScreenEditResult>
  /** Composes one named animation phase, including unapplied draft edits, and saves it as PNG. */
  exportTitleScenePng: (request: TitleSceneExportRequest) => Promise<TitleSceneExportFileResult>
  /** Saves one title asset's currently loaded art, at its native reimport-exact size, as PNG. */
  exportTitleAssetPng: (request: TitleAssetExportRequest) => Promise<TitleAssetExportFileResult>
  previewRegionSectionEdit: (request: RegionSectionEditRequest) => Promise<ChangeSetPreview>
  /** Renames a place. Scope decides whether sections sharing the name follow. */
  previewRegionSectionRename: (
    request: RegionSectionRenameRequest
  ) => Promise<RegionSectionRenamePreview>
  /** Every saved prefab for this project, newest first. */
  readPrefabs: (sessionId: string) => Promise<MapPrefab[]>
  /** Saves a prefab under its name, or removes it when `prefab` is null. */
  savePrefab: (request: SavePrefabRequest) => Promise<MapPrefab[]>
  /** Every heal location in the ROM, in table order. */
  readHealLocations: (sessionId: string) => Promise<HealLocationSummary[]>
  /** Moves one. Adding is not offered — the table's length is compiled in. */
  previewHealLocationEdit: (request: HealLocationEditRequest) => Promise<HealLocationEditPreview>
  /** Where this map's permissions disagree with the rest of the game. Read-only. */
  auditMapPermissions: (
    sessionId: string,
    group: number,
    number: number
  ) => Promise<PermissionAuditView>
  readTilesetCapacity: (
    sessionId: string,
    group: number,
    number: number,
    tileset: 'primary' | 'secondary'
  ) => Promise<TilesetCapacity>
  previewTilesetImport: (request: TilesetImportRequest) => Promise<TilesetEditResult>
  readMapTileSense: (sessionId: string, group: number, number: number) => Promise<MapTileSense>
  /** Rough joins on the map as committed, on either backend (Paint's faint marks). */
  readMapRoughJoins: (sessionId: string, group: number, number: number) => Promise<MapRoughJoins>
  /** The layouts the paint solver learns from, for a project map with a configured primary tileset. */
  readPaintSolverMaps: (
    sessionId: string,
    group: number,
    number: number
  ) => Promise<PaintSolverMaps | null>
  readMapReach: (
    sessionId: string,
    group: number,
    number: number,
    watch?: readonly number[]
  ) => Promise<MapReachReport>
  /** The map read as terraces (Heights view), on either backend. */
  readMapHeights: (request: MapHeightsRequest) => Promise<MapHeights>
  /** The cells a Raise/Lower stroke or a Stairs click would change; nothing is written. */
  previewMapHeights: (request: MapHeightsGestureRequest) => Promise<MapHeightsGesture>
  /** Stores (or forgets) a person's answer for an ambiguous cliff, and re-reads. */
  settleMapHeight: (request: MapHeightsSettleRequest) => Promise<MapHeights>
  previewEventEdit: (request: EventEditRequest) => Promise<ChangeSetPreview>
  previewEventMoves: (request: EventMovesRequest) => Promise<ChangeSetPreview>
  previewEventRemovals: (request: EventRemovalsRequest) => Promise<ChangeSetPreview>
  previewMapRecordEdit: (request: MapRecordEditRequest) => Promise<ChangeSetPreview>
  readEditorEntity: (
    sessionId: string,
    editorId: string,
    entityId: string
  ) => Promise<EditorEntityResult>
  /** Every editable battle sprite of one kind, with thumbnails. */
  listSpriteAssets: (sessionId: string, kind: SpriteAssetKind) => Promise<SpriteAssetList>
  /** One battle sprite's full sheets, palettes, and sharing, for editing. */
  readSpriteAsset: (
    sessionId: string,
    kind: SpriteAssetKind,
    id: number
  ) => Promise<SpriteAssetDetail>
  /** Stages replacing a battle sprite's changed streams, relocating any that grew. */
  previewSpriteAssetEdit: (request: SpriteAssetEditRequest) => Promise<SpriteAssetEditResult>
  /** Saves the sheet as shown — draft included — as an indexed 4bpp PNG. */
  exportSpriteAssetPng: (request: SpriteAssetExportRequest) => Promise<SpriteAssetExportFileResult>
  /** Every shop in the game, found through the script graph, stock decoded. */
  readShops: (sessionId: string) => Promise<ShopList>
  /** Stages a change to one shop's stock, relocating the list if it grew. */
  previewShopEdit: (request: ShopEditRequest) => Promise<ShopEditPreview>
  /** What every flag and variable is doing, and which runs are spare. */
  readSymbolCensus: (sessionId: string) => Promise<SymbolCensusView>
  /** One row per Hoenn map section: where flying to it puts the player. */
  readFlyDestinations: (sessionId: string) => Promise<FlyDestinationSummary[]>
  /** Stages a three-byte change to one fly destination row. */
  previewFlyDestinationEdit: (
    request: FlyDestinationEditRequest
  ) => Promise<FlyDestinationEditPreview>
  /** Searches every string in the ROM something points at. */
  searchRomText: (request: RomTextSearchRequest) => Promise<RomTextSearchResult>
  /** Stages a rewrite of one indexed string, relocating it if it grew. */
  previewRomTextEdit: (request: RomTextEditRequest) => Promise<RomTextEditPreview>
  /** The opening: starters, Birch's speech, and the preset names. */
  readNewGame: (sessionId: string) => Promise<NewGameView>
  /** Stages a two-byte change to one of the three starters. */
  previewStarterEdit: (request: StarterEditRequest) => Promise<ChangeSetPreview>
  /**
   * Stages a change to one of the opening's compiled immediates — the starting
   * map, the starting money, the Pokémon Birch releases. Refuses when the
   * instruction that owns the value is no longer the one it was measured
   * against, because that failure crashes a new game rather than showing a
   * wrong number.
   */
  previewCodeValueEdit: (request: CodeValueEditRequest) => Promise<ChangeSetPreview>
  /** Stages putting one rewritten opening region back to the reference build. */
  previewCodeRestore: (request: CodeRestoreRequest) => Promise<ChangeSetPreview>
  /** Machines, egg moves, and trainer classes, with the names to read them by. */
  readLearnTables: (sessionId: string) => Promise<LearnTablesView>
  /** Stages which move one TM or HM teaches. */
  previewMachineMoveEdit: (request: MachineMoveEditRequest) => Promise<ChangeSetPreview>
  /** Stages one species' egg moves. Same count only — the stream is shared. */
  previewEggMoveEdit: (request: EggMoveEditRequest) => Promise<ChangeSetPreview>
  /** Stages a trainer class's name, its prize money, or both. */
  previewTrainerClassEdit: (request: TrainerClassEditRequest) => Promise<ChangeSetPreview>
  /** Every way an item can be obtained, plus the two roll tables and roamers. */
  readItemSources: (sessionId: string) => Promise<ItemSourcesView>
  /** Stages one entry of the Pickup or lottery tables. */
  previewItemRollEdit: (request: ItemRollEditRequest) => Promise<ChangeSetPreview>
  /** Stages one roamer location set. */
  previewRoamerSetEdit: (request: RoamerSetEditRequest) => Promise<ChangeSetPreview>
  /** Berries and the nature stat table, with the names to read them by. */
  readFlavourTables: (sessionId: string) => Promise<FlavourTablesView>
  /** Stages a change to one berry. */
  previewBerryEdit: (request: BerryEditRequest) => Promise<ChangeSetPreview>
  /** Stages one nature's five stat modifiers. */
  previewNatureEdit: (request: NatureEditRequest) => Promise<ChangeSetPreview>
  /** Joins a document another window already has open. Null when it is gone. */
  attachSession: (sessionId: string) => Promise<RomSummary | null>
  /** Opens one editor in its own window, or raises the one already showing it. */
  openEditorWindow: (request: OpenEditorWindowRequest) => Promise<'opened' | 'raised'>
  /** Paths this machine has opened before, newest first. */
  readRecentRoms: () => Promise<string[]>
  /**
   * Builds a throwaway copy where New Game lands on this cell and opens it in
   * mGBA. The open ROM or project is never written.
   */
  playFromHere: (request: PlayFromHereRequest) => Promise<PlayFromHereResult>
  /** The buildings the open map's tilesets can draw, learned from the document's doors. */
  readBuildingCatalogue: (
    sessionId: string,
    group: number,
    number: number
  ) => Promise<BuildingCatalogue>
  /** Clears, stamps, paths and wires a building as one undoable change. */
  previewPlaceBuilding: (request: BuildingPlaceRequest) => Promise<BuildingPlacePreview>
}
