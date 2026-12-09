import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  describeSpriteSheets,
  emitIndexedPng,
  emitJascPalette,
  findDeclarationBody,
  planEmit,
  planSpriteSheetWrite,
  readSheetIndices,
  resolveValue,
  type EmitFile,
  type EmitPlan,
  type OverworldWritePlan,
  type SpriteSheetTarget
} from '@gen3/expansion'
import { decodePalette, encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import {
  OVERWORLD_STANDARD_FRAME_ROLES,
  type ChangeSetPreview,
  type OverworldCharacterCreateRequest,
  type OverworldSpriteEditRequest
} from '@gen3/contracts'
import {
  batchPlan,
  type ExpansionDocumentSession,
  type ProjectWritePlan
} from './expansion-sessions'

/**
 * The Character foundry's "same-size replacement", answered from a project.
 *
 * `previewOverworldSpriteEdit` on a ROM allocates and repoints; here there is
 * nothing to allocate. The nine poses the request carries are the nine frames
 * the sheet PNG already holds, in the order `expansion-overworld-atlas.ts` cut
 * them out, and the palette is a JASC file some number of other sprites also
 * name. So the whole write is: put the changed frames back where they came
 * from, and — only when the person has said they mean it — rewrite the `.pal`.
 *
 * **The frame order is the atlas's, not re-derived.** The atlas slices a sheet
 * left to right then down and hands frame *i* the role
 * `OVERWORLD_STANDARD_FRAME_ROLES[i]`; this puts role *i* back at position *i*.
 * Deriving the mapping a second way here is how the walk-west poses would end
 * up in the walk-north slots the first time somebody changed one of the two.
 * The east-facing poses are in neither list because the engine mirrors the west
 * ones — there is no frame in the sheet to write them to.
 *
 * **The palette is a file, not a table slot, so it is written rather than
 * reassigned.** `paletteAssignmentSupported` is false for every project
 * graphic (the atlas says so and says why), which means the tag arriving in the
 * request is always the tag the sprite already has; a request that changes it
 * is a reassignment this writer does not perform, and it is refused by name
 * rather than quietly writing the colours into the wrong file.
 *
 * **`palFileChannel`, not the display scaler.** `emitJascPalette` is gbagfx's
 * arithmetic — `(x * 255) / 31`, truncating. The display scaler renders the
 * same colour and writes different bytes, and a `.pal` whose bytes are not the
 * project's own tooling's is the defect that minted seven duplicate tilesets in
 * the user's hack.
 */

const STANDARD_FRAME_WIDTH = 16
const STANDARD_FRAME_HEIGHT = 32
const STANDARD_FRAME_COUNT = OVERWORLD_STANDARD_FRAME_ROLES.length

export function previewProjectOverworldSpriteEdit(
  session: ExpansionDocumentSession,
  request: OverworldSpriteEditRequest
): ChangeSetPreview {
  const target = standardSheetFor(session, request.graphicsId)

  // Either the tag is the sprite's own or this is a reassignment, which is a
  // different edit — one that rewrites the info struct rather than any artwork,
  // and which nothing in this lane builds.
  const declaredTag = resolveValue(session.symbols, target.paletteTag)
  if (declaredTag !== null && declaredTag !== request.paletteTag) {
    return refusal(
      `${target.infoSymbol} names ${target.paletteTag}`,
      `This draft asks for palette 0x${request.paletteTag.toString(16).toUpperCase()}, but ` +
        `${target.infoSymbol} names ${target.paletteTag}. Changing which palette a project ` +
        `sprite loads rewrites its graphics-info struct, not its artwork; this edit writes ` +
        `pixels and colours only.`
    )
  }

  const sheet = readSheetIndices(session.rootPath, target)
  const after = Uint8Array.from(sheet)
  const changedRoles: string[] = []
  let changedPixels = 0

  for (let frameIndex = 0; frameIndex < STANDARD_FRAME_COUNT; frameIndex += 1) {
    const frame = request.frames[frameIndex] ?? []
    const originX = (frameIndex % target.columns) * target.frameWidth
    const originY = Math.floor(frameIndex / target.columns) * target.frameHeight
    let changedHere = 0

    for (let y = 0; y < target.frameHeight; y += 1) {
      for (let x = 0; x < target.frameWidth; x += 1) {
        const value = frame[y * target.frameWidth + x] ?? 0
        const at = (originY + y) * target.sheetWidth + originX + x
        if (after[at] === value) continue
        after[at] = value
        changedHere += 1
      }
    }

    if (changedHere > 0) {
      changedRoles.push(OVERWORLD_STANDARD_FRAME_ROLES[frameIndex])
      changedPixels += changedHere
    }
  }

  const palette = paletteChange(session, target, request)
  if (palette.blocked) return refusal(palette.title, palette.blocked)

  const plans: ProjectWritePlan[] = []
  const files: ChangeSetPreview['files'] = []

  if (changedPixels > 0) {
    const sheetPlan = planSpriteSheetWrite(
      session.rootPath,
      session.symbols,
      request.graphicsId,
      // The palette is deliberately omitted: these indices came out of this very
      // sheet through the atlas, so the "authored against another palette" claim
      // the writer would check has nothing to catch — and supplying a palette
      // the person has just edited would fail that check for the one reason it
      // is not meant to catch.
      { width: target.sheetWidth, height: target.sheetHeight, indices: after },
      target.sheetSymbol
    )
    plans.push(sheetPlan)
    files.push({
      path: target.sheetPath,
      summary:
        `${changedPixels.toLocaleString()} pixel${changedPixels === 1 ? '' : 's'} across ` +
        `${changedRoles.length} pose${changedRoles.length === 1 ? '' : 's'} ` +
        `(${changedRoles.join(', ')})` +
        (target.usedBy.length > 1
          ? ` — also drawn by ${target.usedBy.filter((name) => name !== target.picTable).join(', ')}`
          : ''),
      byteDelta: byteDelta(sheetPlan)
    })
  }

  if (palette.plan) {
    plans.push(palette.plan)
    files.push({
      path: palette.path,
      summary:
        `${palette.changedColors} colour${palette.changedColors === 1 ? '' : 's'} — ` +
        `${target.paletteTag}, named by ${target.paletteSharedBy} sprite` +
        `${target.paletteSharedBy === 1 ? '' : 's'}`,
      byteDelta: 0
    })
  }

  if (plans.length === 0) {
    return {
      id: randomUUID(),
      title: `${target.sheetPath} already reads that way`,
      changedByteCount: 0,
      canApply: false,
      blockedReason: `${target.sheetPath} already holds exactly these pixels${
        palette.path ? ` and ${palette.path} these colours` : ''
      }`,
      patches: [],
      files: []
    }
  }

  const title = `Replace ${target.sheetPath}` + (palette.plan ? ` and ${palette.path}` : '')
  const plan = plans.length === 1 ? plans[0] : batchPlan(title, plans)
  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: palette.note ? `${title} — ${palette.note}` : title,
    changedByteCount: files.reduce((total, file) => total + Math.abs(file.byteDelta), 0),
    canApply: true,
    blockedReason: null,
    // A project edit is a file rewrite, not a set of ROM patches; the file rows
    // above are where its change list lives.
    patches: [],
    files
  }
}

