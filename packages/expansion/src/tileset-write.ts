import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  decodeMetatileAttributes,
  decodeTilemapEntry,
  encodeMetatileAttributes,
  encodeTilemapEntry,
  METATILE_BYTES,
  PALETTE_BYTES,
  TILES_PER_METATILE,
  type MetatileAttributes,
  type TilemapEntry,
  type TilesetDraft
} from '@gen3/rom-maps'
import { palFileChannel } from './emit'
import { PATHS, TILESET_FILES } from './format-profile'
import type { TilesetData, TilesetSource } from './tilesets'

/**
 * Writing a project tileset back to its own files.
 *
 * `tileset-draft.ts` in `@gen3/rom-maps` already owns the editable shape and
 * the validator that decides whether an edit is legal — a hand edit, a ROM
 * import, and this all produce the same `TilesetDraft`, and none of it is
 * ROM-shaped: it is entries, attributes and palette words, with no pointer or
 * compression anywhere in it. What is ROM-shaped is `diffDraft`, which turns a
 * draft back into byte patches at ROM offsets. A project has no offsets — it
 * has `metatiles.bin`, `metatile_attributes.bin` and `palettes/NN.pal` — so
 * this module is `diffDraft`'s counterpart for those three files, reusing the
 * same draft and the same validator and disagreeing with the ROM path only
 * about where the bytes land.
 *
 * **Metatiles and attributes can be inherited.** `secondary/secret_base/red_cave`
 * defines tiles and palettes of its own but draws its metatile grid from
 * `secondary/secret_base/metatiles.bin`, shared by five other variants —
 * `readTileset` already resolves that inheritance to read; `resolveTilesetFile`
 * below resolves it the same way to know which file an edit actually lands in.
 * A metatile edit on `red_cave` is therefore an edit to every one of its
 * siblings too, on top of whatever maps load `red_cave` itself — a second kind
 * of sharing the map-count gate does not see, because it counts maps per
 * tileset symbol and this is a file shared between tilesets.
 *
 * **Palettes are not inherited.** Every tileset directory in this project — 137
 * of them — carries its own sixteen `NN.pal` files regardless of whether it
 * owns a `tiles.png`, so a palette edit reaches only the tileset it was asked
 * for.
 */

export class TilesetWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TilesetWriteError'
  }
}

/**
 * One file rewritten whole, carrying the bytes it replaces.
 *
 * `tilesetWrite` is a discriminant nothing else in `ProjectWritePlan` sets —
 * checked before the shape-based predicates the session dispatches on, so a
 * palette write (`kind: 'palette'`) is never mistaken for a species palette
 * write, which spells its own `kind` field the same way.
 */
export interface TilesetWritePlan {
  readonly tilesetWrite: true
  readonly kind: 'metatiles' | 'attributes' | 'palette'
  /** Absolute, as `applyTilesetWrite` will open it. */
  readonly path: string
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
  /** True when the bytes this plan would write are already there. */
  readonly unchanged: boolean
}

/** Reads a project tileset's files into the shape `@gen3/rom-maps` edits. */
export function draftFromProjectTileset(data: TilesetData): TilesetDraft {
  const metatiles: TilemapEntry[][] = []
  const attributes: MetatileAttributes[] = []

  for (let local = 0; local < data.metatileCount; local += 1) {
    const base = local * METATILE_BYTES
    const entries: TilemapEntry[] = []
    for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
      const at = base + slot * 2
      const raw = (data.metatiles[at] ?? 0) | ((data.metatiles[at + 1] ?? 0) << 8)
      entries.push(decodeTilemapEntry(raw))
    }
    metatiles.push(entries)

    const attrAt = local * 2
    const rawAttr = (data.attributes[attrAt] ?? 0) | ((data.attributes[attrAt + 1] ?? 0) << 8)
    attributes.push(decodeMetatileAttributes(rawAttr))
  }

  // Always the full 256-entry table, same as `draftFromGraphics`: a tileset
  // supplies sixteen banks of sixteen colours whether or not it uses them, and
  // the validator's length check means what it says only if a short read is
  // padded rather than treated as a smaller table.
  const palettes = new Uint16Array(PALETTE_BYTES / 2)
  for (let index = 0; index < palettes.length; index += 1) {
    const low = data.palettes[index * 2] ?? 0
    const high = data.palettes[index * 2 + 1] ?? 0
    palettes[index] = low | (high << 8)
  }

  return {
    isSecondary: data.source.isSecondary,
    tiles: data.tiles.slice(),
    palettes,
    metatiles,
    attributes
  }
}

