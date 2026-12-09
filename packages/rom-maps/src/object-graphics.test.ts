import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import type { MapProfileDefinition } from './map-profile'
import {
  OBJECT_GRAPHICS_INFO_SIZE,
  readObjectGraphicsInventory,
  STANDARD_OBJECT_FRAME_COUNT
} from './object-graphics'

const ROM_SIZE = 0x6000
const GRAPHICS_ANCHOR = 0x20
const PALETTE_ANCHOR = 0x24
const GRAPHICS_TABLE = 0x100
const PALETTE_TABLE = 0x140
const DESCRIPTOR_A = 0x200
const DESCRIPTOR_B = DESCRIPTOR_A + OBJECT_GRAPHICS_INFO_SIZE
const DESCRIPTOR_CUSTOM = DESCRIPTOR_B + OBJECT_GRAPHICS_INFO_SIZE
const STANDARD_ANIMS = 0x400
const CUSTOM_ANIMS = 0x440
const IMAGES_A = 0x500
const IMAGES_B = 0x580
const IMAGES_CUSTOM = 0x600
const FRAME_BYTES = 16 * 32
const FRAME_SIZE = FRAME_BYTES / 2
const FRAME_DATA_A = 0x1000
const FRAME_DATA_B = 0x2000
const FRAME_DATA_CUSTOM = 0x3000
const PALETTE_DATA = 0x4000

function pointer(offset: number): number {
  return 0x08000000 + offset
}

interface Fixture {
  readonly bytes: Uint8Array
  readonly profile: MapProfileDefinition
}

function buildFixture(): Fixture {
  const bytes = new Uint8Array(ROM_SIZE)
  const view = new DataView(bytes.buffer)

  view.setUint32(GRAPHICS_ANCHOR, pointer(GRAPHICS_TABLE), true)
  view.setUint32(PALETTE_ANCHOR, pointer(PALETTE_TABLE), true)

  // Two distinct descriptors establish the standard animation-table mode. A
  // fourth graphics id aliases descriptor A and must not get an extra vote.
  view.setUint32(GRAPHICS_TABLE, pointer(DESCRIPTOR_A), true)
  view.setUint32(GRAPHICS_TABLE + 4, pointer(DESCRIPTOR_B), true)
  view.setUint32(GRAPHICS_TABLE + 8, pointer(DESCRIPTOR_CUSTOM), true)
  view.setUint32(GRAPHICS_TABLE + 12, pointer(DESCRIPTOR_A), true)

  writeDescriptor(view, DESCRIPTOR_A, {
    paletteTag: 10,
    behavior: 0xb5,
    tracks: 3,
    animationTable: STANDARD_ANIMS,
    imageTable: IMAGES_A
  })
  writeDescriptor(view, DESCRIPTOR_B, {
    paletteTag: 11,
    behavior: 0x12,
    tracks: 1,
    animationTable: STANDARD_ANIMS,
    imageTable: IMAGES_B
  })
  writeDescriptor(view, DESCRIPTOR_CUSTOM, {
    paletteTag: 10,
    behavior: 0x01,
    tracks: 2,
    animationTable: CUSTOM_ANIMS,
    imageTable: IMAGES_CUSTOM
  })

  writeFrames(bytes, view, IMAGES_A, FRAME_DATA_A, STANDARD_OBJECT_FRAME_COUNT, 0x10)
  writeFrames(bytes, view, IMAGES_B, FRAME_DATA_B, STANDARD_OBJECT_FRAME_COUNT, 0x20)
  writeFrames(bytes, view, IMAGES_CUSTOM, FRAME_DATA_CUSTOM, 1, 0x30)

  // Two tags intentionally share bytes. Tags, table indices and data identity
  // are three different concepts and the inventory must preserve all three.
  writePalette(view, PALETTE_TABLE, 10, PALETTE_DATA)
  writePalette(view, PALETTE_TABLE + 8, 11, PALETTE_DATA)
  view.setUint32(PALETTE_TABLE + 16, 0, true)
  view.setUint16(PALETTE_TABLE + 20, 0, true)
  for (let index = 0; index < 32; index += 1) bytes[PALETTE_DATA + index] = index

  const profile: MapProfileDefinition = {
    ...EMERALD_US_MAP_PROFILE,
    roots: {
      ...EMERALD_US_MAP_PROFILE.roots,
      objectEventGraphics: {
        ...EMERALD_US_MAP_PROFILE.roots.objectEventGraphics,
        baselineAddress: pointer(GRAPHICS_TABLE),
        referenceSites: [GRAPHICS_ANCHOR],
        byteLength: 16,
        entryCount: 4
      },
      objectEventPalettes: {
        ...EMERALD_US_MAP_PROFILE.roots.objectEventPalettes,
        baselineAddress: pointer(PALETTE_TABLE),
        referenceSites: [PALETTE_ANCHOR],
        byteLength: 24,
        entryCount: 3
      }
    }
  }

  return { bytes, profile }
}

