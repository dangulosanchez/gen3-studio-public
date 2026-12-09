import { describe, expect, it } from 'vitest'
import { EMERALD_US_MAP_PROFILE as PROFILE } from '@gen3/rom-maps'
import { GbaAddressSpace } from '@gen3/rom-core'
import { buildSyntheticEmeraldRom } from '../../../packages/rom-maps/src/synthetic-rom.fixture'
import {
  buildRegionMapBundle,
  readRegionMapDonor,
  RegionMapDonorError
} from './region-map-transfer'

/**
 * The donor read and the bundle, against the shared synthetic Emerald image.
 *
 * The synthetic fixture writes real LZ77 streams behind the profile's own
 * anchors, so these tests exercise the same resolution path a real donor ROM
 * takes; the opt-in capture harness proves the dialog-to-apply journey.
 */
/** The fixture leaves the cartridge header blank; a donor must present one. */
function emeraldDonor(): ReturnType<typeof buildSyntheticEmeraldRom> {
  const built = buildSyntheticEmeraldRom()
  const header = 'POKEMON EMERBPEE01'
  for (let index = 0; index < header.length; index += 1) {
    built.bytes[0xa0 + index] = header.charCodeAt(index)
  }
  built.bytes[0xb2] = 0x96
  return built
}

describe('readRegionMapDonor', () => {
  const layoutOffset = new GbaAddressSpace(0x2000000).toOffset(
    PROFILE.roots.regionMapSectionLayout.baselineAddress
  )

  it('reads a donor through the same anchored readers as the open ROM', () => {
    const target = buildSyntheticEmeraldRom()
    const donor = emeraldDonor()

    const read = readRegionMapDonor(donor.bytes, { image: target.rom, profile: PROFILE })

    expect(read.graphics.tileCount).toBe(PROFILE.regionMap.tileCount)
    expect(read.graphics.paletteBaseIndex).toBe(PROFILE.regionMap.paletteBaseIndex)
    expect(read.notes.some((note) => note.includes('matches this ROM’s cell for cell'))).toBe(true)
  })

  it('counts the cells where the donor’s MAPSEC grid disagrees', () => {
    const target = buildSyntheticEmeraldRom()
    const donor = emeraldDonor()
    donor.bytes[layoutOffset] = donor.bytes[layoutOffset] === 7 ? 8 : 7
    donor.bytes[layoutOffset + 1] = donor.bytes[layoutOffset + 1] === 7 ? 8 : 7

    const read = readRegionMapDonor(donor.bytes, { image: target.rom, profile: PROFILE })

    expect(read.notes.some((note) => note.includes('differs in 2 of 420 cells'))).toBe(true)
    expect(read.notes.some((note) => note.includes('Only artwork is transferred'))).toBe(true)
  })

  it('refuses a file that is not a ROM this tool has a profile for', () => {
    const target = buildSyntheticEmeraldRom()

    expect(() =>
      readRegionMapDonor(new Uint8Array(0x1000), { image: target.rom, profile: PROFILE })
    ).toThrow(RegionMapDonorError)
  })
})

describe('buildRegionMapBundle', () => {
  it('packs the background for people and for tools, and says where it came from', () => {
    const { rom } = buildSyntheticEmeraldRom()
    const bundle = buildRegionMapBundle(rom, PROFILE, 'synthetic.gba')

    expect(bundle.entryNames).toEqual([
      'README.md',
      'manifest.json',
      'region-map.png',
      'tiles.png',
      'tilemap.raw',
      'palette.pal',
      'mapsec-grid.raw'
    ])

    // A stored zip starts with the local-file signature and carries entry
    // names verbatim.
    expect([...bundle.zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04])
    const text = Buffer.from(bundle.zip).toString('latin1')
    expect(text).toContain('manifest.json')
    expect(text).toContain('"format": "gen3-region-map"')
    expect(text).toContain('"fileName": "synthetic.gba"')
    // The reimport instructions must name both routes back in.
    expect(text).toContain('From a ROM')
    expect(text).toContain('Sheet + tilemap')
  })
})