/**
 * The file an edit to `fileName` actually lands in — a tileset's own, or the
 * parent directory's when the tileset inherits it. Mirrors `readInherited` in
 * `tilesets.ts`, which is what decided the bytes this write is diffing against.
 */
function resolveTilesetFile(rootPath: string, source: TilesetSource, fileName: string): string {
  const directory = join(rootPath, PATHS.tilesetDirectory, source.relativePath)
  const own = join(directory, fileName)
  if (existsSync(own)) return own

  const shared = join(directory, '..', fileName)
  if (existsSync(shared)) return shared

  throw new TilesetWriteError(`${source.relativePath} is missing ${fileName}`)
}

/**
 * `metatiles.bin` and `metatile_attributes.bin`, patched to match a draft.
 *
 * Only the entries and attribute words that actually changed are touched —
 * `before` is the tileset's cached bytes, the same ones the draft being
 * written was built from and the validator already checked, and `after` is
 * that same buffer with just the changed 16-bit words replaced. A metatile
 * this edit never named is therefore carried through byte for byte, which
 * matters for a shared file: writing whatever the draft happens to hold for
 * every other metatile would silently answer for five secret-base variants
 * this edit was never asked about.
 *
 * Always returns both files, even when one of them holds no change — the
 * caller decides what to stage from `unchanged`, the same way
 * `SpeciesGraphicWritePlan` does.
 */
export function planTilesetMetatileWrite(
  rootPath: string,
  source: TilesetSource,
  data: TilesetData,
  draft: TilesetDraft,
  reason: string
): readonly [TilesetWritePlan, TilesetWritePlan] {
  if (draft.metatiles.length !== draft.attributes.length) {
    throw new TilesetWriteError('A draft must hold one attribute word per metatile')
  }
  if (draft.metatiles.length !== data.metatileCount) {
    throw new TilesetWriteError('A draft cannot change how many metatiles a tileset holds')
  }

  const metatilesPath = resolveTilesetFile(rootPath, source, TILESET_FILES.metatiles)
  const attributesPath = resolveTilesetFile(rootPath, source, TILESET_FILES.attributes)

  const beforeMetatiles = Uint8Array.from(data.metatiles)
  const afterMetatiles = beforeMetatiles.slice()
  let changedEntries = 0

  for (let local = 0; local < draft.metatiles.length; local += 1) {
    const entries = draft.metatiles[local]
    if (entries.length !== TILES_PER_METATILE) {
      throw new TilesetWriteError(`Metatile ${local} must hold ${TILES_PER_METATILE} entries`)
    }
    for (let slot = 0; slot < TILES_PER_METATILE; slot += 1) {
      const at = local * METATILE_BYTES + slot * 2
      if (at + 2 > afterMetatiles.length) continue

      const after = encodeTilemapEntry(entries[slot])
      const before = beforeMetatiles[at] | (beforeMetatiles[at + 1] << 8)
      if (after === before) continue

      afterMetatiles[at] = after & 0xff
      afterMetatiles[at + 1] = (after >> 8) & 0xff
      changedEntries += 1
    }
  }

  const beforeAttributes = Uint8Array.from(data.attributes)
  const afterAttributes = beforeAttributes.slice()
  let changedAttributes = 0

  for (let local = 0; local < draft.attributes.length; local += 1) {
    const at = local * 2
    if (at + 2 > afterAttributes.length) continue

    const after = encodeMetatileAttributes(draft.attributes[local])
    const before = beforeAttributes[at] | (beforeAttributes[at + 1] << 8)
    if (after === before) continue

    afterAttributes[at] = after & 0xff
    afterAttributes[at + 1] = (after >> 8) & 0xff
    changedAttributes += 1
  }

  return [
    {
      tilesetWrite: true,
      kind: 'metatiles',
      path: metatilesPath,
      before: beforeMetatiles,
      after: afterMetatiles,
      reason,
      unchanged: changedEntries === 0
    },
    {
      tilesetWrite: true,
      kind: 'attributes',
      path: attributesPath,
      before: beforeAttributes,
      after: afterAttributes,
      reason,
      unchanged: changedAttributes === 0
    }
  ]
}