function writeDescriptor(
  view: DataView,
  offset: number,
  value: {
    readonly paletteTag: number
    readonly behavior: number
    readonly tracks: number
    readonly animationTable: number
    readonly imageTable: number
  }
): void {
  view.setUint16(offset, 0xffff, true)
  view.setUint16(offset + 2, value.paletteTag, true)
  view.setUint16(offset + 4, 0x1234, true)
  view.setUint16(offset + 6, FRAME_SIZE, true)
  view.setInt16(offset + 8, 16, true)
  view.setInt16(offset + 10, 32, true)
  view.setUint8(offset + 0x0c, value.behavior)
  view.setUint8(offset + 0x0d, value.tracks)
  view.setUint32(offset + 0x18, pointer(value.animationTable), true)
  view.setUint32(offset + 0x1c, pointer(value.imageTable), true)
}

function writeFrames(
  bytes: Uint8Array,
  view: DataView,
  tableOffset: number,
  dataOffset: number,
  count: number,
  seed: number
): void {
  for (let frame = 0; frame < count; frame += 1) {
    const tableEntry = tableOffset + frame * 8
    const frameOffset = dataOffset + frame * FRAME_SIZE
    view.setUint32(tableEntry, pointer(frameOffset), true)
    view.setUint16(tableEntry + 4, FRAME_SIZE, true)
    bytes.fill(seed + frame, frameOffset, frameOffset + FRAME_SIZE)
  }
}

function writePalette(view: DataView, tableEntry: number, tag: number, dataOffset: number): void {
  view.setUint32(tableEntry, pointer(dataOffset), true)
  view.setUint16(tableEntry + 4, tag, true)
}

