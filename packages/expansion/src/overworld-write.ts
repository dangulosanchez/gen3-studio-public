import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { blankComments, readDesignatedArray, readMacroCalls, readStructFields } from './c-reader'
import { emitIndexedPng } from './emit'
import { resolveValue, type SymbolRegistry } from './symbols'

/**
 * Replacing the artwork of an overworld sprite a project already declares.
 *
 * `object-graphics.ts` walks five files to turn a graphics id into a frame.
 * This walks the same chain in the other direction, far enough to answer one
 * question — *which PNG holds this sprite's pixels, and how do its frames sit
 * inside it* — and then rewrites that PNG. The reader stays the authority on
 * what the chain means; the round-trip tests read every write back through it
 * rather than through anything here.
 *
 * **Only an existing sprite's image.** Adding a sprite means new entries in the
 * pointer table, the info table, a pic table, the graphics header and an
 * animation table, plus a free graphics id — five authoring decisions about
 * where things go, none of which a pixel editor is entitled to make. Changing
 * a frame's size is the same problem wearing a smaller hat: `.width`,
 * `.height`, `.size`, the pic-table macro and the `-mwidth/-mheight` build flag
 * all restate it, and moving one of them without the others is how a sprite
 * comes to draw the tiles that follow it.
 *
 * ## What the writer refuses, and why
 *
 * **Generated files.** Six sprites — the player rigs — declare their sheets
 * with `INCBIN_U32(".../walking.4bpp")`. Those `.4bpp` files are build output:
 * `.gitignore` lists `*.4bpp`, and `spritesheet_rules.mk` names a rule that
 * makes each one from the `.png` beside it. Writing one would be overwritten by
 * the next `make` and would never reach git, so the writer refuses and names
 * the PNG the build actually reads.
 *
 * **Sheets whose pixel layout is not a grid of frames.** `gbagfx` is told how
 * to fold a sheet into tiles by `-mwidth`/`-mheight` on the `INCGFX` call. When
 * those are present they must agree with the frame the graphics-info struct
 * declares, or the rectangle this writer edits is not the rectangle the build
 * cuts out. When they are absent the converter reads the whole sheet as one
 * raster of 8×8 tiles, which only coincides with frame order if the sheet is
 * exactly one frame wide. Both cases are checked; both name the two sizes.
 *
 * **Anything but 4bpp indexed.** Twelve berry-tree sheets and one apricorn tree
 * are 8bpp indexed PNGs. They convert fine, but re-emitting one at 4bpp would
 * silently change a file's format, so they are refused by name and depth.
 *
 * ## The palette question
 *
 * These are indexed images: a pixel is a palette slot, and the colours come
 * from somewhere else. There are two "somewhere else"s and they are not the
 * same place.
 *
 * The one the game uses is the shared JASC palette behind the sprite's
 * `paletteTag` — `OBJ_EVENT_PAL_TAG_NPC_1` is `npc_1.pal`, and **65 of this
 * project's sprites name that tag**. Writing it to suit one sprite would
 * recolour the other sixty-four. So the writer never writes a `.pal`. If a
 * caller supplies the palette its indices were authored against, it must match
 * the sprite's; a mismatch is refused with the tag, the file, and the number of
 * sprites that would have been recoloured. Remapping the caller's colours onto
 * the sprite's slots would be worse than refusing — it produces indices that
 * mean colours the caller never saw, which is the one outcome this module is
 * built to prevent.
 *
 * The other is the PNG's own `PLTE` chunk, which the build ignores entirely —
 * `gbagfx` takes only the indices when it makes a `.4bpp`. It is there for
 * whoever opens the file in an editor, and it is **not** reliably the sprite's
 * palette: `mauville_old_man_1.png` is one sheet shared by Bard (NPC_1) and
 * Hipster (NPC_2), so it can only agree with one of them. Fourteen sheets are
 * like that. The writer therefore preserves the sheet's existing `PLTE` rather
 * than stamping this graphics id's palette over it. Preserved through
 * `emitIndexedPng`, which stores colour at the GBA's five bits, so an entry
 * authored as 8-bit RGB comes back as the colour the hardware would actually
 * show — the same value the reader reports, one or two units from what a paint
 * program wrote. Nothing in the build sees the difference and a PNG diffs as a
 * binary blob either way.
 */

/**
 * The chain's files, restated rather than imported.
 *
 * `object-graphics.ts` keeps its copies private and this has to find the same
 * declarations to write behind them. The two have to agree; a disagreement
 * shows up as a sprite the panel draws but this module calls undeclared.
 */
const SOURCE_FILES = {
  pointers: 'src/data/object_events/object_event_graphics_info_pointers.h',
  info: 'src/data/object_events/object_event_graphics_info.h',
  graphics: 'src/data/object_events/object_event_graphics.h',
  movement: 'src/event_object_movement.c'
} as const

