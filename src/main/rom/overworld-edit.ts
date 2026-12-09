import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage } from '@gen3/rom-core'
import {
  readObjectGraphicsInventory,
  type MapProfileDefinition,
  type ObjectGraphicsInventory,
  type ObjectGraphicsInventoryEntry,
  type ObjectGraphicsPalette
} from '@gen3/rom-maps'

const STANDARD_WIDTH = 16
const STANDARD_HEIGHT = 32
const STANDARD_FRAME_COUNT = 9
const PALETTE_COLOR_COUNT = 16
export const ORDINARY_REFLECTION_PALETTE_TAG = 0x11ff
export const EMERALD_US_OVERWORLD_PROFILE_ID = 'emerald-us-1.0'

/**
 * Palette tags and OBJ palette slots proven as interchangeable ordinary-NPC
 * pairs in Emerald. A tag alone is not enough: the descriptor tells the
 * engine which hardware slot receives that tag.
 */
export const ORDINARY_OVERWORLD_PALETTE_SLOTS: ReadonlyMap<number, number> = new Map([
  [0x1103, 2],
  [0x1104, 3],
  [0x1105, 4],
  [0x1106, 5]
])

export interface OverworldSpriteEditPlanRequest {
  readonly graphicsId: number
  readonly paletteTag: number
  /** Nine row-major 16x32 frames containing palette indices 0-15. */
  readonly frames: readonly (readonly number[])[]
  /** Sixteen BGR555 colours for the selected palette tag. */
  readonly paletteColors: readonly number[]
  readonly acceptSharedGraphics: boolean
  readonly acceptSharedPalette: boolean
}

export type OverworldSpriteEditErrorCode =
  | 'invalid-input'
  | 'graphics-not-found'
  | 'unsupported-rig'
  | 'palette-not-found'
  | 'unsafe-palette-assignment'
  | 'conflicting-shared-frame'
  | 'shared-graphics'
  | 'shared-palette'
  | 'no-changes'
  | 'verification-failed'

export class OverworldSpriteEditError extends Error {
  constructor(
    readonly code: OverworldSpriteEditErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'OverworldSpriteEditError'
  }
}

interface PlannedFrameWrite {
  readonly offset: number
  readonly frameIndices: number[]
  readonly bytes: Uint8Array
}

/**
 * Plans and verifies an in-place edit of a recognised Emerald human rig.
 *
 * Nothing is applied to `rom`. The returned ChangeSet has already been applied
 * to a candidate image and read back through `readObjectGraphicsInventory`.
 * The caller may therefore stage it through the ordinary document-session
 * path, which retains stale-byte preconditions and undo information.
 */
