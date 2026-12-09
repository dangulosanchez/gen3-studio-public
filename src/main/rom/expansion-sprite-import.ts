import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  readObjectGraphicsInventory,
  type MapProfileDefinition,
  type ObjectGraphicsInventory,
  type ObjectGraphicsInventoryEntry,
  type ObjectGraphicsPalette
} from '@gen3/rom-maps'
import { decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import {
  describeSpriteSheets,
  planSpriteSheetWrite,
  readDesignatedArray,
  readSheetIndices,
  resolveValue,
  type OverworldWritePlan,
  type SpriteSheetTarget,
  type SymbolRegistry
} from '@gen3/expansion'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

/**
 * Bringing an overworld character's artwork out of a ROM and into a source
 * project's PNGs.
 *
 * The sprite half of `expansion-import.ts`, and it inherits that file's shape:
 * the ROM stores numbers, the project stores names, and nothing is written
 * until a plan has said exactly which files would change. No PNG is emitted
 * here — every byte this module causes to be written comes out of
 * `overworld-write.ts`, which owns the five-file chain from a graphics id to a
 * sheet and owns every refusal along it.
 *
 * **The ROM has no names for these, and that is the hard part.** A trainer row
 * carries its own text; `gObjectEventGraphicsInfoPointers` carries 239 pointers
 * and nothing else. So the bridge cannot be built out of the ROM the way the
 * trainer importer builds its vocabularies — it has to be carried, and
 * `VANILLA_GRAPHICS_NAMES` below is that carriage: retail Emerald's own
 * `OBJ_EVENT_GFX_*` order, which is what a binary hack inherited when it was
 * made. A ROM id becomes a vanilla constant, and the constant becomes whatever
 * number *this* project gives it.
 *
 * **Measured on the pair this was built for** — retail Emerald against the
 * user's pokeemerald-expansion checkout — all 239 vanilla names are declared by
 * the project and all 239 sit at the same index. The numbers agree. What does
 * *not* agree is where the numbering stops: vanilla's `OBJ_EVENT_GFX_VARS` is
 * 240 and this project's is 389, because expansion appended 149 more
 * characters. So ids 0–238 mean the same character in both artefacts and ids
 * 239 and up mean nothing in common at all — in the ROM they are the sixteen
 * runtime slots, and in the project they are Red, Leaf, the Johto legendaries
 * and the FRLG cast. An importer that trusted the number past 238 would write
 * one character's art over another's, so this one resolves through the name
 * every time and refuses rather than guessing where no name reaches.
 *
 * A hack that grew its own pointer table past 239 has ids this table cannot
 * name. They are reported, not guessed: a caller that knows where one belongs
 * says so with a `placement`, and that is the only route by which an unnamed id
 * ever lands anywhere.
 *
 * ## Palettes are read and never written
 *
 * `overworld-write.ts` refuses palette writes because 65 of this project's
 * sprites name `OBJ_EVENT_PAL_TAG_NPC_1`; writing it to suit one would recolour
 * the other sixty-four. An imported sprite therefore has to be re-expressed in
 * the palette the project sheet already uses — every ROM palette slot is
 * matched to its nearest project slot and the pixels are re-indexed through
 * that map. `PaletteFit` reports how far the colours moved and whether two of
 * them collapsed onto one, because that is a loss the pixels themselves cannot
 * show. Slot 0 is pinned to slot 0 rather than matched: it is the sprite's
 * transparency, and a nearest-colour search that moved it would give the
 * character an opaque rectangle for a background.
 *
 * On retail Emerald the fit is the identity map for every sprite that imports —
 * the ROM's palettes and the project's `.pal` files are byte-identical — so the
 * remap costs nothing where nothing changed and only does work on art the hack
 * actually recoloured.
 *
 * ## Geometry is refused, never adjusted
 *
 * Two different quantities are both called a frame count and they are not
 * interchangeable. The ROM's `SpriteFrameImage` table has one entry per
 * *animation* frame — `sPicTable_Roxanne` is nine entries pointing at three
 * distinct images — while the project's sheet holds one rectangle per *distinct*
 * image. So the ROM's entries are folded onto sheet positions by their data
 * offsets before anything is compared, and only then does a count disagreement
 * mean the two artefacts disagree about the character. Ten of retail's sprites
 * genuinely do: expansion gave Kyogre, Groudon, Vigoroth and the underwater
 * player rigs more frames than the ROM has images for. Those are refused with
 * both counts named rather than written half-full.
 */

/** The profile that resolves `gObjectEventGraphicsInfoPointers` in a US Emerald image. */
const DEFAULT_PROFILE: MapProfileDefinition = EMERALD_US_MAP_PROFILE

/**
 * Retail Emerald's `OBJ_EVENT_GFX_*` order, ids 0 to 238.
 *
 * Transcribed from `include/constants/event_objects.h` of the pokeemerald
 * commit the reference build matches, and checked against that file by the test
 * rather than trusted. Carried rather than derived because the ROM has no names
 * in it to derive from — this list *is* the bridge, and a project checkout is
 * the wrong place to read it from: the receiving project has renumbered
 * everything above 238 and is exactly the artefact the ROM must be measured
 * against, not with.
 *
 * The `OBJ_EVENT_GFX_` prefix is omitted, once, rather than 239 times.
 */
const VANILLA_GRAPHICS_NAMES =
  `BRENDAN_NORMAL BRENDAN_MACH_BIKE BRENDAN_SURFING BRENDAN_FIELD_MOVE QUINTY_PLUMP NINJA_BOY
TWIN BOY_1 GIRL_1 BOY_2 GIRL_2 LITTLE_BOY
LITTLE_GIRL BOY_3 GIRL_3 RICH_BOY WOMAN_1 FAT_MAN
POKEFAN_F MAN_1 WOMAN_2 EXPERT_M EXPERT_F MAN_2
WOMAN_3 POKEFAN_M WOMAN_4 COOK LINK_RECEPTIONIST OLD_MAN
OLD_WOMAN CAMPER PICNICKER MAN_3 WOMAN_5 YOUNGSTER
BUG_CATCHER PSYCHIC_M SCHOOL_KID_M MANIAC HEX_MANIAC RAYQUAZA_STILL
SWIMMER_M SWIMMER_F BLACK_BELT BEAUTY SCIENTIST_1 LASS
GENTLEMAN SAILOR FISHERMAN RUNNING_TRIATHLETE_M RUNNING_TRIATHLETE_F TUBER_F
TUBER_M HIKER CYCLING_TRIATHLETE_M CYCLING_TRIATHLETE_F NURSE ITEM_BALL
BERRY_TREE BERRY_TREE_EARLY_STAGES BERRY_TREE_LATE_STAGES BRENDAN_ACRO_BIKE PROF_BIRCH MAN_4
MAN_5 REPORTER_M REPORTER_F BARD ANABEL TUCKER
GRETA SPENSER NOLAND LUCY UNUSED_NATU_DOLL UNUSED_MAGNEMITE_DOLL
UNUSED_SQUIRTLE_DOLL UNUSED_WOOPER_DOLL UNUSED_PIKACHU_DOLL UNUSED_PORYGON2_DOLL CUTTABLE_TREE MART_EMPLOYEE
ROOFTOP_SALE_WOMAN TEALA BREAKABLE_ROCK PUSHABLE_BOULDER MR_BRINEYS_BOAT MAY_NORMAL
MAY_MACH_BIKE MAY_ACRO_BIKE MAY_SURFING MAY_FIELD_MOVE TRUCK VIGOROTH_CARRYING_BOX
VIGOROTH_FACING_AWAY BIRCHS_BAG ZIGZAGOON_1 ARTIST RIVAL_BRENDAN_NORMAL RIVAL_BRENDAN_MACH_BIKE
RIVAL_BRENDAN_ACRO_BIKE RIVAL_BRENDAN_SURFING RIVAL_BRENDAN_FIELD_MOVE RIVAL_MAY_NORMAL RIVAL_MAY_MACH_BIKE RIVAL_MAY_ACRO_BIKE
RIVAL_MAY_SURFING RIVAL_MAY_FIELD_MOVE CAMERAMAN BRENDAN_UNDERWATER MAY_UNDERWATER MOVING_BOX
CABLE_CAR SCIENTIST_2 DEVON_EMPLOYEE AQUA_MEMBER_M AQUA_MEMBER_F MAGMA_MEMBER_M
MAGMA_MEMBER_F SIDNEY PHOEBE GLACIA DRAKE ROXANNE
BRAWLY WATTSON FLANNERY NORMAN WINONA LIZA
TATE WALLACE STEVEN WALLY LITTLE_BOY_3 BRENDAN_FISHING
MAY_FISHING HOT_SPRINGS_OLD_WOMAN SS_TIDAL SUBMARINE_SHADOW PICHU_DOLL PIKACHU_DOLL
MARILL_DOLL TOGEPI_DOLL CYNDAQUIL_DOLL CHIKORITA_DOLL TOTODILE_DOLL JIGGLYPUFF_DOLL
MEOWTH_DOLL CLEFAIRY_DOLL DITTO_DOLL SMOOCHUM_DOLL TREECKO_DOLL TORCHIC_DOLL
MUDKIP_DOLL DUSKULL_DOLL WYNAUT_DOLL BALTOY_DOLL KECLEON_DOLL AZURILL_DOLL
SKITTY_DOLL SWABLU_DOLL GULPIN_DOLL LOTAD_DOLL SEEDOT_DOLL PIKA_CUSHION
ROUND_CUSHION KISS_CUSHION ZIGZAG_CUSHION SPIN_CUSHION DIAMOND_CUSHION BALL_CUSHION
GRASS_CUSHION FIRE_CUSHION WATER_CUSHION BIG_SNORLAX_DOLL BIG_RHYDON_DOLL BIG_LAPRAS_DOLL
BIG_VENUSAUR_DOLL BIG_CHARIZARD_DOLL BIG_BLASTOISE_DOLL BIG_WAILMER_DOLL BIG_REGIROCK_DOLL BIG_REGICE_DOLL
BIG_REGISTEEL_DOLL LATIAS LATIOS GAMEBOY_KID CONTEST_JUDGE BRENDAN_WATERING
MAY_WATERING BRENDAN_DECORATING MAY_DECORATING ARCHIE MAXIE KYOGRE_FRONT
GROUDON_FRONT FOSSIL REGIROCK REGICE REGISTEEL SKITTY
KECLEON KYOGRE_ASLEEP GROUDON_ASLEEP RAYQUAZA ZIGZAGOON_2 PIKACHU
AZUMARILL WINGULL KECLEON_BRIDGE_SHADOW TUBER_M_SWIMMING AZURILL MOM
LINK_BRENDAN LINK_MAY JUAN SCOTT POOCHYENA KYOGRE_SIDE
GROUDON_SIDE MYSTERY_GIFT_MAN TRICK_HOUSE_STATUE KIRLIA DUSCLOPS UNION_ROOM_NURSE
SUDOWOODO MEW RED LEAF DEOXYS DEOXYS_TRIANGLE
BRANDON LINK_RS_BRENDAN LINK_RS_MAY LUGIA HOOH`
    .split(/\s+/)
    .map((name) => `OBJ_EVENT_GFX_${name}`)

/** Where retail's static graphics table ends and its runtime slots begin. */
const VANILLA_RUNTIME_BASE = VANILLA_GRAPHICS_NAMES.length + 1

/** The chain files this module reads for itself; `overworld-write.ts` reads the rest. */
const POINTER_FILE = 'src/data/object_events/object_event_graphics_info_pointers.h'
const INFO_FILE = 'src/data/object_events/object_event_graphics_info.h'
const POINTER_SYMBOL = 'gObjectEventGraphicsInfoPointers'

/** Sprites are 4bpp, so a palette is sixteen colours and slot 0 is transparent. */
const PALETTE_SLOTS = 16

export class SpriteImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SpriteImportError'
  }
}