/**
 * Pic-table files, in the order the reader searches them — and the order
 * matters more than "the first hit wins" suggests.
 *
 * Thirty-five pic-table symbols in this project are declared **twice**:
 * `sPicTable_Spearow` is 2×2 tiles in `object_event_pic_tables.h` and 4×4 in
 * `object_event_pic_tables_followers.h`. They do not conflict because both are
 * `static` and each is included by a different translation unit — the overworld
 * one by `event_object_movement.c`, the follower one by `pokemon.c`. Reading
 * the wrong one hands back a frame size twice the real one and every geometry
 * check downstream then fails on a sprite that is perfectly ordinary.
 */
const PIC_TABLE_FILES = [
  'src/data/object_events/object_event_pic_tables.h',
  'src/data/object_events/berry_tree_graphics_tables.h',
  'src/data/object_events/object_event_pic_tables_followers.h'
] as const

/** Sixteen slots above the graphics table whose sprite is picked at runtime. */
const RUNTIME_SLOTS = 16

export class OverworldWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OverworldWriteError'
  }
}

/** One sheet a sprite's frames come from, with everything needed to rewrite it. */
export interface SpriteSheetTarget {
  readonly graphicsId: number
  readonly infoSymbol: string
  readonly picTable: string
  readonly sheetSymbol: string
  /** Repo-relative, as the `INCGFX` call spells it. */
  readonly sheetPath: string
  readonly frameWidth: number
  readonly frameHeight: number
  readonly sheetWidth: number
  readonly sheetHeight: number
  /** How the sheet's pixels divide into frames. */
  readonly columns: number
  readonly rows: number
  readonly frameCount: number
  readonly paletteTag: string
  /** Repo-relative path of the shared JASC palette, or null when unresolved. */
  readonly palettePath: string | null
  /** Sixteen BGR555 colours, matching what the reader hands a caller. */
  readonly palette: Uint8Array | null
  /** Graphics-info structs naming the same palette tag — all of them share it. */
  readonly paletteSharedBy: number
  /** Pic tables that name this sheet; more than one means the art is shared. */
  readonly usedBy: readonly string[]
  /** True for `overworld_ascending_frames`, where pic index is sheet index. */
  readonly ascending: boolean
  /** Unusual but not fatal; see the module comment on what is normal here. */
  readonly notes: readonly string[]
}

/**
 * Pixels to write, as indices rather than colour.
 *
 * `palette` is optional and is a claim, not an instruction: "these indices were
 * authored against these sixteen BGR555 colours". Supplying it is how a caller
 * that did its own colour work gets told it disagrees with the sprite instead
 * of writing indices that mean something else. Omitting it asserts the indices
 * are already the sprite's own, which is what a round trip through the reader
 * is doing.
 */
export interface SpriteImage {
  readonly width: number
  readonly height: number
  /** One palette index per pixel, row-major, 0–15. */
  readonly indices: Uint8Array
  /** Sixteen BGR555 colours, in the shape `ObjectSpriteFrame.palette` has. */
  readonly palette?: Uint8Array
}

export interface OverworldWritePlan {
  /** Absolute, as `applyOverworldWrite` will open it. */
  readonly path: string
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
  /** True when the new pixels are the pixels already there. */
  readonly unchanged: boolean
  /** Pixels whose index differs from what the sheet held. */
  readonly changedPixels: number
  /** The frame replaced, or null when the whole sheet was. */
  readonly frameIndex: number | null
  readonly target: SpriteSheetTarget
}

/**
 * Every sheet this sprite's frames come from, validated for writing.
 *
 * Usually one. Six sprites in this project draw from more than one — berry
 * trees pull growth stages from a dirt pile, a sprout and a tree, and
 * `sPicTable_OldMan2` mixes an old man with an old woman. That is the explicit
 * `overworld_frame(sheet, w, h, index)` form doing exactly what it is for, not
 * a fault, so they come back as several targets and a caller names the one it
 * means.
 *
 * Throws rather than returning null: every refusal here has a reason worth
 * putting in front of a person, and "no" with no explanation is the failure
 * mode this whole module is arranged against.
 */