export function planOverworldSpriteEdit(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: OverworldSpriteEditPlanRequest
): ChangeSet {
  validateScalarInput(request)

  const inventory = readObjectGraphicsInventory(rom, profile)
  const graphic = inventory.entries.find((entry) => entry.graphicsId === request.graphicsId)
  if (!graphic) {
    throw problem(
      'graphics-not-found',
      `Overworld graphics ID ${request.graphicsId} is not a decodable static descriptor.`
    )
  }
  requireStandardHuman(graphic)

  const targetPalette = paletteForTag(inventory, request.paletteTag)
  const encodedFrames = encodeFrames(request.frames, graphic)
  const encodedPalette = encodePalette(request.paletteColors)
  if (encodedPalette[0] !== targetPalette.data[0] || encodedPalette[1] !== targetPalette.data[1]) {
    throw problem(
      'invalid-input',
      'Palette index 0 is the transparent OBJ colour and must remain unchanged.'
    )
  }
  const assignment = request.paletteTag !== graphic.paletteTag
  const targetSlot = assignment
    ? resolveOrdinaryOverworldPaletteSlot(profile, inventory, graphic, request.paletteTag)
    : graphic.paletteSlot

  const descriptorChanges =
    graphic.paletteTag !== request.paletteTag || graphic.paletteSlot !== targetSlot
  if (
    descriptorChanges &&
    graphic.descriptorSharedByIds.some((graphicsId) => graphicsId !== graphic.graphicsId) &&
    !request.acceptSharedGraphics
  ) {
    throw problem(
      'shared-graphics',
      `Graphics ID ${graphic.graphicsId}'s descriptor is shared by IDs ` +
        `${formatIds(graphic.descriptorSharedByIds)}. Palette assignment changes all of them.`
    )
  }

  const frameWrites = groupFrameWrites(graphic, encodedFrames)
  const changedFrameWrites = frameWrites.filter(
    (write) => !bytesEqual(rom.readBytes(write.offset, write.bytes.length), write.bytes)
  )
  if (changedFrameWrites.length > 0) {
    const affected = graphicsUsingFrameOffsets(
      inventory,
      new Set(changedFrameWrites.map((write) => write.offset))
    )
    for (const graphicsId of graphic.imageSharedByIds) affected.add(graphicsId)
    if (hasOtherGraphicsId(affected, graphic.graphicsId) && !request.acceptSharedGraphics) {
      throw problem(
        'shared-graphics',
        `The changed frame bytes are shared by graphics IDs ${formatIds(affected)}. ` +
          'Acknowledge the shared graphics impact before replacing them.'
      )
    }
  }

  const paletteChanges = !bytesEqual(targetPalette.data, encodedPalette)
  if (paletteChanges) {
    const affected = graphicsUsingPaletteData(inventory, targetPalette.dataOffset)
    if (assignment) {
      for (const graphicsId of graphic.descriptorSharedByIds) affected.add(graphicsId)
    }
    if (affected.size > 1 && !request.acceptSharedPalette) {
      throw problem(
        'shared-palette',
        `Palette 0x${hex(request.paletteTag, 4)} changes graphics IDs ${formatIds(affected)} ` +
          'because they resolve to the same palette data.'
      )
    }
  }

  if (changedFrameWrites.length === 0 && !descriptorChanges && !paletteChanges) {
    throw problem('no-changes', 'The overworld sprite draft is identical to the ROM.')
  }

  const builder = new ChangeSetBuilder(rom, `Replace overworld graphics #${graphic.graphicsId}`)
  for (const write of changedFrameWrites) {
    builder.patch(
      write.offset,
      write.bytes,
      `Overworld graphics #${graphic.graphicsId} frame${write.frameIndices.length === 1 ? '' : 's'} ` +
        write.frameIndices.join(', ')
    )
  }

  if (graphic.paletteTag !== request.paletteTag) {
    builder.patch(
      graphic.descriptorOffset + 2,
      u16le(request.paletteTag),
      `Assign palette tag 0x${hex(request.paletteTag, 4)} to graphics #${graphic.graphicsId}`
    )
  }
  if (graphic.paletteSlot !== targetSlot) {
    const behavior = rom.readU8(graphic.descriptorOffset + 0x0c)
    builder.patch(
      graphic.descriptorOffset + 0x0c,
      Uint8Array.of((behavior & 0xf0) | targetSlot),
      `Assign OBJ palette slot ${targetSlot} to graphics #${graphic.graphicsId}`
    )
  }
  if (paletteChanges) {
    builder.patch(
      targetPalette.dataOffset,
      encodedPalette,
      `Recolor overworld palette 0x${hex(request.paletteTag, 4)}`
    )
  }

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (cause) {
    throw problem(
      'verification-failed',
      `The overworld patches could not form a safe candidate: ${messageOf(cause)}`
    )
  }

  verifyCandidate(
    candidate,
    profile,
    graphic,
    targetPalette,
    targetSlot,
    request,
    encodedFrames,
    encodedPalette,
    descriptorChanges
  )
  return changeSet
}

function validateScalarInput(request: OverworldSpriteEditPlanRequest): void {
  if (!Number.isSafeInteger(request.graphicsId) || request.graphicsId < 0) {
    throw problem('invalid-input', 'The graphics ID must be a non-negative integer.')
  }
  if (
    !Number.isSafeInteger(request.paletteTag) ||
    request.paletteTag < 0 ||
    request.paletteTag > 0xffff
  ) {
    throw problem('invalid-input', 'The palette tag must be a 16-bit integer.')
  }
}

function requireStandardHuman(graphic: ObjectGraphicsInventoryEntry): void {
  if (
    graphic.rig !== 'standard-human-16x32' ||
    graphic.width !== STANDARD_WIDTH ||
    graphic.height !== STANDARD_HEIGHT ||
    graphic.frames.length !== STANDARD_FRAME_COUNT
  ) {
    throw problem(
      'unsupported-rig',
      `Graphics ID ${graphic.graphicsId} is not a proven nine-frame 16x32 human rig.`
    )
  }
}

function paletteForTag(inventory: ObjectGraphicsInventory, tag: number): ObjectGraphicsPalette {
  const palette = inventory.palettes
    .filter((candidate) => candidate.tag === tag)
    .sort((left, right) => left.tableIndex - right.tableIndex)[0]
  if (!palette) {
    throw problem('palette-not-found', `Overworld palette tag 0x${hex(tag, 4)} was not found.`)
  }
  return palette
}

