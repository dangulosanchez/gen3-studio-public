import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { readDesignatedArray } from './c-reader'
import { loadSymbolRegistry } from './symbols'
import { rewriteIndexedPng } from './trainer-graphics-write'

const TABLE_PATH = 'src/data/battle_anim.h'
const GRAPHICS_PATH = 'src/graphics.c'
const SCRIPT_PATH = 'data/battle_anim_scripts.s'
const TILEMAP_WIDTH = 32

export class BattleBackgroundGraphicsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BattleBackgroundGraphicsError'
  }
}

export interface ProjectBattleBackground {
  readonly id: number
  readonly symbol: string
  readonly label: string
  readonly usedByMoves: readonly string[]
  readonly imageSymbol: string
  readonly paletteSymbol: string
  readonly tilemapSymbol: string
  readonly imagePath: string
  readonly palettePath: string
  readonly tilemapPath: string
  readonly paletteSource: 'png' | 'jasc'
  readonly sheetWidth: number
  readonly sheetHeight: number
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  readonly imageSharedWithIds: readonly number[]
  readonly paletteSharedWithIds: readonly number[]
  readonly tilemapSharedWithIds: readonly number[]
  readonly declaredBy: readonly string[]
}

export interface ProjectBattleBackgroundData {
  readonly target: ProjectBattleBackground
  readonly indices: Uint8Array
  readonly palette: Uint8Array
  readonly tilemap: Uint8Array
}

export interface BattleBackgroundGraphicsPlan {
  readonly kind: 'battle-background'
  readonly asset: 'sheet' | 'palette' | 'tilemap'
  readonly path: string
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
  readonly unchanged: boolean
  readonly changedUnits: number
  readonly target: ProjectBattleBackground
}

interface Declaration {
  readonly symbol: string
  readonly path: string
  readonly output: string
}

export function listProjectBattleBackgrounds(rootPath: string): readonly ProjectBattleBackground[] {
  const table = readText(rootPath, TABLE_PATH)
  const declarations = readDeclarations(readText(rootPath, GRAPHICS_PATH))
  const registry = loadSymbolRegistry(rootPath, { headers: ['battle_anim.h'] })
  const moveUsage = readMoveUsage(rootPath)
  const candidates: Omit<
    ProjectBattleBackground,
    'imageSharedWithIds' | 'paletteSharedWithIds' | 'tilemapSharedWithIds'
  >[] = []

  for (const [symbol, span] of readDesignatedArray(table, 'gBattleAnimBackgroundTable')) {
    const value = span.text.match(
      /\{\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\}/u
    )
    if (!value) continue
    const id = registry.values.get(symbol)
    if (id === undefined) throw new BattleBackgroundGraphicsError(`${symbol} has no numeric value`)
    const image = requireDeclaration(declarations, value[1])
    const palette = requireDeclaration(declarations, value[2])
    const tilemap = requireDeclaration(declarations, value[3])
    if (!image.path.endsWith('.png')) {
      throw new BattleBackgroundGraphicsError(`${image.symbol} does not name an indexed PNG`)
    }
    if (!tilemap.path.endsWith('.bin')) {
      throw new BattleBackgroundGraphicsError(`${tilemap.symbol} does not name a source tilemap`)
    }
    const png = readPng(rootPath, image.path)
    if (png.paletteSize < 16 || png.width % 8 !== 0 || png.height % 8 !== 0) {
      throw new BattleBackgroundGraphicsError(`${image.path} is not a whole-tile 16-colour sheet`)
    }
    const tilemapBytes = readBytes(rootPath, tilemap.path)
    if (tilemapBytes.length === 0 || tilemapBytes.length % (TILEMAP_WIDTH * 2) !== 0) {
      throw new BattleBackgroundGraphicsError(
        `${tilemap.path} is ${tilemapBytes.length} bytes, not whole 32-tile rows`
      )
    }
    const paletteSource = palette.path.endsWith('.png') ? 'png' : 'jasc'
    if (paletteSource === 'jasc') readJascPalette(rootPath, palette.path)
    candidates.push({
      id,
      symbol,
      label: labelFor(symbol),
      usedByMoves: moveUsage.get(symbol) ?? [],
      imageSymbol: image.symbol,
      paletteSymbol: palette.symbol,
      tilemapSymbol: tilemap.symbol,
      imagePath: image.path,
      palettePath: palette.path,
      tilemapPath: tilemap.path,
      paletteSource,
      sheetWidth: png.width,
      sheetHeight: png.height,
      tilemapWidth: TILEMAP_WIDTH,
      tilemapHeight: tilemapBytes.length / 2 / TILEMAP_WIDTH,
      declaredBy: [TABLE_PATH, GRAPHICS_PATH]
    })
  }

  const imageUsers = usersBy(candidates, (target) => target.imagePath)
  const paletteUsers = usersBy(candidates, (target) => target.palettePath)
  const tilemapUsers = usersBy(candidates, (target) => target.tilemapPath)
  return candidates
    .map((target) => ({
      ...target,
      imageSharedWithIds: imageUsers.get(target.imagePath) ?? [target.id],
      paletteSharedWithIds: paletteUsers.get(target.palettePath) ?? [target.id],
      tilemapSharedWithIds: tilemapUsers.get(target.tilemapPath) ?? [target.id]
    }))
    .sort((left, right) => left.id - right.id)
}