export function describeSpriteSheets(
  rootPath: string,
  symbols: SymbolRegistry,
  graphicsId: number
): SpriteSheetTarget[] {
  refuseRuntimeId(symbols, graphicsId)

  const sources = new SourceCache(rootPath)
  const infoSymbol = findInfoSymbol(sources, symbols, graphicsId)
  const fields = readStructFields(sources.read(SOURCE_FILES.info), infoSymbol)
  if (fields.size === 0) {
    throw new OverworldWriteError(
      `${infoSymbol} is not declared in ${SOURCE_FILES.info}; this sprite's ` +
        `graphics info lives somewhere the writer does not read`
    )
  }

  const frameWidth = numberField(fields.get('width')?.text)
  const frameHeight = numberField(fields.get('height')?.text)
  if (frameWidth === null || frameHeight === null || frameWidth <= 0 || frameHeight <= 0) {
    throw new OverworldWriteError(
      `${infoSymbol} does not declare a usable frame size (.width = ` +
        `${fields.get('width')?.text ?? 'absent'}, .height = ` +
        `${fields.get('height')?.text ?? 'absent'})`
    )
  }
  if (frameWidth % 8 !== 0 || frameHeight % 8 !== 0) {
    throw new OverworldWriteError(
      `${infoSymbol} declares a ${frameWidth}×${frameHeight} frame, which is not a whole ` +
        `number of 8×8 tiles`
    )
  }

  const picTable = stripAddressOf(fields.get('images')?.text ?? '')
  if (!picTable) {
    throw new OverworldWriteError(`${infoSymbol} names no .images pic table`)
  }

  const table = readPicTable(sources, picTable)
  if (!table) {
    throw new OverworldWriteError(
      `${picTable} is not declared in any of ${PIC_TABLE_FILES.join(', ')}`
    )
  }

  const paletteTag = fields.get('paletteTag')?.text.trim() ?? ''
  const paletteSource = readPaletteSource(sources, paletteTag)
  const palettePath = paletteSource?.endsWith('.pal') ? paletteSource : null
  const palette = palettePath
    ? readJascPalette(join(rootPath, palettePath))
    : paletteSource?.endsWith('.png')
      ? readPngPalette(join(rootPath, paletteSource))
      : null
  const paletteSharedBy = countPaletteTagUses(sources, paletteTag)

  const seen = new Set<string>()
  const targets: SpriteSheetTarget[] = []
  for (const entry of table.entries) {
    if (seen.has(entry.sheetSymbol)) continue
    seen.add(entry.sheetSymbol)

    targets.push(
      describeOneSheet({
        rootPath,
        sources,
        graphicsId,
        infoSymbol,
        picTable,
        picTableSource: table.source,
        sheetSymbol: entry.sheetSymbol,
        macroWidth: entry.tileWidth === null ? null : entry.tileWidth * 8,
        macroHeight: entry.tileHeight === null ? null : entry.tileHeight * 8,
        frameWidth,
        frameHeight,
        paletteTag,
        palettePath,
        palette,
        paletteSharedBy,
        ascending: table.ascending
      })
    )
  }

  if (targets.length === 0) {
    throw new OverworldWriteError(`${picTable} declares no frames`)
  }
  return targets
}

/**
 * Replaces the whole sheet: every frame at once, same pixel dimensions.
 *
 * The dimensions are not negotiable in either direction. A smaller sheet would
 * leave frames the animation table still asks for pointing at nothing, and a
 * larger one would put frames past the end of what the pic table declares. Both
 * are refused by size rather than cropped or padded.
 */
export function planSpriteSheetWrite(
  rootPath: string,
  symbols: SymbolRegistry,
  graphicsId: number,
  image: SpriteImage,
  sheetSymbol?: string
): OverworldWritePlan {
  const target = selectSheet(rootPath, symbols, graphicsId, sheetSymbol)
  checkImage(image, target)

  if (image.width !== target.sheetWidth || image.height !== target.sheetHeight) {
    throw new OverworldWriteError(
      `${target.sheetPath} is ${target.sheetWidth}×${target.sheetHeight} — ` +
        `${target.frameCount} frame${target.frameCount === 1 ? '' : 's'} of ` +
        `${target.frameWidth}×${target.frameHeight} — but the replacement is ` +
        `${image.width}×${image.height}. A sheet's size is declared by ` +
        `${target.infoSymbol} and by the build; the writer will not crop or pad it.`
    )
  }

  const sheet = readSheetIndices(rootPath, target)
  const after = Uint8Array.from(image.indices)
  return buildPlan(rootPath, target, sheet, after, null)
}

/**
 * Replaces one frame, leaving the rest of the sheet alone.
 *
 * `frameIndex` counts frames within *this sheet*, left to right then down —
 * the same numbering the reader uses when it cuts a frame out. For an
 * `overworld_ascending_frames` table that is also the pic-table index the
 * animation names; for an explicit table it is not, and the pic table is the
 * thing that says which is which.
 */
export function planSpriteFrameWrite(
  rootPath: string,
  symbols: SymbolRegistry,
  graphicsId: number,
  frameIndex: number,
  image: SpriteImage,
  sheetSymbol?: string
): OverworldWritePlan {
  const target = selectSheet(rootPath, symbols, graphicsId, sheetSymbol)
  checkImage(image, target)

  if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= target.frameCount) {
    throw new OverworldWriteError(
      `${target.sheetPath} holds ${target.frameCount} frame` +
        `${target.frameCount === 1 ? '' : 's'}, so frame ${frameIndex} is not one of them`
    )
  }

  if (image.width !== target.frameWidth || image.height !== target.frameHeight) {
    throw new OverworldWriteError(
      `${target.infoSymbol} declares a ${target.frameWidth}×${target.frameHeight} frame, ` +
        `but the replacement is ${image.width}×${image.height}. A frame that is not the ` +
        `declared size draws the tiles that follow it; the writer will not crop or pad it.`
    )
  }

  const sheet = readSheetIndices(rootPath, target)
  const after = Uint8Array.from(sheet)
  const originX = (frameIndex % target.columns) * target.frameWidth
  const originY = Math.floor(frameIndex / target.columns) * target.frameHeight
  for (let y = 0; y < target.frameHeight; y += 1) {
    const from = y * target.frameWidth
    after.set(
      image.indices.subarray(from, from + target.frameWidth),
      (originY + y) * target.sheetWidth + originX
    )
  }

  return buildPlan(rootPath, target, sheet, after, frameIndex)
}

