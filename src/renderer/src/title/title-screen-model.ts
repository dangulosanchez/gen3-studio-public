import type {
  TitleScreenAssetId,
  TitleScreenAssetPayload,
  TitleScreenEditRequest,
  TitleScreenPaletteId,
  TitleScreenPalettePayload,
  TitleScreenPayload
} from '@gen3/contracts'

export type TitleScreenEdit = TitleScreenEditRequest['edits'][number]

export interface MaterializedTitleAsset extends TitleScreenAssetPayload {
  readonly tiles: Uint8Array
  readonly tilemap: Uint8Array | null
}

export interface MaterializedTitlePalette extends TitleScreenPalettePayload {
  readonly colors: Uint8Array
}

export interface MaterializedTitleScreen {
  readonly assets: ReadonlyMap<TitleScreenAssetId, MaterializedTitleAsset>
  readonly palettes: ReadonlyMap<TitleScreenPaletteId, MaterializedTitlePalette>
}

export interface TextTilemapEntry {
  readonly tileId: number
  readonly palette: number
  readonly flipHorizontal: boolean
  readonly flipVertical: boolean
}

export interface TilemapClipboard {
  readonly width: number
  readonly height: number
  readonly entries: Uint16Array
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let start = 0; start < bytes.length; start += chunk) {
    binary += String.fromCharCode(...bytes.subarray(start, start + chunk))
  }
  return btoa(binary)
}

export function colorsFromBytes(bytes: Uint8Array): Uint16Array {
  const colors = new Uint16Array(Math.floor(bytes.length / 2))
  for (let index = 0; index < colors.length; index += 1) {
    colors[index] = bytes[index * 2] | (bytes[index * 2 + 1] << 8)
  }
  return colors
}

export function colorsToBytes(colors: ArrayLike<number>): Uint8Array {
  const bytes = new Uint8Array(colors.length * 2)
  for (let index = 0; index < colors.length; index += 1) {
    bytes[index * 2] = colors[index] & 0xff
    bytes[index * 2 + 1] = (colors[index] >>> 8) & 0xff
  }
  return bytes
}

export function decodeTextTilemapEntry(entry: number): TextTilemapEntry {
  return {
    tileId: entry & 0x03ff,
    flipHorizontal: (entry & 0x0400) !== 0,
    flipVertical: (entry & 0x0800) !== 0,
    palette: (entry >>> 12) & 0x0f
  }
}

export function encodeTextTilemapEntry(entry: TextTilemapEntry): number {
  return (
    (entry.tileId & 0x03ff) |
    (entry.flipHorizontal ? 0x0400 : 0) |
    (entry.flipVertical ? 0x0800 : 0) |
    ((entry.palette & 0x0f) << 12)
  )
}

export function tilemapEntries(asset: MaterializedTitleAsset): Uint16Array {
  const count = asset.tilemapWidth * asset.tilemapHeight
  const entries = new Uint16Array(count)
  if (!asset.tilemap) return entries

  if (asset.kind === 'affine-bg') {
    for (let index = 0; index < count; index += 1) entries[index] = asset.tilemap[index] ?? 0
    return entries
  }

  for (let index = 0; index < count; index += 1) {
    const at = index * 2
    entries[index] = (asset.tilemap[at] ?? 0) | ((asset.tilemap[at + 1] ?? 0) << 8)
  }
  return entries
}

export function tilePixels(asset: MaterializedTitleAsset, tileId: number): number[] {
  const pixels = new Array<number>(64).fill(0)
  if (tileId < 0 || tileId >= asset.tileCount) return pixels

  if (asset.bitsPerPixel === 8) {
    const start = tileId * 64
    for (let index = 0; index < 64; index += 1) pixels[index] = asset.tiles[start + index] ?? 0
    return pixels
  }

  const start = tileId * 32
  for (let index = 0; index < 64; index += 1) {
    const packed = asset.tiles[start + (index >>> 1)] ?? 0
    pixels[index] = index & 1 ? packed >>> 4 : packed & 0x0f
  }
  return pixels
}

