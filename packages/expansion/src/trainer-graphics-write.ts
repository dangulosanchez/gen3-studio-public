import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { readDesignatedArray } from './c-reader'
import { loadSymbolRegistry } from './symbols'

const DECLARATIONS = 'src/data/graphics/trainers.h'
const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

export class TrainerGraphicsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TrainerGraphicsError'
  }
}

export interface TrainerPortraitTarget {
  readonly id: number
  readonly constant: string
  readonly label: string
  readonly graphicsSymbol: string
  readonly paletteSymbol: string
  readonly path: string
  readonly palettePath: string
  readonly paletteSource: 'png' | 'jasc'
  readonly declaredBy: string
  readonly width: number
  readonly height: number
  readonly bitDepth: number
  readonly graphicsSharedWithIds: readonly number[]
  readonly paletteSharedWithIds: readonly number[]
}

export interface TrainerPortraitData {
  readonly target: TrainerPortraitTarget
  readonly indices: Uint8Array
  /** Sixteen BGR555 colours, in hardware order. */
  readonly colors: readonly number[]
}

export interface TrainerPortraitWritePlan {
  readonly kind: 'trainer-portrait'
  readonly path: string
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
  readonly unchanged: boolean
  readonly changedPixels: number
  readonly changedColors: number
  readonly target: TrainerPortraitTarget
}

export interface TrainerPortraitEdit {
  readonly indices?: Uint8Array
  readonly colors?: readonly number[]
}

interface Declaration {
  readonly symbol: string
  readonly path: string
  readonly output: string
}

/**
 * Every project trainer portrait with a concrete front-picture declaration.
 *
 * `TRAINER_PIC_POKEDUDE` and `TRAINER_PIC_OLD_MAN` deliberately do not appear:
 * they only declare back pictures. The source table is authoritative, so the
 * supported subset follows it instead of manufacturing blank front art.
 */
export function listTrainerPortraits(rootPath: string): readonly TrainerPortraitTarget[] {
  const source = readSource(rootPath)
  const declarations = readDeclarations(source)
  const registry = loadSymbolRegistry(rootPath, { headers: ['trainers.h'] })
  const candidates: Omit<
    TrainerPortraitTarget,
    'graphicsSharedWithIds' | 'paletteSharedWithIds'
  >[] = []

  for (const [constant, span] of readDesignatedArray(source, 'gTrainerPicInfo')) {
    const match = span.text.match(
      /\.frontPic\s*=\s*TRAINER_FRONT_PIC\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)/u
    )
    if (!match) continue
    const id = registry.values.get(constant)
    if (id === undefined) {
      throw new TrainerGraphicsError(`${constant} is used by gTrainerPicInfo but has no value`)
    }
    const graphic = declarations.get(match[1])
    const palette = declarations.get(match[2])
    if (!graphic) throw new TrainerGraphicsError(`${match[1]} has no INCGFX declaration`)
    if (!palette) throw new TrainerGraphicsError(`${match[2]} has no INCGFX declaration`)
    if (graphic.output !== '.4bpp.smol' && graphic.output !== '.4bpp.lz') {
      throw new TrainerGraphicsError(
        `${graphic.symbol} builds as ${graphic.output}, not a compressed 4bpp trainer picture`
      )
    }

    const png = readPng(rootPath, graphic.path)
    if (png.width % 8 !== 0 || png.height % 8 !== 0) {
      throw new TrainerGraphicsError(
        `${graphic.path} is ${png.width}×${png.height}; trainer art must be whole 8×8 tiles`
      )
    }
    if (png.paletteSize < 16) {
      throw new TrainerGraphicsError(
        `${graphic.path} declares ${png.paletteSize} palette entries; Sprite Studio needs 16`
      )
    }

    const paletteSource = palette.path.endsWith('.png') ? 'png' : 'jasc'
    if (paletteSource === 'jasc') readJasc(rootPath, palette.path)
    candidates.push({
      id,
      constant,
      label: labelFor(constant),
      graphicsSymbol: graphic.symbol,
      paletteSymbol: palette.symbol,
      path: graphic.path,
      palettePath: palette.path,
      paletteSource,
      declaredBy: DECLARATIONS,
      width: png.width,
      height: png.height,
      bitDepth: readBitDepth(rootPath, graphic.path)
    })
  }

  const graphicUsers = new Map<string, number[]>()
  const paletteUsers = new Map<string, number[]>()
  for (const target of candidates) {
    const graphics = graphicUsers.get(target.path)
    if (graphics) graphics.push(target.id)
    else graphicUsers.set(target.path, [target.id])
    const palettes = paletteUsers.get(target.palettePath)
    if (palettes) palettes.push(target.id)
    else paletteUsers.set(target.palettePath, [target.id])
  }
  return candidates
    .map((target) => ({
      ...target,
      graphicsSharedWithIds: graphicUsers.get(target.path) ?? [target.id],
      paletteSharedWithIds: paletteUsers.get(target.palettePath) ?? [target.id]
    }))
    .sort((left, right) => left.id - right.id)
}