interface PaletteChange {
  readonly plan: EmitPlan | null
  readonly path: string
  readonly changedColors: number
  /** Set when the colours cannot be written and the whole edit is refused. */
  readonly blocked: string | null
  readonly title: string
  /** Said out loud when colours were left alone for a reason worth knowing. */
  readonly note: string | null
}

/**
 * The `.pal` file, when the draft's colours differ from the ones on disk.
 *
 * Two outcomes live here and they are different. A palette no other sprite
 * names is the person's own to repaint, so it is written without ceremony. A
 * palette sixty-five sprites name repaints sixty-five characters, and the
 * foundry's own acknowledgement is the only thing that makes that deliberate —
 * so without it the whole preview is blocked, naming the number, rather than
 * the pixels landing and the colours silently not.
 */
function paletteChange(
  session: ExpansionDocumentSession,
  target: SpriteSheetTarget,
  request: OverworldSpriteEditRequest
): PaletteChange {
  const none = (extra: Partial<PaletteChange> = {}): PaletteChange => ({
    plan: null,
    path: target.palettePath ?? '',
    changedColors: 0,
    blocked: null,
    title: `Replace ${target.sheetPath}`,
    note: null,
    ...extra
  })

  if (!target.palettePath || !target.palette) {
    // Nothing to compare against, so nothing can be claimed about whether the
    // draft's colours differ. The pixels still go in; the reason the colours did
    // not is on the preview rather than left to be noticed.
    return none({
      note:
        `${target.paletteTag || 'this sprite'} resolves to no palette file in this project, ` +
        `so its colours were not written`
    })
  }

  const current = decodePalette(target.palette)
  const changedColors = request.paletteColors.reduce(
    (total, color, index) => total + (color === current[index] ? 0 : 1),
    0
  )
  if (changedColors === 0) return none()

  if (target.paletteSharedBy > 1 && !request.acceptSharedPalette) {
    return none({
      changedColors,
      blocked:
        `${target.paletteTag} is ${target.palettePath}, which ${target.paletteSharedBy} sprites ` +
        `name. Writing ${changedColors} colour${changedColors === 1 ? '' : 's'} into it ` +
        `recolours every one of them, so the recolour acknowledgement has to be ticked first.`,
      title: `Recolour ${target.palettePath}`
    })
  }

  const bytes = new Uint8Array(32)
  request.paletteColors.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = (color >> 8) & 0xff
  })

  return none({
    changedColors,
    plan: planEmit(session.rootPath, `Recolour ${target.palettePath}`, [
      { path: target.palettePath, contents: emitJascPalette(bytes), mode: 'rewrite' }
    ]),
    // The sheet PNG keeps its own embedded palette — that is a preview, not what
    // the build loads — so a repainted sprite still opens in a paint program in
    // the colours it had. Already normal here for a shared sheet.
    note:
      target.paletteSharedBy > 1
        ? `${target.paletteSharedBy} sprites share ${target.palettePath}`
        : null
  })
}

