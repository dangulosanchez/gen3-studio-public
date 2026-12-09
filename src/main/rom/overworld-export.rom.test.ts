import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { decodePalette, decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readObjectGraphicsInventory } from '@gen3/rom-maps'
import {
  parseOverworldCharacterRecipeText,
  prepareOverworldCharacterExport
} from './overworld-export'
import { prepareOverworldDecompBundle } from './overworld-decomp-export'
import { ORDINARY_OVERWORLD_PALETTE_SLOTS, planOverworldSpriteEdit } from './overworld-edit'
import {
  emeraldOverworldSourceAsset,
  emeraldOverworldSourcePalette
} from './emerald-overworld-source'

const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('overworld export against a local Emerald ROM', () => {
  it('maps every proven standard-human creator target to a vanilla source asset', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    const creatorTargets = inventory.entries.filter((entry) => entry.rig === 'standard-human-16x32')

    expect(creatorTargets).toHaveLength(102)
    expect(
      creatorTargets.filter((entry) => emeraldOverworldSourceAsset(entry.graphicsId) === null)
    ).toEqual([])
    expect(
      creatorTargets.filter((entry) => emeraldOverworldSourcePalette(entry.graphicsId) === null)
    ).toEqual([])
    expect(
      creatorTargets.map((entry) => emeraldOverworldSourcePalette(entry.graphicsId)).filter(Boolean)
    ).toHaveLength(102)
    expect(
      creatorTargets.filter((entry) => {
        const sourcePalette = emeraldOverworldSourcePalette(entry.graphicsId)
        return sourcePalette?.tag !== entry.paletteTag || sourcePalette?.slot !== entry.paletteSlot
      })
    ).toEqual([])
  })

  it('derives provenance and artifacts without changing one ROM byte', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const before = digest(rom)
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    const graphic = inventory.entries.find((entry) => entry.rig === 'standard-human-16x32')
    expect(graphic).toBeDefined()
    const palette = inventory.palettes.find(
      (candidate) =>
        candidate.tag === graphic!.paletteTag &&
        candidate.paletteSlots.includes(graphic!.paletteSlot)
    )
    expect(palette).toBeDefined()

    const request = {
      sessionId: '123e4567-e89b-42d3-a456-426614174000',
      graphicsId: graphic!.graphicsId,
      paletteTag: palette!.tag,
      paletteSlot: graphic!.paletteSlot,
      frames: graphic!.frames.map((frame) => [
        ...decodeTiled4bppIndices(frame.tiles, graphic!.width, graphic!.height)
      ]),
      paletteColors: decodePalette(palette!.data)
    }
    const artifact = prepareOverworldCharacterExport(rom, EMERALD_US_MAP_PROFILE, request)
    const decomp = prepareOverworldDecompBundle(rom, EMERALD_US_MAP_PROFILE, request)

    expect(parseOverworldCharacterRecipeText(artifact.recipeJson)).toEqual(artifact.recipe)
    expect(artifact.recipe.source.digest.value).toBe(before)
    expect(artifact.recipe.palette.sourceTableIndex).toBe(palette!.tableIndex)
    expect(artifact.png.subarray(0, 8)).toEqual(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]))
    expect(decomp.zip.subarray(0, 4)).toEqual(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))
    expect(decomp.manifest.target.graphicsId).toBe(graphic!.graphicsId)
    expect(decomp.manifest.safety.createsGraphicsId).toBe(false)
    expect(decomp.manifest.palette.changedFromRom).toBe(false)
    expect(digest(rom)).toBe(before)
  })

  it('keeps vanilla descriptor provenance after the session descriptor was reassigned', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const inventory = readObjectGraphicsInventory(rom, EMERALD_US_MAP_PROFILE)
    const graphic = inventory.entries.find((entry) => entry.graphicsId === 6)
    expect(graphic).toBeDefined()
    const target = inventory.palettes.find(
      (palette) =>
        ORDINARY_OVERWORLD_PALETTE_SLOTS.has(palette.tag) && palette.tag !== graphic!.paletteTag
    )!
    const frames = graphic!.frames.map((frame) => [
      ...decodeTiled4bppIndices(frame.tiles, graphic!.width, graphic!.height)
    ])
    const paletteColors = decodePalette(target.data)
    const candidate = applyChangeSet(
      rom,
      planOverworldSpriteEdit(rom, EMERALD_US_MAP_PROFILE, {
        graphicsId: graphic!.graphicsId,
        paletteTag: target.tag,
        frames,
        paletteColors,
        acceptSharedGraphics: false,
        acceptSharedPalette: false
      })
    )
    const decomp = prepareOverworldDecompBundle(candidate, EMERALD_US_MAP_PROFILE, {
      sessionId: '123e4567-e89b-42d3-a456-426614174000',
      graphicsId: graphic!.graphicsId,
      paletteTag: target.tag,
      paletteSlot: ORDINARY_OVERWORLD_PALETTE_SLOTS.get(target.tag)!,
      frames,
      paletteColors
    })
    const vanilla = emeraldOverworldSourcePalette(graphic!.graphicsId)!

    expect(decomp.manifest.palette.originalTag).toBe(vanilla.tag)
    expect(decomp.manifest.palette.originalSlot).toBe(vanilla.slot)
    expect(decomp.manifest.descriptor.paletteAssignmentChanged).toBe(true)
    expect(decomp.manifest.files.descriptorPatch).not.toBeNull()
  })
})

function digest(rom: RomImage): string {
  return createHash('sha256').update(rom.exportBytes()).digest('hex')
}
