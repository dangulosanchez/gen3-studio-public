import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import {
  firstStringLiteral,
  readDesignatedArray,
  readMacroCalls,
  readStructFields
} from './c-reader'
import {
  OBJ_EVENT_MON,
  OBJ_EVENT_MON_FEMALE,
  OBJ_EVENT_MON_SHINY,
  resolveValue,
  type SymbolRegistry
} from './symbols'

/**
 * The overworld sprite for a graphics id, assembled from five files.
 *
 * A ROM answers this with one pointer chase. A project spreads it out, and
 * every hop is a different file:
 *
 * ```
 * OBJ_EVENT_GFX_TWIN                          the id a map.json writes
 *   -> object_event_graphics_info_pointers.h  [id] = &gObjectEventGraphicsInfo_Twin
 *   -> object_event_graphics_info.h           .width .height .paletteTag .images .anims
 *   -> object_event_pic_tables.h              sPicTable_Twin -> gObjectEventPic_Twin
 *   -> object_event_graphics.h                INCGFX_U32("graphics/.../twin.png")
 *   -> object_event_anims.h                   which frame each facing shows
 * ```
 *
 * Long, but every hop is declarative and none of it is guesswork — which is the
 * argument for walking it rather than assuming the conventional layout. The
 * conventions do hold almost everywhere; "almost" is what makes a sprite draw
 * facing the wrong way with nothing to complain about.
 */

export type Facing = 'south' | 'north' | 'west' | 'east'

/** Which entry of a standard animation table shows a facing at rest. */
const FACE_ANIMATION: Readonly<Record<Facing, string>> = {
  south: 'ANIM_STD_FACE_SOUTH',
  north: 'ANIM_STD_FACE_NORTH',
  west: 'ANIM_STD_FACE_WEST',
  east: 'ANIM_STD_FACE_EAST'
}

/** Positional fallback, for tables that use bare indices rather than names. */
const FACE_INDEX: Readonly<Record<Facing, number>> = { south: 0, north: 1, west: 2, east: 3 }

const SOURCE_FILES = {
  pointers: 'src/data/object_events/object_event_graphics_info_pointers.h',
  info: 'src/data/object_events/object_event_graphics_info.h',
  graphics: 'src/data/object_events/object_event_graphics.h',
  anims: 'src/data/object_events/object_event_anims.h',
  // Where a species' overworld sheet and palettes are declared, beside its
  // battle pictures: `gObjectEventPic_Lillipup`, `gOverworldPalette_Lillipup`.
  pokemonGraphics: 'src/data/graphics/pokemon.h',
  speciesInfo: 'src/data/pokemon/species_info'
} as const

/** One `OVERWORLD(...)` entry of a species: what it looks like on a map. */
interface SpeciesOverworld {
  readonly picTable: string
  readonly size: number
  readonly anims: string
  readonly palette: string | null
  readonly shinyPalette: string | null
}

/**
 * Files a pic table might live in.
 *
 * Not one file, which cost an afternoon: berry trees keep theirs in
 * `berry_tree_graphics_tables.h` under a `gPicTable_` name rather than the
 * `sPicTable_` convention, and followers have their own. Searched in order and
 * the first hit wins.
 */
const PIC_TABLE_FILES = [
  'src/data/object_events/object_event_pic_tables.h',
  'src/data/object_events/berry_tree_graphics_tables.h',
  'src/data/object_events/object_event_pic_tables_followers.h'
] as const

/** One entry of a pic table: which sheet, and which frame within it. */
interface PicFrame {
  readonly sheetSymbol: string
  readonly index: number
}

export interface ObjectSpriteFrame {
  readonly graphicsId: number
  readonly facing: Facing
  readonly width: number
  readonly height: number
  /** 4bpp tiled, as a ROM would hold this frame. */
  readonly tiles: Uint8Array
  /** Sixteen BGR555 colours. */
  readonly palette: Uint8Array
  readonly hFlip: boolean
}

/**
 * Everything the chain resolved for one graphics id, cached per project.
 *
 * Held rather than re-walked because the files are large and shared: one map
 * may use forty sprites, and each lookup would otherwise re-read and re-scan
 * five files.
 */