/** The one sheet a nine-pose draft belongs in, or a refusal that says why not. */
function standardSheetFor(
  session: ExpansionDocumentSession,
  graphicsId: number
): SpriteSheetTarget {
  const targets = describeSpriteSheets(session.rootPath, session.symbols, graphicsId)
  const target = targets[0]

  // The same three facts the atlas checks before it calls a sprite a standard
  // human. The request's schema already fixes nine frames of 16×32, so a
  // mismatch here means the draft and the sheet disagree about the sprite —
  // worth saying, rather than writing 16×32 rectangles into a 32×32 sheet and
  // producing a character made of quarters.
  if (
    target.frameWidth !== STANDARD_FRAME_WIDTH ||
    target.frameHeight !== STANDARD_FRAME_HEIGHT ||
    target.frameCount !== STANDARD_FRAME_COUNT
  ) {
    throw new Error(
      `${target.sheetPath} holds ${target.frameCount} frames of ${target.frameWidth}×` +
        `${target.frameHeight}; the foundry's replacement is ${STANDARD_FRAME_COUNT} of ` +
        `${STANDARD_FRAME_WIDTH}×${STANDARD_FRAME_HEIGHT}. This sprite is not on the standard ` +
        `human rig, so it is edited frame by frame rather than as a pose set.`
    )
  }

  if (targets.length > 1) {
    throw new Error(
      `Graphics id ${graphicsId} draws from ${targets.length} sheets ` +
        `(${targets.map((each) => each.sheetPath).join(', ')}). Which pose belongs to which ` +
        `sheet is an authoring decision, not one this writer may guess.`
    )
  }

  return target
}

function refusal(title: string, blockedReason: string): ChangeSetPreview {
  return {
    id: randomUUID(),
    title,
    changedByteCount: 0,
    canApply: false,
    blockedReason,
    patches: [],
    files: []
  }
}

function byteDelta(plan: OverworldWritePlan): number {
  return plan.after.length - plan.before.length
}

