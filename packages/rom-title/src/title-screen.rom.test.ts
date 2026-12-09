import { readFileSync } from 'node:fs'
import { RomImage } from '@gen3/rom-core'
import { beforeAll, describe, expect, it } from 'vitest'
import { composeTitleScreen, titleScreenTimelineStateAt } from './compositor'
import {
  blocksTitleScreenWrite,
  diffTitleScreenDraft,
  draftFromTitleScreen,
  firstTitleScreenDifference,
  validateTitleScreenDraft
} from './draft'
import { EMERALD_US_TITLE_SCREEN_PROFILE } from './emerald-us'
import { readTitleScreen } from './read'

const romPath = process.env.GEN3_EMERALD_ROM

describe.skipIf(!romPath)('the title screen in a real Emerald ROM', () => {
  let rom: RomImage
  let result: ReturnType<typeof readTitleScreen>

  beforeAll(() => {
    rom = RomImage.from(readFileSync(romPath!))
    result = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
  })

  it('resolves and decodes all twelve profiled payloads', () => {
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(result.model).not.toBeNull()
    const model = result.model!
    expect(model.assets.pokemonLogo.source).toMatchObject({
      resolvedOffset: 0x00dd_e690,
      storedLength: 5889,
      decodedLength: 0x4000
    })
    expect(model.assets.rayquaza.source).toMatchObject({
      resolvedOffset: 0x0053_f058,
      storedLength: 2018,
      decodedLength: 0x2000
    })
    expect(model.palettes.combined.colors).toHaveLength(240)
  })

  it('validates retail shapes and palette semantics', () => {
    const draft = draftFromTitleScreen(result.model!)
    const diagnostics = validateTitleScreenDraft(draft)
    expect(blocksTitleScreenWrite(diagnostics)).toBe(false)
    expect(Math.max(...draft.assets.pokemonLogo)).toBe(223)
    expect(draft.assets.pokemonLogo.some((index) => index >= 5 * 16 && index < 6 * 16)).toBe(false)
    expect(Math.max(...draft.assets.emeraldVersion)).toBe(15)
  })

  it('round-trips untouched state and composes a ready frame', () => {
    const model = result.model!
    const draft = draftFromTitleScreen(model)
    const diff = diffTitleScreenDraft(rom, model, draft)
    expect(diff.writable).toBe(true)
    expect(diff.changed).toBe(false)
    expect(diff.writes).toEqual([])
    expect(firstTitleScreenDifference(draftFromTitleScreen(model), draft)).toBeNull()

    const frame = composeTitleScreen(draft, { state: titleScreenTimelineStateAt(416) })
    expect(frame.rgba).toHaveLength(240 * 160 * 4)
    expect(frame.rgba.some((byte, index) => index % 4 !== 3 && byte !== 0)).toBe(true)
  })
})
