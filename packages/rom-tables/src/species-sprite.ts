import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './gba-lz77'
import { renderTiled4bppPng } from './gba-graphics'
import type { SpeciesDetailsDefinition } from './species'

/** The four sprite pointer tables and the frame size they describe. */
export type SpeciesSpriteTables = SpeciesDetailsDefinition['sprites']

/**
 * One species' front sprite as a PNG data URL, or `''` when it cannot be read.
 *
 * Standalone rather than a method so callers that want a picture and nothing
 * else — an encounter row, a party slot — do not have to build a full species
 * entity, which also decodes learnsets, evolutions, and Pokédex text.
 *
 * Never throws. A hack may point a slot at a format we do not read or at space
 * it has since freed; losing the image must not lose the row it belongs to.
 */
export function renderSpeciesFrontSprite(
  rom: RomImage,
  sprites: SpeciesSpriteTables,
  speciesId: number
): string {
  const addressSpace = new GbaAddressSpace(rom.size)
  const entry = (tableOffset: number): Uint8Array | null =>
    tryReadCompressedEntry(rom, addressSpace, tableOffset, sprites.tableStride, speciesId)

  const graphics = entry(sprites.frontTableOffset)
  const palette = entry(sprites.normalPaletteTableOffset)
  if (!graphics || !palette) return ''

  try {
    return renderTiled4bppPng(graphics, palette, sprites.width, sprites.height)
  } catch {
    return ''
  }
}

function tryReadCompressedEntry(
  rom: RomImage,
  addressSpace: GbaAddressSpace,
  tableOffset: number,
  stride: number,
  index: number
): Uint8Array | null {
  try {
    const pointer = rom.readU32LE(tableOffset + index * stride)
    const offset = addressSpace.tryToOffset(pointer)
    if (offset === null) return null
    return decompressGbaLz77(rom, offset)
  } catch {
    return null
  }
}
