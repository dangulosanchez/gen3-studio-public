import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { readMapEvents } from './events'
import { readObjectEventSprite } from './object-graphics'
import { facingForMovementType, FACINGS, readInitialFacings } from './object-facing'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Which way a person looks, against a real ROM.
 *
 * The canvas drew everyone facing south because the sprite reader asked for
 * frame 0. Facing is a fact the ROM holds in two places — a table from movement
 * type to direction, and each sprite's own animation table — and this reads
 * both rather than transcribing either.
 */
describe.skipIf(!romPath)('which way a person faces', () => {
  let rom: RomImage

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  it('reads the movement-type table out of the ROM', () => {
    const table = readInitialFacings(rom, EMERALD_US_MAP_PROFILE)
    expect(table).not.toBeNull()
    expect(table?.facings).toHaveLength(81)

    // The four MOVEMENT_TYPE_FACE_* entries, which are the unambiguous ones:
    // 7 is FACE_UP, 8 FACE_DOWN, 9 FACE_LEFT, 10 FACE_RIGHT.
    expect(table?.facings[7]).toBe('north')
    expect(table?.facings[8]).toBe('south')
    expect(table?.facings[9]).toBe('west')
    expect(table?.facings[10]).toBe('east')
    // MOVEMENT_TYPE_NONE, and the wander types that pick a non-south direction.
    expect(table?.facings[0]).toBe('south')
    expect(table?.facings[3]).toBe('north')
    expect(table?.facings[5]).toBe('west')
    expect(table?.facings[6]).toBe('east')
  })

  it('falls back to south for a movement type past the table', () => {
    // Not hypothetical: five objects in the hack hold 177 or 255, all of them
    // on one corrupt header. The game would index out of bounds; the editor
    // draws something and lets the problem be seen.
    const table = readInitialFacings(rom, EMERALD_US_MAP_PROFILE)
    expect(facingForMovementType(table, 255)).toBe('south')
    expect(facingForMovementType(null, 8)).toBe('south')
  })

  describe('the frame each facing shows', () => {
    /** Brendan, a plain four-direction overworld rig. */
    const PLAYER_GRAPHICS = 0

    it('is chosen through the sprite’s own animation table', () => {
      const frames = FACINGS.map((facing) => {
        const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, PLAYER_GRAPHICS, facing)
        expect(sprite, `no sprite for ${facing}`).not.toBeNull()
        return { facing, hFlip: sprite!.hFlip, tiles: sprite!.tiles }
      })

      const south = frames.find((frame) => frame.facing === 'south')!
      const north = frames.find((frame) => frame.facing === 'north')!
      const west = frames.find((frame) => frame.facing === 'west')!
      const east = frames.find((frame) => frame.facing === 'east')!

      // Three distinct pictures, and east is west mirrored — which is what the
      // animation table says for 134 of the 135 turnable sprites the maps use.
      expect([...south.tiles]).not.toEqual([...north.tiles])
      expect([...south.tiles]).not.toEqual([...west.tiles])
      expect([...east.tiles]).toEqual([...west.tiles])
      expect(east.hFlip).toBe(true)
      expect(west.hFlip).toBe(false)
      expect(south.hFlip).toBe(false)
    })

    it('carries the facing it was asked for', () => {
      for (const facing of FACINGS) {
        const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, PLAYER_GRAPHICS, facing)
        expect(sprite?.facing).toBe(facing)
      }
    })

    it('still answers for a sprite that does not turn', () => {
      // 21 of the sprites the maps use have fewer than four animations. Asking
      // one of them to face north must give the frame it has, not nothing.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const used = new Set<number>()
      for (const descriptor of index.maps) {
        for (const object of readMapEvents(rom, descriptor.header).objects) {
          used.add(object.graphicsId)
        }
      }

      let answered = 0
      let missing = 0
      for (const graphicsId of used) {
        const sprite = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId, 'north')
        if (sprite) answered += 1
        else missing += 1
      }

      // Every sprite that reads at all reads for every facing: asking for a
      // direction never makes a drawable person undrawable.
      for (const graphicsId of used) {
        const facingSouth = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId, 'south')
        const facingNorth = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId, 'north')
        expect(Boolean(facingSouth)).toBe(Boolean(facingNorth))
      }
      expect(answered).toBeGreaterThan(0)
      expect(answered + missing).toBe(used.size)
    })

    it('asks a different question when no facing is given', () => {
      // "This sprite's pixels" and "this person facing south" are not the same
      // question, and conflating them broke an allocator invariant.
      // `claimed-spans.ts` deliberately claims only frame 0 for rigs whose
      // shape it has not proven, so a caller that wants pixels must get frame
      // 0 — while graphics 137's south animation shows frame 8.
      const ODD_RIG = 137
      const first = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, ODD_RIG)
      const facingSouth = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, ODD_RIG, 'south')

      expect(first).not.toBeNull()
      expect(facingSouth).not.toBeNull()
      expect([...first!.tiles]).not.toEqual([...facingSouth!.tiles])
      // The one that asked for no direction says so, rather than claiming south.
      expect(first?.facing).toBeNull()
      expect(facingSouth?.facing).toBe('south')
    })

    it('reads a sprite that does not turn, in every direction', () => {
      // The truck: 48x48, one frame, one animation. Asking it to face east used
      // to return nothing at all, because the animation-table walk ran off the
      // end of its one-entry table into the next sprite's data, found an "east"
      // sequence there, and asked for a frame the truck does not have. The map
      // then drew a marker where a truck should be — which is exactly what map
      // 27.0 showed, its truck being placed with a movement type facing east.
      const TRUCK = 94
      const pictures = FACINGS.map((facing) =>
        readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, TRUCK, facing)
      )
      expect(pictures.every(Boolean)).toBe(true)
      expect(pictures.every((sprite) => sprite!.width === 48 && sprite!.height === 48)).toBe(true)

      // One animation means one picture: it looks the same whichever way its
      // movement type points it, and none of them is mirrored.
      const distinct = new Set(pictures.map((sprite) => [...sprite!.tiles].join(',')))
      expect(distinct.size).toBe(1)
      expect(pictures.some((sprite) => sprite!.hFlip)).toBe(false)
    })

    it('reads every sprite the maps use, in every direction', () => {
      // The property behind the truck. Ten of the sprites in use are rigs that
      // do not turn, and before the walk was bounded each of them answered for
      // only two of the four directions.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const used = new Set<number>()
      for (const descriptor of index.maps) {
        for (const object of readMapEvents(rom, descriptor.header).objects) {
          used.add(object.graphicsId)
        }
      }

      const partial: string[] = []
      for (const graphicsId of used) {
        const got = FACINGS.map((facing) =>
          readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId, facing)
        ).filter(Boolean).length
        // Zero is fine — a graphics id with no sprite at all is a thing a hack
        // can hold. Two of four is the bug.
        if (got !== 0 && got !== 4) partial.push(`${graphicsId} read ${got}/4`)
      }
      expect(partial).toEqual([])
    })

    it('gives a caller that asks for nothing exactly what it got before', () => {
      // Frame 0, unmirrored, for every sprite — which is what every caller
      // written before facing existed is expecting.
      for (const graphicsId of [PLAYER_GRAPHICS, 137, 1, 2]) {
        const implicit = readObjectEventSprite(rom, EMERALD_US_MAP_PROFILE, graphicsId)
        if (!implicit) continue
        expect(implicit.hFlip, `graphics ${graphicsId}`).toBe(false)
        expect(implicit.facing, `graphics ${graphicsId}`).toBeNull()
      }
    })
  })
})