/**
 * Resolves a tag to the hardware OBJ slot proven safe for this ordinary NPC.
 * Shared by the binary writer and source exporter so both backends enforce the
 * same tag+slot+reflection contract.
 */
export function resolveOrdinaryOverworldPaletteSlot(
  profile: MapProfileDefinition,
  inventory: ObjectGraphicsInventory,
  source: ObjectGraphicsInventoryEntry,
  tag: number
): number {
  if (profile.identity.id !== EMERALD_US_OVERWORLD_PROFILE_ID) {
    throw problem(
      'unsafe-palette-assignment',
      `The ordinary palette-slot policy is proven only for ${EMERALD_US_OVERWORLD_PROFILE_ID}, not ` +
        `${profile.identity.id}.`
    )
  }
  const slot = ORDINARY_OVERWORLD_PALETTE_SLOTS.get(tag)
  if (slot === undefined) {
    throw problem(
      'unsafe-palette-assignment',
      `Palette 0x${hex(tag, 4)} has no proven ordinary-NPC OBJ slot pairing.`
    )
  }
  if (!hasOrdinaryReflectionSemantics(source)) {
    throw problem(
      'unsafe-palette-assignment',
      `Graphics ID ${source.graphicsId} does not use the ordinary 0x11FF reflection-palette contract.`
    )
  }

  const donor = inventory.entries.find(
    (entry) =>
      entry.paletteTag === tag &&
      entry.paletteSlot === slot &&
      hasOrdinaryReflectionSemantics(entry) &&
      behaviorFlagsCompatible(source, entry)
  )
  if (!donor) {
    throw problem(
      'unsafe-palette-assignment',
      `No compatible ordinary descriptor proves palette 0x${hex(tag, 4)} belongs in OBJ slot ${slot}.`
    )
  }
  return slot
}

function hasOrdinaryReflectionSemantics(entry: ObjectGraphicsInventoryEntry): boolean {
  return (
    entry.reflectionPaletteTag === ORDINARY_REFLECTION_PALETTE_TAG &&
    !entry.inanimate &&
    !entry.disableReflectionPaletteLoad
  )
}

/** The high nibble retained during assignment must describe a proven peer. */
function behaviorFlagsCompatible(
  source: ObjectGraphicsInventoryEntry,
  donor: ObjectGraphicsInventoryEntry
): boolean {
  return (
    source.shadowSize === donor.shadowSize &&
    source.inanimate === donor.inanimate &&
    source.disableReflectionPaletteLoad === donor.disableReflectionPaletteLoad
  )
}

function encodeFrames(
  frames: readonly (readonly number[])[],
  graphic: ObjectGraphicsInventoryEntry
): Uint8Array[] {
  if (frames.length !== STANDARD_FRAME_COUNT) {
    throw problem(
      'invalid-input',
      `A standard human replacement needs exactly ${STANDARD_FRAME_COUNT} frames.`
    )
  }

  return frames.map((frame, index) => {
    try {
      return encodeTiled4bppIndices(frame, graphic.width, graphic.height)
    } catch (cause) {
      throw problem('invalid-input', `Frame ${index}: ${messageOf(cause)}`)
    }
  })
}

function encodePalette(colors: readonly number[]): Uint8Array {
  if (colors.length !== PALETTE_COLOR_COUNT) {
    throw problem(
      'invalid-input',
      `An overworld palette needs exactly ${PALETTE_COLOR_COUNT} colours.`
    )
  }

  const bytes = new Uint8Array(PALETTE_COLOR_COUNT * 2)
  colors.forEach((color, index) => {
    if (!Number.isInteger(color) || color < 0 || color > 0x7fff) {
      throw problem('invalid-input', `Palette colour ${index} is not a 15-bit BGR555 value.`)
    }
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = color >>> 8
  })
  return bytes
}

function groupFrameWrites(
  graphic: ObjectGraphicsInventoryEntry,
  encoded: readonly Uint8Array[]
): PlannedFrameWrite[] {
  const byOffset = new Map<number, PlannedFrameWrite>()
  graphic.frames.forEach((frame, index) => {
    const bytes = encoded[index]!
    const existing = byOffset.get(frame.dataOffset)
    if (!existing) {
      byOffset.set(frame.dataOffset, { offset: frame.dataOffset, frameIndices: [index], bytes })
      return
    }
    if (!bytesEqual(existing.bytes, bytes)) {
      throw problem(
        'conflicting-shared-frame',
        `Frames ${existing.frameIndices.join(', ')} and ${index} share ROM offset ` +
          `0x${hex(frame.dataOffset)}, but the draft gives them different pixels.`
      )
    }
    existing.frameIndices.push(index)
  })
  return [...byOffset.values()].sort((left, right) => left.offset - right.offset)
}

