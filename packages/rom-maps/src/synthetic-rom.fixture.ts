import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { encodeGen3Text } from '@gen3/rom-text'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { MAP_HEADER_SIZE } from './map-header'
import { MAP_LAYOUT_SIZE } from './map-layout'
import type { MapProfileDefinition, RootTable } from './map-profile'

export interface SyntheticEmeraldRom {
  readonly bytes: Uint8Array
  readonly rom: RomImage
  readonly space: GbaAddressSpace
  readonly layoutCount: number
  /** Offset of the map group pointer table, for tests that corrupt it. */
  readonly groupsOffset: number
}

/**
 * A ROM shaped the way the Emerald profile claims, filled with synthetic data.
 *
 * Contains no copyrighted bytes: every structure is generated. This exercises
 * traversal and codec logic, while the opt-in ROM suite checks that the
 * addresses themselves are right.
 *
 * Field values are derived from each map's position so a test can predict them
 * without the fixture having to return a parallel table of expectations.
 */
export function buildSyntheticEmeraldRom(
  profile: MapProfileDefinition = EMERALD_US_MAP_PROFILE
): SyntheticEmeraldRom {
  const bytes = new Uint8Array(profile.identity.expectedRomSize as number)
  const view = new DataView(bytes.buffer)
  const space = new GbaAddressSpace(bytes.byteLength)

  let cursor = 0x600000
  const allocate = (size: number): number => {
    const offset = cursor
    cursor += size + (size % 4 === 0 ? 0 : 4 - (size % 4))
    return offset
  }

  /**
   * Places a root table and writes its address into every literal-pool site,
   * the way a real ROM stores it. Readers resolve through those sites, so a
   * fixture that skipped this would not exercise the real path.
   */
  const anchorRoot = (root: RootTable, offset?: number): number => {
    const target = offset ?? space.toOffset(root.baselineAddress)
    for (const site of root.referenceSites) view.setUint32(site, space.toPointer(target), true)
    return target
  }

  // One shared block every layout points its border, grid, and tilesets at.
  const filler = allocate(0x40)

  const layoutsRoot = profile.roots.mapLayouts
  const layoutCount = layoutsRoot.entryCount ?? Math.floor(layoutsRoot.byteLength / 4)
  const layoutsOffset = anchorRoot(layoutsRoot)

  for (let index = 0; index < layoutCount; index += 1) {
    const layoutOffset = allocate(MAP_LAYOUT_SIZE)
    view.setInt32(layoutOffset + 0x00, syntheticWidth(index), true)
    view.setInt32(layoutOffset + 0x04, syntheticHeight(index), true)
    view.setUint32(layoutOffset + 0x08, space.toPointer(filler), true)
    view.setUint32(layoutOffset + 0x0c, space.toPointer(filler), true)
    view.setUint32(layoutOffset + 0x10, space.toPointer(filler), true)
    view.setUint32(layoutOffset + 0x14, space.toPointer(filler), true)
    view.setUint32(layoutsOffset + index * 4, space.toPointer(layoutOffset), true)
  }

  const regionRoot = profile.roots.regionMapEntries
  const sectionStride = regionRoot.entryStride ?? 8
  const sectionCount = regionRoot.entryCount ?? Math.floor(regionRoot.byteLength / sectionStride)
  const regionOffset = anchorRoot(regionRoot)

  for (let id = 0; id < sectionCount; id += 1) {
    const encoded = encodeGen3Text(syntheticSectionName(id))
    const nameOffset = allocate(encoded.byteLength)
    bytes.set(encoded, nameOffset)
    bytes[regionOffset + id * sectionStride] = id % 32
    bytes[regionOffset + id * sectionStride + 1] = id % 16
    bytes[regionOffset + id * sectionStride + 2] = 1
    bytes[regionOffset + id * sectionStride + 3] = 1
    view.setUint32(regionOffset + id * sectionStride + 4, space.toPointer(nameOffset), true)
  }

  const shape = profile.regionMap

  const regionTiles = new Uint8Array(shape.tileCount * 64)
  for (let tile = 0; tile < shape.tileCount; tile += 1) {
    regionTiles.fill(syntheticRegionPixel(tile), tile * 64, tile * 64 + 64)
  }
  writeStream(bytes, profile.roots.regionMapTiles, anchorRoot, lz77Fixture(regionTiles))

  const regionTilemap = new Uint8Array(shape.tilemapWidth * shape.tilemapHeight)
  for (let row = 0; row < shape.tilemapHeight; row += 1) {
    regionTilemap.fill(
      row % shape.tileCount,
      row * shape.tilemapWidth,
      (row + 1) * shape.tilemapWidth
    )
  }
  writeStream(bytes, profile.roots.regionMapTilemap, anchorRoot, lz77Fixture(regionTilemap))

  const paletteRoot = profile.roots.regionMapPalette
  const paletteOffset = anchorRoot(paletteRoot)
  for (let color = 0; color < (paletteRoot.entryCount ?? 0); color += 1) {
    view.setUint16(paletteOffset + color * 2, syntheticRegionColor(color), true)
  }

  const layoutOffset = anchorRoot(profile.roots.regionMapSectionLayout)
  for (let y = 0; y < shape.layoutHeight; y += 1) {
    for (let x = 0; x < shape.layoutWidth; x += 1) {
      bytes[layoutOffset + y * shape.layoutWidth + x] = syntheticSectionLayoutId(x, y)
    }
  }

  const groupsOffset = anchorRoot(profile.roots.mapGroups)
  let flatIndex = 0

  for (const group of profile.mapGroups) {
    const arrayOffset = allocate(group.mapCount * 4)
    view.setUint32(groupsOffset + group.index * 4, space.toPointer(arrayOffset), true)

    for (let mapNumber = 0; mapNumber < group.mapCount; mapNumber += 1) {
      const headerOffset = allocate(MAP_HEADER_SIZE)
      const layoutIndex = flatIndex % layoutCount

      view.setUint32(
        headerOffset + 0x00,
        view.getUint32(layoutsOffset + layoutIndex * 4, true),
        true
      )
      view.setUint32(headerOffset + 0x04, space.toPointer(filler), true)
      view.setUint32(headerOffset + 0x08, space.toPointer(filler), true)
      view.setUint32(headerOffset + 0x0c, space.toPointer(filler), true)
      view.setUint16(headerOffset + 0x10, syntheticMusic(flatIndex), true)
      // Stored one-based, which is what layoutForMap has to undo.
      view.setUint16(headerOffset + 0x12, layoutIndex + 1, true)
      bytes[headerOffset + 0x14] = group.index
      bytes[headerOffset + 0x15] = 0
      bytes[headerOffset + 0x16] = 0
      bytes[headerOffset + 0x17] = 0
      bytes[headerOffset + 0x1a] = syntheticFlags(flatIndex)
      bytes[headerOffset + 0x1b] = 0

      view.setUint32(arrayOffset + mapNumber * 4, space.toPointer(headerOffset), true)
      flatIndex += 1
    }
  }

  return { bytes, rom: RomImage.from(bytes), space, layoutCount, groupsOffset }
}