export function readProjectBattleBackground(
  rootPath: string,
  id: number | ProjectBattleBackground
): ProjectBattleBackgroundData {
  const target =
    typeof id === 'number'
      ? listProjectBattleBackgrounds(rootPath).find((candidate) => candidate.id === id)
      : id
  if (!target) throw new BattleBackgroundGraphicsError(`Battle background #${id} is not declared`)
  const png = readPng(rootPath, target.imagePath)
  const palette =
    target.paletteSource === 'png'
      ? paletteBytesFromPng(readPng(rootPath, target.palettePath))
      : readJascPalette(rootPath, target.palettePath)
  return {
    target,
    indices: png.indices,
    palette,
    tilemap: readBytes(rootPath, target.tilemapPath)
  }
}

export function planBattleBackgroundSheetWrite(
  rootPath: string,
  id: number,
  width: number,
  height: number,
  indices: Uint8Array
): BattleBackgroundGraphicsPlan {
  const data = readProjectBattleBackground(rootPath, id)
  if (width !== data.target.sheetWidth || height !== data.target.sheetHeight) {
    throw new BattleBackgroundGraphicsError(
      `${data.target.imagePath} is ${data.target.sheetWidth}×${data.target.sheetHeight}; ` +
        `the replacement is ${width}×${height}`
    )
  }
  if (indices.length !== width * height || indices.some((value) => value > 15)) {
    throw new BattleBackgroundGraphicsError('A replacement sheet needs one 0–15 index per pixel')
  }
  let changed = 0
  for (let at = 0; at < indices.length; at += 1) {
    if (indices[at] !== data.indices[at]) changed += 1
  }
  const path = join(rootPath, data.target.imagePath)
  const before = readBytesAbsolute(path)
  const after =
    changed === 0 ? before : rewriteIndexedPng(before, width, height, indices, undefined)
  return plan('sheet', data.target, path, before, after, changed)
}

export function planBattleBackgroundPaletteWrite(
  rootPath: string,
  id: number,
  palette: Uint8Array
): BattleBackgroundGraphicsPlan {
  const data = readProjectBattleBackground(rootPath, id)
  if (palette.length !== 32) {
    throw new BattleBackgroundGraphicsError(
      `A battle background palette is 32 bytes, not ${palette.length}`
    )
  }
  let changed = 0
  for (let slot = 0; slot < 16; slot += 1) {
    if (
      palette[slot * 2] !== data.palette[slot * 2] ||
      palette[slot * 2 + 1] !== data.palette[slot * 2 + 1]
    )
      changed += 1
  }
  const path = join(rootPath, data.target.palettePath)
  const before = readBytesAbsolute(path)
  const colors = Array.from(
    { length: 16 },
    (_, slot) => palette[slot * 2] | (palette[slot * 2 + 1] << 8)
  )
  const after =
    changed === 0
      ? before
      : data.target.paletteSource === 'png'
        ? rewriteIndexedPng(
            before,
            data.target.sheetWidth,
            data.target.sheetHeight,
            undefined,
            colors
          )
        : rewriteJascPalette(before, data.palette, palette)
  return plan('palette', data.target, path, before, after, changed)
}

