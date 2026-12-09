import { compressGbaLz77 } from '@gen3/gba-graphics/lz77'
import { RomImage } from '@gen3/rom-core'
import type { TitleScreenProfileDefinition, TitleScreenRoot } from './profile'
import {
  TITLE_SCREEN_ASSET_IDS,
  TITLE_SCREEN_PALETTE_IDS,
  TITLE_SCREEN_TILEMAP_IDS
} from './profile'
import { EMERALD_US_TITLE_SCREEN_PROFILE } from './emerald-us'

export interface SyntheticTitleRom {
  readonly bytes: Uint8Array
  readonly rom: RomImage
}

export function makeSyntheticTitleRom(
  profile: TitleScreenProfileDefinition = EMERALD_US_TITLE_SCREEN_PROFILE
): SyntheticTitleRom {
  const bytes = new Uint8Array(0x0100_0000)
  const written = new Set<string>()

  const add = (root: TitleScreenRoot, decoded: Uint8Array): void => {
    if (written.has(root.symbol)) return
    written.add(root.symbol)
    const offset = root.baselineAddress - 0x0800_0000
    const stored = root.compression === 'lz77' ? compressGbaLz77(decoded) : decoded
    if (stored.length > root.baselineStoredLength) {
      throw new Error(
        `Synthetic ${root.symbol} needs ${stored.length}, over ${root.baselineStoredLength}`
      )
    }
    bytes.set(stored, offset)
    for (const owner of root.referenceSites) writeU32(bytes, owner, root.baselineAddress)
  }

  for (const id of TITLE_SCREEN_ASSET_IDS) {
    const definition = profile.assets[id]
    add(definition.root, new Uint8Array(definition.root.decodedLength))
  }
  for (const id of TITLE_SCREEN_TILEMAP_IDS) {
    const definition = profile.tilemaps[id]
    add(definition.root, new Uint8Array(definition.root.decodedLength))
  }
  for (const id of TITLE_SCREEN_PALETTE_IDS) {
    const definition = profile.palettes[id]
    const decoded = new Uint8Array(definition.root.decodedLength)
    for (let color = 0; color < definition.colorCount; color += 1) {
      const value = color & 0x7fff
      decoded[color * 2] = value & 0xff
      decoded[color * 2 + 1] = value >>> 8
    }
    add(definition.root, decoded)
  }
  return { bytes, rom: RomImage.from(bytes) }
}

export function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
  bytes[offset + 2] = (value >>> 16) & 0xff
  bytes[offset + 3] = value >>> 24
}