/* -------------------------------------------------------------------------- */
/* Save as new character                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A new character, and every file that has to name it.
 *
 * The ROM foundry's publish panel says creating an id "remains a separate
 * allocation workflow", and on a ROM it is one: 239 u8 slots, a fixed
 * thirty-five-row palette table, and free space to find for the frames. The
 * expansion took all three ceilings away — the id field is u16, a palette is a
 * tag with a file behind it, and a frame is more rows in a PNG — so what is
 * left is eight files and no allocation at all:
 *
 *   1. `graphics/object_events/pics/people/<name>.png`, laid out exactly as the
 *      source sheet is, because the `-mwidth`/`-mheight` flags on its `INCGFX`
 *      line are copied from the source and they decide what gbagfx cuts out.
 *   2. `graphics/object_events/palettes/<name>.pal`, for an own palette only.
 *   3. one `INCGFX_U32` line in `object_event_graphics.h` (plus an `INCGFX_U16`
 *      for an own palette),
 *   4. a three-line pic table in `object_event_pic_tables.h`,
 *   5. the source's graphics-info struct copied with three fields changed,
 *   6. an `extern` and a pointer-table row in
 *      `object_event_graphics_info_pointers.h`,
 *   7. an enumerator before `NUM_OBJ_EVENT_GFX` in
 *      `include/constants/event_objects.h` (plus a palette-tag `#define`),
 *   8. a row in `sObjectEventSpritePalettes` in `src/event_object_movement.c`.
 *
 * All eight are one `EmitPlan`, which is what makes this one undoable change
 * rather than eight files somebody has to unpick by hand: the plan captures
 * what each file held, and undoing it restores the six it edited and deletes
 * the two it made.
 *
 * **Every insertion is anchored on the source character's own declaration**,
 * not on the end of the file. Three of these headers finish inside
 * `#endif // IS_FRLG`, so appending would declare the new character inside a
 * conditional block it has nothing to do with — and a build that never defines
 * `IS_FRLG` would then link against a character that is not there.
 */