export function planBattleBackgroundTilemapWrite(
  rootPath: string,
  id: number,
  tilemap: Uint8Array
): BattleBackgroundGraphicsPlan {
  const data = readProjectBattleBackground(rootPath, id)
  if (tilemap.length !== data.tilemap.length) {
    throw new BattleBackgroundGraphicsError(
      `${data.target.tilemapPath} is ${data.tilemap.length} bytes; the replacement is ${tilemap.length}`
    )
  }
  let changed = 0
  for (let at = 0; at < tilemap.length; at += 2) {
    if (tilemap[at] !== data.tilemap[at] || tilemap[at + 1] !== data.tilemap[at + 1]) changed += 1
  }
  const path = join(rootPath, data.target.tilemapPath)
  const before = readBytesAbsolute(path)
  return plan('tilemap', data.target, path, before, Uint8Array.from(tilemap), changed)
}

export function applyBattleBackgroundGraphicsWrite(plan: BattleBackgroundGraphicsPlan): void {
  if (plan.unchanged) return
  if (!sameBytes(readBytesAbsolute(plan.path), plan.before)) {
    throw new BattleBackgroundGraphicsError(`${plan.path} changed since this edit was prepared`)
  }
  writeFileSync(plan.path, Buffer.from(plan.after))
}

export function invertBattleBackgroundGraphicsWrite(
  plan: BattleBackgroundGraphicsPlan
): BattleBackgroundGraphicsPlan {
  return { ...plan, before: plan.after, after: plan.before, reason: `Undo — ${plan.reason}` }
}

function plan(
  asset: BattleBackgroundGraphicsPlan['asset'],
  target: ProjectBattleBackground,
  path: string,
  before: Uint8Array,
  after: Uint8Array,
  changedUnits: number
): BattleBackgroundGraphicsPlan {
  return {
    kind: 'battle-background',
    asset,
    target,
    path,
    before,
    after,
    reason: `Edit ${target.label} ${asset} — ${changedUnits} changed ${asset === 'palette' ? 'colours' : asset === 'tilemap' ? 'cells' : 'pixels'}`,
    unchanged: changedUnits === 0,
    changedUnits
  }
}