interface GraphicsEntry {
  readonly infoSymbol: string
  readonly width: number
  readonly height: number
  readonly paletteTag: string
  readonly picTable: string | null
  readonly animTable: string | null
  /** A Pokémon names its palette outright rather than by a shared tag. */
  readonly paletteSymbol?: string | null
}

export class ObjectGraphicsReader {
  readonly #root: string
  readonly #symbols: SymbolRegistry
  readonly #sources = new Map<string, string>()
  readonly #entries = new Map<number, GraphicsEntry | null>()
  readonly #sheets = new Map<string, ReturnType<typeof decodeIndexedPng>>()
  readonly #rawSheets = new Map<string, Uint8Array>()
  readonly #picTables = new Map<string, PicFrame[] | null>()
  readonly #palettes = new Map<string, Uint8Array | null>()
  readonly #declarations = new Map<string, Map<string, string>>()
  #pointers: Map<string, string> | null = null
  #species: Map<
    number,
    { readonly normal: SpeciesOverworld; readonly female: SpeciesOverworld | null }
  > | null = null

  constructor(rootPath: string, symbols: SymbolRegistry) {
    this.#root = rootPath
    this.#symbols = symbols
  }

  /**
   * The frame this sprite shows facing a given way.
   *
   * Null when the chain cannot be completed — an id nothing declares, a sheet
   * that will not decode. A caller draws its "unknown sprite" marker, which is
   * honest; inventing a placeholder frame here would put a person on the map
   * who is not in the game.
   */
  frame(graphicsId: number, facing: Facing): ObjectSpriteFrame | null {
    const entry = this.#entry(graphicsId)
    if (!entry?.picTable) return null

    const palette =
      entry.paletteSymbol !== undefined
        ? this.#symbolPalette(entry.paletteSymbol)
        : this.#palette(entry.paletteTag)
    if (!palette) return null

    const frames = this.#picFrames(entry.picTable)
    if (!frames || frames.length === 0) return null

    const shown = this.#facingFrame(entry, facing)

    // The animation names an index into the *pic table*, and each pic-table
    // entry then names its own sheet and sub-index. For the ascending shorthand
    // there is one sheet and the two indices coincide; for explicit tables they
    // do not, which is the whole reason this goes through the table.
    const ascending = frames.length === 1 && frames[0].index === -1
    const picEntry = ascending
      ? { sheetSymbol: frames[0].sheetSymbol, index: shown.frameIndex }
      : (frames[shown.frameIndex] ?? frames[0])

    const tiles =
      this.#frameTiles(picEntry.sheetSymbol, picEntry.index, entry.width, entry.height) ??
      // Facing the wrong way is a smaller lie than being absent, so a frame the
      // sheet does not have falls back to the first one.
      this.#frameTiles(picEntry.sheetSymbol, 0, entry.width, entry.height)
    if (!tiles) return null

    return {
      graphicsId,
      facing,
      width: entry.width,
      height: entry.height,
      tiles,
      palette,
      hFlip: shown.hFlip
    }
  }