describe('readObjectGraphicsInventory', () => {
  it('recognises only the dominant 16x32 nine-frame structure', () => {
    const { bytes, profile } = buildFixture()
    const inventory = readObjectGraphicsInventory(RomImage.from(bytes), profile)

    expect(inventory.standardHumanAnimationTablePointer).toBe(pointer(STANDARD_ANIMS))
    expect(inventory.entries.map((entry) => entry.rig)).toEqual([
      'standard-human-16x32',
      'standard-human-16x32',
      'unknown',
      'standard-human-16x32'
    ])
    expect(inventory.entries[0].frames).toHaveLength(9)
    expect(inventory.entries[2].frames).toHaveLength(1)
    expect(inventory.entries[0].frames[8].tiles).toEqual(new Uint8Array(FRAME_SIZE).fill(0x18))
  })

  it('exposes descriptor flags and exact frame provenance', () => {
    const { bytes, profile } = buildFixture()
    const entry = readObjectGraphicsInventory(RomImage.from(bytes), profile).entries[0]

    expect(entry).toMatchObject({
      graphicsId: 0,
      descriptorPointer: pointer(DESCRIPTOR_A),
      descriptorOffset: DESCRIPTOR_A,
      paletteTag: 10,
      reflectionPaletteTag: 0x1234,
      declaredSize: FRAME_SIZE,
      width: 16,
      height: 32,
      frameSize: FRAME_SIZE,
      paletteSlot: 5,
      shadowSize: 3,
      inanimate: false,
      disableReflectionPaletteLoad: true,
      tracks: 3,
      animationTablePointer: pointer(STANDARD_ANIMS),
      animationTableOffset: STANDARD_ANIMS,
      imageTablePointer: pointer(IMAGES_A),
      imageTableOffset: IMAGES_A
    })
    expect(entry.frames[4]).toMatchObject({
      index: 4,
      tableEntryOffset: IMAGES_A + 4 * 8,
      dataPointer: pointer(FRAME_DATA_A + 4 * FRAME_SIZE),
      dataOffset: FRAME_DATA_A + 4 * FRAME_SIZE,
      size: FRAME_SIZE
    })
  })

  it('reports aliases by pointer identity and includes the selected id', () => {
    const { bytes, profile } = buildFixture()
    const entries = readObjectGraphicsInventory(RomImage.from(bytes), profile).entries

    expect(entries[0].descriptorSharedByIds).toEqual([0, 3])
    expect(entries[0].imageSharedByIds).toEqual([0, 3])
    expect(entries[3].imageSharedByIds).toEqual([0, 3])
    expect(entries[0].animationSharedByIds).toEqual([0, 1, 3])
    expect(entries[2].imageSharedByIds).toEqual([2])
  })

  it('keeps palette tags, slots, table positions, data and aliases distinct', () => {
    const { bytes, profile } = buildFixture()
    const palettes = readObjectGraphicsInventory(RomImage.from(bytes), profile).palettes

    expect(palettes).toHaveLength(2)
    expect(palettes[0]).toMatchObject({
      tableIndex: 0,
      tableEntryOffset: PALETTE_TABLE,
      tag: 10,
      dataPointer: pointer(PALETTE_DATA),
      dataOffset: PALETTE_DATA,
      graphicsIds: [0, 1, 2, 3],
      tagGraphicsIds: [0, 2, 3],
      paletteSlots: [1, 5],
      dataSharedByTableIndices: [0, 1],
      tagSharedByTableIndices: [0]
    })
    expect(palettes[0].data).toEqual(Uint8Array.from({ length: 32 }, (_, index) => index))
    expect(palettes[1].graphicsIds).toEqual([0, 1, 2, 3])
    expect(palettes[1].tagGraphicsIds).toEqual([1])
    expect(palettes[1].paletteSlots).toEqual([2])
  })

  it('keeps malformed graphics in the palette edit blast radius', () => {
    const { bytes, profile } = buildFixture()
    new DataView(bytes.buffer).setUint16(IMAGES_CUSTOM + 4, FRAME_SIZE - 1, true)

    const inventory = readObjectGraphicsInventory(RomImage.from(bytes), profile)

    expect(inventory.entries.some((entry) => entry.graphicsId === 2)).toBe(false)
    expect(inventory.palettes[0].tagGraphicsIds).toEqual([0, 2, 3])
    expect(inventory.palettes[0].graphicsIds).toEqual([0, 1, 2, 3])
  })

  it('downgrades one descriptor when any of its nine frame records is invalid', () => {
    const { bytes, profile } = buildFixture()
    new DataView(bytes.buffer).setUint16(IMAGES_B + 8 * 8 + 4, FRAME_SIZE - 1, true)

    const entries = readObjectGraphicsInventory(RomImage.from(bytes), profile).entries

    expect(entries[0].rig).toBe('standard-human-16x32')
    expect(entries[1].rig).toBe('unknown')
    // The nine-frame structural guarantee is gone, but measurement still
    // keeps every frame before the broken record: eight validate, the ninth
    // stops the walk.
    expect(entries[1].frames).toHaveLength(8)
  })

  it('preserves allocation size without mistaking it for per-frame length', () => {
    const { bytes, profile } = buildFixture()
    new DataView(bytes.buffer).setUint16(DESCRIPTOR_CUSTOM + 6, FRAME_SIZE * 2, true)

    const inventory = readObjectGraphicsInventory(RomImage.from(bytes), profile)

    expect(inventory.entries.map((entry) => entry.graphicsId)).toEqual([0, 1, 2, 3])
    expect(inventory.entries[2].declaredSize).toBe(FRAME_SIZE * 2)
    expect(inventory.entries[2].frameSize).toBe(FRAME_SIZE)
  })

  it('does not mutate its ROM input', () => {
    const { bytes, profile } = buildFixture()
    const rom = RomImage.from(bytes)
    const before = rom.exportBytes()

    readObjectGraphicsInventory(rom, profile)

    expect(rom.exportBytes()).toEqual(before)
  })
})