function readDeclarations(source: string): ReadonlyMap<string, Declaration> {
  const result = new Map<string, Declaration>()
  const pattern =
    /const\s+u(?:16|32)\s+([A-Za-z_]\w*)\s*\[\s*\]\s*=\s*INCGFX_U(?:16|32)\s*\(\s*"([^"]+)"\s*,\s*"([^"]+)"/gu
  for (const match of source.matchAll(pattern))
    result.set(match[1], { symbol: match[1], path: match[2], output: match[3] })
  return result
}

function requireDeclaration(
  declarations: ReadonlyMap<string, Declaration>,
  symbol: string
): Declaration {
  const found = declarations.get(symbol)
  if (!found)
    throw new BattleBackgroundGraphicsError(
      `${symbol} has no INCGFX declaration in ${GRAPHICS_PATH}`
    )
  return found
}

function usersBy<T extends { readonly id: number }>(
  rows: readonly T[],
  key: (row: T) => string
): Map<string, number[]> {
  const result = new Map<string, number[]>()
  for (const row of rows) {
    const value = key(row)
    const held = result.get(value)
    if (held) held.push(row.id)
    else result.set(value, [row.id])
  }
  return result
}

function readMoveUsage(rootPath: string): ReadonlyMap<string, readonly string[]> {
  let source = ''
  try {
    source = readText(rootPath, SCRIPT_PATH)
  } catch {
    return new Map()
  }
  const usage = new Map<string, string[]>()
  let move = ''
  for (const line of source.split(/\r?\n/u)) {
    const label = line.match(/^Move_([A-Z0-9_]+):/u)
    if (label) move = label[1].replaceAll('_', ' ')
    const bg = line.match(/\bfadetobg(?:fromset)?\s+(BG_[A-Z0-9_]+)/u)
    if (!bg || !move || move === 'COUNT') continue
    const held = usage.get(bg[1])
    if (held && !held.includes(move)) held.push(move)
    else if (!held) usage.set(bg[1], [move])
  }
  return usage
}

function labelFor(symbol: string): string {
  return symbol
    .replace(/^BG_/u, '')
    .split('_')
    .map((word) => word[0] + word.slice(1).toLowerCase())
    .join(' ')
}

function readPng(rootPath: string, relative: string): ReturnType<typeof decodeIndexedPng> {
  try {
    return decodeIndexedPng(readBytes(rootPath, relative))
  } catch (cause) {
    throw new BattleBackgroundGraphicsError(
      `${relative} could not be read: ${(cause as Error).message}`
    )
  }
}

function paletteBytesFromPng(png: ReturnType<typeof decodeIndexedPng>): Uint8Array {
  if (png.paletteSize < 16)
    throw new BattleBackgroundGraphicsError('A background palette needs 16 colours')
  const result = new Uint8Array(32)
  for (let slot = 0; slot < 16; slot += 1) {
    const at = slot * 4
    const color =
      (png.palette[at] >> 3) |
      ((png.palette[at + 1] >> 3) << 5) |
      ((png.palette[at + 2] >> 3) << 10)
    result[slot * 2] = color & 0xff
    result[slot * 2 + 1] = color >> 8
  }
  return result
}

function readJascPalette(rootPath: string, relative: string): Uint8Array {
  const lines = readText(rootPath, relative).split(/\r?\n/u)
  if (lines[0]?.trim() !== 'JASC-PAL' || Number(lines[2]) < 16)
    throw new BattleBackgroundGraphicsError(`${relative} is not a 16-colour JASC palette`)
  const result = new Uint8Array(32)
  for (let slot = 0; slot < 16; slot += 1) {
    const [red, green, blue] = (lines[slot + 3] ?? '').trim().split(/\s+/u).map(Number)
    if (![red, green, blue].every(Number.isInteger))
      throw new BattleBackgroundGraphicsError(`${relative} line ${slot + 4} is malformed`)
    const color = (red >> 3) | ((green >> 3) << 5) | ((blue >> 3) << 10)
    result[slot * 2] = color & 0xff
    result[slot * 2 + 1] = color >> 8
  }
  return result
}

function rewriteJascPalette(
  original: Uint8Array,
  before: Uint8Array,
  after: Uint8Array
): Uint8Array {
  const text = Buffer.from(original).toString('utf8')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)
  for (let slot = 0; slot < 16; slot += 1) {
    const held = before[slot * 2] | (before[slot * 2 + 1] << 8)
    const next = after[slot * 2] | (after[slot * 2 + 1] << 8)
    if (held === next) continue
    lines[slot + 3] =
      `${expand5(next & 31)} ${expand5((next >> 5) & 31)} ${expand5((next >> 10) & 31)}`
  }
  return new Uint8Array(Buffer.from(lines.join(newline), 'utf8'))
}

function readText(rootPath: string, relative: string): string {
  try {
    return readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    throw new BattleBackgroundGraphicsError(`${relative} is not readable`)
  }
}
function readBytes(rootPath: string, relative: string): Uint8Array {
  return readBytesAbsolute(join(rootPath, relative))
}
function readBytesAbsolute(path: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path))
  } catch {
    throw new BattleBackgroundGraphicsError(`${path} is not readable`)
  }
}
function expand5(value: number): number {
  return (value << 3) | (value >> 2)
}
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, at) => value === right[at])
}
