import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeTiled4bppIndices, encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readObjectGraphicsInventory } from './object-graphics'
import {
  composeCharacterRecipe,
  createIndexedFrameSet,
  createStandardHumanStarterComponents,
  decomposeCharacterFrames,
  STANDARD_HUMAN_BODY_ARCHETYPE,
  STANDARD_HUMAN_RIG
} from './overworld-character'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('real standard-human component round trips', () => {
  it('recomposes every proven vanilla human to byte-identical nine-frame graphics', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const humans = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE).entries.filter(
      (entry) => entry.rig === STANDARD_HUMAN_RIG.id
    )

    expect(humans).toHaveLength(102)
    for (const human of humans) {
      const source = createIndexedFrameSet(
        human.frames.map((frame) =>
          decodeTiled4bppIndices(frame.tiles, STANDARD_HUMAN_RIG.width, STANDARD_HUMAN_RIG.height)
        )
      )
      const components = createStandardHumanStarterComponents(source)
      const recipe = decomposeCharacterFrames(source, {
        bodyArchetype: STANDARD_HUMAN_BODY_ARCHETYPE,
        components
      })
      const recomposed = composeCharacterRecipe(recipe)

      for (let frame = 0; frame < human.frames.length; frame += 1) {
        expect(
          encodeTiled4bppIndices(
            recomposed.frames[frame].indices,
            STANDARD_HUMAN_RIG.width,
            STANDARD_HUMAN_RIG.height
          ),
          `graphics ${human.graphicsId}, frame ${frame}`
        ).toEqual(human.frames[frame].tiles)
      }
    }
  })
})
