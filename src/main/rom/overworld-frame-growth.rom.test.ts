import { readFileSync } from 'node:fs'
import { decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { applyChangeSet } from '@gen3/operations'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  readObjectGraphicsInventory,
  type ObjectAnimationCommand,
  type ObjectGraphicsInventoryEntry
} from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { beforeAll, describe, expect, it } from 'vitest'
import { collectClaimedSpans } from './claimed-spans'
import { OverworldFrameGrowthError, planOverworldFrameGrowth } from './overworld-frame-growth'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Growing a real character in a real Emerald: the Twin gains a tenth frame and
 * a four-step walk cycle that uses it, everything allocated into verified free
 * space, and the result is proven by re-measuring the candidate with the same
 * reader the whole app trusts — including that every other character still
 * reads back exactly as before.
 */
describe.skipIf(!romPath)('growing an overworld character in a clean Emerald', () => {
  let rom: RomImage
  let survey: FreeSpaceReport
  let twin: ObjectGraphicsInventoryEntry

  const frame = (frameIndex: number, duration = 8, hFlip = false): ObjectAnimationCommand => ({
    kind: 'frame',
    frameIndex,
    duration,
    hFlip,
    vFlip: false
  })

  /** The Twin's current pixel state plus one appended copy of its standing pose. */
  const grownRequest = (): {
    graphicsId: number
    frames: number[][]
    animations: { commands: ObjectAnimationCommand[] }[]
    acceptSharedGraphics: boolean
  } => {
    const frames = twin.frames.map((source) => [
      ...decodeTiled4bppIndices(source.tiles, twin.width, twin.height)
    ])
    frames.push([...frames[0]!])
    const animations = twin.animations.map((sequence) => ({
      commands: sequence.commands.map((command) => ({ ...command }))
    }))
    // Walk south becomes a four-pose cycle ending on the new frame 9.
    animations[4] = {
      commands: [frame(3), frame(0), frame(4), frame(9), { kind: 'jump', target: 0 }]
    }
    return { graphicsId: 6, frames, animations, acceptSharedGraphics: false }
  }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
    twin = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE).entries.find(
      (entry) => entry.graphicsId === 6
    )!
    expect(twin.frames).toHaveLength(9)
  })

  it('grows the Twin to ten frames with a rewritten walk cycle, verified by re-measurement', () => {
    const request = grownRequest()
    const changeSet = planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, request, { survey })
    const candidate = applyChangeSet(rom, changeSet)
    const after = readObjectGraphicsInventory(candidate, EMERALD_US_MAP_PROFILE)
    const grown = after.entries.find((entry) => entry.graphicsId === 6)!

    expect(grown.frames).toHaveLength(10)
    expect(grown.animations).toHaveLength(20)
    expect(grown.animationFrameSpan).toBe(10)
    expect(grown.animations[4]!.commands).toEqual([
      frame(3),
      frame(0),
      frame(4),
      frame(9),
      { kind: 'jump', target: 0 }
    ])
    // The tenth frame carries the standing pose's exact pixels.
    expect([...grown.frames[9]!.tiles]).toEqual([...twin.frames[0]!.tiles])
    // The rig downgrade is expected: its animation table is private now.
    expect(grown.rig).toBe('unknown')

    // Detachment: the old shared structures still serve everyone else.
    const before = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    for (const entry of after.entries) {
      if (entry.graphicsId === 6) continue
      const untouched = before.entries.find(
        (candidateEntry) => candidateEntry.graphicsId === entry.graphicsId
      )!
      expect(entry.imageTablePointer).toBe(untouched.imageTablePointer)
      expect(entry.animationTablePointer).toBe(untouched.animationTablePointer)
      expect(entry.frames.length).toBe(untouched.frames.length)
    }
  })

  it('growing Quinty Plump leaves every bystander unchanged — the orphaned-table hazard', () => {
    // Quinty's image table sits right after Brendan's field-move table in ROM.
    // Without erasing the orphaned original, the field-move measurement walks
    // into it and inflates (the live bug this test pins down).
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    const quinty = inventory.entries.find((entry) => entry.graphicsId === 4)!
    const frames = quinty.frames.map((source) => [
      ...decodeTiled4bppIndices(source.tiles, quinty.width, quinty.height)
    ])
    frames.push([...frames[0]!])
    const animations = quinty.animations.map((sequence) => ({
      commands: sequence.commands.map((command) => ({ ...command }))
    }))
    animations[4] = {
      commands: [frame(3), frame(0), frame(7), frame(0), { kind: 'jump', target: 0 }]
    }
    const changeSet = planOverworldFrameGrowth(
      rom,
      EMERALD_US_MAP_PROFILE,
      { graphicsId: 4, frames, animations, acceptSharedGraphics: false },
      { survey }
    )
    const after = readObjectGraphicsInventory(
      applyChangeSet(rom, changeSet),
      EMERALD_US_MAP_PROFILE
    )
    expect(after.entries.find((entry) => entry.graphicsId === 4)!.frames).toHaveLength(8)
    for (const entry of after.entries) {
      if (entry.graphicsId === 4) continue
      const untouched = inventory.entries.find(
        (candidateEntry) => candidateEntry.graphicsId === entry.graphicsId
      )!
      expect(entry.frames.length, `graphics ID ${entry.graphicsId}`).toBe(untouched.frames.length)
      expect(entry.animations.length, `graphics ID ${entry.graphicsId}`).toBe(
        untouched.animations.length
      )
    }
  })

  it('refuses to shrink frames or the animation table', () => {
    const fewerFrames = grownRequest()
    fewerFrames.frames = fewerFrames.frames.slice(0, 8)
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, fewerFrames, { survey })
    ).toThrow(OverworldFrameGrowthError)

    const fewerAnims = grownRequest()
    fewerAnims.animations = fewerAnims.animations.slice(0, 19)
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, fewerAnims, { survey })
    ).toThrow(/may not have fewer/)
  })

  it('refuses an animation referencing a frame that does not exist', () => {
    const request = grownRequest()
    request.animations[4] = { commands: [frame(10), { kind: 'end' }] }
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, request, { survey })
    ).toThrow(/plays frame 10/)
  })

  it('refuses a sequence that does not terminate, and a forward jump', () => {
    const dangling = grownRequest()
    dangling.animations[4] = { commands: [frame(3)] }
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, dangling, { survey })
    ).toThrow(/does not end/)

    const forward = grownRequest()
    forward.animations[4] = { commands: [frame(3), { kind: 'jump', target: 1 }] }
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, forward, { survey })
    ).toThrow(/earlier command/)
  })

  it('refuses a no-op draft', () => {
    const request = grownRequest()
    request.frames = request.frames.slice(0, 9)
    request.animations = twin.animations.map((sequence) => ({
      commands: sequence.commands.map((command) => ({ ...command }))
    }))
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, request, { survey })
    ).toThrow(/identical/)
  })

  it('demands acknowledgement for a shared descriptor', () => {
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    const shared = inventory.entries.find(
      (entry) => entry.descriptorSharedByIds.length > 1 && entry.animations.length > 0
    )
    if (!shared) return
    const frames = shared.frames.map((source) => [
      ...decodeTiled4bppIndices(source.tiles, shared.width, shared.height)
    ])
    frames.push([...frames[0]!])
    const request = {
      graphicsId: shared.graphicsId,
      frames,
      animations: shared.animations.map((sequence) => ({
        commands: sequence.commands.map((command) => ({ ...command }))
      })),
      acceptSharedGraphics: false
    }
    expect(() =>
      planOverworldFrameGrowth(rom, EMERALD_US_MAP_PROFILE, request, { survey })
    ).toThrow(/shared by IDs/)
  })
})
