import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { decodePalette, decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { EMERALD_US_MAP_PROFILE, readObjectGraphicsInventory } from '@gen3/rom-maps'
import { RomImage } from '@gen3/rom-core'
import { RomDocumentSession } from './document-sessions'
import { ORDINARY_OVERWORLD_PALETTE_SLOTS, planOverworldSpriteEdit } from './overworld-edit'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('overworld edit against a local Emerald ROM', () => {
  let sourceBytes: Uint8Array

  beforeAll(() => {
    sourceBytes = new Uint8Array(readFileSync(romPath as string))
  })

  it('reassigns a canonical NPC palette and undo restores every source byte', () => {
    const session = new RomDocumentSession(romPath as string, sourceBytes)
    const beforeDigest = digest(session.image)
    const inventory = readObjectGraphicsInventory(session.image, EMERALD_US_MAP_PROFILE)
    const graphic = inventory.entries.find(
      (entry) =>
        entry.rig === 'standard-human-16x32' &&
        ORDINARY_OVERWORLD_PALETTE_SLOTS.has(entry.paletteTag) &&
        entry.reflectionPaletteTag === 0x11ff &&
        !entry.disableReflectionPaletteLoad &&
        entry.descriptorSharedByIds.length === 1
    )
    expect(graphic).toBeDefined()

    const target = inventory.palettes.find(
      (palette) =>
        ORDINARY_OVERWORLD_PALETTE_SLOTS.has(palette.tag) && palette.tag !== graphic!.paletteTag
    )
    expect(target).toBeDefined()

    const changeSet = planOverworldSpriteEdit(session.image, EMERALD_US_MAP_PROFILE, {
      graphicsId: graphic!.graphicsId,
      paletteTag: target!.tag,
      frames: graphic!.frames.map((frame) => [
        ...decodeTiled4bppIndices(frame.tiles, graphic!.width, graphic!.height)
      ]),
      paletteColors: decodePalette(target!.data),
      acceptSharedGraphics: false,
      acceptSharedPalette: false
    })

    expect(changeSet.patches.map((patch) => patch.offset)).toEqual([
      graphic!.descriptorOffset + 2,
      graphic!.descriptorOffset + 0x0c
    ])
    expect(changeSet.patches[1]!.after[0]! & 0xf0).toBe(changeSet.patches[1]!.before[0]! & 0xf0)
    expect(session.image.readU16LE(graphic!.descriptorOffset + 4)).toBe(0x11ff)

    session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
    session.applyChangeSet(changeSet.id)
    const edited = readObjectGraphicsInventory(session.image, EMERALD_US_MAP_PROFILE).entries.find(
      (entry) => entry.graphicsId === graphic!.graphicsId
    )
    expect(edited).toMatchObject({
      paletteTag: target!.tag,
      paletteSlot: ORDINARY_OVERWORLD_PALETTE_SLOTS.get(target!.tag),
      reflectionPaletteTag: 0x11ff
    })
    expect(digest(session.image)).not.toBe(beforeDigest)

    expect(session.undo()).toContain('Replace overworld graphics')
    expect(digest(session.image)).toBe(beforeDigest)
    expect(bytesEqual(session.image.exportBytes(), sourceBytes)).toBe(true)
  })
})

function digest(rom: RomImage): string {
  return createHash('sha1').update(rom.exportBytes()).digest('hex')
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}
