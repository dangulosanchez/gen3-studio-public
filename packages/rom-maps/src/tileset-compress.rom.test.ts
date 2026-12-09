import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { compressGbaLz77, decompressGbaLz77 } from '@gen3/gba-graphics'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import type { TilesetGraphics } from './tileset'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The encoder, measured against the one Nintendo shipped.
 *
 * Writing a tile into a compressed tileset means re-encoding the whole stream,
 * and whether the result still fits where the original sat decides whether the
 * edit needs the free-space allocator. That is an empirical question about our
 * encoder versus theirs, so it is answered here rather than guessed at.
 */
describe.skipIf(!romPath)('re-compressing real tilesets', () => {
  let rom: RomImage
  let tilesets: TilesetGraphics[]

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const byAddress = new Map<number, TilesetGraphics>()

    for (const descriptor of index.maps) {
      const layout = layoutForMap(layouts, descriptor.header)
      if (!layout) continue
      const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
      for (const graphics of [pair.primary, pair.secondary]) {
        if (graphics?.tileset.isCompressed) byAddress.set(graphics.tileset.address, graphics)
      }
    }

    tilesets = [...byAddress.values()]
  })

  /** The byte length of the compressed stream as the ROM stores it. */
  function storedLength(graphics: TilesetGraphics): number {
    const space = new GbaAddressSpace(rom.size)
    const offset = space.tryToOffset(graphics.tileset.tiles)!

    // Walk the stream the way the decoder does and note where it stops; the
    // header records only the *decompressed* size.
    const outputSize =
      rom.readU8(offset + 1) | (rom.readU8(offset + 2) << 8) | (rom.readU8(offset + 3) << 16)

    let at = offset + 4
    let produced = 0
    while (produced < outputSize) {
      const flags = rom.readU8(at)
      at += 1
      for (let bit = 7; bit >= 0 && produced < outputSize; bit -= 1) {
        if ((flags & (1 << bit)) === 0) {
          at += 1
          produced += 1
          continue
        }
        produced += (rom.readU8(at) >>> 4) + 3
        at += 2
      }
    }

    return at - offset
  }

  it('round-trips every compressed tileset in the game', () => {
    // The only property that must hold without exception.
    for (const graphics of tilesets) {
      const compressed = compressGbaLz77(graphics.tiles)
      const padded = new Uint8Array(compressed.byteLength + 16)
      padded.set(compressed)

      const back = decompressGbaLz77(RomImage.from(padded), 0)
      expect([...back], `0x${graphics.tileset.address.toString(16).toUpperCase()}`).toEqual([
        ...graphics.tiles
      ])
    }
  })

  it('produces a stream that fits where the original sat', () => {
    // The whole reason tile editing can ship before the allocator. Reported per
    // tileset so a regression names the one that grew.
    //
    // One tileset does not fit, and that is a considered trade rather than a
    // regression. The encoder keeps every back-reference at least two bytes
    // behind because `LZ77UnCompVram` mis-decodes a distance of one — a stream
    // that round-trips perfectly here and draws as garbage on hardware. Paying
    // for that costs this one tileset two bytes; the tool refuses its pixel
    // edits and names the shortfall, which is the honest outcome. The safe
    // encoder is still 1.0% smaller than Nintendo's overall, against 0.3% for
    // the unsafe one it replaced.
    const KNOWN_OVERSIZE = ['0x83DFA94 +2']
    const grew: string[] = []
    let ours = 0
    let theirs = 0

    for (const graphics of tilesets) {
      const original = storedLength(graphics)
      const rewritten = compressGbaLz77(graphics.tiles).byteLength
      ours += rewritten
      theirs += original

      if (rewritten > original) {
        grew.push(
          `0x${graphics.tileset.address.toString(16).toUpperCase()} +${rewritten - original}`
        )
      }
    }

    console.log(
      `re-compressed ${tilesets.length} tilesets: ours ${ours} bytes vs original ${theirs} ` +
        `(${(((theirs - ours) / theirs) * 100).toFixed(1)}% smaller), ${grew.length} grew`
    )

    expect(grew).toEqual(KNOWN_OVERSIZE)
    expect(ours).toBeLessThan(theirs)
  })
})