export function syntheticWidth(layoutIndex: number): number {
  return 10 + (layoutIndex % 20)
}

export function syntheticHeight(layoutIndex: number): number {
  return 12 + (layoutIndex % 15)
}

export function syntheticMusic(flatIndex: number): number {
  return 350 + (flatIndex % 40)
}

export function syntheticFlags(flatIndex: number): number {
  return flatIndex % 16
}

export function syntheticSectionName(id: number): string {
  return `SECTION ${id}`
}

/** The 8bpp pixel value filling synthetic region map tile `tile`. */
export function syntheticRegionPixel(tile: number): number {
  return 112 + (tile % 32)
}

/** The BGR555 colour at synthetic region map palette slot `color`. */
export function syntheticRegionColor(color: number): number {
  return ((color << 10) | (color << 5) | color) & 0x7fff
}

/** The MAPSEC id at synthetic layout cell (x, y); the top row is empty. */
export function syntheticSectionLayoutId(x: number, y: number): number {
  return y === 0 ? 0xd5 : (x + y * 3) % 213
}

/** Writes an LZ77 stream at a root's baseline, refusing to overrun its span. */
function writeStream(
  bytes: Uint8Array,
  root: RootTable,
  anchorRoot: (root: RootTable) => number,
  stream: Uint8Array
): void {
  if (stream.byteLength > root.byteLength) {
    throw new Error(`Synthetic ${root.symbol} stream overruns its ${root.byteLength}-byte span`)
  }
  bytes.set(stream, anchorRoot(root))
}

/**
 * A valid LZ77 stream for fixture data.
 *
 * Emits literals, collapsing runs of a repeated byte into displacement-zero
 * back-references — enough compression for the synthetic region map blobs to
 * fit the spans the vanilla streams occupy, without a real encoder.
 */
function lz77Fixture(data: Uint8Array): Uint8Array {
  interface Token {
    readonly reference: boolean
    readonly bytes: readonly number[]
  }

  const tokens: Token[] = []
  let index = 0

  while (index < data.length) {
    if (index > 0 && data[index] === data[index - 1]) {
      let length = 1
      while (length < 18 && index + length < data.length && data[index + length] === data[index]) {
        length += 1
      }
      if (length >= 3) {
        tokens.push({ reference: true, bytes: [(length - 3) << 4, 0] })
        index += length
        continue
      }
    }
    tokens.push({ reference: false, bytes: [data[index]] })
    index += 1
  }

  const out = [0x10, data.length & 0xff, (data.length >>> 8) & 0xff, (data.length >>> 16) & 0xff]
  for (let group = 0; group < tokens.length; group += 8) {
    const slice = tokens.slice(group, group + 8)
    let flags = 0
    slice.forEach((token, bit) => {
      if (token.reference) flags |= 0x80 >>> bit
    })
    out.push(flags)
    for (const token of slice) out.push(...token.bytes)
  }
  return new Uint8Array(out)
}
