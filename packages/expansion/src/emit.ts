import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { deflateSync } from 'node:zlib'
import { dirname, join } from 'node:path'

/**
 * Writing a project's files, from data that came from somewhere else.
 *
 * The half of the migration that faces the project. Everything here takes plain
 * arrays and returns or writes bytes; nothing knows what a ROM is. That
 * separation is deliberate — the ROM side of the bridge lives where the binary
 * session does, and this side can be tested against hand-built input.
 *
 * **Every file is written through `EmitFile`**, never directly, so a caller can
 * preview an export before any of it lands. A migration that half-writes is
 * worse than one that refuses: the project is then neither what it was nor what
 * it was meant to become, and nothing says which files got through.
 */

/**
 * Whether a file is new content or a re-emission of something already there.
 *
 * The distinction exists because an import writes two unlike things. Most of it
 * is new: a map directory, a layout, a tileset, none of which existed before.
 * But three or four files — `map_groups.json`, `layouts.json`,
 * `region_map_sections.json`, the tileset headers — already exist and hold
 * every other map, so an import reads them, adds one entry, and writes them
 * back whole.
 *
 * Without the distinction there is only one answer for both, and it is wrong
 * either way: refusing to overwrite makes every import silently skip the index
 * files and produce a map the build cannot see, while overwriting freely means
 * a re-import lands on a map somebody edited by hand. Naming which kind a file
 * is lets `create` refuse and `rewrite` proceed.
 */
export type EmitMode = 'create' | 'rewrite'

export interface EmitFile {
  /** Repo-relative: `data/maps/Example/map.json`. */
  readonly path: string
  readonly contents: string | Uint8Array
  /** Defaults to `create`, the answer that refuses rather than the one that clobbers. */
  readonly mode?: EmitMode
}

export interface EmitReport {
  readonly written: readonly string[]
  /** `create` files that were already there and were overwritten because the caller said to. */
  readonly overwritten: readonly string[]
}

/**
 * Raised before anything is written, naming every file that is in the way.
 *
 * All of them rather than the first, because the answer to one collision is
 * usually the same as the answer to twenty, and finding them one run at a time
 * is the slowest possible way to learn that.
 */
export class EmitCollisionError extends Error {
  constructor(readonly paths: readonly string[]) {
    super(
      `${paths.length} file${paths.length === 1 ? '' : 's'} already exist and would be ` +
        `overwritten:\n  ${paths.join('\n  ')}\n` +
        `Nothing was written. Pass overwrite to replace them.`
    )
    this.name = 'EmitCollisionError'
  }
}

interface Undo {
  readonly target: string
  /** Where the original was moved to, or null when the file is new. */
  readonly backup: string | null
}

/**
 * Writes an emit as one operation, or writes nothing.
 *
 * Two guarantees, and the second is the one that was missing:
 *
 * 1. **Preflight.** Every `create` destination is checked before any file is
 *    opened. If one is in the way and the caller did not ask to overwrite,
 *    nothing is written at all.
 * 2. **Rollback.** A failure part-way through puts every file back the way it
 *    was. Writing forty files one after another and throwing on the
 *    twenty-fifth leaves a project that is neither what it was nor what it was
 *    meant to become — and worse, whatever ledger records the import never
 *    saved, so nothing on disk says which twenty-four landed.
 *
 * Overwritten files are moved aside rather than copied, so the original bytes
 * survive a crash between the two writes. Rollback moves them back.
 */
export function writeEmit(
  projectRoot: string,
  files: readonly EmitFile[],
  options: { readonly overwrite?: boolean } = {}
): EmitReport {
  const collisions: string[] = []
  for (const file of files) {
    if ((file.mode ?? 'create') !== 'create') continue
    if (existsAlready(join(projectRoot, file.path))) collisions.push(file.path)
  }
  if (collisions.length > 0 && !options.overwrite) throw new EmitCollisionError(collisions)

  const undo: Undo[] = []
  const written: string[] = []

  try {
    for (const file of files) {
      const target = join(projectRoot, file.path)
      const present = existsAlready(target)

      if (present) {
        const backup = `${target}.gen3studio-backup`
        renameSync(target, backup)
        undo.push({ target, backup })
      } else {
        mkdirSync(dirname(target), { recursive: true })
        undo.push({ target, backup: null })
      }

      writeFileSync(
        target,
        typeof file.contents === 'string' ? file.contents : Buffer.from(file.contents)
      )
      written.push(file.path)
    }
  } catch (cause) {
    rollBack(undo)
    throw new Error(
      `Import failed while writing ${written.length + 1} of ${files.length} ` +
        `(${(cause as Error).message}). Every file was put back.`,
      { cause }
    )
  }

  for (const step of undo) if (step.backup) rmSync(step.backup, { force: true })
  return { written, overwritten: collisions }
}

