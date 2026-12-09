import { decodePalette, decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  OBJECT_GRAPHICS_INFO_SIZE,
  readObjectGraphicsInventory,
  STANDARD_OBJECT_FRAME_COUNT,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import { describe, expect, it } from 'vitest'
import {
  OverworldSpriteEditError,
  planOverworldSpriteEdit,
  type OverworldSpriteEditErrorCode,
  type OverworldSpriteEditPlanRequest
} from './overworld-edit'

const ROM_SIZE = 0x12000
const GRAPHICS_ANCHOR = 0x20
const PALETTE_ANCHOR = 0x24
const GRAPHICS_TABLE = 0x100
const PALETTE_TABLE = 0x180
const DESCRIPTOR_A = 0x300
const DESCRIPTOR_B = DESCRIPTOR_A + OBJECT_GRAPHICS_INFO_SIZE
const DESCRIPTOR_C = DESCRIPTOR_B + OBJECT_GRAPHICS_INFO_SIZE
const DESCRIPTOR_D = DESCRIPTOR_C + OBJECT_GRAPHICS_INFO_SIZE
const STANDARD_ANIMS = 0x500
const CUSTOM_ANIMS = 0x540
const IMAGES_A = 0x600
const IMAGES_B = 0x680
const IMAGES_C = 0x700
const IMAGES_D = 0x780
const FRAME_SIZE = (16 * 32) / 2
const FRAME_DATA_A = 0x2000
const FRAME_DATA_B = 0x3000
const FRAME_DATA_C = 0x4000
const FRAME_DATA_D = 0x5000
const PALETTE_DATA_A = 0x10000
const PALETTE_DATA_B = 0x10020
const PALETTE_DATA_C = 0x10040
const PALETTE_DATA_D = 0x10060

interface FixtureOptions {
  readonly aliasSourceDescriptor?: boolean
  readonly donorShadow?: number
  readonly duplicateSourcePose?: boolean
  readonly paletteDTag?: number
  readonly shareFrameAcrossGraphics?: boolean
  readonly sharePaletteAcrossTags?: boolean
  readonly sourceAnimation?: 'standard' | 'custom'
  readonly sourceReflectionTag?: number
}

interface Fixture {
  readonly rom: RomImage
  readonly profile: MapProfileDefinition
}

interface MutableRequest {
  graphicsId: number
  paletteTag: number
  frames: number[][]
  paletteColors: number[]
  acceptSharedGraphics: boolean
  acceptSharedPalette: boolean
}

function pointer(offset: number): number {
  return 0x08000000 + offset
}

function buildFixture(options: FixtureOptions = {}): Fixture {
  const bytes = new Uint8Array(ROM_SIZE)
  const view = new DataView(bytes.buffer)
  const descriptorPointers = [DESCRIPTOR_A, DESCRIPTOR_B, DESCRIPTOR_C, DESCRIPTOR_D]
  if (options.aliasSourceDescriptor) descriptorPointers.push(DESCRIPTOR_A)

  view.setUint32(GRAPHICS_ANCHOR, pointer(GRAPHICS_TABLE), true)
  view.setUint32(PALETTE_ANCHOR, pointer(PALETTE_TABLE), true)
  descriptorPointers.forEach((offset, index) => {
    view.setUint32(GRAPHICS_TABLE + index * 4, pointer(offset), true)
  })

  writeDescriptor(view, DESCRIPTOR_A, {
    paletteTag: 0x1103,
    reflectionPaletteTag: options.sourceReflectionTag ?? 0x11ff,
    behavior: 0x10 | 2,
    animationTable: options.sourceAnimation === 'custom' ? CUSTOM_ANIMS : STANDARD_ANIMS,
    imageTable: IMAGES_A
  })
  writeDescriptor(view, DESCRIPTOR_B, {
    paletteTag: 0x1104,
    reflectionPaletteTag: 0x11ff,
    behavior: ((options.donorShadow ?? 1) << 4) | 3,
    animationTable: STANDARD_ANIMS,
    imageTable: IMAGES_B
  })
  writeDescriptor(view, DESCRIPTOR_C, {
    paletteTag: 0x1105,
    reflectionPaletteTag: 0x11ff,
    behavior: 0x10 | 4,
    animationTable: STANDARD_ANIMS,
    imageTable: IMAGES_C
  })
  writeDescriptor(view, DESCRIPTOR_D, {
    paletteTag: options.paletteDTag ?? 0x1106,
    reflectionPaletteTag: 0x11ff,
    behavior: 0x10 | 5,
    animationTable: STANDARD_ANIMS,
    imageTable: IMAGES_D
  })

  writeFrames(bytes, view, IMAGES_A, FRAME_DATA_A, 1)
  writeFrames(bytes, view, IMAGES_B, FRAME_DATA_B, 4)
  writeFrames(bytes, view, IMAGES_C, FRAME_DATA_C, 7)
  writeFrames(bytes, view, IMAGES_D, FRAME_DATA_D, 10)
  if (options.duplicateSourcePose) {
    view.setUint32(IMAGES_A + 8, pointer(FRAME_DATA_A), true)
  }
  if (options.shareFrameAcrossGraphics) {
    view.setUint32(IMAGES_B + 4 * 8, pointer(FRAME_DATA_A + 4 * FRAME_SIZE), true)
  }

  const paletteDTag = options.paletteDTag ?? 0x1106
  const paletteDData = options.sharePaletteAcrossTags ? PALETTE_DATA_B : PALETTE_DATA_D
  writePalette(view, PALETTE_TABLE, 0x1103, PALETTE_DATA_A)
  writePalette(view, PALETTE_TABLE + 8, 0x1104, PALETTE_DATA_B)
  writePalette(view, PALETTE_TABLE + 16, 0x1105, PALETTE_DATA_C)
  writePalette(view, PALETTE_TABLE + 24, paletteDTag, paletteDData)
  view.setUint32(PALETTE_TABLE + 32, 0, true)
  view.setUint16(PALETTE_TABLE + 36, 0xffff, true)
  writePaletteData(view, PALETTE_DATA_A, 0x0100)
  writePaletteData(view, PALETTE_DATA_B, 0x0200)
  writePaletteData(view, PALETTE_DATA_C, 0x0300)
  if (!options.sharePaletteAcrossTags) writePaletteData(view, PALETTE_DATA_D, 0x0400)

  const profile: MapProfileDefinition = {
    ...EMERALD_US_MAP_PROFILE,
    roots: {
      ...EMERALD_US_MAP_PROFILE.roots,
      objectEventGraphics: {
        ...EMERALD_US_MAP_PROFILE.roots.objectEventGraphics,
        baselineAddress: pointer(GRAPHICS_TABLE),
        referenceSites: [GRAPHICS_ANCHOR],
        byteLength: descriptorPointers.length * 4,
        entryCount: descriptorPointers.length
      },
      objectEventPalettes: {
        ...EMERALD_US_MAP_PROFILE.roots.objectEventPalettes,
        baselineAddress: pointer(PALETTE_TABLE),
        referenceSites: [PALETTE_ANCHOR],
        byteLength: 40,
        entryCount: 5
      }
    }
  }

  return { rom: RomImage.from(bytes), profile }
}

function writeDescriptor(
  view: DataView,
  offset: number,
  value: {
    readonly paletteTag: number
    readonly reflectionPaletteTag: number
    readonly behavior: number
    readonly animationTable: number
    readonly imageTable: number
  }
): void {
  view.setUint16(offset, 0xffff, true)
  view.setUint16(offset + 2, value.paletteTag, true)
  view.setUint16(offset + 4, value.reflectionPaletteTag, true)
  view.setUint16(offset + 6, FRAME_SIZE, true)
  view.setInt16(offset + 8, 16, true)
  view.setInt16(offset + 10, 32, true)
  view.setUint8(offset + 0x0c, value.behavior)
  view.setUint8(offset + 0x0d, 1)
  view.setUint32(offset + 0x18, pointer(value.animationTable), true)
  view.setUint32(offset + 0x1c, pointer(value.imageTable), true)
}

function writeFrames(
  bytes: Uint8Array,
  view: DataView,
  tableOffset: number,
  dataOffset: number,
  seed: number
): void {
  for (let frame = 0; frame < STANDARD_OBJECT_FRAME_COUNT; frame += 1) {
    const frameOffset = dataOffset + frame * FRAME_SIZE
    view.setUint32(tableOffset + frame * 8, pointer(frameOffset), true)
    view.setUint16(tableOffset + frame * 8 + 4, FRAME_SIZE, true)
    const index = (seed + frame) & 0x0f
    bytes.fill(index | (index << 4), frameOffset, frameOffset + FRAME_SIZE)
  }
}

function writePalette(view: DataView, entryOffset: number, tag: number, dataOffset: number): void {
  view.setUint32(entryOffset, pointer(dataOffset), true)
  view.setUint16(entryOffset + 4, tag, true)
}

function writePaletteData(view: DataView, offset: number, seed: number): void {
  for (let index = 0; index < 16; index += 1) {
    view.setUint16(offset + index * 2, (seed + index) & 0x7fff, true)
  }
}

function requestFor(fixture: Fixture, graphicsId: number, paletteTag?: number): MutableRequest {
  const inventory = readObjectGraphicsInventory(fixture.rom, fixture.profile)
  const graphic = inventory.entries.find((entry) => entry.graphicsId === graphicsId)!
  const selectedTag = paletteTag ?? graphic.paletteTag
  const palette = inventory.palettes.find((entry) => entry.tag === selectedTag)!
  return {
    graphicsId,
    paletteTag: selectedTag,
    frames: graphic.frames.map((frame) => [
      ...decodeTiled4bppIndices(frame.tiles, graphic.width, graphic.height)
    ]),
    paletteColors: decodePalette(palette.data),
    acceptSharedGraphics: false,
    acceptSharedPalette: false
  }
}

function expectProblem(
  action: () => unknown,
  code: OverworldSpriteEditErrorCode
): OverworldSpriteEditError {
  try {
    action()
  } catch (cause) {
    expect(cause).toBeInstanceOf(OverworldSpriteEditError)
    expect((cause as OverworldSpriteEditError).code).toBe(code)
    return cause as OverworldSpriteEditError
  }
  throw new Error(`Expected overworld edit problem ${code}`)
}

describe('planOverworldSpriteEdit', () => {
  it('writes a changed frame in place and verifies it through the inventory reader', () => {
    const fixture = buildFixture()
    const request = requestFor(fixture, 0)
    request.frames[3]![0] = (request.frames[3]![0]! + 1) & 0x0f

    const changeSet = planOverworldSpriteEdit(fixture.rom, fixture.profile, request)

    expect(changeSet.patches).toHaveLength(1)
    expect(changeSet.patches[0]).toMatchObject({
      offset: FRAME_DATA_A + 3 * FRAME_SIZE,
      reason: 'Overworld graphics #0 frame 3'
    })
    expect(changeSet.changedByteCount).toBe(FRAME_SIZE)

    const candidate = applyChangeSet(fixture.rom, changeSet)
    const frame = readObjectGraphicsInventory(candidate, fixture.profile).entries[0]!.frames[3]!
    expect([...decodeTiled4bppIndices(frame.tiles, 16, 32)]).toEqual(request.frames[3])
    expect(fixture.rom.readU8(FRAME_DATA_A + 3 * FRAME_SIZE)).not.toBe(
      candidate.readU8(FRAME_DATA_A + 3 * FRAME_SIZE)
    )
  })

  it('groups identical writes to a shared pose pointer and refuses contradictory poses', () => {
    const fixture = buildFixture({ duplicateSourcePose: true })
    const request = requestFor(fixture, 0)
    const next = (request.frames[0]![0]! + 1) & 0x0f
    request.frames[0]![0] = next
    request.frames[1]![0] = next

    const changeSet = planOverworldSpriteEdit(fixture.rom, fixture.profile, request)
    expect(changeSet.patches).toHaveLength(1)
    expect(changeSet.patches[0]?.offset).toBe(FRAME_DATA_A)
    expect(changeSet.patches[0]?.reason).toContain('frames 0, 1')

    const conflicting = requestFor(fixture, 0)
    conflicting.frames[0]![0] = 2
    conflicting.frames[1]![0] = 3
    expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, conflicting),
      'conflicting-shared-frame'
    )
  })

  it('requires graphics acknowledgement when another image table shares changed frame data', () => {
    const fixture = buildFixture({ shareFrameAcrossGraphics: true })
    const request = requestFor(fixture, 0)
    request.frames[4]![0] = (request.frames[4]![0]! + 1) & 0x0f

    const refused = expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, request),
      'shared-graphics'
    )
    expect(refused.message).toContain('0, 1')

    request.acceptSharedGraphics = true
    expect(planOverworldSpriteEdit(fixture.rom, fixture.profile, request).patches).toHaveLength(1)
  })

  it('reassigns only a canonical tag-slot pair and preserves the descriptor high nibble', () => {
    const fixture = buildFixture({ aliasSourceDescriptor: true })
    const request = requestFor(fixture, 0, 0x1104)

    const refused = expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, request),
      'shared-graphics'
    )
    expect(refused.message).toContain('0, 4')

    request.acceptSharedGraphics = true
    const changeSet = planOverworldSpriteEdit(fixture.rom, fixture.profile, request)
    expect(changeSet.patches.map((patch) => patch.offset)).toEqual([
      DESCRIPTOR_A + 2,
      DESCRIPTOR_A + 0x0c
    ])
    expect(changeSet.patches[1]?.before).toEqual(Uint8Array.of(0x12))
    expect(changeSet.patches[1]?.after).toEqual(Uint8Array.of(0x13))

    const entries = readObjectGraphicsInventory(
      applyChangeSet(fixture.rom, changeSet),
      fixture.profile
    ).entries
    for (const graphicsId of [0, 4]) {
      expect(entries[graphicsId]).toMatchObject({
        paletteTag: 0x1104,
        paletteSlot: 3,
        reflectionPaletteTag: 0x11ff,
        shadowSize: 1,
        inanimate: false,
        disableReflectionPaletteLoad: false
      })
    }
  })

  it('refuses unproven palette pairs and incompatible reflection behavior', () => {
    const noncanonical = buildFixture({ paletteDTag: 0x1200 })
    expectProblem(
      () =>
        planOverworldSpriteEdit(
          noncanonical.rom,
          noncanonical.profile,
          requestFor(noncanonical, 0, 0x1200)
        ),
      'unsafe-palette-assignment'
    )

    const specialSource = buildFixture({ sourceReflectionTag: 0x1102 })
    expectProblem(
      () =>
        planOverworldSpriteEdit(
          specialSource.rom,
          specialSource.profile,
          requestFor(specialSource, 0, 0x1104)
        ),
      'unsafe-palette-assignment'
    )

    const incompatibleDonor = buildFixture({ donorShadow: 0 })
    expectProblem(
      () =>
        planOverworldSpriteEdit(
          incompatibleDonor.rom,
          incompatibleDonor.profile,
          requestFor(incompatibleDonor, 0, 0x1104)
        ),
      'unsafe-palette-assignment'
    )

    const wrongProfile = buildFixture()
    const foreignProfile: MapProfileDefinition = {
      ...wrongProfile.profile,
      identity: { ...wrongProfile.profile.identity, id: 'emerald-compatible-but-unproven' }
    }
    expectProblem(
      () =>
        planOverworldSpriteEdit(
          wrongProfile.rom,
          foreignProfile,
          requestFor(wrongProfile, 0, 0x1104)
        ),
      'unsafe-palette-assignment'
    )
  })

  it('computes palette sharing from the data offset across different tags', () => {
    const fixture = buildFixture({ sharePaletteAcrossTags: true })
    const request = requestFor(fixture, 1)
    request.paletteColors[1] = (request.paletteColors[1]! + 1) & 0x7fff

    const refused = expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, request),
      'shared-palette'
    )
    expect(refused.message).toContain('1, 3')

    request.acceptSharedPalette = true
    const changeSet = planOverworldSpriteEdit(fixture.rom, fixture.profile, request)
    expect(changeSet.patches).toHaveLength(1)
    expect(changeSet.patches[0]?.offset).toBe(PALETTE_DATA_B)
    expect(changeSet.changedByteCount).toBe(32)
  })

  it('refuses no-ops, malformed frame data, and an unrecognised rig', () => {
    const fixture = buildFixture()
    expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, requestFor(fixture, 0)),
      'no-changes'
    )

    const malformed = requestFor(fixture, 0)
    malformed.frames[0] = malformed.frames[0]!.slice(1)
    expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, malformed),
      'invalid-input'
    )

    const transparent = requestFor(fixture, 0)
    transparent.paletteColors[0] = (transparent.paletteColors[0]! + 1) & 0x7fff
    expectProblem(
      () => planOverworldSpriteEdit(fixture.rom, fixture.profile, transparent),
      'invalid-input'
    )

    const custom = buildFixture({ sourceAnimation: 'custom' })
    expectProblem(
      () =>
        planOverworldSpriteEdit(
          custom.rom,
          custom.profile,
          requestFor(custom, 0) as OverworldSpriteEditPlanRequest
        ),
      'unsupported-rig'
    )
  })
})