/** Writes the sheet, refusing if it moved since the plan was made. */
export function applyOverworldWrite(plan: OverworldWritePlan): void {
  if (plan.unchanged) return

  // The same precondition the layout and data-table writers hold: Porymap, a
  // paint program or another agent could be holding this file too, and this is
  // the only moment where clobbering it is still preventable.
  const current = new Uint8Array(readFileSync(plan.path))
  if (!sameBytes(current, plan.before)) {
    throw new OverworldWriteError(
      `${plan.path} changed since this edit was planned; reopen the sprite and try again`
    )
  }

  writeFileSync(plan.path, Buffer.from(plan.after))
}

/**
 * Undo, as a plan of its own.
 *
 * The bytes swap and nothing is recomputed. Re-encoding the original pixels
 * would not reproduce the original file — deflate settings and the five-bit
 * palette round trip both drift — so the undo restores the file that was there,
 * not a re-rendering of it.
 */
export function invertOverworldWrite(plan: OverworldWritePlan): OverworldWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged,
    changedPixels: plan.changedPixels,
    frameIndex: plan.frameIndex,
    target: plan.target
  }
}

/** Reads a sheet back as one index per pixel, for a caller that wants to edit it. */
export function readSheetIndices(rootPath: string, target: SpriteSheetTarget): Uint8Array {
  const decoded = decodeSheet(rootPath, target.sheetPath)
  if (decoded.width !== target.sheetWidth || decoded.height !== target.sheetHeight) {
    throw new OverworldWriteError(
      `${target.sheetPath} is now ${decoded.width}×${decoded.height} but was ` +
        `${target.sheetWidth}×${target.sheetHeight} when this sprite was described`
    )
  }
  return decoded.indices
}

// ---------------------------------------------------------------------------

interface SheetDescription {
  readonly rootPath: string
  readonly sources: SourceCache
  readonly graphicsId: number
  readonly infoSymbol: string
  readonly picTable: string
  readonly picTableSource: string
  readonly sheetSymbol: string
  /** Frame size the pic-table macro states, or null where it states none. */
  readonly macroWidth: number | null
  readonly macroHeight: number | null
  readonly frameWidth: number
  readonly frameHeight: number
  readonly paletteTag: string
  readonly palettePath: string | null
  readonly palette: Uint8Array | null
  readonly paletteSharedBy: number
  readonly ascending: boolean
}