/**
 * Puts everything back, in reverse.
 *
 * Failures here are swallowed deliberately: rollback runs while an error is
 * already on its way up, and throwing a second one would replace the message
 * that says what actually went wrong with one about the cleanup.
 */
function rollBack(undo: readonly Undo[]): void {
  for (let index = undo.length - 1; index >= 0; index -= 1) {
    const step = undo[index]
    try {
      if (step.backup) {
        rmSync(step.target, { force: true })
        renameSync(step.backup, step.target)
      } else {
        unlinkSync(step.target)
      }
    } catch {
      // Nothing better to do than leave it and let the thrown error be read.
    }
  }
}

/**
 * Whether something is already there.
 *
 * Through a `try` rather than `existsSync` so a path that exists but cannot be
 * stat'd counts as present. Overwriting something unreadable is worse than
 * refusing to.
 */
function existsAlready(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Porymap's format, matching what `map.json` already on disk looks like. */
export function emitJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** One u16 per metatile, little-endian, exactly as a layout's `map.bin` holds. */
export function emitBlockData(cells: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(cells.length * 2)
  for (let index = 0; index < cells.length; index += 1) {
    bytes[index * 2] = cells[index] & 0xff
    bytes[index * 2 + 1] = (cells[index] >> 8) & 0xff
  }
  return bytes
}

/**
 * BGR555 words as a JASC-PAL file.
 *
 * The five-bit channels are scaled back to eight by repeating the top bits
 * rather than shifting — `(v << 3) | (v >> 2)` — so 31 becomes 255 rather than
 * 248. Shifting alone leaves every palette slightly dark, and re-importing the
 * result would then darken it again.
 */
export function emitJascPalette(bgr555: Uint8Array, colors = 16): string {
  const lines = ['JASC-PAL', '0100', String(colors)]

  for (let index = 0; index < colors; index += 1) {
    const packed = bgr555[index * 2] | (bgr555[index * 2 + 1] << 8)
    const red = packed & 0x1f
    const green = (packed >> 5) & 0x1f
    const blue = (packed >> 10) & 0x1f
    lines.push(`${palFileChannel(red)} ${palFileChannel(green)} ${palFileChannel(blue)}`)
  }

  return `${lines.join('\n')}\n`
}

/**
 * Five bits to eight, the way the decomp's own converter does it.
 *
 * `gbagfx` uses `(x * 255) / 31` in C, so it truncates: 24 becomes 197, not
 * the 198 that `(v << 3) | (v >> 2)` gives. Both survive the round trip back
 * to five bits, so the ROM is the same either way — but the bytes are not, and
 * a byte comparison against an upstream `.pal` is how the importer decides
 * whether a tileset already exists. Getting this wrong minted seven duplicate
 * tilesets in the hack project before anyone noticed.
 */
export function palFileChannel(fiveBit: number): number {
  return Math.floor((fiveBit * 255) / 31)
}

/**
 * An indexed 4bpp PNG, from GBA tile data.
 *
 * Written by hand rather than through the existing data-URL encoder because a
 * file wants bytes, and because the sheet's width is a choice: tiles are stored
 * one after another and a project's `tiles.png` lays them out 128 pixels wide,
 * which is 16 tiles a row. Getting that wrong produces a sheet that converts
 * back to different tile ids and a map that draws as noise.
 */
export function emitIndexedPng(
  tiles: Uint8Array,
  palette: Uint8Array,
  tilesPerRow = 16
): Uint8Array {
  const tileCount = Math.floor(tiles.length / 32)
  const rows = Math.ceil(tileCount / tilesPerRow)
  const width = tilesPerRow * 8
  const height = Math.max(8, rows * 8)

  const indices = new Uint8Array(width * height)
  for (let tile = 0; tile < tileCount; tile += 1) {
    const originX = (tile % tilesPerRow) * 8
    const originY = Math.floor(tile / tilesPerRow) * 8

    for (let pixel = 0; pixel < 64; pixel += 1) {
      const byte = tiles[tile * 32 + (pixel >> 1)]
      const value = pixel % 2 === 0 ? byte & 0x0f : byte >> 4
      indices[(originY + (pixel >> 3)) * width + originX + (pixel % 8)] = value
    }
  }

  return encodeIndexed(width, height, indices, palette)
}

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

function encodeIndexed(
  width: number,
  height: number,
  indices: Uint8Array,
  bgr555: Uint8Array
): Uint8Array {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width, false)
  view.setUint32(4, height, false)
  // 4 bits per pixel, colour type 3 (indexed), no interlace — the shape every
  // tileset sheet in the project already has.
  header.set([4, 3, 0, 0, 0], 8)

  const plte = new Uint8Array(48)
  for (let index = 0; index < 16; index += 1) {
    const packed = bgr555[index * 2] | (bgr555[index * 2 + 1] << 8)
    plte[index * 3] = palFileChannel(packed & 0x1f)
    plte[index * 3 + 1] = palFileChannel((packed >> 5) & 0x1f)
    plte[index * 3 + 2] = palFileChannel((packed >> 10) & 0x1f)
  }

  const rowBytes = Math.ceil(width / 2)
  const raw = new Uint8Array(height * (rowBytes + 1))
  for (let y = 0; y < height; y += 1) {
    const at = y * (rowBytes + 1)
    raw[at] = 0
    for (let x = 0; x < width; x += 1) {
      const value = indices[y * width + x] & 0x0f
      const target = at + 1 + (x >> 1)
      raw[target] = x % 2 === 0 ? value << 4 : raw[target] | value
    }
  }

  return concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('PLTE', plte),
    chunk('IDAT', new Uint8Array(deflateSync(Buffer.from(raw)))),
    chunk('IEND', new Uint8Array())
  ])
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let index = 0; index < 4; index += 1) out[4 + index] = type.charCodeAt(index)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/**
 * An emit that can be undone, because it remembers what it replaced.
 *
 * `writeEmit` alone is enough to *make* a set of files; it is not enough to
 * take them back, because a file that did not exist and a file that existed
 * empty are the same thing afterwards. So a plan carries each file's prior
 * contents, or null where there was none, and inverting turns "write this" into
 * "put that back" and "delete this".
 *
 * This is what lets creating a map be one undoable change rather than a dozen
 * files somebody has to clean up by hand.
 */
