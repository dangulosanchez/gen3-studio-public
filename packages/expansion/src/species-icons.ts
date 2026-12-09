import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A species' menu icon, coloured the way the game colours it.
 *
 * Icons do not use a species' own palette. `pokemon_icon.c` reads
 * `gMonIconPaletteTable[gSpeciesInfo[species].iconPalIndex]` — a small shared
 * set, six files in `graphics/pokemon/icon_palettes/` — so drawing an icon
 * under its battle palette gives a picture the hardware never puts on screen.
 * The species sprites panel says exactly this and refuses to preview one for
 * that reason; this is the reader that refusal was waiting for.
 *
 * Two wrinkles the file makes you handle:
 *
 * - `.iconPalIndex` is not always a number. Fifty-odd species state
 *   `P_GBA_STYLE_SPECIES_ICONS ? 2 : 0`, a compile-time choice between the
 *   updated icons and the GBA ones. The config is read and the branch taken,
 *   because guessing picks the wrong colours for exactly those species.
 * - A species may state nothing at all, and zero is the game's own default.
 */

const ICON_PALETTES = join('graphics', 'pokemon', 'icon_palettes')
const CONFIG = join('include', 'config', 'pokemon.h')
const SPECIES_INFO = join('src', 'data', 'pokemon', 'species_info')

const DECLARATION = /\[(SPECIES_[A-Z0-9_]+)\]\s*=/gu
const PAL_INDEX = /\.iconPalIndex\s*=\s*([^,\n]+)/u

/** A `#define NAME TRUE|FALSE` from the project's own config. */
function readFlag(rootPath: string, name: string): boolean | null {
  let text: string
  try {
    text = readFileSync(join(rootPath, CONFIG), 'utf8')
  } catch {
    return null
  }
  const found = new RegExp(`^#define\\s+${name}\\s+(TRUE|FALSE)\\b`, 'mu').exec(text)
  if (!found) return null
  return found[1] === 'TRUE'
}

/**
 * Which shared palette each species' icon uses.
 *
 * Paired to blocks by position, the same way display names are: an unstated
 * `.iconPalIndex` would otherwise take the next species' value and shift every
 * answer after it.
 */
export function readSpeciesIconPalIndex(rootPath: string): Map<string, number> {
  const gbaStyle = readFlag(rootPath, 'P_GBA_STYLE_SPECIES_ICONS') ?? false
  const indexes = new Map<string, number>()

  let files: string[]
  try {
    files = readdirNames(join(rootPath, SPECIES_INFO))
  } catch {
    return indexes
  }

  for (const file of files) {
    let source: string
    try {
      source = readFileSync(join(rootPath, SPECIES_INFO, file), 'utf8')
    } catch {
      continue
    }

    let previous: { constant: string; at: number } | null = null
    const take = (constant: string, block: string): void => {
      if (indexes.has(constant)) return
      const found = PAL_INDEX.exec(block)
      if (!found) return
      const value = resolveIndex((found[1] as string).trim(), gbaStyle)
      if (value !== null) indexes.set(constant, value)
    }
    for (const match of source.matchAll(DECLARATION)) {
      if (previous !== null) take(previous.constant, source.slice(previous.at, match.index))
      previous = { constant: match[1] as string, at: match.index }
    }
    if (previous !== null) take(previous.constant, source.slice(previous.at))
  }
  return indexes
}

/** `0`, or `P_GBA_STYLE_SPECIES_ICONS ? 2 : 0` with the config applied. */
function resolveIndex(expression: string, gbaStyle: boolean): number | null {
  const plain = Number.parseInt(expression, 10)
  if (Number.isInteger(plain) && String(plain) === expression) return plain

  const ternary = /^P_GBA_STYLE_SPECIES_ICONS\s*\?\s*(\d+)\s*:\s*(\d+)$/u.exec(expression)
  if (ternary) return Number.parseInt((gbaStyle ? ternary[1] : ternary[2]) as string, 10)
  return null
}

/** The shared icon palettes, as RGBA, by index. */
export function readIconPalettes(rootPath: string): (Uint8Array | null)[] {
  const palettes: (Uint8Array | null)[] = []
  for (let index = 0; index < 16; index += 1) {
    palettes.push(readJascPalette(join(rootPath, ICON_PALETTES, `pal${index}.pal`)))
  }
  return palettes
}

function readJascPalette(path: string): Uint8Array | null {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() !== 'JASC-PAL') return null
  const count = Number.parseInt((lines[2] ?? '').trim(), 10)
  if (!Number.isInteger(count) || count <= 0) return null

  const colors = new Uint8Array(count * 4)
  for (let slot = 0; slot < count; slot += 1) {
    const parts = (lines[3 + slot] ?? '').trim().split(/\s+/u).map(Number)
    if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) return null
    colors[slot * 4] = parts[0] as number
    colors[slot * 4 + 1] = parts[1] as number
    colors[slot * 4 + 2] = parts[2] as number
    colors[slot * 4 + 3] = 255
  }
  return colors
}

function readdirNames(directory: string): string[] {
  return readdirSync(directory).filter((name) => name.endsWith('.h'))
}

/**
 * An item's menu icon, as a data URL, or `''`.
 *
 * Icons and their palettes sit side by side under `graphics/items/`, one pair
 * per item, named for the item in lower snake case. The name is derived from
 * the label rather than looked up in `item_icon_table.h`: the table maps a
 * constant to an INCBIN of a compressed `.4bpp.lz`, which is a build artifact
 * this cannot read, while the `.png` beside it is the source the build compiles.
 *
 * Deriving a path is a guess, so it is checked before it is used — a missing
 * file returns `''`, which is exactly what the caller drew before.
 */
export function projectItemIconPaths(
  rootPath: string,
  label: string
): { readonly png: string; readonly pal: string } | null {
  const stem = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  if (stem === '') return null

  const png = join(rootPath, 'graphics', 'items', 'icons', `${stem}.png`)
  const pal = join(rootPath, 'graphics', 'items', 'icon_palettes', `${stem}.pal`)
  return existsSync(png) && existsSync(pal) ? { png, pal } : null
}

/** An item icon's palette, read the same way the shared icon palettes are. */
export function readItemIconPalette(path: string): Uint8Array | null {
  return readJascPalette(path)
}