/* -------------------------------------------------------------------------- */
/* What a caller asks for and what it gets back                               */
/* -------------------------------------------------------------------------- */

/** Where one ROM id lands, for an id the vanilla catalogue cannot name. */
export interface SpritePlacement {
  readonly romGraphicsId: number
  /**
   * The project's own graphics id, which a caller has decided for itself.
   *
   * Named `projectGraphicsId` rather than `graphicsId` because the whole
   * difficulty here is that there are two of them and they are not the same
   * number.
   */
  readonly projectGraphicsId: number
  /** Which sheet, for the six project sprites that draw from more than one. */
  readonly sheetSymbol?: string
}

export interface SpriteImportRequest {
  /** Rows of the ROM's `gObjectEventGraphicsInfoPointers`, by index. */
  readonly romGraphicsIds: readonly number[]
  /**
   * Placements that override the name bridge, or supply one where it has none.
   *
   * A placement is taken as given: the caller has said these two ids are the
   * same character and this module has no way to check that claim, so it is
   * recorded as the route by which the art moved rather than presented as
   * something that was resolved.
   */
  readonly placements?: readonly SpritePlacement[]
}

/** Something found in the ROM that this project cannot be told about. */
export interface SpriteImportProblem {
  /** The ROM graphics id, and the sheet within it where that narrows it. */
  readonly scope: string
  readonly detail: string
}