function describeOneSheet(input: SheetDescription): SpriteSheetTarget {
  const declaration = findSheetDeclaration(input.sources, input.sheetSymbol)
  if (!declaration) {
    throw new OverworldWriteError(
      `${input.sheetSymbol} is not declared in ${SOURCE_FILES.graphics}`
    )
  }

  const paths = declaration.paths
  const generated = paths.filter((path) => path.endsWith('.4bpp'))
  if (generated.length > 0) {
    // `.gitignore` lists `*.4bpp` and `spritesheet_rules.mk` has a rule making
    // each one from the PNG beside it, so writing here is undone by `make` and
    // never reaches git. Name the source so the message is actionable.
    throw new OverworldWriteError(
      `${input.sheetSymbol} is built from ${generated.join(' and ')}, which the build ` +
        `generates (see spritesheet_rules.mk; *.4bpp is gitignored). Edit ` +
        `${generated.map((path) => path.replace(/\.4bpp$/, '.png')).join(' and ')} instead — ` +
        `the writer will not touch a generated file.`
    )
  }
  if (paths.length !== 1) {
    throw new OverworldWriteError(
      paths.length === 0
        ? `${input.sheetSymbol} names no image file`
        : `${input.sheetSymbol} concatenates ${paths.length} files (${paths.join(', ')}); ` +
            `which one a frame belongs to is an authoring decision, not one to guess`
    )
  }

  const sheetPath = paths[0]
  const decoded = decodeSheet(input.rootPath, sheetPath)
  if (decoded.bitDepth !== 4) {
    throw new OverworldWriteError(
      `${sheetPath} is a ${decoded.bitDepth}-bit indexed PNG, not 4bpp; re-emitting it ` +
        `would change the file's format, so the writer leaves it alone`
    )
  }

  const notes: string[] = []
  const { frameWidth, frameHeight } = input

  // `-mwidth`/`-mheight` tell gbagfx how to fold the sheet into tiles, so they,
  // not the info struct, decide what rectangle the build cuts out. When they
  // are absent the converter walks the whole sheet as one raster of tiles,
  // which lines up with frames only if the sheet is one frame wide.
  if (declaration.metaWidth !== null && declaration.metaHeight !== null) {
    const built = { width: declaration.metaWidth * 8, height: declaration.metaHeight * 8 }
    if (built.width !== frameWidth || built.height !== frameHeight) {
      throw new OverworldWriteError(
        `${sheetPath} is built as ${built.width}×${built.height} frames ` +
          `(-mwidth ${declaration.metaWidth} -mheight ${declaration.metaHeight}) but ` +
          `${input.infoSymbol} declares ${frameWidth}×${frameHeight}. The rectangle this ` +
          `writer would edit is not the one the build cuts out.`
      )
    }
  } else if (decoded.width !== frameWidth) {
    throw new OverworldWriteError(
      `${sheetPath} is converted without -mwidth/-mheight, so gbagfx reads it as one ` +
        `raster of 8×8 tiles; at ${decoded.width}×${decoded.height} against a ` +
        `${frameWidth}×${frameHeight} frame its frames are not pixel rectangles`
    )
  }

  if (decoded.width % frameWidth !== 0 || decoded.height % frameHeight !== 0) {
    throw new OverworldWriteError(
      `${sheetPath} is ${decoded.width}×${decoded.height}, which is not a whole number of ` +
        `${frameWidth}×${frameHeight} frames as ${input.infoSymbol} declares them`
    )
  }

  // The pic-table macro states the frame in tiles a third time. Three sprites
  // here transpose it — the SS Anne is 8×16 tiles in the table and 128×64 in
  // the info — which is the same byte count read as a different shape. Worth
  // saying; only a byte-count disagreement means somebody would read past data.
  if (
    input.macroWidth !== null &&
    input.macroHeight !== null &&
    (input.macroWidth !== frameWidth || input.macroHeight !== frameHeight)
  ) {
    const macroBytes = (input.macroWidth * input.macroHeight) / 2
    const infoBytes = (frameWidth * frameHeight) / 2
    if (macroBytes !== infoBytes) {
      throw new OverworldWriteError(
        `${input.picTable} declares a ${input.macroWidth}×${input.macroHeight} frame ` +
          `(${macroBytes} bytes) but ${input.infoSymbol} declares ` +
          `${frameWidth}×${frameHeight} (${infoBytes} bytes); the sprite would read past ` +
          `its own data either way`
      )
    }
    notes.push(
      `${input.picTable} states the frame as ${input.macroWidth}×${input.macroHeight} and ` +
        `${input.infoSymbol} as ${frameWidth}×${frameHeight} — the same ${infoBytes} bytes ` +
        `read as a different shape`
    )
  }

  const usedBy = tablesNaming(input.picTableSource, input.sheetSymbol)
  if (usedBy.length > 1) {
    notes.push(
      `${sheetPath} is the art for ${usedBy.length} pic tables (${usedBy.join(', ')}); ` +
        `replacing it changes every sprite that draws from it`
    )
  }

  if (input.palette && !sameBytes(input.palette, toBgr555(decoded.palette))) {
    notes.push(
      `${sheetPath} embeds a palette that is not ${input.paletteTag}; the file previews in ` +
        `colours this sprite does not use, which is normal for a shared sheet. It is ` +
        `preserved as it is.`
    )
  }

  if (!input.palette) {
    notes.push(
      `${input.paletteTag || 'This sprite'} does not resolve to a palette file, so a ` +
        `caller-supplied palette cannot be checked against it`
    )
  }

  const columns = decoded.width / frameWidth
  const rows = decoded.height / frameHeight

  return {
    graphicsId: input.graphicsId,
    infoSymbol: input.infoSymbol,
    picTable: input.picTable,
    sheetSymbol: input.sheetSymbol,
    sheetPath,
    frameWidth,
    frameHeight,
    sheetWidth: decoded.width,
    sheetHeight: decoded.height,
    columns,
    rows,
    frameCount: columns * rows,
    paletteTag: input.paletteTag,
    palettePath: input.palettePath,
    palette: input.palette,
    paletteSharedBy: input.paletteSharedBy,
    usedBy,
    ascending: input.ascending,
    notes
  }
}

function selectSheet(
  rootPath: string,
  symbols: SymbolRegistry,
  graphicsId: number,
  sheetSymbol?: string
): SpriteSheetTarget {
  const targets = describeSpriteSheets(rootPath, symbols, graphicsId)
  if (sheetSymbol) {
    const chosen = targets.find((target) => target.sheetSymbol === sheetSymbol)
    if (!chosen) {
      throw new OverworldWriteError(
        `Graphics id ${graphicsId} does not draw from ${sheetSymbol}; it draws from ` +
          targets.map((target) => target.sheetSymbol).join(', ')
      )
    }
    return chosen
  }

  if (targets.length > 1) {
    throw new OverworldWriteError(
      `Graphics id ${graphicsId} draws from ${targets.length} sheets ` +
        `(${targets.map((target) => `${target.sheetSymbol} → ${target.sheetPath}`).join(', ')}); ` +
        `name the one to replace`
    )
  }
  return targets[0]
}

