import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { AllocationSession, isRefusal, type FreeSpaceReport } from '@gen3/rom-alloc'
import {
  readObjectGraphicsInventory,
  SPRITE_FRAME_IMAGE_SIZE,
  type MapProfileDefinition,
  type ObjectAnimationCommand,
  type ObjectGraphicsInventoryEntry
} from '@gen3/rom-maps'

const ANIMS_POINTER_FIELD = 0x18
const IMAGES_POINTER_FIELD = 0x1c
const STRUCT_ALIGNMENT = 4

/**
 * Growing one overworld character: more frames, a rewritten animation table.
 *
 * The operation is deliberately a *detach*: the character's pixel data, image
 * table, animation sequences, and animation table are all written fresh into
 * allocated space, and only this descriptor's two pointers move. The old
 * structures are never touched, so the many characters sharing
 * `sAnimTable_Standard` — or a whole shared image table — keep exactly what
 * they had. The one acknowledgement is for a shared *descriptor*, because
 * aliased graphics IDs are the same character by construction.
 *
 * Two floors keep the engine safe: the new table may not have fewer
 * animations than the old one decoded (movement code indexes the table
 * blindly with ANIM_STD_* constants, so a shorter table would send it off the
 * end), and the frame list may not shrink for the same reason one level down.
 * Frames stream to VRAM per animation step, so growth costs ROM bytes only.
 */

export interface OverworldFrameGrowthPlanRequest {
  readonly graphicsId: number
  /** Complete pixel state, row-major palette indices, existing frames first. */
  readonly frames: readonly (readonly number[])[]
  /** Complete replacement animation table. */
  readonly animations: readonly { readonly commands: readonly ObjectAnimationCommand[] }[]
  readonly acceptSharedGraphics: boolean
}

export interface OverworldFrameGrowthContext {
  readonly survey: FreeSpaceReport
}

export type OverworldFrameGrowthErrorCode =
  | 'invalid-input'
  | 'graphics-not-found'
  | 'shrink-refused'
  | 'shared-graphics'
  | 'no-changes'
  | 'no-space'
  | 'verification-failed'

export class OverworldFrameGrowthError extends Error {
  constructor(
    readonly code: OverworldFrameGrowthErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'OverworldFrameGrowthError'
  }
}

