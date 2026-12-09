import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RomImage } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { readBattleAnimBackgrounds } from './battle-anim-backgrounds'

/**
 * Battle-animation background verification against a real cartridge image,
 * opt-in via GEN3_EMERALD_ROM like the rest of the ROM suite.
 *
 * The expected values here were hand-derived from `pokeemerald.gba` built
 * from the pret/pokeemerald reference commit matching ROM hash
 * `f3ae088181bf583e55daf962a92bb46f4f1d07b7` — see
 * `packages/rom-tables/src/profiles/emerald-us-battle-backgrounds.ts` for the
 * full anchor evidence.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

function sha1(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex')
}

describe.skipIf(!romPath)('battle-animation backgrounds against a local ROM', () => {
  it('resolves the table and decodes all 27 backgrounds with no issues', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const { backgrounds, issues } = readBattleAnimBackgrounds(rom)

    expect(issues).toEqual([])
    expect(backgrounds).toHaveLength(27)
  })

  it("decodes BG_COSMIC to Cosmic Power's real starfield art", () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const { backgrounds } = readBattleAnimBackgrounds(rom)
    const cosmic = backgrounds.find((entry) => entry.symbol === 'BG_COSMIC')

    expect(cosmic).toBeDefined()
    expect(cosmic!.label).toBe('Cosmic')
    expect(cosmic!.usedByMoves).toEqual(['Cosmic Power', 'Meteor Mash'])
    expect(cosmic!.tilemapWidth).toBe(32)
    expect(cosmic!.tilemapHeight).toBe(32)

    expect(cosmic!.tiles).toHaveLength(1024)
    expect(cosmic!.palette).toHaveLength(32)
    expect(cosmic!.tilemap).toHaveLength(2048)

    expect(sha1(cosmic!.tiles)).toBe('320347e4b5b25dd3ef10121e362cf3eaef3243c8')
    expect(sha1(cosmic!.palette)).toBe('66104cbcb5dfd3ae4ca940b4c03f0d64c07851b3')
    expect(sha1(cosmic!.tilemap)).toBe('f03181ac0a8908228cf9dc8847819ff60a9ae110')
  })
})