/** How one ROM graphics id was turned into a project graphics id. */
export type SpriteResolutionRoute =
  /** Retail's name for the ROM id is a constant this project declares. */
  | 'name'
  /** The caller said where it goes; nothing was resolved. */
  | 'placement'
  /** Nothing named it and nothing placed it. */
  | 'unresolved'

/**
 * What was measured about the two numberings, before anything was resolved.
 *
 * The counterpart of `VocabularyAlignment` in `expansion-trainer-import.ts`,
 * and it answers the same question about a different vocabulary: may the number
 * be believed, and if not, where does it stop being believable.
 */
export interface GraphicsIdAlignment {
  /** Vanilla ids this module carries a name for; 239 on retail Emerald. */
  readonly named: number
  /** Of those, names this project's `event_objects.h` also declares. */
  readonly resolved: number
  /** Resolved names whose project id is also the ROM id. */
  readonly sameIndex: number
  /** Resolved names the project numbers differently. */
  readonly differentIndex: number
  /** Ids the ROM's table has that no name reaches — a hack's own additions. */
  readonly unnamed: readonly number[]
  /** Retail's first runtime slot: 240. */
  readonly romRuntimeBase: number
  /** This project's `OBJ_EVENT_GFX_VARS`, or null when it does not resolve. */
  readonly projectRuntimeBase: number | null
  /**
   * True only when every named id agrees *and* the two runtimes start together.
   *
   * Both halves matter and the second is the one that catches this pair: 239
   * agreeing ids say nothing about id 250, which is a runtime slot in the ROM
   * and a real character in a project whose table runs to 388.
   */
  readonly indexUsable: boolean
}

/** How a ROM sprite's colours were re-expressed in the project sheet's palette. */
export interface PaletteFit {
  /**
   * True when the ROM's palette and the project sheet's are the same sixteen
   * colours in the same order, so no colour had to move at all.
   */
  readonly identical: boolean
  /** `OBJ_EVENT_PAL_TAG_NPC_1` and the file behind it, so a person can go there. */
  readonly tag: string
  readonly palettePath: string | null
  /**
   * Graphics-info structs naming this tag — every character the file colours.
   *
   * The number that decides whether editing the `.pal` by hand is a reasonable
   * next step or a way to recolour sixty-four bystanders.
   */
  readonly sharedBy: number
  /** Project slot each ROM slot became; `slots[0]` is always 0. */
  readonly slots: readonly number[]
  /** ROM slots the sprite's pixels actually use. */
  readonly usedSlots: number
  /**
   * Furthest a used colour moved, as a distance in the GBA's own 5-bit
   * channels — 0 is exact and 53 is black against white.
   */
  readonly worstDistance: number
  /** Which used ROM slot moved furthest. */
  readonly worstSlot: number
  /** Mean distance over the used slots, at one decimal place. */
  readonly meanDistance: number
  /**
   * Used ROM slots that landed on a project slot another one also took.
   *
   * A collision is the one loss the pixels cannot show: two colours the ROM
   * drew apart come out the same, and the character loses a shade rather than
   * shifting one.
   */
  readonly collisions: number
}

export interface PlannedSprite {
  readonly romGraphicsId: number
  /** Retail's name for the ROM id, or '' where the catalogue does not reach. */
  readonly romName: string
  readonly projectGraphicsId: number | null
  /** The project's constant for that id, which is the name a person reads. */
  readonly projectName: string
  readonly route: SpriteResolutionRoute
  /** Repo-relative, as the `INCGFX` call spells it; '' when unresolved. */
  readonly sheetPath: string
  readonly sheetSymbol: string
  /** The ROM's frame size and how many sheet positions its images fill. */
  readonly romFrameWidth: number
  readonly romFrameHeight: number
  readonly romFrameCount: number
  /** The project's, from `describeSpriteSheets`. */
  readonly frameWidth: number
  readonly frameHeight: number
  readonly frameCount: number
  readonly palette: PaletteFit | null
  /**
   * Other pic tables drawing from this sheet, and the characters behind them.
   *
   * Empty for all but 14 of this project's PNGs. Where it is not empty, writing
   * this sprite writes those characters too, and there is no version of this
   * import that does not.
   */
  readonly sharedWith: readonly string[]
  readonly changedPixels: number
  /** True when the ROM's art is the art the project already has. */
  readonly unchanged: boolean
  readonly importable: boolean
  readonly problems: readonly SpriteImportProblem[]
  readonly notes: readonly string[]
}