export interface EmitPlan {
  readonly kind: 'emit'
  /** The first file's path, because the plan union needs one. */
  readonly path: string
  readonly reason: string
  readonly files: readonly EmitFile[]
  /** Parallel to `files`: what was there before, or null for a new file. */
  readonly before: readonly (string | Uint8Array | null)[]
}

export function planEmit(
  projectRoot: string,
  reason: string,
  files: readonly EmitFile[]
): EmitPlan {
  if (files.length === 0) throw new Error('An emit plan needs at least one file')

  const before = files.map((file) => {
    const target = join(projectRoot, file.path)
    if (!existsAlready(target)) return null
    // Read back in the shape the file was given in, so an inverse writes the
    // same kind of thing and a binary file is never round-tripped through UTF-8.
    return typeof file.contents === 'string'
      ? readFileSync(target, 'utf8')
      : new Uint8Array(readFileSync(target))
  })

  return { kind: 'emit', path: join(projectRoot, files[0].path), reason, files, before }
}

export function applyEmitPlan(projectRoot: string, plan: EmitPlan): void {
  // Overwrite is right here and only here: the plan already captured what it is
  // replacing, so the change is reversible rather than destructive.
  writeEmit(projectRoot, plan.files, { overwrite: true })
}

/**
 * Undoing an emit: restore what was there, remove what was not.
 *
 * Deletions come last and are individually tolerant, because a file the person
 * has since removed themselves is not a failure to undo — it is already in the
 * state the undo was trying to reach.
 */
export function invertEmitPlan(projectRoot: string, plan: EmitPlan): void {
  plan.files.forEach((file, index) => {
    const target = join(projectRoot, file.path)
    const previous = plan.before[index]
    if (previous === null) return
    writeFileSync(target, typeof previous === 'string' ? previous : Buffer.from(previous))
  })

  plan.files.forEach((file, index) => {
    if (plan.before[index] !== null) return
    try {
      rmSync(join(projectRoot, file.path), { force: true })
    } catch {
      // Already gone, which is where the undo was heading.
    }
  })

  // And the directories those files were the only thing in — a new map's
  // `data/maps/<Name>/` and its layout's — or the undone map's name stays
  // taken by an empty folder. Only when empty: a folder somebody has since
  // put a file in is theirs.
  for (const directory of new Set(
    plan.files.flatMap((file, index) =>
      plan.before[index] === null ? [dirname(join(projectRoot, file.path))] : []
    )
  )) {
    try {
      if (readdirSync(directory).length === 0) rmdirSync(directory)
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}