/**
 * One colour of one `palettes/NN.pal`, as a line edit.
 *
 * The same discipline `species-graphics-write.ts` uses for the same file
 * format: only the changed line is rewritten, through `palFileChannel` — the
 * truncating `(x * 255) / 31` `gbagfx` itself uses — never `scaleFiveBit`,
 * which renders the same colour with different bytes and would make every
 * edit here look like a whole-palette diff against what the build produces.
 */
export function planTilesetPaletteWrite(
  rootPath: string,
  source: TilesetSource,
  bank: number,
  index: number,
  color: number,
  reason: string
): TilesetWritePlan {
  const fileName = `${String(bank).padStart(2, '0')}.pal`
  const path = join(
    rootPath,
    PATHS.tilesetDirectory,
    source.relativePath,
    TILESET_FILES.palettes,
    fileName
  )

  let original: Uint8Array
  try {
    original = new Uint8Array(readFileSync(path))
  } catch {
    throw new TilesetWriteError(
      `${source.relativePath}/palettes/${fileName} does not exist; this tileset supplies no bank ${bank}`
    )
  }

  const text = Buffer.from(original).toString('utf8')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)

  if (lines[0] !== 'JASC-PAL') {
    throw new TilesetWriteError(
      `${source.relativePath}/palettes/${fileName} is not a JASC-PAL file`
    )
  }

  const declared = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(declared) || index < 0 || index >= declared) {
    throw new TilesetWriteError(
      `${fileName} declares ${Number.isNaN(declared) ? 0 : declared} colours; index ${index} is not one of them`
    )
  }

  const lineIndex = 3 + index
  const red = palFileChannel(color & 0x1f)
  const green = palFileChannel((color >> 5) & 0x1f)
  const blue = palFileChannel((color >> 10) & 0x1f)
  const newLine = `${red} ${green} ${blue}`

  if ((lines[lineIndex] ?? '').trim() === newLine) {
    return {
      tilesetWrite: true,
      kind: 'palette',
      path,
      before: original,
      after: original,
      reason,
      unchanged: true
    }
  }

  lines[lineIndex] = newLine
  const after = new Uint8Array(Buffer.from(lines.join(newline), 'utf8'))

  return {
    tilesetWrite: true,
    kind: 'palette',
    path,
    before: original,
    after,
    reason,
    unchanged: false
  }
}

/** Writes the file, refusing if it moved since the plan was made. */
export function applyTilesetWrite(plan: TilesetWritePlan): void {
  if (plan.unchanged) return

  const current = new Uint8Array(readFileSync(plan.path))
  if (!sameBytes(current, plan.before)) {
    throw new TilesetWriteError(
      `${plan.path} changed since this edit was planned; reopen the tileset and try again`
    )
  }

  writeFileSync(plan.path, Buffer.from(plan.after))
}

/** Undo, as a plan of its own: the bytes swap and nothing is recomputed. */
export function invertTilesetWrite(plan: TilesetWritePlan): TilesetWritePlan {
  return {
    ...plan,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}