  /**
   * One frame's 4bpp tile data, from whichever form the sheet takes.
   *
   * Sheets come two ways and both are common. A `.png` is a picture with frames
   * laid out left to right, so a frame is a pixel rectangle that then has to be
   * re-tiled. A `.4bpp` is already tile data in the ROM's own order, so a frame
   * is a byte range and no conversion happens at all — which also means the
   * player's sheets, stored that way and split across two files, work without a
   * special case.
   */
  #frameTiles(
    sheetSymbol: string,
    frameIndex: number,
    width: number,
    height: number
  ): Uint8Array | null {
    if (frameIndex < 0) return null
    const paths = this.#sheetPaths(sheetSymbol)
    if (paths.length === 0) return null

    const frameBytes = (width * height) / 2

    if (paths.every((path) => path.endsWith('.4bpp'))) {
      const raw = this.#rawTiles(paths)
      const start = frameIndex * frameBytes
      if (raw.length < start + frameBytes) return null
      return raw.subarray(start, start + frameBytes)
    }

    const sheet = this.#sheet(paths[0])
    if (!sheet) return null

    const across = Math.floor(sheet.width / width)
    const down = Math.floor(sheet.height / height)
    if (across === 0 || down === 0 || frameIndex >= across * down) return null

    const originX = (frameIndex % across) * width
    const originY = Math.floor(frameIndex / across) * height

    const pixels = new Uint8Array(width * height)
    for (let y = 0; y < height; y += 1) {
      const from = (originY + y) * sheet.width + originX
      pixels.set(sheet.indices.subarray(from, from + width), y * width)
    }

    return encodeTiled4bppIndices(pixels, width, height)
  }

  /** Concatenated raw tile files, as INCBIN would lay them out. */
  #rawTiles(paths: readonly string[]): Uint8Array {
    const key = paths.join('|')
    const cached = this.#rawSheets.get(key)
    if (cached) return cached

    const parts: Uint8Array[] = []
    for (const path of paths) {
      try {
        parts.push(new Uint8Array(readFileSync(join(this.#root, path))))
      } catch {
        // A sheet file the project does not have contributes nothing rather
        // than failing the whole sprite: the frames before it still read.
      }
    }

    const total = parts.reduce((sum, part) => sum + part.length, 0)
    const joined = new Uint8Array(total)
    let offset = 0
    for (const part of parts) {
      joined.set(part, offset)
      offset += part.length
    }

    this.#rawSheets.set(key, joined)
    return joined
  }

  /**
   * True for the slots whose sprite is chosen at runtime.
   *
   * Expansion reserves sixteen ids above its graphics table for variable-driven
   * objects — `OBJ_EVENT_GFX_VAR_0` through `_F` — whose appearance depends on
   * story state. A static editor cannot draw them, and that is a property of
   * the data rather than a failure to read it.
   *
   * The base is read from `OBJ_EVENT_GFX_VARS` rather than hardcoded. Vanilla's
   * is 240; this project's is 389, because expansion's table is bigger. A
   * constant would have quietly declared three hundred real sprites undrawable.
   */
  isRuntimeId(graphicsId: number): boolean {
    const base = resolveValue(this.#symbols, 'OBJ_EVENT_GFX_VARS')
    // A Pokémon id is far above the slots but is a sprite like any other.
    return base !== null && graphicsId >= base && (graphicsId & OBJ_EVENT_MON) === 0
  }

  /**
   * Every species with an overworld sprite, as the graphics id that wears it.
   *
   * The plain form only: shiny and female ids draw too, from the same entry,
   * but a chooser offering every Pokémon four times would bury the people.
   */
  speciesIds(): number[] {
    return [...this.#speciesTable().keys()]
      .map((species) => species | OBJ_EVENT_MON)
      .sort((a, b) => a - b)
  }

  /** Graphics ids this project declares a sprite for. */
  declaredIds(): number[] {
    const ids: number[] = []
    for (const name of this.#pointerTable().keys()) {
      const id = resolveValue(this.#symbols, name)
      if (id !== null) ids.push(id)
    }
    return ids.sort((a, b) => a - b)
  }

  #entry(graphicsId: number): GraphicsEntry | null {
    const cached = this.#entries.get(graphicsId)
    if (cached !== undefined) return cached

    const resolved = this.#resolve(graphicsId)
    this.#entries.set(graphicsId, resolved)
    return resolved
  }

  #resolve(graphicsId: number): GraphicsEntry | null {
    if (graphicsId & OBJ_EVENT_MON) return this.#resolveSpecies(graphicsId)

    // The pointer table is keyed by symbol; the map gives us a number. Going
    // symbol -> number for every key beats number -> symbol, because several
    // names can share a value and only one of them is the sprite's own.
    let infoSymbol: string | null = null
    for (const [name, target] of this.#pointerTable()) {
      if (resolveValue(this.#symbols, name) === graphicsId) {
        infoSymbol = target
        break
      }
    }
    if (!infoSymbol) return null

    const fields = readStructFields(this.#source(SOURCE_FILES.info), infoSymbol)
    if (fields.size === 0) return null

    const width = numberField(fields.get('width')?.text)
    const height = numberField(fields.get('height')?.text)
    if (width === null || height === null || width <= 0 || height <= 0) return null

    return {
      infoSymbol,
      width,
      height,
      paletteTag: fields.get('paletteTag')?.text ?? '',
      picTable: stripAddressOf(fields.get('images')?.text ?? '') || null,
      animTable: stripAddressOf(fields.get('anims')?.text ?? '') || null
    }
  }

  /**
   * A pic table, as the list of frames it declares.
   *
   * Two macro forms occur and they mean different things.
   * `overworld_ascending_frames(sheet, w, h)` is shorthand for "every frame in
   * this sheet, in order", so entry k is frame k. `overworld_frame(sheet, w, h,
   * i)` names one frame explicitly, which is how berry trees pull three growth
   * stages out of two different sheets — there, entry k has nothing to do with
   * frame k, and assuming otherwise draws the wrong stage.
   */
  #picFrames(symbol: string): PicFrame[] | null {
    const cached = this.#picTables.get(symbol)
    if (cached !== undefined) return cached

    let calls: ReturnType<typeof readMacroCalls> = []
    for (const file of PIC_TABLE_FILES) {
      calls = readMacroCalls(this.#source(file), symbol)
      if (calls.length > 0) break
    }
    if (calls.length === 0) {
      this.#picTables.set(symbol, null)
      return null
    }

    const explicit = calls.every((call) => call.args.length >= 4)
    const frames = explicit
      ? calls.map((call) => ({
          sheetSymbol: call.args[0],
          index: Number.parseInt(call.args[3], 10) || 0
        }))
      : null

    // The ascending form does not state how many frames it has — the sheet
    // does. Left null so the caller can index it directly against the sheet.
    const resolved =
      frames ?? (calls[0]?.args[0] ? [{ sheetSymbol: calls[0].args[0], index: -1 }] : null)
    this.#picTables.set(symbol, resolved)
    return resolved
  }

  /**
   * A species' overworld sprite, from its `OVERWORLD(...)` entry.
   *
   * The entry is `OVERWORLD_DATA`: 32×32 or 64×64, the follower pic table and
   * animation, and its own palettes in place of a tag. A female form, where the
   * species has one, is its own entry; asking for one a species lacks draws the
   * ordinary sprite, as the game does.
   */
  #resolveSpecies(graphicsId: number): GraphicsEntry | null {
    const species = graphicsId & ~(OBJ_EVENT_MON | OBJ_EVENT_MON_SHINY | OBJ_EVENT_MON_FEMALE)
    const forms = this.#speciesTable().get(species)
    if (!forms) return null
    const form = (graphicsId & OBJ_EVENT_MON_FEMALE && forms.female) || forms.normal
    return {
      infoSymbol: form.picTable,
      width: form.size,
      height: form.size,
      paletteTag: '',
      paletteSymbol: graphicsId & OBJ_EVENT_MON_SHINY ? form.shinyPalette : form.palette,
      picTable: form.picTable,
      animTable: form.anims
    }
  }

  /** Every `[SPECIES_X] = { … OVERWORLD(…) … }` in the species info files. */
  #speciesTable(): Map<
    number,
    { readonly normal: SpeciesOverworld; readonly female: SpeciesOverworld | null }
  > {
    if (this.#species) return this.#species
    const table = new Map<
      number,
      { readonly normal: SpeciesOverworld; readonly female: SpeciesOverworld | null }
    >()
    let files: string[] = []
    try {
      files = readdirSync(join(this.#root, SOURCE_FILES.speciesInfo)).filter((name) =>
        name.endsWith('.h')
      )
    } catch {
      // A project without OW_POKEMON_OBJECT_EVENTS data simply has no Pokémon.
    }
    for (const file of files.sort()) {
      const source = this.#source(`${SOURCE_FILES.speciesInfo}/${file}`)
      const starts = [...source.matchAll(/\[\s*(SPECIES_\w+)\s*\]\s*=/g)]
      starts.forEach((start, index) => {
        const species = this.#symbols.values.get(start[1])
        if (species === undefined || table.has(species)) return
        const body = source.slice(start.index, starts[index + 1]?.index ?? source.length)
        let normal: SpeciesOverworld | null = null
        let female: SpeciesOverworld | null = null
        for (const call of body.matchAll(/\bOVERWORLD(_FEMALE)?\(([^)]*)\)/g)) {
          const args = call[2].split(',').map((arg) => arg.trim())
          if (args.length < 5 || !args[0]) continue
          const form = {
            picTable: args[0],
            size: args[1] === 'SIZE_64x64' ? 64 : 32,
            anims: args[4],
            palette: args[5] || null,
            shinyPalette: args[6] || null
          }
          if (call[1]) female ??= form
          else normal ??= form
        }
        if (normal) table.set(species, { normal, female })
      })
    }
    this.#species = table
    return table
  }

  /** `gObjectEventPic_Twin` -> the file(s) its pixels come from. */
  #sheetPaths(sheetSymbol: string): string[] {
    const declaration =
      this.#declared(SOURCE_FILES.graphics).get(sheetSymbol) ??
      this.#declared(SOURCE_FILES.pokemonGraphics).get(sheetSymbol)
    if (!declaration) return []

    return [...declaration.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
      .map((match) => match[1])
      .filter((path) => path.endsWith('.png') || path.endsWith('.4bpp'))
  }

  #facingFrame(
    entry: GraphicsEntry,
    facing: Facing
  ): { readonly frameIndex: number; readonly hFlip: boolean } {
    const fallback = { frameIndex: FACE_INDEX[facing], hFlip: false }
    if (!entry.animTable) return fallback

    const source = this.#source(SOURCE_FILES.anims)
    const table = readDesignatedArray(source, entry.animTable)
    const sequenceSymbol = table.get(FACE_ANIMATION[facing])?.text
    if (!sequenceSymbol) return fallback

    // The first ANIMCMD_FRAME in the sequence is the resting frame. Later ones
    // are the walk cycle, which a static map view never shows.
    const commands = readMacroCalls(source, stripAddressOf(sequenceSymbol))
    const first = commands.find((command) => command.name === 'ANIMCMD_FRAME')
    if (!first || first.args.length === 0) return fallback

    const frameIndex = Number.parseInt(first.args[0], 10)
    if (!Number.isInteger(frameIndex) || frameIndex < 0) return fallback

    // East is the west frame mirrored for almost every rig, declared as
    // `.hFlip = TRUE` on the command rather than as its own artwork.
    return {
      frameIndex,
      hFlip: first.args.some((argument) => /\.hFlip\s*=\s*TRUE/.test(argument))
    }
  }

  #pointerTable(): Map<string, string> {
    if (this.#pointers) return this.#pointers

    const entries = readDesignatedArray(
      this.#source(SOURCE_FILES.pointers),
      'gObjectEventGraphicsInfoPointers'
    )
    this.#pointers = new Map(
      [...entries].map(([key, span]) => [key, stripAddressOf(span.text)] as const)
    )
    return this.#pointers
  }

  #sheet(relativePath: string): ReturnType<typeof decodeIndexedPng> | null {
    const cached = this.#sheets.get(relativePath)
    if (cached) return cached

    try {
      const decoded = decodeIndexedPng(new Uint8Array(readFileSync(join(this.#root, relativePath))))
      this.#sheets.set(relativePath, decoded)
      return decoded
    } catch {
      return null
    }
  }

  /**
   * The palette behind a tag.
   *
   * `OBJ_EVENT_PAL_TAG_NPC_1` pairs with `gObjectEventPal_Npc1` in a table in
   * `event_object_movement.c`, and that symbol carries the file path. Read from
   * the pairing rather than transformed from the tag's name, because the two
   * naming conventions agree by habit and nothing enforces it.
   */
  #palette(tag: string): Uint8Array | null {
    const cached = this.#palettes.get(tag)
    if (cached !== undefined) return cached

    const resolved = this.#readPalette(tag)
    this.#palettes.set(tag, resolved)
    return resolved
  }

  #readPalette(tag: string): Uint8Array | null {
    if (tag === '') return null

    const movement = this.#source('src/event_object_movement.c')
    const pairing = new RegExp(`\\{\\s*(gObjectEventPal\\w+)\\s*,\\s*${tag}\\s*\\}`).exec(movement)
    if (!pairing) return null

    const graphics = this.#source(SOURCE_FILES.graphics)
    const declaration = new RegExp(`\\b${pairing[1]}\\b\\s*\\[[^\\]]*\\]\\s*=\\s*([^;]+);`).exec(
      graphics
    )
    const path = declaration ? firstStringLiteral(declaration[1]) : null
    if (!path) return null

    return readJascPalette(join(this.#root, path))
  }

  /** `gOverworldPalette_Lillipup` -> its sixteen colours, from `pokemon.h`. */
  #symbolPalette(symbol: string | null): Uint8Array | null {
    if (!symbol) return null
    const key = `symbol:${symbol}`
    const cached = this.#palettes.get(key)
    if (cached !== undefined) return cached
    const declaration = this.#declared(SOURCE_FILES.pokemonGraphics).get(symbol)
    const path = declaration ? firstStringLiteral(declaration) : null
    const palette = path ? readJascPalette(join(this.#root, path)) : null
    this.#palettes.set(key, palette)
    return palette
  }

  /**
   * Every `name[] = …;` in a file, by name, read in one pass.
   *
   * `pokemon.h` is sixteen thousand lines, and a regex per lookup rescanned it
   * from the top twice for each of 1,200 Pokémon — twelve seconds to open the
   * sprite grid.
   */
  #declared(relativePath: string): Map<string, string> {
    const cached = this.#declarations.get(relativePath)
    if (cached) return cached
    const found = new Map<string, string>()
    for (const match of this.#source(relativePath).matchAll(
      /\b(\w+)\s*\[[^\]]*\]\s*=\s*([^;]+);/g
    )) {
      if (!found.has(match[1])) found.set(match[1], match[2])
    }
    this.#declarations.set(relativePath, found)
    return found
  }

  #source(relativePath: string): string {
    const cached = this.#sources.get(relativePath)
    if (cached !== undefined) return cached

    let text = ''
    try {
      text = readFileSync(join(this.#root, relativePath), 'utf8')
    } catch {
      text = ''
    }
    this.#sources.set(relativePath, text)
    return text
  }
}

/** Sixteen BGR555 words. Truncating to five bits is what gbagfx does. */
/**
 * A palette file as the build reads it. Most tags name a JASC `.pal`; a
 * character with colours of its own is usually `INCGFX_U16("…/frank.png",
 * ".gbapal")`, where gbagfx takes the PNG's PLTE. Reading only JASC returned
 * null for those, and the map's Graphics grid silently dropped the character.
 */
function readJascPalette(path: string): Uint8Array | null {
  if (path.endsWith('.png')) return readPngPalette(path)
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

    const packed =
      (((parts[2] >> 3) & 0x1f) << 10) | (((parts[1] >> 3) & 0x1f) << 5) | ((parts[0] >> 3) & 0x1f)
    palette[index * 2] = packed & 0xff
    palette[index * 2 + 1] = (packed >> 8) & 0xff
  }

  return palette
}

/** The first sixteen PLTE entries, truncated to five bits as gbagfx does. */
function readPngPalette(path: string): Uint8Array | null {
  let rgba: Uint8Array
  try {
    rgba = decodeIndexedPng(new Uint8Array(readFileSync(path))).palette
  } catch {
    return null
  }
  const palette = new Uint8Array(32)
  for (let index = 0; index < 16; index += 1) {
    const packed =
      (((rgba[index * 4 + 2] ?? 0) >> 3) << 10) |
      (((rgba[index * 4 + 1] ?? 0) >> 3) << 5) |
      ((rgba[index * 4] ?? 0) >> 3)
    palette[index * 2] = packed & 0xff
    palette[index * 2 + 1] = (packed >> 8) & 0xff
  }
  return palette
}

function stripAddressOf(text: string): string {
  return text.replace(/^&\s*/, '').trim()
}

function numberField(text: string | undefined): number | null {
  if (text === undefined) return null
  const value = Number.parseInt(text.trim(), 10)
  return Number.isInteger(value) ? value : null
}