/**
 * Checks the pixels are 4bpp indices, and that they mean the sprite's colours.
 *
 * The palette check is the one that matters. Refusing is the whole answer here:
 * see the module comment on why writing the `.pal` instead would recolour up to
 * sixty-four other sprites.
 */
function checkImage(image: SpriteImage, target: SpriteSheetTarget): void {
  if (image.indices.length !== image.width * image.height) {
    throw new OverworldWriteError(
      `A ${image.width}×${image.height} image needs ${image.width * image.height} indices, ` +
        `not ${image.indices.length}`
    )
  }

  for (let at = 0; at < image.indices.length; at += 1) {
    if (image.indices[at] > 0x0f) {
      throw new OverworldWriteError(
        `Pixel ${at} has palette index ${image.indices[at]}, which does not fit the sixteen ` +
          `slots a 4bpp sprite has`
      )
    }
  }

  if (!image.palette) return

  if (image.palette.length !== 32) {
    throw new OverworldWriteError(
      `A sprite palette is sixteen BGR555 colours, or 32 bytes; this one is ` +
        `${image.palette.length}`
    )
  }

  if (!target.palette) {
    throw new OverworldWriteError(
      `${target.paletteTag || 'This sprite'} does not resolve to a palette file, so the ` +
        `supplied palette cannot be checked against the sprite's; omit it to assert the ` +
        `indices are already the sprite's own`
    )
  }

  if (!sameBytes(image.palette, target.palette)) {
    const differing = firstDifferingColor(image.palette, target.palette)
    throw new OverworldWriteError(
      `These indices were authored against a different palette (first difference at slot ` +
        `${differing}). This sprite's colours are ${target.paletteTag} in ` +
        `${target.palettePath ?? 'an unresolved file'}, which ${target.paletteSharedBy} ` +
        `sprite${target.paletteSharedBy === 1 ? '' : 's'} share — writing it would recolour ` +
        `all of them, so the writer refuses rather than remapping the pixels to colours ` +
        `you did not choose.`
    )
  }
}

function buildPlan(
  rootPath: string,
  target: SpriteSheetTarget,
  before: Uint8Array,
  after: Uint8Array,
  frameIndex: number | null
): OverworldWritePlan {
  let changedPixels = 0
  for (let at = 0; at < after.length; at += 1) if (after[at] !== before[at]) changedPixels += 1

  const path = join(rootPath, target.sheetPath)
  const original = new Uint8Array(readFileSync(path))
  const reason =
    frameIndex === null
      ? `Replace ${target.sheetPath} (${target.frameCount} frames of ` +
        `${target.frameWidth}×${target.frameHeight})`
      : `Replace frame ${frameIndex} of ${target.sheetPath}`

  // Nothing to write when the pixels are the pixels already there. Decided on
  // the indices rather than on the encoded bytes, because re-encoding an
  // unchanged image still produces a different file — and a sprite "edit" that
  // shows up in git having changed nothing is exactly the noise that stops a
  // diff working as the review surface.
  if (changedPixels === 0) {
    return {
      path,
      before: original,
      after: original,
      reason,
      unchanged: true,
      changedPixels: 0,
      frameIndex,
      target
    }
  }

  const decoded = decodeSheet(rootPath, target.sheetPath)
  const encoded = emitIndexedPng(
    encodeTiled4bppIndices(after, target.sheetWidth, target.sheetHeight),
    // The sheet's own palette, preserved rather than replaced with this
    // graphics id's — a sheet can be shared by two sprites on different tags.
    toBgr555(decoded.palette),
    target.sheetWidth / 8
  )

  return {
    path,
    before: original,
    after: encoded,
    reason,
    unchanged: false,
    changedPixels,
    frameIndex,
    target
  }
}

// --- the chain, read only as far as writing needs -------------------------

class SourceCache {
  readonly #root: string
  readonly #files = new Map<string, string>()

  constructor(rootPath: string) {
    this.#root = rootPath
  }

