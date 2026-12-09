import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import {
  readObjectGraphicsInventory,
  type ObjectGraphicsInventory,
  type ObjectGraphicsInventoryEntry
} from './object-graphics'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Measured frame counts and decoded animation tables.
 *
 * Every expected number below is derived from pret/pokeemerald's own data
 * declarations (object_event_pic_tables.h and object_event_anims.h), so a
 * measurement bug cannot agree with the anchor by accident: the reader walks
 * ROM bytes, the anchor counts source lines, and they meet only if both are
 * right.
 */
describe.skipIf(!romPath)('measured overworld frames and animations', () => {
  let inventory: ObjectGraphicsInventory

  const entry = (graphicsId: number): ObjectGraphicsInventoryEntry => {
    const found = inventory.entries.find((candidate) => candidate.graphicsId === graphicsId)
    expect(found, `graphics ID ${graphicsId} should be decodable`).toBeDefined()
    return found!
  }

  beforeAll(() => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
  })

  it('keeps the standard nine-frame rig exactly as before', () => {
    const twin = entry(6)
    expect(twin.rig).toBe('standard-human-16x32')
    expect(twin.frames).toHaveLength(9)
    // sAnimTable_Standard: 20 designated entries, ANIM_STD_FACE_SOUTH..GO_FASTEST_EAST.
    expect(twin.animations).toHaveLength(20)
    expect(twin.animationFrameSpan).toBe(9)
  })

  it('measures sPicTable_BrendanNormal at 18 frames, walk plus run', () => {
    const brendan = entry(0)
    expect(brendan.rig).toBe('unknown')
    expect(brendan.frames).toHaveLength(18)
    expect(brendan.animationFrameSpan).toBe(18)
  })

  it('measures sPicTable_BrendanMachBike at 9 frames of 32x32', () => {
    const bike = entry(1)
    expect(bike.width).toBe(32)
    expect(bike.height).toBe(32)
    expect(bike.frames).toHaveLength(9)
  })

  it('measures sPicTable_BrendanSurfing at 12 frames', () => {
    expect(entry(2).frames).toHaveLength(12)
  })

  it('measures sPicTable_QuintyPlump at 7 frames with a 20-entry animation table', () => {
    const quinty = entry(4)
    expect(quinty.frames).toHaveLength(7)
    expect(quinty.animations).toHaveLength(20)
    expect(quinty.animationFrameSpan).toBe(7)

    // sAnim_QuintyPlumpGoSouth: FRAME(3,8) FRAME(0,8) FRAME(3,8,hFlip) FRAME(0,8) JUMP(0).
    const goSouth = quinty.animations[4]!
    expect(goSouth.commands).toEqual([
      { kind: 'frame', frameIndex: 3, duration: 8, hFlip: false, vFlip: false },
      { kind: 'frame', frameIndex: 0, duration: 8, hFlip: false, vFlip: false },
      { kind: 'frame', frameIndex: 3, duration: 8, hFlip: true, vFlip: false },
      { kind: 'frame', frameIndex: 0, duration: 8, hFlip: false, vFlip: false },
      { kind: 'jump', target: 0 }
    ])
  })

  it('measures the inanimate truck at one frame and one still animation', () => {
    const truck = entry(94)
    expect(truck.inanimate).toBe(true)
    expect(truck.frames).toHaveLength(1)
    expect(truck.animations).toHaveLength(1)
    expect(truck.animationFrameSpan).toBe(1)
  })

  it('decodes the walking loop every standard human shares', () => {
    // sAnim_GoSouth: FRAME(3,8) FRAME(0,8) FRAME(4,8) FRAME(0,8) JUMP(0).
    const goSouth = entry(6).animations[4]!
    expect(goSouth.commands).toEqual([
      { kind: 'frame', frameIndex: 3, duration: 8, hFlip: false, vFlip: false },
      { kind: 'frame', frameIndex: 0, duration: 8, hFlip: false, vFlip: false },
      { kind: 'frame', frameIndex: 4, duration: 8, hFlip: false, vFlip: false },
      { kind: 'frame', frameIndex: 0, duration: 8, hFlip: false, vFlip: false },
      { kind: 'jump', target: 0 }
    ])
  })

  it('never lets a measurement escape its bounds anywhere in the catalogue', () => {
    for (const graphic of inventory.entries) {
      expect(graphic.frames.length).toBeGreaterThanOrEqual(1)
      expect(graphic.frames.length).toBeLessThanOrEqual(64)
      expect(graphic.animationFrameSpan).toBeLessThanOrEqual(graphic.frames.length)
      for (const frame of graphic.frames) {
        expect(frame.size).toBe(graphic.frameSize)
      }
      for (const sequence of graphic.animations) {
        const last = sequence.commands[sequence.commands.length - 1]!
        expect(['end', 'jump']).toContain(last.kind)
      }
    }
  })

  it('gives every animated graphic at least one decoded animation', () => {
    const animated = inventory.entries.filter((graphic) => !graphic.inanimate)
    expect(animated.length).toBeGreaterThan(100)
    for (const graphic of animated) {
      expect(
        graphic.animations.length,
        `graphics ID ${graphic.graphicsId} should decode animations`
      ).toBeGreaterThan(0)
    }
  })
})