/** Validates, allocates, writes, and verifies the grown character in one ChangeSet. */
export function planOverworldFrameGrowth(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: OverworldFrameGrowthPlanRequest,
  context: OverworldFrameGrowthContext
): ChangeSet {
  const inventory = readObjectGraphicsInventory(rom, profile)
  const graphic = inventory.entries.find((entry) => entry.graphicsId === request.graphicsId)
  if (!graphic) {
    throw problem(
      'graphics-not-found',
      `Overworld graphics ID ${request.graphicsId} is not a decodable static descriptor.`
    )
  }
  if (graphic.animations.length === 0) {
    throw problem(
      'invalid-input',
      `Graphics ID ${graphic.graphicsId}'s current animation table does not decode, so there is ` +
        'no safe floor for how many animations the engine expects of it.'
    )
  }
  if (request.frames.length < graphic.frames.length) {
    throw problem(
      'shrink-refused',
      `Graphics ID ${graphic.graphicsId} has ${graphic.frames.length} measured frames; a grown ` +
        `character may not have fewer (got ${request.frames.length}).`
    )
  }
  if (request.animations.length < graphic.animations.length) {
    throw problem(
      'shrink-refused',
      `Graphics ID ${graphic.graphicsId}'s animation table has ${graphic.animations.length} ` +
        `entries the engine may index; a replacement may not have fewer (got ${request.animations.length}).`
    )
  }
  validateAnimations(request)

  const sharedIds = graphic.descriptorSharedByIds.filter((id) => id !== graphic.graphicsId)
  if (sharedIds.length > 0 && !request.acceptSharedGraphics) {
    throw problem(
      'shared-graphics',
      `Graphics ID ${graphic.graphicsId}'s descriptor is shared by IDs ${sharedIds.join(', ')}. ` +
        'Growing it changes all of them together.'
    )
  }

  const encodedFrames = encodeFrames(request, graphic)
  if (
    request.frames.length === graphic.frames.length &&
    encodedFrames.every((bytes, index) => bytesEqual(bytes, graphic.frames[index]!.tiles)) &&
    animationsEqual(request.animations, graphic.animations)
  ) {
    throw problem('no-changes', 'The grown draft is identical to what the ROM already holds.')
  }

  // Block A: every frame's pixels, then the image table naming them.
  // Block B: every animation sequence, then the table naming those.
  // Pixels first keeps everything aligned for free: a frame is a whole number
  // of 32-byte tiles, and a sequence a whole number of 4-byte commands.
  const session = new AllocationSession(context.survey)
  const imageBlock = buildImageBlock(encodedFrames, graphic)
  const animationBlock = buildAnimationBlock(request.animations)

  const imageProposal = session.propose(
    imageBlock.bytes.length,
    STRUCT_ALIGNMENT,
    `Grown frames for overworld graphics #${graphic.graphicsId}`
  )
  if (isRefusal(imageProposal)) {
    throw problem(
      'no-space',
      `No verified free-space run can hold the ${imageBlock.bytes.length}-byte frame block. ` +
        `Largest available is ${imageProposal.refusal.largestAvailable} bytes.`
    )
  }
  const animationProposal = session.propose(
    animationBlock.bytes.length,
    STRUCT_ALIGNMENT,
    `Grown animations for overworld graphics #${graphic.graphicsId}`
  )
  if (isRefusal(animationProposal)) {
    throw problem(
      'no-space',
      `No verified free-space run can hold the ${animationBlock.bytes.length}-byte animation ` +
        `block. Largest available is ${animationProposal.refusal.largestAvailable} bytes.`
    )
  }

  const space = new GbaAddressSpace(rom.size)
  const imageStart = imageProposal.allocation.span.start
  const animationStart = animationProposal.allocation.span.start
  finalizeImageBlock(imageBlock, imageStart, space)
  finalizeAnimationBlock(animationBlock, animationStart, space)

  const builder = new ChangeSetBuilder(
    rom,
    `Grow overworld graphics #${graphic.graphicsId} to ${request.frames.length} frames`
  )
  builder.patch(
    imageStart,
    imageBlock.bytes,
    `${request.frames.length} frames and their image table`
  )
  builder.patch(
    animationStart,
    animationBlock.bytes,
    `${request.animations.length} animation sequences and their table`
  )
  builder.patch(
    graphic.descriptorOffset + IMAGES_POINTER_FIELD,
    u32le(space.toPointer(imageStart + imageBlock.tableOffset)),
    `Point graphics #${graphic.graphicsId} at its grown image table`
  )
  builder.patch(
    graphic.descriptorOffset + ANIMS_POINTER_FIELD,
    u32le(space.toPointer(animationStart + animationBlock.tableOffset)),
    `Point graphics #${graphic.graphicsId} at its grown animation table`
  )

  // An orphaned table is a measurement hazard: frame extents are ceilinged by
  // the *known* table starts, so once nothing references the old table, the
  // table before it in ROM would walk straight into its still-valid-looking
  // entries and measure phantom frames (caught live: growing Quinty Plump
  // inflated Brendan's field-move frames). When this character was the sole
  // owner, the old table is erased to the fill byte so any walk stops at its
  // true end; a shared table keeps its other owners and never orphans.
  if (graphic.imageSharedByIds.every((id) => graphic.descriptorSharedByIds.includes(id))) {
    builder.patch(
      graphic.imageTableOffset,
      erased(graphic.frames.length * SPRITE_FRAME_IMAGE_SIZE),
      `Erase graphics #${graphic.graphicsId}'s orphaned image table`
    )
  }
  if (
    graphic.animationTableOffset !== null &&
    graphic.animationSharedByIds.every((id) => graphic.descriptorSharedByIds.includes(id))
  ) {
    builder.patch(
      graphic.animationTableOffset,
      erased(graphic.animations.length * 4),
      `Erase graphics #${graphic.graphicsId}'s orphaned animation table`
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
      `The growth patches could not form a safe candidate: ${messageOf(cause)}`
    )
  }

  verifyCandidate(candidate, profile, graphic, inventory.entries, request, encodedFrames, {
    imageTablePointer: space.toPointer(imageStart + imageBlock.tableOffset),
    animationTablePointer: space.toPointer(animationStart + animationBlock.tableOffset)
  })
  return changeSet
}