export function readTrainerPortrait(
  rootPath: string,
  id: number | TrainerPortraitTarget
): TrainerPortraitData {
  const target = typeof id === 'number' ? requireTarget(rootPath, id) : id
  const png = readPng(rootPath, target.path)
  const colors =
    target.paletteSource === 'png'
      ? colorsFromPng(readPng(rootPath, target.palettePath))
      : colorsFromJasc(readJasc(rootPath, target.palettePath))
  return { target, indices: png.indices, colors }
}

/** Plans the one or two authoritative files behind a portrait as one logical edit. */
export function planTrainerPortraitWrite(
  rootPath: string,
  id: number,
  edit: TrainerPortraitEdit
): readonly TrainerPortraitWritePlan[] {
  const current = readTrainerPortrait(rootPath, id)
  const target = current.target
  if (!edit.indices && !edit.colors) {
    throw new TrainerGraphicsError('A trainer portrait edit must change pixels, colours, or both')
  }

  if (edit.indices && edit.indices.length !== target.width * target.height) {
    throw new TrainerGraphicsError(
      `${target.path} is ${target.width}×${target.height} and needs ` +
        `${target.width * target.height} indices, not ${edit.indices.length}`
    )
  }
  if (edit.indices) {
    const bad = edit.indices.findIndex((value) => value > 15)
    if (bad >= 0) {
      throw new TrainerGraphicsError(
        `Pixel ${bad} uses palette index ${edit.indices[bad]}, above 15`
      )
    }
  }
  if (edit.colors && edit.colors.length !== 16) {
    throw new TrainerGraphicsError(`A trainer palette has 16 colours, not ${edit.colors.length}`)
  }
  if (edit.colors) {
    const bad = edit.colors.findIndex(
      (color) => !Number.isInteger(color) || color < 0 || color > 0x7fff
    )
    if (bad >= 0) throw new TrainerGraphicsError(`Palette slot ${bad} is not a BGR555 colour`)
  }

  let changedPixels = 0
  if (edit.indices) {
    for (let at = 0; at < current.indices.length; at += 1) {
      if (edit.indices[at] !== current.indices[at]) changedPixels += 1
    }
  }
  let changedColors = 0
  if (edit.colors) {
    for (let at = 0; at < 16; at += 1) {
      if (edit.colors[at] !== current.colors[at]) changedColors += 1
    }
  }

  const plans: TrainerPortraitWritePlan[] = []
  const graphicsPath = join(rootPath, target.path)
  const palettePath = join(rootPath, target.palettePath)
  const sameFile = graphicsPath === palettePath

  if (sameFile) {
    const before = new Uint8Array(readFileSync(graphicsPath))
    const after = rewriteIndexedPng(
      before,
      target.width,
      target.height,
      changedPixels > 0 ? edit.indices : undefined,
      changedColors > 0 ? edit.colors : undefined
    )
    plans.push(makePlan(target, graphicsPath, before, after, changedPixels, changedColors))
    return plans
  }

  if (edit.indices) {
    const before = new Uint8Array(readFileSync(graphicsPath))
    const after =
      changedPixels === 0
        ? before
        : rewriteIndexedPng(before, target.width, target.height, edit.indices, undefined)
    plans.push(makePlan(target, graphicsPath, before, after, changedPixels, 0))
  }
  if (edit.colors) {
    const before = new Uint8Array(readFileSync(palettePath))
    const after =
      changedColors === 0
        ? before
        : target.paletteSource === 'png'
          ? rewriteIndexedPng(before, target.width, target.height, undefined, edit.colors)
          : rewriteJasc(before, current.colors, edit.colors)
    plans.push(makePlan(target, palettePath, before, after, 0, changedColors))
  }
  return plans
}