export function materializeTitleScreen(
  payload: TitleScreenPayload,
  edits: readonly TitleScreenEdit[]
): MaterializedTitleScreen {
  const palettes = new Map<TitleScreenPaletteId, MaterializedTitlePalette>()
  for (const palette of payload.palettes) {
    palettes.set(palette.id, { ...palette, colors: fromBase64(palette.colorsBase64) })
  }

  const assets = new Map<TitleScreenAssetId, MaterializedTitleAsset>()
  for (const asset of payload.assets) {
    assets.set(asset.id, {
      ...asset,
      tiles: fromBase64(asset.tilesBase64),
      tilemap: asset.tilemapBase64 === null ? null : fromBase64(asset.tilemapBase64)
    })
  }

  for (const edit of edits) {
    if (edit.kind === 'palette-colour') {
      const palette = palettes.get(edit.paletteId)
      if (!palette || edit.index >= palette.colorCount) continue
      const colors = palette.colors.slice()
      colors[edit.index * 2] = edit.color & 0xff
      colors[edit.index * 2 + 1] = (edit.color >>> 8) & 0xff
      palettes.set(edit.paletteId, { ...palette, colors })
      continue
    }

    const asset = assets.get(edit.assetId)
    if (!asset) continue

    if (edit.kind === 'replace-asset') {
      const tiles = fromBase64(edit.tilesBase64)
      const bytesPerTile = asset.bitsPerPixel === 4 ? 32 : 64
      assets.set(edit.assetId, {
        ...asset,
        tileCount: Math.floor(tiles.length / bytesPerTile),
        tiles,
        tilemap: edit.tilemapBase64 === null ? null : fromBase64(edit.tilemapBase64)
      })
      if (edit.paletteBase64 !== null) {
        const palette = palettes.get(asset.paletteId)
        if (palette) {
          palettes.set(asset.paletteId, {
            ...palette,
            colors: fromBase64(edit.paletteBase64)
          })
        }
      }
      continue
    }

    if (edit.kind === 'tile-pixel') {
      const tiles = asset.tiles.slice()
      if (asset.bitsPerPixel === 8) {
        const at = edit.tileId * 64 + edit.y * 8 + edit.x
        if (at < tiles.length) tiles[at] = edit.paletteIndex & 0xff
      } else {
        const pixel = edit.y * 8 + edit.x
        const at = edit.tileId * 32 + (pixel >>> 1)
        if (at < tiles.length) {
          const value = edit.paletteIndex & 0x0f
          tiles[at] = pixel & 1 ? (tiles[at] & 0x0f) | (value << 4) : (tiles[at] & 0xf0) | value
        }
      }
      assets.set(edit.assetId, { ...asset, tiles })
      continue
    }

    if (!asset.tilemap) continue
    const tilemap = asset.tilemap.slice()
    const index = edit.y * asset.tilemapWidth + edit.x
    if (asset.kind === 'affine-bg') {
      if (index < tilemap.length) tilemap[index] = edit.entry & 0xff
    } else {
      const at = index * 2
      if (at + 1 < tilemap.length) {
        tilemap[at] = edit.entry & 0xff
        tilemap[at + 1] = (edit.entry >>> 8) & 0xff
      }
    }
    assets.set(edit.assetId, { ...asset, tilemap })
  }

  return { assets, palettes }
}

function editKey(edit: TitleScreenEdit): string {
  switch (edit.kind) {
    case 'tile-pixel':
      return `pixel:${edit.assetId}:${edit.tileId}:${edit.x}:${edit.y}`
    case 'tilemap-cell':
      return `cell:${edit.assetId}:${edit.x}:${edit.y}`
    case 'palette-colour':
      return `color:${edit.paletteId}:${edit.index}`
    case 'replace-asset':
      return `replace:${edit.assetId}`
  }
}

/** Replaces an older semantic edit to the same address while preserving batch order. */
export function upsertTitleEdits(
  current: readonly TitleScreenEdit[],
  incoming: readonly TitleScreenEdit[]
): TitleScreenEdit[] {
  if (incoming.length === 0) return [...current]
  const keys = new Set(incoming.map(editKey))
  return [...current.filter((edit) => !keys.has(editKey(edit))), ...incoming]
}

/**
 * Makes a whole-asset replacement the new base for that asset.
 *
 * Earlier pixel/cell edits would otherwise be applied before the replacement
 * and disappear. Palette edits are also removed when the replacement carries
 * the complete shared palette, because that complete byte array supersedes them.
 */
