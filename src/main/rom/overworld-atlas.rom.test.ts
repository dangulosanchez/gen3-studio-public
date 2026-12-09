import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { buildOverworldAtlas } from './overworld-atlas'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('overworld atlas against a local Emerald ROM', () => {
  let atlas: ReturnType<typeof buildOverworldAtlas>

  beforeAll(() => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    atlas = buildOverworldAtlas(rom, EMERALD_US_MAP_PROFILE)
  })

  it('publishes the complete safely readable cast and every tag-addressed palette', () => {
    expect(atlas.status).toBe('ready')
    expect(atlas.graphics).toHaveLength(238)
    expect(atlas.palettes.length).toBeGreaterThan(20)
    expect(atlas.graphics.some((graphic) => graphic.label === 'Boy 1')).toBe(true)
  })

  it('publishes all nine roles for recognised standard humans', () => {
    const humans = atlas.graphics.filter((graphic) => graphic.rig === 'standard-human-16x32')

    expect(humans.length).toBeGreaterThan(90)
    expect(humans.every((graphic) => graphic.frames.length === 9)).toBe(true)
    expect(
      humans.some((graphic) => graphic.frames.some((frame) => frame.linkedFrameIndices.length > 1))
    ).toBe(true)
    expect(humans[0]?.frames.map((frame) => frame.role)).toEqual([
      'face-south',
      'face-north',
      'face-west',
      'walk-south-a',
      'walk-south-b',
      'walk-north-a',
      'walk-north-b',
      'walk-west-a',
      'walk-west-b'
    ])
  })

  it('marks only the four ordinary NPC palette families as assignable', () => {
    expect(
      atlas.palettes
        .filter((palette) => palette.assignableToStandardHuman)
        .map((palette) => palette.tag)
        .sort((left, right) => left - right)
    ).toEqual([0x1103, 0x1104, 0x1105, 0x1106])
  })

  it('joins map placements without exposing runtime placeholders as static graphics', () => {
    expect(atlas.graphics.some((graphic) => graphic.usages.length > 20)).toBe(true)
    expect(
      atlas.graphics.every((graphic) => graphic.graphicsId < atlas.runtimeGraphicsIdBase)
    ).toBe(true)
  })
})