function validateAnimations(request: OverworldFrameGrowthPlanRequest): void {
  request.animations.forEach((sequence, sequenceIndex) => {
    sequence.commands.forEach((command, index) => {
      const last = index === sequence.commands.length - 1
      if (command.kind === 'end' || command.kind === 'jump') {
        if (!last) {
          throw problem(
            'invalid-input',
            `Animation ${sequenceIndex}: command ${index} terminates the sequence but is not last.`
          )
        }
        if (command.kind === 'jump' && command.target >= index) {
          throw problem(
            'invalid-input',
            `Animation ${sequenceIndex}: a jump must target an earlier command.`
          )
        }
        return
      }
      if (last) {
        throw problem(
          'invalid-input',
          `Animation ${sequenceIndex} does not end in an end or jump command.`
        )
      }
      if (command.kind === 'frame' && command.frameIndex >= request.frames.length) {
        throw problem(
          'invalid-input',
          `Animation ${sequenceIndex} plays frame ${command.frameIndex}, but only ` +
            `${request.frames.length} frames exist.`
        )
      }
    })
  })
}

function encodeFrames(
  request: OverworldFrameGrowthPlanRequest,
  graphic: ObjectGraphicsInventoryEntry
): Uint8Array[] {
  return request.frames.map((frame, index) => {
    if (frame.length !== graphic.width * graphic.height) {
      throw problem(
        'invalid-input',
        `Frame ${index} has ${frame.length} pixels; a ${graphic.width}x${graphic.height} ` +
          `frame needs ${graphic.width * graphic.height}.`
      )
    }
    try {
      return encodeTiled4bppIndices(frame, graphic.width, graphic.height)
    } catch (cause) {
      throw problem('invalid-input', `Frame ${index}: ${messageOf(cause)}`)
    }
  })
}

interface PendingImageBlock {
  readonly bytes: Uint8Array
  readonly tableOffset: number
  readonly frameCount: number
  readonly frameSize: number
}

function buildImageBlock(
  encodedFrames: readonly Uint8Array[],
  graphic: ObjectGraphicsInventoryEntry
): PendingImageBlock {
  const tableOffset = encodedFrames.length * graphic.frameSize
  const bytes = new Uint8Array(tableOffset + encodedFrames.length * SPRITE_FRAME_IMAGE_SIZE)
  encodedFrames.forEach((frame, index) => bytes.set(frame, index * graphic.frameSize))
  return { bytes, tableOffset, frameCount: encodedFrames.length, frameSize: graphic.frameSize }
}

/** Pointers depend on where the block lands, so they are written last. */
function finalizeImageBlock(block: PendingImageBlock, start: number, space: GbaAddressSpace): void {
  for (let index = 0; index < block.frameCount; index += 1) {
    const entry = block.tableOffset + index * SPRITE_FRAME_IMAGE_SIZE
    writeU32(block.bytes, entry, space.toPointer(start + index * block.frameSize))
    block.bytes[entry + 4] = block.frameSize & 0xff
    block.bytes[entry + 5] = block.frameSize >>> 8
    block.bytes[entry + 6] = 0
    block.bytes[entry + 7] = 0
  }
}

interface PendingAnimationBlock {
  readonly bytes: Uint8Array
  readonly tableOffset: number
  readonly sequenceOffsets: readonly number[]
}

function buildAnimationBlock(
  animations: OverworldFrameGrowthPlanRequest['animations']
): PendingAnimationBlock {
  const sequenceOffsets: number[] = []
  let cursor = 0
  for (const sequence of animations) {
    sequenceOffsets.push(cursor)
    cursor += sequence.commands.length * 4
  }
  const tableOffset = cursor
  const bytes = new Uint8Array(tableOffset + animations.length * 4)
  animations.forEach((sequence, sequenceIndex) => {
    sequence.commands.forEach((command, index) => {
      writeU32(bytes, sequenceOffsets[sequenceIndex]! + index * 4, encodeAnimationCommand(command))
    })
  })
  return { bytes, tableOffset, sequenceOffsets }
}

function finalizeAnimationBlock(
  block: PendingAnimationBlock,
  start: number,
  space: GbaAddressSpace
): void {
  block.sequenceOffsets.forEach((sequenceOffset, index) => {
    writeU32(block.bytes, block.tableOffset + index * 4, space.toPointer(start + sequenceOffset))
  })
}

/** The exact bit layout `object-animations.ts` decodes; the two must agree. */
export function encodeAnimationCommand(command: ObjectAnimationCommand): number {
  switch (command.kind) {
    case 'frame':
      return (
        (command.frameIndex & 0xffff) |
        ((command.duration & 0x3f) << 16) |
        (command.hFlip ? 0x400000 : 0) |
        (command.vFlip ? 0x800000 : 0)
      )
    case 'loop':
      return 0xfffd | ((command.count & 0x3f) << 16)
    case 'jump':
      return 0xfffe | ((command.target & 0x3f) << 16)
    case 'end':
      return 0xffff
  }
}