export function appendAssetReplacement(
  current: readonly TitleScreenEdit[],
  asset: TitleScreenAssetPayload,
  replacement: Extract<TitleScreenEdit, { kind: 'replace-asset' }>
): TitleScreenEdit[] {
  const filtered = current.filter((edit) => {
    if (edit.kind === 'palette-colour') {
      return replacement.paletteBase64 === null || edit.paletteId !== asset.paletteId
    }
    return edit.assetId !== asset.id
  })
  return [...filtered, replacement]
}

export function hasAssetEdits(edits: readonly TitleScreenEdit[], id: TitleScreenAssetId): boolean {
  return edits.some((edit) => edit.kind !== 'palette-colour' && edit.assetId === id)
}

export function hasPaletteEdits(
  edits: readonly TitleScreenEdit[],
  id: TitleScreenPaletteId
): boolean {
  return edits.some((edit) => edit.kind === 'palette-colour' && edit.paletteId === id)
}

export function rectangleCells(
  width: number,
  height: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number
): number[] {
  const left = Math.max(0, Math.min(startX, endX))
  const right = Math.min(width - 1, Math.max(startX, endX))
  const top = Math.max(0, Math.min(startY, endY))
  const bottom = Math.min(height - 1, Math.max(startY, endY))
  const cells: number[] = []
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) cells.push(y * width + x)
  }
  return cells
}

export function floodCells(
  entries: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
  replacement: number
): number[] {
  if (x < 0 || y < 0 || x >= width || y >= height) return []
  const target = entries[y * width + x]
  if (target === replacement) return []

  const visited = new Uint8Array(width * height)
  const queue = [y * width + x]
  const cells: number[] = []
  visited[queue[0]] = 1

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const index = queue[cursor]
    if (entries[index] !== target) continue
    cells.push(index)
    const cellX = index % width
    const cellY = Math.floor(index / width)
    const neighbours = [
      cellX > 0 ? index - 1 : -1,
      cellX + 1 < width ? index + 1 : -1,
      cellY > 0 ? index - width : -1,
      cellY + 1 < height ? index + width : -1
    ]
    for (const neighbour of neighbours) {
      if (neighbour >= 0 && !visited[neighbour]) {
        visited[neighbour] = 1
        queue.push(neighbour)
      }
    }
  }
  return cells
}

export function copyTilemapRegion(
  entries: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number
): TilemapClipboard {
  const left = Math.max(0, Math.min(startX, endX))
  const right = Math.min(mapWidth - 1, Math.max(startX, endX))
  const top = Math.max(0, Math.min(startY, endY))
  const bottom = Math.min(mapHeight - 1, Math.max(startY, endY))
  const width = Math.max(0, right - left + 1)
  const height = Math.max(0, bottom - top + 1)
  const copied = new Uint16Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      copied[y * width + x] = entries[(top + y) * mapWidth + left + x] ?? 0
    }
  }
  return { width, height, entries: copied }
}

export function stampTilemapRegion(
  clipboard: TilemapClipboard,
  mapWidth: number,
  mapHeight: number,
  originX: number,
  originY: number
): { readonly index: number; readonly entry: number }[] {
  const stamped: { index: number; entry: number }[] = []
  for (let y = 0; y < clipboard.height; y += 1) {
    for (let x = 0; x < clipboard.width; x += 1) {
      const mapX = originX + x
      const mapY = originY + y
      if (mapX < 0 || mapY < 0 || mapX >= mapWidth || mapY >= mapHeight) continue
      stamped.push({
        index: mapY * mapWidth + mapX,
        entry: clipboard.entries[y * clipboard.width + x]
      })
    }
  }
  return stamped
}

export function tilemapCellEdits(
  asset: MaterializedTitleAsset,
  cells: readonly { readonly index: number; readonly entry: number }[]
): TitleScreenEdit[] {
  return cells.map(({ index, entry }) => ({
    kind: 'tilemap-cell' as const,
    assetId: asset.id,
    x: index % asset.tilemapWidth,
    y: Math.floor(index / asset.tilemapWidth),
    entry
  }))
}