export function previewProjectOverworldCharacterCreate(
  session: ExpansionDocumentSession,
  request: OverworldCharacterCreateRequest
): ChangeSetPreview {
  const source = standardSheetFor(session, request.sourceGraphicsId)
  const names = nameParts(request.name)

  const read = (path: string): string => readFileSync(join(session.rootPath, path), 'utf8')
  const graphicsSource = read(CREATE_FILES.graphics)
  const infoSource = read(CREATE_FILES.info)
  const pointerSource = read(CREATE_FILES.pointers)
  const constantsSource = read(CREATE_FILES.constants)
  const movementSource = read(CREATE_FILES.movement)

  const picTableFile = PIC_TABLE_FILES.find((path) =>
    findDeclarationBody(read(path), source.picTable)
  )
  if (!picTableFile) {
    return refusal(
      `${source.picTable} is not in a pic table file this writer edits`,
      `${source.picTable} is declared somewhere other than ${PIC_TABLE_FILES.join(' or ')}, so ` +
        `there is nowhere to put the new character's table beside it.`
    )
  }
  const picTableSource = read(picTableFile)

  // Every name the new character will carry, checked before anything is
  // planned. A half-declared character is worse than a refused one: the build
  // fails on whichever file was reached last.
  const taken = [
    resolveValue(session.symbols, `OBJ_EVENT_GFX_${names.upper}`) === null
      ? null
      : `OBJ_EVENT_GFX_${names.upper} is already an id in ${CREATE_FILES.constants}`,
    graphicsSource.includes(`gObjectEventPic_${names.pascal}[`)
      ? `gObjectEventPic_${names.pascal} is already declared in ${CREATE_FILES.graphics}`
      : null,
    infoSource.includes(`gObjectEventGraphicsInfo_${names.pascal} `)
      ? `gObjectEventGraphicsInfo_${names.pascal} is already declared in ${CREATE_FILES.info}`
      : null,
    existsSync(join(session.rootPath, names.sheetPath))
      ? `${names.sheetPath} already exists`
      : null,
    request.ownPalette && existsSync(join(session.rootPath, names.palettePath))
      ? `${names.palettePath} already exists`
      : null
  ].filter((problem): problem is string => problem !== null)

  if (taken.length > 0) {
    return refusal(
      `${request.name} is already taken`,
      `This project already knows that name: ${taken.join('; ')}. Choose another rather than ` +
        `writing over a character that is already there.`
    )
  }

  // Sharing a palette means sharing its colours. A draft that recoloured them
  // and then asked to share is asking for two different things at once, and the
  // honest answer is which of the two it has to pick.
  const sourceColors = source.palette ? decodePalette(source.palette) : null
  if (!request.ownPalette && sourceColors) {
    const moved = request.paletteColors.filter((color, index) => color !== sourceColors[index])
    if (moved.length > 0) {
      return refusal(
        `${request.name} would repaint ${source.paletteTag}`,
        `This draft changes ${moved.length} colour${moved.length === 1 ? '' : 's'} but asks to ` +
          `share ${source.paletteTag}, which ${source.paletteSharedBy} sprites name — the new ` +
          `character would recolour all of them. Give it its own palette, or put the colours ` +
          `back.`
      )
    }
  }

  const paletteTag = request.ownPalette ? `OBJ_EVENT_PAL_TAG_${names.upper}` : source.paletteTag
  const tagValue = request.ownPalette ? nextPaletteTag(constantsSource) : null
  if (request.ownPalette && tagValue === null) {
    return refusal(
      'No palette tag is free',
      `Every value between the highest tag this project defines and OBJ_EVENT_PAL_TAG_WHITE is ` +
        `taken, so there is no constant to give ${request.name} its own palette under.`
    )
  }

  const files: EmitFile[] = []

  // 1. The artwork, in the source sheet's own shape.
  const indices = new Uint8Array(source.sheetWidth * source.sheetHeight)
  request.frames.forEach((frame, frameIndex) => {
    const originX = (frameIndex % source.columns) * source.frameWidth
    const originY = Math.floor(frameIndex / source.columns) * source.frameHeight
    for (let y = 0; y < source.frameHeight; y += 1) {
      for (let x = 0; x < source.frameWidth; x += 1) {
        indices[(originY + y) * source.sheetWidth + originX + x] =
          frame[y * source.frameWidth + x] ?? 0
      }
    }
  })
  const paletteBytes = packBgr555(request.paletteColors)
  files.push({
    path: names.sheetPath,
    contents: emitIndexedPng(
      encodeTiled4bppIndices(indices, source.sheetWidth, source.sheetHeight),
      paletteBytes,
      source.sheetWidth / 8
    )
  })

  // 2. Its own colours, when it has any.
  if (request.ownPalette) {
    files.push({ path: names.palettePath, contents: emitJascPalette(paletteBytes) })
  }

  // 3. The `INCGFX` lines, beside the source's.
  const sheetLine =
    `const u32 gObjectEventPic_${names.pascal}[] = INCGFX_U32("${names.sheetPath}", ".4bpp", ` +
    `"-mwidth ${source.frameWidth / 8} -mheight ${source.frameHeight / 8}");\n`
  let graphics = insertAfterLineWith(graphicsSource, `${source.sheetSymbol}[`, sheetLine)
  if (request.ownPalette) {
    const paletteLine =
      `const u16 gObjectEventPal_${names.pascal}[] = ` +
      `INCGFX_U16("${names.palettePath}", ".gbapal");\n`
    graphics = source.palettePath
      ? insertAfterLineWith(graphics, source.palettePath, paletteLine)
      : insertAfterLineWith(graphics, `${source.sheetSymbol}[`, paletteLine)
  }
  files.push({ path: CREATE_FILES.graphics, contents: graphics, mode: 'rewrite' })

  // 4. The pic table. `overworld_ascending_frames` because the nine frames sit
  //    in sheet order, which is the whole reason that macro exists.
  files.push({
    path: picTableFile,
    contents: insertAfterDeclaration(
      picTableSource,
      source.picTable,
      `\nstatic const struct SpriteFrameImage sPicTable_${names.pascal}[] = {\n` +
        `    overworld_ascending_frames(gObjectEventPic_${names.pascal}, ` +
        `${source.frameWidth / 8}, ${source.frameHeight / 8}),\n};\n`
    ),
    mode: 'rewrite'
  })

  // 5. The descriptor, copied from the source with three fields moved. Copied
  //    rather than composed: `.oam`, `.subspriteTables`, `.shadowSize`,
  //    `.tracks` and the rest are the source character's answers to questions
  //    this request never asked, and inventing them would give the new
  //    character a body its poses do not fit.
  const struct = copyStruct(infoSource, source.infoSymbol, names.pascal, paletteTag)
  if (!struct) {
    return refusal(
      `${source.infoSymbol} could not be copied`,
      `${source.infoSymbol} is not a struct this writer can read out of ${CREATE_FILES.info}.`
    )
  }
  files.push({
    path: CREATE_FILES.info,
    contents: insertAfterDeclaration(infoSource, source.infoSymbol, `\n${struct}`),
    mode: 'rewrite'
  })

  // 6. The extern and the pointer-table row — the row beside the source's own,
  //    not at the end of the array. The array's last rows are inside
  //    `#if IS_FRLG`, and a row placed after the `#endif` compiles but does not
  //    *read*: `readDesignatedArray` splits the body on commas and wants each
  //    piece to begin with `[`, so a piece beginning `#endif` is skipped — and
  //    the new character would then be missing from the atlas that made it.
  const pointerRow = new RegExp(
    `^[^\\S\\n]*\\[[^\\]\\n]+\\]\\s*=\\s*&${source.infoSymbol},.*$`,
    'm'
  ).exec(pointerSource)
  if (!pointerRow) {
    return refusal(
      `${source.infoSymbol} has no row in gObjectEventGraphicsInfoPointers`,
      `The new character's pointer goes beside the source character's, and ` +
        `${CREATE_FILES.pointers} has no row naming ${source.infoSymbol} to sit beside.`
    )
  }
  const pointers = insertAfterLineWith(
    pointerSource,
    `extern const struct ObjectEventGraphicsInfo ${source.infoSymbol};`,
    `extern const struct ObjectEventGraphicsInfo gObjectEventGraphicsInfo_${names.pascal};\n`
  )
  files.push({
    path: CREATE_FILES.pointers,
    contents: insertAfterLineWith(
      pointers,
      pointerRow[0],
      `    [OBJ_EVENT_GFX_${names.upper}] = &gObjectEventGraphicsInfo_${names.pascal},\n`
    ),
    mode: 'rewrite'
  })

  // 7. The id, and the palette tag it may need.
  let constants = insertBeforeLineWith(
    constantsSource,
    'NUM_OBJ_EVENT_GFX,',
    `    OBJ_EVENT_GFX_${names.upper},\n`
  )
  if (tagValue !== null) {
    constants = insertBeforeLineWith(
      constants,
      '#define OBJ_EVENT_PAL_TAG_WHITE',
      alignDefine(`OBJ_EVENT_PAL_TAG_${names.upper}`, `0x${tagValue.toString(16).toUpperCase()}`)
    )
  }
  files.push({ path: CREATE_FILES.constants, contents: constants, mode: 'rewrite' })

  // 8. The palette table row, beside the source's own — which is what keeps it
  //    above the `{NULL, OBJ_EVENT_PAL_TAG_NONE}` terminator the loader stops
  //    at. A row after that one is a row the game never reads.
  if (request.ownPalette) {
    const sourceRow = new RegExp(
      `^[^\\S\\n]*\\{[^,\\n]+,\\s*${source.paletteTag}\\},.*$`,
      'm'
    ).exec(movementSource)
    if (!sourceRow) {
      return refusal(
        `${source.paletteTag} has no row in sObjectEventSpritePalettes`,
        `The new palette's row goes beside the source character's, which is how it stays above ` +
          `the {NULL, OBJ_EVENT_PAL_TAG_NONE} terminator the loader stops at — and ` +
          `${CREATE_FILES.movement} has no row for ${source.paletteTag} to sit beside.`
      )
    }
    const row = alignPaletteRow(movementSource, `gObjectEventPal_${names.pascal}`, paletteTag)
    files.push({
      path: CREATE_FILES.movement,
      contents: insertAfterLineWith(movementSource, sourceRow[0], row),
      mode: 'rewrite'
    })
  }

  const title = `Save ${request.name} as a new character from ${source.infoSymbol}`
  const plan = planEmit(session.rootPath, title, files)
  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title,
    changedByteCount: files.reduce((total, file) => total + file.contents.length, 0),
    canApply: true,
    blockedReason: null,
    patches: [],
    files: files.map((file, index) => {
      const before = plan.before[index]
      return {
        path: file.path,
        summary: before === null ? 'new file' : `now names ${request.name}`,
        byteDelta: file.contents.length - (before === null ? 0 : before.length)
      }
    })
  }
}