function graphicsUsingFrameOffsets(
  inventory: ObjectGraphicsInventory,
  offsets: ReadonlySet<number>
): Set<number> {
  const affected = new Set<number>()
  for (const entry of inventory.entries) {
    if (entry.frames.some((frame) => offsets.has(frame.dataOffset))) {
      affected.add(entry.graphicsId)
    }
  }
  return affected
}

function graphicsUsingPaletteData(
  inventory: ObjectGraphicsInventory,
  dataOffset: number
): Set<number> {
  const affected = new Set<number>()
  for (const palette of inventory.palettes) {
    if (palette.dataOffset !== dataOffset) continue
    for (const graphicsId of palette.graphicsIds) affected.add(graphicsId)
  }
  return affected
}

function verifyCandidate(
  candidate: RomImage,
  profile: MapProfileDefinition,
  original: ObjectGraphicsInventoryEntry,
  originalTargetPalette: ObjectGraphicsPalette,
  targetSlot: number,
  request: OverworldSpriteEditPlanRequest,
  encodedFrames: readonly Uint8Array[],
  encodedPalette: Uint8Array,
  descriptorChanges: boolean
): void {
  const after = readObjectGraphicsInventory(candidate, profile)
  const graphic = after.entries.find((entry) => entry.graphicsId === request.graphicsId)
  const failures: string[] = []

  if (!graphic) {
    failures.push('the edited graphics descriptor no longer decodes')
  } else {
    if (graphic.rig !== 'standard-human-16x32' || graphic.frames.length !== STANDARD_FRAME_COUNT) {
      failures.push('the edited graphic no longer has the proven standard-human rig')
    }
    if (graphic.paletteTag !== request.paletteTag) {
      failures.push(
        `palette tag is 0x${hex(graphic.paletteTag, 4)}, not 0x${hex(request.paletteTag, 4)}`
      )
    }
    if (graphic.paletteSlot !== targetSlot) {
      failures.push(`palette slot is ${graphic.paletteSlot}, not ${targetSlot}`)
    }
    if (graphic.reflectionPaletteTag !== original.reflectionPaletteTag) {
      failures.push('the reflection palette tag changed')
    }
    if (
      graphic.shadowSize !== original.shadowSize ||
      graphic.inanimate !== original.inanimate ||
      graphic.disableReflectionPaletteLoad !== original.disableReflectionPaletteLoad ||
      graphic.tracks !== original.tracks
    ) {
      failures.push('descriptor flags outside the palette slot changed')
    }

    graphic.frames.forEach((frame, index) => {
      if (!bytesEqual(frame.tiles, encodedFrames[index]!)) {
        failures.push(`frame ${index} does not read back as requested`)
      }
    })
  }

  if (descriptorChanges) {
    for (const graphicsId of original.descriptorSharedByIds) {
      const alias = after.entries.find((entry) => entry.graphicsId === graphicsId)
      if (!alias || alias.paletteTag !== request.paletteTag || alias.paletteSlot !== targetSlot) {
        failures.push(`descriptor alias graphics ID ${graphicsId} did not receive the assignment`)
      }
    }
  }

  const palette = after.palettes.find(
    (candidate) => candidate.tableIndex === originalTargetPalette.tableIndex
  )
  if (!palette || palette.tag !== request.paletteTag) {
    failures.push('the selected palette table entry no longer resolves')
  } else if (palette.dataOffset !== originalTargetPalette.dataOffset) {
    failures.push('the selected palette table entry resolves to different data')
  } else if (!bytesEqual(palette.data, encodedPalette)) {
    failures.push('the selected palette does not read back as requested')
  }

  if (failures.length > 0) {
    throw problem(
      'verification-failed',
      `Overworld candidate verification failed: ${failures.join('; ')}.`
    )
  }
}

function hasOtherGraphicsId(ids: ReadonlySet<number>, selected: number): boolean {
  return [...ids].some((graphicsId) => graphicsId !== selected)
}

function formatIds(ids: Iterable<number>): string {
  return [...new Set(ids)].sort((left, right) => left - right).join(', ')
}

function u16le(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, value >>> 8)
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function hex(value: number, width = 1): string {
  return value.toString(16).toUpperCase().padStart(width, '0')
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function problem(code: OverworldSpriteEditErrorCode, message: string): OverworldSpriteEditError {
  return new OverworldSpriteEditError(code, message)
}