function verifyCandidate(
  candidate: RomImage,
  profile: MapProfileDefinition,
  original: ObjectGraphicsInventoryEntry,
  beforeEntries: readonly ObjectGraphicsInventoryEntry[],
  request: OverworldFrameGrowthPlanRequest,
  encodedFrames: readonly Uint8Array[],
  expected: { imageTablePointer: number; animationTablePointer: number }
): void {
  const after = readObjectGraphicsInventory(candidate, profile)
  const graphic = after.entries.find((entry) => entry.graphicsId === request.graphicsId)
  const failures: string[] = []

  if (!graphic) {
    failures.push('the grown graphics descriptor no longer decodes')
  } else {
    if (graphic.imageTablePointer !== expected.imageTablePointer) {
      failures.push('the image-table pointer did not move to the grown table')
    }
    if (graphic.animationTablePointer !== expected.animationTablePointer) {
      failures.push('the animation-table pointer did not move to the grown table')
    }
    if (graphic.frames.length !== request.frames.length) {
      failures.push(
        `the grown character measures ${graphic.frames.length} frames, not ${request.frames.length}`
      )
    } else {
      graphic.frames.forEach((frame, index) => {
        if (!bytesEqual(frame.tiles, encodedFrames[index]!)) {
          failures.push(`frame ${index} does not read back as requested`)
        }
      })
    }
    if (!animationsEqual(request.animations, graphic.animations)) {
      failures.push('the animation table does not decode back to the requested sequences')
    }
    if (
      graphic.width !== original.width ||
      graphic.height !== original.height ||
      graphic.paletteTag !== original.paletteTag ||
      graphic.paletteSlot !== original.paletteSlot ||
      graphic.tileTag !== original.tileTag ||
      graphic.inanimate !== original.inanimate ||
      graphic.tracks !== original.tracks
    ) {
      failures.push('descriptor fields outside the two grown pointers changed')
    }
  }

  // Everything not aliasing this descriptor must be untouched — the whole
  // point of detaching is that the old shared structures keep their users.
  const aliasIds = new Set(original.descriptorSharedByIds)
  const beforeById = new Map(beforeEntries.map((entry) => [entry.graphicsId, entry]))
  for (const entry of after.entries) {
    if (aliasIds.has(entry.graphicsId)) continue
    const before = beforeById.get(entry.graphicsId)
    if (
      before &&
      (entry.imageTablePointer !== before.imageTablePointer ||
        entry.animationTablePointer !== before.animationTablePointer ||
        entry.frames.length !== before.frames.length)
    ) {
      failures.push(`bystander graphics ID ${entry.graphicsId} changed`)
    }
  }

  if (failures.length > 0) {
    throw problem(
      'verification-failed',
      `Growth candidate verification failed: ${failures.join('; ')}.`
    )
  }
}

function animationsEqual(
  requested: OverworldFrameGrowthPlanRequest['animations'],
  decoded: readonly { readonly commands: readonly ObjectAnimationCommand[] }[]
): boolean {
  if (requested.length !== decoded.length) return false
  return requested.every((sequence, index) => {
    const other = decoded[index]!.commands
    if (sequence.commands.length !== other.length) return false
    return sequence.commands.every((command, at) => commandsEqual(command, other[at]!))
  })
}

function commandsEqual(left: ObjectAnimationCommand, right: ObjectAnimationCommand): boolean {
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case 'frame':
      return (
        right.kind === 'frame' &&
        left.frameIndex === right.frameIndex &&
        left.duration === right.duration &&
        left.hFlip === right.hFlip &&
        left.vFlip === right.vFlip
      )
    case 'loop':
      return right.kind === 'loop' && left.count === right.count
    case 'jump':
      return right.kind === 'jump' && left.target === right.target
    case 'end':
      return true
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff
  bytes[offset + 1] = (value >>> 8) & 0xff
  bytes[offset + 2] = (value >>> 16) & 0xff
  bytes[offset + 3] = (value >>> 24) & 0xff
}

function erased(length: number): Uint8Array {
  return new Uint8Array(length).fill(0xff)
}

function u32le(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  writeU32(bytes, 0, value)
  return bytes
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function problem(code: OverworldFrameGrowthErrorCode, message: string): OverworldFrameGrowthError {
  return new OverworldFrameGrowthError(code, message)
}