  read(relativePath: string): string {
    const cached = this.#files.get(relativePath)
    if (cached !== undefined) return cached

    let text = ''
    try {
      text = readFileSync(join(this.#root, relativePath), 'utf8')
    } catch {
      text = ''
    }
    this.#files.set(relativePath, text)
    return text
  }
}

function refuseRuntimeId(symbols: SymbolRegistry, graphicsId: number): void {
  const base = resolveValue(symbols, 'OBJ_EVENT_GFX_VARS')
  if (base === null || graphicsId < base) return

  const offset = graphicsId - base
  const name =
    offset < RUNTIME_SLOTS
      ? `OBJ_EVENT_GFX_VAR_${offset.toString(16).toUpperCase()}`
      : `${graphicsId}, above OBJ_EVENT_GFX_VARS (${base})`
  throw new OverworldWriteError(
    `${name} has no image of its own: the sixteen slots from OBJ_EVENT_GFX_VARS pick a ` +
      `sprite at runtime from story state. Replace the artwork of whichever sprite the ` +
      `variable is set to instead.`
  )
}

function findInfoSymbol(sources: SourceCache, symbols: SymbolRegistry, graphicsId: number): string {
  // Symbol → number for every key, the way the reader does it: several names
  // can share a value and only one of them is this sprite's own.
  for (const [name, span] of readDesignatedArray(
    sources.read(SOURCE_FILES.pointers),
    'gObjectEventGraphicsInfoPointers'
  )) {
    if (resolveValue(symbols, name) === graphicsId) return stripAddressOf(span.text)
  }

  throw new OverworldWriteError(
    `Nothing in gObjectEventGraphicsInfoPointers declares graphics id ${graphicsId}; ` +
      `there is no image to replace`
  )
}

interface PicEntry {
  readonly sheetSymbol: string
  /** Frame size in tiles, or null where the macro does not state one. */
  readonly tileWidth: number | null
  readonly tileHeight: number | null
}

interface PicTable {
  readonly entries: readonly PicEntry[]
  readonly ascending: boolean
  /** The file it was found in, for questions about what else uses its sheets. */
  readonly source: string
}

/**
 * A pic table as its list of frames, across the three macro forms that occur.
 *
 * `overworld_ascending_frames(sheet, w, h)` is "every frame in this sheet, in
 * order"; `overworld_frame(sheet, w, h, i)` names one frame explicitly, which
 * is how berry trees pull growth stages out of two sheets. The third,
 * `obj_frame_tiles(sheet)`, states no size at all and lets `sizeof` supply it —
 * about fifty sprites here use it, the immobile ones, and reading only the
 * first two forms declares all of them undeclared.
 */
function readPicTable(sources: SourceCache, symbol: string): PicTable | null {
  for (const file of PIC_TABLE_FILES) {
    const source = sources.read(file)
    const calls = readMacroCalls(source, symbol)
    if (calls.length === 0) continue

    const entries = calls
      .filter((call) => call.args.length >= 1 && /^\w+$/.test(call.args[0]))
      .map((call) => ({
        sheetSymbol: call.args[0],
        tileWidth: call.args.length >= 3 ? Number.parseInt(call.args[1], 10) : null,
        tileHeight: call.args.length >= 3 ? Number.parseInt(call.args[2], 10) : null
      }))
    if (entries.length === 0) return null

    return { entries, ascending: calls.every((call) => call.args.length < 4), source }
  }
  return null
}

interface SheetDeclaration {
  readonly paths: readonly string[]
  readonly metaWidth: number | null
  readonly metaHeight: number | null
}

/**
 * A sheet's declaration, and which of its strings are files.
 *
 * The two macros put different things in quotes, and taking every quoted string
 * that ends in an extension gets it wrong:
 * `INCGFX_U32("…/twin.png", ".4bpp", "-mwidth 2 -mheight 4")` names one source
 * and then the *output* extension, which reads as a generated `.4bpp` file and
 * makes every ordinary sprite look like build output. `INCBIN_U32` is the one
 * where every string is a real path, and it is the form the generated player
 * sheets use.
 */
function findSheetDeclaration(sources: SourceCache, sheetSymbol: string): SheetDeclaration | null {
  const declaration = new RegExp(
    `\\b${escapeSymbol(sheetSymbol)}\\b\\s*\\[[^\\]]*\\]\\s*=\\s*([^;]+);`
  ).exec(sources.read(SOURCE_FILES.graphics))
  if (!declaration) return null

  const body = declaration[1]
  const macro = /^\s*(\w+)\s*\(/.exec(body)?.[1] ?? ''
  const strings = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
  const metaWidth = /-mwidth\s+(\d+)/.exec(body)
  const metaHeight = /-mheight\s+(\d+)/.exec(body)

  return {
    paths: macro.startsWith('INCGFX')
      ? strings.slice(0, 1)
      : strings.filter((path) => path.includes('/')),
    metaWidth: metaWidth ? Number.parseInt(metaWidth[1], 10) : null,
    metaHeight: metaHeight ? Number.parseInt(metaHeight[1], 10) : null
  }
}

/** Pic tables in one file that name a sheet, so a caller learns what it shares. */
function tablesNaming(picTableSource: string, sheetSymbol: string): string[] {
  const uses = new RegExp(`\\b${escapeSymbol(sheetSymbol)}\\b`)
  const names: string[] = []
  for (const match of blankComments(picTableSource).matchAll(
    /\b(\w*PicTable_\w+)\s*\[\s*\]\s*=\s*\{([\s\S]*?)\}\s*;/g
  )) {
    if (uses.test(match[2])) names.push(match[1])
  }
  return names
}

/**
 * The palette file behind a tag, read from the pairing rather than the name.
 *
 * Same route the reader takes: `event_object_movement.c` pairs
 * `gObjectEventPal_Npc1` with `OBJ_EVENT_PAL_TAG_NPC_1`, and the symbol carries
 * the path. The two naming conventions agree by habit and nothing enforces it.
 */
/**
 * The file a palette tag's colours are built from, as declared: a shared JASC
 * `.pal`, or — the usual way for a character with colours of its own —
 * `INCGFX_U16("…/frank.png", ".gbapal")`, where the build takes the PNG's own
 * PLTE. Only a `.pal` becomes `palettePath`, the file a recolour may rewrite;
 * a PNG's colours are read for display and checks but never written as JASC.
 */
function readPaletteSource(sources: SourceCache, tag: string): string | null {
  if (tag === '') return null

  const pairing = new RegExp(
    `\\{\\s*(gObjectEventPal\\w+)\\s*,\\s*${escapeSymbol(tag)}\\s*\\}`
  ).exec(sources.read(SOURCE_FILES.movement))
  if (!pairing) return null

  const declaration = new RegExp(
    `\\b${escapeSymbol(pairing[1])}\\b\\s*\\[[^\\]]*\\]\\s*=\\s*([^;]+);`
  ).exec(sources.read(SOURCE_FILES.graphics))
  if (!declaration) return null

  const path = /"((?:[^"\\]|\\.)*)"/.exec(declaration[1])
  return path ? path[1] : null
}