export function applyTrainerPortraitWrite(plan: TrainerPortraitWritePlan): void {
  if (plan.unchanged) return
  const current = new Uint8Array(readFileSync(plan.path))
  if (!sameBytes(current, plan.before)) {
    throw new TrainerGraphicsError(
      `${plan.path} changed since this portrait edit was planned; reopen it and try again`
    )
  }
  writeFileSync(plan.path, Buffer.from(plan.after))
}

export function invertTrainerPortraitWrite(
  plan: TrainerPortraitWritePlan
): TrainerPortraitWritePlan {
  return {
    ...plan,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`
  }
}

function makePlan(
  target: TrainerPortraitTarget,
  path: string,
  before: Uint8Array,
  after: Uint8Array,
  changedPixels: number,
  changedColors: number
): TrainerPortraitWritePlan {
  const parts = [
    changedPixels > 0 ? `${changedPixels} pixel${changedPixels === 1 ? '' : 's'}` : '',
    changedColors > 0 ? `${changedColors} colour${changedColors === 1 ? '' : 's'}` : ''
  ].filter(Boolean)
  return {
    kind: 'trainer-portrait',
    path,
    before,
    after,
    reason: `Edit ${target.label}${parts.length > 0 ? ` — ${parts.join(', ')}` : ''}`,
    unchanged: sameBytes(before, after),
    changedPixels,
    changedColors,
    target
  }
}

function requireTarget(rootPath: string, id: number): TrainerPortraitTarget {
  const target = listTrainerPortraits(rootPath).find((candidate) => candidate.id === id)
  if (!target)
    throw new TrainerGraphicsError(`Trainer portrait #${id} is not declared by the project`)
  return target
}

function readSource(rootPath: string): string {
  try {
    return readFileSync(join(rootPath, DECLARATIONS), 'utf8')
  } catch {
    throw new TrainerGraphicsError(`${DECLARATIONS} is not readable`)
  }
}

function readDeclarations(source: string): ReadonlyMap<string, Declaration> {
  const declarations = new Map<string, Declaration>()
  const pattern =
    /const\s+u(?:16|32)\s+([A-Za-z_]\w*)\s*\[\s*\]\s*=\s*INCGFX_U(?:16|32)\s*\(\s*"([^"]+)"\s*,\s*"([^"]+)"/gu
  for (const match of source.matchAll(pattern)) {
    declarations.set(match[1], { symbol: match[1], path: match[2], output: match[3] })
  }
  return declarations
}

function labelFor(constant: string): string {
  return constant
    .replace(/^TRAINER_PIC_/u, '')
    .split('_')
    .map((word) =>
      word === 'FRLG' || word === 'RS' ? word : word[0] + word.slice(1).toLowerCase()
    )
    .join(' ')
}

function readPng(rootPath: string, relative: string): ReturnType<typeof decodeIndexedPng> {
  try {
    return decodeIndexedPng(new Uint8Array(readFileSync(join(rootPath, relative))))
  } catch (cause) {
    throw new TrainerGraphicsError(`${relative} could not be read: ${(cause as Error).message}`)
  }
}

function readBitDepth(rootPath: string, relative: string): number {
  const bytes = new Uint8Array(readFileSync(join(rootPath, relative)))
  return bytes.length > 24 ? bytes[24] : 0
}

function colorsFromPng(png: ReturnType<typeof decodeIndexedPng>): number[] {
  if (png.paletteSize < 16) throw new TrainerGraphicsError('A trainer palette needs 16 colours')
  return Array.from({ length: 16 }, (_, slot) => {
    const at = slot * 4
    return (
      (png.palette[at] >> 3) |
      ((png.palette[at + 1] >> 3) << 5) |
      ((png.palette[at + 2] >> 3) << 10)
    )
  })
}

function readJasc(rootPath: string, relative: string): readonly [number, number, number][] {
  let text: string
  try {
    text = readFileSync(join(rootPath, relative), 'utf8')
  } catch {
    throw new TrainerGraphicsError(`${relative} is declared but not in the project`)
  }
  const lines = text.split(/\r?\n/u)
  if (lines[0]?.trim() !== 'JASC-PAL' || Number.parseInt(lines[2] ?? '', 10) < 16) {
    throw new TrainerGraphicsError(`${relative} is not a 16-colour JASC palette`)
  }
  return Array.from({ length: 16 }, (_, slot) => {
    const values = (lines[3 + slot] ?? '').trim().split(/\s+/u).map(Number)
    if (values.length !== 3 || values.some((value) => !Number.isInteger(value))) {
      throw new TrainerGraphicsError(`${relative} palette line ${slot + 4} is malformed`)
    }
    return [values[0], values[1], values[2]]
  })
}

function colorsFromJasc(colors: readonly [number, number, number][]): number[] {
  return colors
    .slice(0, 16)
    .map(([red, green, blue]) => (red >> 3) | ((green >> 3) << 5) | ((blue >> 3) << 10))
}

function rewriteJasc(
  original: Uint8Array,
  before: readonly number[],
  after: readonly number[]
): Uint8Array {
  const text = Buffer.from(original).toString('utf8')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(newline)
  for (let slot = 0; slot < 16; slot += 1) {
    if (before[slot] === after[slot]) continue
    const color = after[slot]
    lines[3 + slot] =
      `${expand5(color & 31)} ${expand5((color >> 5) & 31)} ${expand5((color >> 10) & 31)}`
  }
  return new Uint8Array(Buffer.from(lines.join(newline), 'utf8'))
}

export function rewriteIndexedPng(
  original: Uint8Array,
  width: number,
  height: number,
  indices?: Uint8Array,
  colors?: readonly number[]
): Uint8Array {
  if (!indices && !colors) return original
  const bitDepth = original[24]
  const replacementIdat = indices ? encodeRows(indices, width, height, bitDepth) : null
  const parts: Uint8Array[] = [PNG_SIGNATURE]
  let offset = PNG_SIGNATURE.length
  let wroteIdat = false
  let wrotePalette = false

  while (offset + 12 <= original.length) {
    const view = new DataView(original.buffer, original.byteOffset + offset, 8)
    const length = view.getUint32(0, false)
    const end = offset + 12 + length
    if (end > original.length) throw new TrainerGraphicsError('PNG chunk runs past the file')
    const type = String.fromCharCode(...original.subarray(offset + 4, offset + 8))
    if (type === 'IDAT' && replacementIdat) {
      if (!wroteIdat) parts.push(chunk('IDAT', replacementIdat))
      wroteIdat = true
    } else if (type === 'PLTE' && colors) {
      const palette = Uint8Array.from(original.subarray(offset + 8, offset + 8 + length))
      if (palette.length < 48)
        throw new TrainerGraphicsError('PNG palette has fewer than 16 entries')
      for (let slot = 0; slot < 16; slot += 1) {
        const color = colors[slot]
        palette[slot * 3] = expand5(color & 31)
        palette[slot * 3 + 1] = expand5((color >> 5) & 31)
        palette[slot * 3 + 2] = expand5((color >> 10) & 31)
      }
      parts.push(chunk('PLTE', palette))
      wrotePalette = true
    } else {
      parts.push(original.subarray(offset, end))
    }
    offset = end
  }
  if (replacementIdat && !wroteIdat) throw new TrainerGraphicsError('PNG has no IDAT chunk')
  if (colors && !wrotePalette) throw new TrainerGraphicsError('PNG has no PLTE chunk')
  return concatenate(parts)
}

function encodeRows(indices: Uint8Array, width: number, height: number, depth: number): Uint8Array {
  if (![1, 2, 4, 8].includes(depth))
    throw new TrainerGraphicsError(`PNG bit depth ${depth} is unsupported`)
  const perByte = 8 / depth
  const rowBytes = Math.ceil(width / perByte)
  const raw = new Uint8Array(height * (rowBytes + 1))
  for (let y = 0; y < height; y += 1) {
    const row = y * (rowBytes + 1)
    for (let x = 0; x < width; x += 1) {
      const value = indices[y * width + x]
      if (value >= 1 << depth)
        throw new TrainerGraphicsError(`Palette index ${value} does not fit ${depth}bpp`)
      const shift = 8 - depth - (x % perByte) * depth
      raw[row + 1 + Math.floor(x / perByte)] |= value << shift
    }
  }
  return new Uint8Array(deflateSync(Buffer.from(raw)))
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 12)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  for (let at = 0; at < 4; at += 1) out[4 + at] = type.charCodeAt(at)
  out.set(data, 8)
  view.setUint32(data.length + 8, crc32(out.subarray(4, data.length + 8)), false)
  return out
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    result.set(part, at)
    at += part.length
  }
  return result
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}

function expand5(value: number): number {
  return (value << 3) | (value >> 2)
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  return left.every((value, at) => value === right[at])
}