export interface SpriteImportPlan {
  readonly sprites: readonly PlannedSprite[]
  /**
   * The PNG writes this import would perform, already checked against the files
   * on disk.
   *
   * Held as `overworld-write.ts`'s own plans rather than as anything of this
   * module's own, so committing is one call per file and the precondition that
   * refuses a file which moved since planning is the writer's, not a second
   * copy of it.
   */
  readonly writes: readonly OverworldWritePlan[]
  /** Sheets this import would rewrite, deduplicated; two ids can share one. */
  readonly paths: readonly string[]
  readonly alignment: GraphicsIdAlignment
  readonly problems: readonly SpriteImportProblem[]
  readonly notes: readonly string[]
}

export interface SpriteImportReport {
  readonly written: readonly string[]
  readonly skipped: readonly number[]
  /** True when every write left its file exactly as it was. */
  readonly unchanged: boolean
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Reads the named ROM sprites and works out which project PNGs they would
 * rewrite, writing nothing.
 *
 * The ROM's whole graphics catalogue is decoded once for the request, because
 * it is decoded once either way — the sharing counts each sprite reports are
 * facts about the table rather than about the entry, and reading one entry
 * costs a walk of all of them anyway.
 */
export function planSpriteImport(
  rom: RomImage,
  session: ExpansionDocumentSession,
  request: SpriteImportRequest,
  profile: MapProfileDefinition = DEFAULT_PROFILE
): SpriteImportPlan {
  const inventory = readObjectGraphicsInventory(rom, profile)
  const alignment = measureAlignment(inventory, session.symbols)
  const placements = new Map(
    (request.placements ?? []).map((placement) => [placement.romGraphicsId, placement])
  )

  const notes: string[] = []
  if (!alignment.indexUsable) {
    notes.push(
      `This ROM numbers ${alignment.sameIndex} of its ${alignment.resolved} named sprites the ` +
        `way the project does, but the ROM's runtime slots start at ${alignment.romRuntimeBase} ` +
        `and the project's at ${alignment.projectRuntimeBase ?? 'a value that does not resolve'}` +
        `, so a ROM id is only ever followed by name and never by number`
    )
  }
  if (alignment.unnamed.length > 0) {
    notes.push(
      `${alignment.unnamed.length} id${alignment.unnamed.length === 1 ? '' : 's'} in this ROM's ` +
        `graphics table (${alignment.unnamed.slice(0, 8).join(', ')}` +
        `${alignment.unnamed.length > 8 ? ', …' : ''}) are past retail's 239, so nothing names ` +
        `them; each needs a placement saying where it belongs`
    )
  }

  const sharing = new SharedSheetIndex(session.rootPath)
  const sprites: PlannedSprite[] = []
  const writes: OverworldWritePlan[] = []

  const tableRows =
    profile.roots.objectEventGraphics.entryCount ??
    Math.floor(profile.roots.objectEventGraphics.byteLength / 4)

  for (const romGraphicsId of request.romGraphicsIds) {
    // Out of the table's range is the caller asking for something that does not
    // exist, and it throws. Inside the range but undecodable is a fact about
    // this ROM — retail's own id 62 is one, its first frame declaring the wrong
    // length — and it comes back as one unimportable sprite rather than taking
    // the other nineteen in the request down with it.
    if (!Number.isInteger(romGraphicsId) || romGraphicsId < 0 || romGraphicsId >= tableRows) {
      throw new SpriteImportError(
        `The ROM's graphics table has ${tableRows} rows, so there is none at ${romGraphicsId}`
      )
    }

    const entry = inventory.entries.find((candidate) => candidate.graphicsId === romGraphicsId)
    if (!entry) {
      sprites.push(unreadable(session, inventory, romGraphicsId, placements.get(romGraphicsId)))
      continue
    }

    const planned = planOne(session, inventory, entry, placements.get(romGraphicsId), sharing)
    sprites.push(planned.sprite)
    if (planned.write) writes.push(planned.write)
  }

  const problems = sprites.flatMap((sprite) => sprite.problems)

  return {
    sprites,
    writes,
    paths: [...new Set(writes.map((write) => write.target.sheetPath))],
    alignment,
    problems,
    // Deduplicated for the same reason the trainer importer deduplicates its
    // own: a note about the numbering is written once per sprite and read once
    // per import, and six copies of it bury the note that is about something
    // else.
    notes: [...new Set(notes)]
  }
}

/* -------------------------------------------------------------------------- */
/* Committing                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Writes a planned import through `overworld-write.ts`.
 *
 * Every sheet goes onto the session's undo stack as one batch, because a person
 * who imports four characters and then undoes means all four. A sprite the plan
 * marked unimportable contributed no write and so is skipped here by having
 * nothing to skip; it is listed so the caller can say so.
 */
export function commitSpriteImport(
  session: ExpansionDocumentSession,
  plan: SpriteImportPlan
): SpriteImportReport {
  const skipped = plan.sprites
    .filter((sprite) => !sprite.importable)
    .map((sprite) => sprite.romGraphicsId)

  const pending = plan.writes.filter((write) => !write.unchanged)
  if (pending.length === 0) {
    return { written: [], skipped, unchanged: true }
  }

  // One batch rather than one apply per sheet: `session.apply` writes and
  // records in the same step, so four applies would be four undo entries for
  // one action — and a failure on the third would leave two characters
  // imported with no single step that puts them back.
  session.apply(
    batchPlan(
      `Import ${pending.length} overworld sprite${pending.length === 1 ? '' : 's'} from the ROM`,
      pending
    )
  )

  return {
    written: pending.map((write) => write.target.sheetPath),
    skipped,
    unchanged: false
  }
}

/* -------------------------------------------------------------------------- */
/* The bridge, measured                                                       */
/* -------------------------------------------------------------------------- */

/**
 * What the two numberings agree about, decided before any sprite is resolved.
 *
 * Measured rather than asserted for the reason the trainer importer measures
 * its vocabularies: whether a number may be believed is a property of these two
 * artefacts, not of the sprite being looked up, and finding out one wrong
 * character at a time is how a bad import stays invisible.
 */
function measureAlignment(
  inventory: ObjectGraphicsInventory,
  symbols: SymbolRegistry
): GraphicsIdAlignment {
  let resolved = 0
  let sameIndex = 0
  let differentIndex = 0
  for (let romGraphicsId = 0; romGraphicsId < VANILLA_GRAPHICS_NAMES.length; romGraphicsId += 1) {
    const projectId = symbols.values.get(VANILLA_GRAPHICS_NAMES[romGraphicsId])
    if (projectId === undefined) continue
    resolved += 1
    if (projectId === romGraphicsId) sameIndex += 1
    else differentIndex += 1
  }

  const projectRuntimeBase = resolveValue(symbols, 'OBJ_EVENT_GFX_VARS')

  return {
    named: VANILLA_GRAPHICS_NAMES.length,
    resolved,
    sameIndex,
    differentIndex,
    unnamed: inventory.entries
      .map((entry) => entry.graphicsId)
      .filter((graphicsId) => graphicsId >= VANILLA_GRAPHICS_NAMES.length),
    romRuntimeBase: VANILLA_RUNTIME_BASE,
    projectRuntimeBase,
    indexUsable: differentIndex === 0 && resolved > 0 && projectRuntimeBase === VANILLA_RUNTIME_BASE
  }
}

/* -------------------------------------------------------------------------- */
/* One sprite                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A row of the ROM's table that would not decode.
 *
 * The reason comes from the inventory's own issue list rather than being
 * restated here, so the message names what the reader actually found in these
 * bytes instead of a category it belongs to.
 */
function unreadable(
  session: ExpansionDocumentSession,
  inventory: ObjectGraphicsInventory,
  romGraphicsId: number,
  placement: SpritePlacement | undefined
): PlannedSprite {
  const romName = VANILLA_GRAPHICS_NAMES[romGraphicsId] ?? ''
  const named = romName ? (session.symbols.values.get(romName) ?? null) : null
  const projectGraphicsId = placement ? placement.projectGraphicsId : named
  const issue = inventory.issues.find((each) => each.graphicsId === romGraphicsId)

  return {
    romGraphicsId,
    romName,
    projectGraphicsId,
    projectName: projectGraphicsId === null ? '' : projectNameOf(session, projectGraphicsId),
    route: placement ? 'placement' : named === null ? 'unresolved' : 'name',
    sheetPath: '',
    sheetSymbol: '',
    romFrameWidth: 0,
    romFrameHeight: 0,
    romFrameCount: 0,
    frameWidth: 0,
    frameHeight: 0,
    frameCount: 0,
    palette: null,
    sharedWith: [],
    changedPixels: 0,
    unchanged: false,
    importable: false,
    problems: [
      {
        scope: `graphics id ${romGraphicsId}`,
        detail:
          issue?.detail ??
          `This ROM's graphics table declares a sprite at ${romGraphicsId} that does not decode`
      }
    ],
    notes: []
  }
}

interface PlannedOne {
  readonly sprite: PlannedSprite
  readonly write: OverworldWritePlan | null
}

function planOne(
  session: ExpansionDocumentSession,
  inventory: ObjectGraphicsInventory,
  entry: ObjectGraphicsInventoryEntry,
  placement: SpritePlacement | undefined,
  sharing: SharedSheetIndex
): PlannedOne {
  const scope = `graphics id ${entry.graphicsId}`
  const romName = VANILLA_GRAPHICS_NAMES[entry.graphicsId] ?? ''
  const problems: SpriteImportProblem[] = []
  const notes: string[] = []

  const named = romName ? (session.symbols.values.get(romName) ?? null) : null
  const projectGraphicsId = placement ? placement.projectGraphicsId : named
  const route: SpriteResolutionRoute = placement
    ? 'placement'
    : named === null
      ? 'unresolved'
      : 'name'

  const blank = (): PlannedOne => ({
    sprite: {
      romGraphicsId: entry.graphicsId,
      romName,
      projectGraphicsId,
      projectName: projectGraphicsId === null ? '' : projectNameOf(session, projectGraphicsId),
      route,
      sheetPath: '',
      sheetSymbol: '',
      romFrameWidth: entry.width,
      romFrameHeight: entry.height,
      romFrameCount: entry.frames.length,
      frameWidth: 0,
      frameHeight: 0,
      frameCount: 0,
      palette: null,
      sharedWith: [],
      changedPixels: 0,
      unchanged: false,
      importable: false,
      problems,
      notes
    },
    write: null
  })

  if (projectGraphicsId === null) {
    problems.push({
      scope,
      detail: romName
        ? `${romName} is not declared by this project's include/constants/event_objects.h, so ` +
          `there is no character here to give this art to`
        : `Retail Emerald has no sprite at ${entry.graphicsId}, so nothing names it. Supply a ` +
          `placement naming the project graphics id this character belongs to.`
    })
    return blank()
  }

  let targets: readonly SpriteSheetTarget[]
  try {
    targets = describeSpriteSheets(session.rootPath, session.symbols, projectGraphicsId)
  } catch (cause: unknown) {
    // The writer's refusals are the useful half of this channel — "this
    // sprite's sheet is generated from a PNG the build makes" is exactly what a
    // person needs to hear — so they are carried through rather than replaced.
    problems.push({ scope, detail: cause instanceof Error ? cause.message : String(cause) })
    return blank()
  }

  const target = selectTarget(targets, placement?.sheetSymbol)
  if (!target) {
    problems.push({
      scope,
      detail:
        `${projectNameOf(session, projectGraphicsId)} draws from ${targets.length} sheets ` +
        `(${targets.map((each) => `${each.sheetSymbol} → ${each.sheetPath}`).join(', ')}). ` +
        `Which of the ROM's frames belongs to which sheet is an authoring decision, not one ` +
        `an importer may guess; name a sheet to import into just that one.`
    })
    return blank()
  }

  notes.push(...target.notes)
  const sharedWith = target.usedBy.length > 1 ? sharing.charactersDrawingFrom(target) : []

  const folded = foldRomFrames(entry, target)
  const sprite = (extra: Partial<PlannedSprite>): PlannedSprite => ({
    romGraphicsId: entry.graphicsId,
    romName,
    projectGraphicsId,
    projectName: projectNameOf(session, projectGraphicsId),
    route,
    sheetPath: target.sheetPath,
    sheetSymbol: target.sheetSymbol,
    romFrameWidth: entry.width,
    romFrameHeight: entry.height,
    romFrameCount: folded === null ? entry.frames.length : folded.sheetFrameCount,
    frameWidth: target.frameWidth,
    frameHeight: target.frameHeight,
    frameCount: target.frameCount,
    palette: null,
    sharedWith,
    changedPixels: 0,
    unchanged: false,
    importable: false,
    problems,
    notes,
    ...extra
  })

  if (folded === null || folded.sheetFrameCount !== target.frameCount) {
    problems.push({
      scope,
      detail: geometryRefusal(entry, target, folded)
    })
    return { sprite: sprite({}), write: null }
  }

  if (folded.gaps.length > 0) {
    // Not a refusal: the sheet keeps its own art at those positions, which is a
    // truthful outcome as long as somebody is told. Refusing would throw away a
    // character the ROM does describe over frames it does not.
    notes.push(
      `The ROM's image table never names frame${folded.gaps.length === 1 ? '' : 's'} ` +
        `${folded.gaps.join(', ')} of ${target.sheetPath}, so ${
          folded.gaps.length === 1 ? 'it keeps' : 'they keep'
        } the art the project already has`
    )
  }

  const fit = fitPalette(inventory, entry, target)
  if (fit === null) {
    problems.push({
      scope,
      detail:
        `${target.paletteTag} resolves to ${target.palettePath ?? 'no file'} in this project ` +
        `and tag ${entry.paletteTag} is ${
          inventory.palettes.some((palette) => palette.tag === entry.paletteTag)
            ? 'readable in the ROM'
            : 'not in the ROM’s palette table'
        }; without both palettes the ROM's indices cannot be re-expressed in the project's, and ` +
        `writing them unchanged would draw this character in another character's colours`
    })
    return { sprite: sprite({}), write: null }
  }

  if (!fit.identical) {
    // The one loss this importer cannot avoid, said plainly and with the number
    // that decides what to do about it. A tag one sprite names can be repainted
    // by hand with no bystanders; `OBJ_EVENT_PAL_TAG_NPC_1` has sixty-four.
    notes.push(
      `The ROM colours this character differently from ${target.paletteTag}. Its ${fit.usedSlots} ` +
        `used colours were matched to the nearest the project has — furthest was slot ` +
        `${fit.worstSlot} at ${fit.worstDistance} of a possible 53.7, mean ${fit.meanDistance}` +
        (fit.collisions > 0
          ? `, and ${fit.collisions} of them landed on a slot another already took, so the ` +
            `character loses ${fit.collisions} shade${fit.collisions === 1 ? '' : 's'} rather ` +
            `than shifting`
          : '') +
        `. The colours themselves are in ${target.palettePath ?? 'an unresolved file'}, which ` +
        `${target.paletteSharedBy} sprite${target.paletteSharedBy === 1 ? '' : 's'} ` +
        `${target.paletteSharedBy === 1 ? 'names' : 'name'} — the importer will not write it.`
    )
  }

  let write: OverworldWritePlan
  try {
    write = planSpriteSheetWrite(
      session.rootPath,
      session.symbols,
      projectGraphicsId,
      {
        width: target.sheetWidth,
        height: target.sheetHeight,
        indices: composeSheet(session.rootPath, entry, target, folded, fit),
        // Supplied rather than omitted so the writer's palette guard actually
        // runs: the indices being handed over are claimed to mean the project
        // sheet's own colours, and that claim is exactly what the remap above
        // is responsible for making true.
        palette: target.palette ?? undefined
      },
      target.sheetSymbol
    )
  } catch (cause: unknown) {
    problems.push({ scope, detail: cause instanceof Error ? cause.message : String(cause) })
    return { sprite: sprite({ palette: fit }), write: null }
  }

  return {
    sprite: sprite({
      palette: fit,
      changedPixels: write.changedPixels,
      unchanged: write.unchanged,
      importable: true
    }),
    write
  }
}

/* -------------------------------------------------------------------------- */
/* Frames                                                                     */
/* -------------------------------------------------------------------------- */

interface FoldedFrames {
  /** Sheet position each ROM image-table entry draws from. */
  readonly positions: readonly number[]
  /** One past the highest sheet position the ROM names. */
  readonly sheetFrameCount: number
  /** Sheet positions in 0…sheetFrameCount-1 that no ROM entry names. */
  readonly gaps: readonly number[]
}

/**
 * Folds the ROM's animation frames onto sheet positions.
 *
 * The two artefacts count frames differently and this is where that stops
 * mattering. `sPicTable_Roxanne` is nine `SpriteFrameImage` entries pointing at
 * three distinct images, and `roxanne.png` is those three images side by side;
 * comparing nine against three would refuse a sprite that agrees perfectly.
 * What the entries have that the counts do not is a data offset, and the
 * offsets are a stride apart because the sheet they were cut from was
 * contiguous — so `(offset - first) / frameSize` recovers the position in the
 * PNG directly.
 *
 * Returns null when the offsets are not a whole number of frames apart, which
 * means these entries were not cut from one grid and no arithmetic here can say
 * where they belong.
 */
function foldRomFrames(
  entry: ObjectGraphicsInventoryEntry,
  target: SpriteSheetTarget
): FoldedFrames | null {
  if (entry.frames.length === 0) return null
  if (entry.width !== target.frameWidth || entry.height !== target.frameHeight) return null

  const base = Math.min(...entry.frames.map((frame) => frame.dataOffset))
  const positions: number[] = []
  for (const frame of entry.frames) {
    const position = (frame.dataOffset - base) / entry.frameSize
    if (!Number.isInteger(position) || position < 0) return null
    positions.push(position)
  }

  const seen = new Set(positions)
  const sheetFrameCount = Math.max(...positions) + 1
  const gaps: number[] = []
  for (let position = 0; position < sheetFrameCount; position += 1) {
    if (!seen.has(position)) gaps.push(position)
  }

  return { positions, sheetFrameCount, gaps }
}

/** Names both shapes, because a refusal that says only "no" is the failure mode. */
function geometryRefusal(
  entry: ObjectGraphicsInventoryEntry,
  target: SpriteSheetTarget,
  folded: FoldedFrames | null
): string {
  if (entry.width !== target.frameWidth || entry.height !== target.frameHeight) {
    return (
      `The ROM draws this character as ${entry.width}×${entry.height} and ` +
      `${target.infoSymbol} declares ${target.frameWidth}×${target.frameHeight} in ` +
      `${target.sheetPath}. A frame that is not the declared size draws the tiles that follow ` +
      `it, so the import is refused rather than cropped or padded.`
    )
  }

  if (folded === null) {
    return (
      `The ROM's ${entry.frames.length} image-table entries for this character are not a whole ` +
      `number of ${entry.frameSize}-byte frames apart, so they were not cut from one grid and ` +
      `there is no sheet position to give them in ${target.sheetPath}`
    )
  }

  return (
    `The ROM's images fill ${folded.sheetFrameCount} frame` +
    `${folded.sheetFrameCount === 1 ? '' : 's'} of ${entry.width}×${entry.height} ` +
    `(${entry.frames.length} image-table entries over ${new Set(folded.positions).size} distinct ` +
    `images), but ${target.sheetPath} is ${target.sheetWidth}×${target.sheetHeight} — ` +
    `${target.frameCount} frames of ${target.frameWidth}×${target.frameHeight}. The two ` +
    `artefacts disagree about how many pictures this character has, so the import is refused ` +
    `rather than leaving part of the sheet as it was.`
  )
}

/**
 * The finished sheet, one palette index per pixel in the project's own layout.
 *
 * Starts from the sheet already on disk rather than from nothing, so that a
 * position the ROM's table never names keeps the art the project has instead of
 * becoming a rectangle of index zero. Those positions are reported as gaps; the
 * caller sees a sheet that is part ROM and part project only when it was told
 * so.
 */
function composeSheet(
  rootPath: string,
  entry: ObjectGraphicsInventoryEntry,
  target: SpriteSheetTarget,
  folded: FoldedFrames,
  fit: PaletteFit
): Uint8Array {
  const sheet = Uint8Array.from(readSheetIndices(rootPath, target))
  const painted = new Set<number>()
  for (let at = 0; at < entry.frames.length; at += 1) {
    const position = folded.positions[at]
    // Repeated positions are the normal case, not an error: a nine-entry
    // pic table naming three images repeats each of them. The first entry to
    // reach a position wins, and the rest are the same bytes anyway.
    if (painted.has(position)) continue
    painted.add(position)

    const pixels = decodeTiled4bppIndices(entry.frames[at].tiles, entry.width, entry.height)
    const originX = (position % target.columns) * target.frameWidth
    const originY = Math.floor(position / target.columns) * target.frameHeight
    for (let y = 0; y < target.frameHeight; y += 1) {
      const row = (originY + y) * target.sheetWidth + originX
      for (let x = 0; x < target.frameWidth; x += 1) {
        sheet[row + x] = fit.slots[pixels[y * target.frameWidth + x]]
      }
    }
  }
  return sheet
}

/* -------------------------------------------------------------------------- */
/* Palettes                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Matches every ROM palette slot to its nearest project slot.
 *
 * The project's palette cannot be written — `overworld-write.ts` refuses it,
 * and the count in its own comment says why: 65 sprites share
 * `OBJ_EVENT_PAL_TAG_NPC_1` — so the only way an imported sprite can be drawn
 * in colours anyone chose is to re-index its pixels into the palette the sheet
 * already has. Distance is Euclidean over the GBA's five-bit channels, which is
 * the space the colours actually exist in; converting to eight bits first would
 * only scale every distance by the same factor.
 *
 * **Slot 0 is pinned, not matched.** It is the sprite's transparency, and it is
 * an ordinary colour as far as a distance is concerned — on this project's NPC
 * palettes it is a mid green that would happily match a shirt. Letting it move
 * would give every imported character an opaque rectangle behind it.
 */
function fitPalette(
  inventory: ObjectGraphicsInventory,
  entry: ObjectGraphicsInventoryEntry,
  target: SpriteSheetTarget
): PaletteFit | null {
  const romPalette = inventory.palettes.find(
    (palette: ObjectGraphicsPalette) => palette.tag === entry.paletteTag
  )
  if (!romPalette || !target.palette) return null

  const from = colorsOf(romPalette.data)
  const to = colorsOf(target.palette)
  if (from.length < PALETTE_SLOTS || to.length < PALETTE_SLOTS) return null

  const used = usedSlots(entry)
  const slots: number[] = [0]
  const distances: number[] = []
  let worstDistance = 0
  let worstSlot = 0
  let total = 0
  let counted = 0

  for (let slot = 1; slot < PALETTE_SLOTS; slot += 1) {
    // Seeded with the slot's own index and replaced only by a strictly closer
    // candidate, so a tie keeps the number the ROM used. Five of retail's
    // overworld palettes carry the same colour in several slots — the truck has
    // four, `submarine_shadow` five — and a search that took the first match
    // instead would move those pixels to a different index that draws exactly
    // the same colour, reporting a changed sheet for a sprite nothing changed.
    let best = slot
    let bestDistance = separation(from[slot], to[slot])
    for (let candidate = 1; candidate < PALETTE_SLOTS; candidate += 1) {
      const distance = separation(from[slot], to[candidate])
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidate
      }
    }
    slots.push(best)
    distances.push(bestDistance)

    // Only the slots the pixels reach. An unused slot can sit any distance from
    // anything without the character looking different, and reporting its drift
    // would make an exact import look like a lossy one.
    if (!used.has(slot)) continue
    counted += 1
    total += bestDistance
    if (bestDistance > worstDistance) {
      worstDistance = bestDistance
      worstSlot = slot
    }
  }