/** A PNG's PLTE as the sixteen BGR555 words `gbagfx … .gbapal` makes of it. */
function readPngPalette(path: string): Uint8Array | null {
  try {
    return toBgr555(decodeIndexedPng(new Uint8Array(readFileSync(path))).palette)
  } catch {
    return null
  }
}

/** How many graphics-info structs name a tag — everyone who shares its colours. */
function countPaletteTagUses(sources: SourceCache, tag: string): number {
  if (tag === '') return 0
  const matches = blankComments(sources.read(SOURCE_FILES.info)).matchAll(
    /\.paletteTag\s*=\s*(\w+)/g
  )
  let count = 0
  for (const match of matches) if (match[1] === tag) count += 1
  return count
}

// --- pixels ---------------------------------------------------------------

interface DecodedSheet {
  readonly width: number
  readonly height: number
  readonly indices: Uint8Array
  /** RGBA, in file order, as the PNG decoder returns it. */
  readonly palette: Uint8Array
  readonly bitDepth: number
}

function decodeSheet(rootPath: string, sheetPath: string): DecodedSheet {
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(readFileSync(join(rootPath, sheetPath)))
  } catch {
    throw new OverworldWriteError(`${sheetPath} is declared but not in the project`)
  }

  let decoded: ReturnType<typeof decodeIndexedPng>
  try {
    decoded = decodeIndexedPng(bytes)
  } catch (cause) {
    throw new OverworldWriteError(`${sheetPath} could not be read: ${(cause as Error).message}`)
  }

  // The decoder normalises every depth to one index per byte, so the file's own
  // depth has to come from IHDR — byte 24, the signature and the chunk header
  // being fixed length and IHDR being required to come first. It is the
  // difference between preserving a sheet's format and quietly converting it.
  return {
    width: decoded.width,
    height: decoded.height,
    indices: decoded.indices,
    palette: decoded.palette,
    bitDepth: bytes.length > 24 ? bytes[24] : 0
  }
}

/** Sixteen RGBA entries as the five-bit colours the GBA and the `.pal` files hold. */
function toBgr555(rgba: Uint8Array): Uint8Array {
  const packed = new Uint8Array(32)
  for (let index = 0; index < 16; index += 1) {
    const red = (rgba[index * 4] ?? 0) >> 3
    const green = (rgba[index * 4 + 1] ?? 0) >> 3
    const blue = (rgba[index * 4 + 2] ?? 0) >> 3
    const color = (blue << 10) | (green << 5) | red
    packed[index * 2] = color & 0xff
    packed[index * 2 + 1] = (color >> 8) & 0xff
  }
  return packed
}

/** Sixteen BGR555 words. Truncating to five bits is what gbagfx does. */
function readJascPalette(path: string): Uint8Array | null {
  let lines: string[]
  try {
    lines = readFileSync(path, 'utf8').split(/\r?\n/)
  } catch {
    return null
  }
  if (lines[0]?.trim() !== 'JASC-PAL') return null

  const palette = new Uint8Array(32)
  for (let index = 0; index < 16; index += 1) {
    const parts = (lines[3 + index] ?? '').trim().split(/\s+/).map(Number)
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) break

    const color =
      (((parts[2] >> 3) & 0x1f) << 10) | (((parts[1] >> 3) & 0x1f) << 5) | ((parts[0] >> 3) & 0x1f)
    palette[index * 2] = color & 0xff
    palette[index * 2 + 1] = (color >> 8) & 0xff
  }

  return palette
}

function firstDifferingColor(left: Uint8Array, right: Uint8Array): number {
  for (let slot = 0; slot < 16; slot += 1) {
    if (left[slot * 2] !== right[slot * 2] || left[slot * 2 + 1] !== right[slot * 2 + 1])
      return slot
  }
  return -1
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
  return true
}

function stripAddressOf(text: string): string {
  return text.replace(/^&\s*/, '').trim()
}

function numberField(text: string | undefined): number | null {
  if (text === undefined) return null
  const value = Number.parseInt(text.trim(), 10)
  return Number.isInteger(value) ? value : null
}

function escapeSymbol(symbol: string): string {
  return symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