const CREATE_FILES = {
  graphics: 'src/data/object_events/object_event_graphics.h',
  info: 'src/data/object_events/object_event_graphics_info.h',
  pointers: 'src/data/object_events/object_event_graphics_info_pointers.h',
  constants: 'include/constants/event_objects.h',
  movement: 'src/event_object_movement.c'
} as const

const PIC_TABLE_FILES = [
  'src/data/object_events/object_event_pic_tables.h',
  'src/data/object_events/berry_tree_graphics_tables.h',
  'src/data/object_events/object_event_pic_tables_followers.h'
] as const

interface NameParts {
  readonly upper: string
  readonly pascal: string
  readonly lower: string
  readonly sheetPath: string
  readonly palettePath: string
}

/** `HERO_GUIDE` -> the spellings the project's files each want. */
function nameParts(name: string): NameParts {
  const lower = name.toLowerCase()
  const pascal = name
    .split('_')
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join('')

  return {
    upper: name,
    pascal,
    lower,
    sheetPath: `graphics/object_events/pics/people/${lower}.png`,
    palettePath: `graphics/object_events/palettes/${lower}.pal`
  }
}

/**
 * The next tag above every literal `0x11xx` the project defines.
 *
 * Ascending from the top of the block rather than filling the gaps below it:
 * the unused values inside that range are ones upstream left between groups,
 * and a hack that later pulls a feature in from upstream would find its tag
 * already spent. `OBJ_EVENT_PAL_TAG_WHITE` is `NONE - 1`, so `0x11FD` is the
 * last value a new palette may have.
 */