  const taken = new Map<number, number>()
  for (const slot of used) {
    if (slot === 0) continue
    taken.set(slots[slot], (taken.get(slots[slot]) ?? 0) + 1)
  }
  let collisions = 0
  for (const count of taken.values()) if (count > 1) collisions += count - 1

  return {
    tag: target.paletteTag,
    palettePath: target.palettePath,
    sharedBy: target.paletteSharedBy,
    // A claim about the colours, not about the map. Where the two palettes hold
    // the same sixteen colours the map is the identity anyway; where a palette
    // repeats a colour it need not be, and saying "not identical" there would
    // describe an import that changes nothing as one that changes something.
    identical: sameColors(from, to),
    slots,
    usedSlots: used.size,
    worstDistance: round(worstDistance),
    worstSlot,
    meanDistance: counted === 0 ? 0 : round(total / counted),
    collisions
  }
}

/** Sixteen little-endian BGR555 words, as both artefacts store them. */
function colorsOf(bytes: Uint8Array): number[] {
  const colors: number[] = []
  for (let at = 0; at + 1 < bytes.length; at += 2) colors.push(bytes[at] | (bytes[at + 1] << 8))
  return colors
}

function separation(left: number, right: number): number {
  const dr = (left & 31) - (right & 31)
  const dg = ((left >> 5) & 31) - ((right >> 5) & 31)
  const db = ((left >> 10) & 31) - ((right >> 10) & 31)
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

function sameColors(left: readonly number[], right: readonly number[]): boolean {
  for (let at = 0; at < PALETTE_SLOTS; at += 1) if (left[at] !== right[at]) return false
  return true
}

/** Palette slots this sprite's own pixels select, across every frame. */
function usedSlots(entry: ObjectGraphicsInventoryEntry): Set<number> {
  const used = new Set<number>()
  for (const frame of entry.frames) {
    for (const packed of frame.tiles) {
      used.add(packed & 0x0f)
      used.add(packed >>> 4)
    }
  }
  return used
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

/* -------------------------------------------------------------------------- */
/* Naming what a sheet is shared with                                         */
/* -------------------------------------------------------------------------- */

/**
 * Which characters draw from a sheet, for the 14 PNGs more than one does.
 *
 * `SpriteSheetTarget.usedBy` names the pic tables, which is what the project's
 * own files say; a person reading a plan wants the characters. Getting from one
 * to the other is two files — the graphics-info structs say which pic table
 * each character uses, and the pointer array says which constant each struct
 * is — and both are read once, lazily, because most sprites never ask.
 */
class SharedSheetIndex {
  readonly #root: string
  #picTableToConstants: Map<string, string[]> | null = null

  constructor(rootPath: string) {
    this.#root = rootPath
  }

  charactersDrawingFrom(target: SpriteSheetTarget): string[] {
    const index = this.#build()
    const names = new Set<string>()
    for (const picTable of target.usedBy) {
      if (picTable === target.picTable) continue
      for (const name of index.get(picTable) ?? []) names.add(name)
    }
    return [...names].sort()
  }

  #build(): Map<string, string[]> {
    if (this.#picTableToConstants) return this.#picTableToConstants

    const index = new Map<string, string[]>()
    this.#picTableToConstants = index

    let pointers: string
    let info: string
    try {
      pointers = readFileSync(join(this.#root, POINTER_FILE), 'utf8')
      info = readFileSync(join(this.#root, INFO_FILE), 'utf8')
    } catch {
      return index
    }

    // The struct's symbol and its `.images` field, paired by position rather
    // than by parsing each of 388 structs separately: one scan of a 30,000-line
    // file against 388 targeted searches over the same text.
    const infoToPicTable = new Map<string, string>()
    let symbol = ''
    for (const match of info.matchAll(
      /ObjectEventGraphicsInfo\s+(gObjectEventGraphicsInfo_\w+)|\.images\s*=\s*&?(\w+)/g
    )) {
      if (match[1]) symbol = match[1]
      else if (symbol && !infoToPicTable.has(symbol)) infoToPicTable.set(symbol, match[2])
    }

    for (const [constant, span] of readDesignatedArray(pointers, POINTER_SYMBOL)) {
      const infoSymbol = span.text.replace(/^&/, '').replace(/,$/, '').trim()
      const picTable = infoToPicTable.get(infoSymbol)
      if (!picTable) continue
      index.set(picTable, [...(index.get(picTable) ?? []), constant])
    }

    return index
  }
}

/* -------------------------------------------------------------------------- */
/* Small shared pieces                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Picks the sheet a caller means, or null when the answer is not one sheet.
 *
 * Six of this project's sprites draw frames from several PNGs — berry trees
 * pull growth stages from a dirt pile, a sprout and a tree. The ROM's frames
 * for such a sprite come from as many separate data runs, and which run
 * belongs to which sheet is not something the offsets can say, so the caller
 * names one and only that one is written.
 */
function selectTarget(
  targets: readonly SpriteSheetTarget[],
  sheetSymbol: string | undefined
): SpriteSheetTarget | null {
  if (sheetSymbol) {
    return targets.find((target) => target.sheetSymbol === sheetSymbol) ?? null
  }
  return targets.length === 1 ? targets[0] : null
}

/** The project's own constant for one of its graphics ids, or the number. */
function projectNameOf(session: ExpansionDocumentSession, graphicsId: number): string {
  const name = session.symbols.names.get(graphicsId)
  return name && name.startsWith('OBJ_EVENT_GFX_') ? name : `graphics id ${graphicsId}`
}