function nextPaletteTag(constantsSource: string): number | null {
  let highest = 0x10ff
  const pattern = /#define\s+OBJ_EVENT_PAL_TAG_[A-Z0-9_]+\s+0x(11[0-9A-Fa-f]{2})/g
  for (const match of constantsSource.matchAll(pattern)) {
    const value = Number.parseInt(match[1], 16)
    // 0x11FF is NONE itself, which is the sentinel rather than a palette.
    if (value < 0x11ff && value > highest) highest = value
  }

  const next = highest + 1
  return next <= 0x11fd ? next : null
}

/** The source's struct, renamed, repointed and — when asked — repainted. */
function copyStruct(
  source: string,
  infoSymbol: string,
  pascal: string,
  paletteTag: string
): string | null {
  const body = findDeclarationBody(source, infoSymbol)
  if (!body) return null

  const start = source.lastIndexOf('\n', source.lastIndexOf(infoSymbol, body.start)) + 1
  const declaration = source.slice(start, body.end + 2)

  return declaration
    .replace(infoSymbol, `gObjectEventGraphicsInfo_${pascal}`)
    .replace(/(\.paletteTag\s*=\s*)[^,]+,/, `$1${paletteTag},`)
    .replace(/(\.images\s*=\s*)[^,]+,/, `$1sPicTable_${pascal},`)
}

/** Inserts after the line holding `needle`, or throws rather than guessing. */
function insertAfterLineWith(source: string, needle: string, text: string): string {
  const at = source.indexOf(needle)
  if (at === -1) throw new Error(`Nothing in this file reads ${needle}`)
  const lineEnd = source.indexOf('\n', at)
  const cut = lineEnd === -1 ? source.length : lineEnd + 1
  return source.slice(0, cut) + text + source.slice(cut)
}

function insertBeforeLineWith(source: string, needle: string, text: string): string {
  const at = source.indexOf(needle)
  if (at === -1) throw new Error(`Nothing in this file reads ${needle}`)
  const lineStart = source.lastIndexOf('\n', at) + 1
  return source.slice(0, lineStart) + text + source.slice(lineStart)
}

/** Inserts after a declaration's closing `};`. */
function insertAfterDeclaration(source: string, symbol: string, text: string): string {
  const body = findDeclarationBody(source, symbol)
  if (!body) throw new Error(`${symbol} is not declared in this file`)
  const lineEnd = source.indexOf('\n', body.end)
  const cut = lineEnd === -1 ? source.length : lineEnd + 1
  return source.slice(0, cut) + text + source.slice(cut)
}

/**
 * A `#define` on the column this header already aligns to.
 *
 * The alignment is house style; a line that misses it is the kind of diff noise
 * that makes a generated edit look like a hand-written mistake.
 */
function alignDefine(name: string, value: string): string {
  const column = 50
  const head = `#define ${name}`
  return `${head}${' '.repeat(Math.max(1, column - head.length))}${value}\n`
}

/** A `sObjectEventSpritePalettes` row on the column its neighbours use. */
function alignPaletteRow(movementSource: string, symbol: string, tag: string): string {
  const example = /\n(\s*\{gObjectEventPal_\w+,)(\s+)OBJ_EVENT_PAL_TAG_/.exec(movementSource)
  const column = example ? example[1].length + example[2].length : 44
  const head = `    {${symbol},`
  return `${head}${' '.repeat(Math.max(1, column - head.length))}${tag}},\n`
}

function packBgr555(colors: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(32)
  colors.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = (color >> 8) & 0xff
  })
  return bytes
}
