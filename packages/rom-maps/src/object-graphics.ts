import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { locateRoot } from './map-index'
import type { MapProfileDefinition } from './map-profile'
import { FACE_ANIMATION, type Facing } from './object-facing'
import {
  animationFrameSpan,
  readAnimationTable,
  type ObjectAnimationSequence
} from './object-animations'

export const OBJECT_GRAPHICS_INFO_SIZE = 0x24
export const SPRITE_FRAME_IMAGE_SIZE = 8
export const STANDARD_OBJECT_FRAME_COUNT = 9
/** Safety valve for measured image tables; vanilla's largest is 18 entries. */
export const MAX_OBJECT_FRAME_COUNT = 64
export const SPRITE_PALETTE_ENTRY_SIZE = 8
export const SPRITE_PALETTE_BYTES = 32

/**
 * Graphics ids at or above this are placeholders resolved at runtime.
 *
 * Emerald reserves the ids above its graphics table for variable-driven
 * objects, whose sprite depends on story state. A static editor cannot draw
 * them, which is a property of the data rather than a failure to read it.
 */
export const RUNTIME_GRAPHICS_ID_BASE = 240

export function isRuntimeGraphicsId(graphicsId: number): boolean {
  return graphicsId >= RUNTIME_GRAPHICS_ID_BASE
}

/** One validated `SpriteFrameImage` and the locations needed to edit it later. */
export interface ObjectGraphicsFrame {
  readonly index: number
  readonly tableEntryOffset: number
  readonly dataPointer: number
  readonly dataOffset: number
  readonly size: number
  /** Uncompressed, GBA-tiled 4bpp pixels. */
  readonly tiles: Uint8Array
}

export type ObjectGraphicsRig = 'standard-human-16x32' | 'unknown'

/**
 * A safely decoded entry in `gObjectEventGraphicsInfoPointers`.
 *
 * Pointer values are retained as identities while offsets identify the exact
 * bytes in this ROM. They are deliberately domain metadata: a future write
 * path must not rediscover ownership from pixel equality.
 */
export interface ObjectGraphicsInventoryEntry {
  readonly graphicsId: number
  readonly descriptorPointer: number
  readonly descriptorOffset: number
  readonly tileTag: number
  readonly paletteTag: number
  readonly reflectionPaletteTag: number
  /** Raw descriptor `size`; this is allocation metadata, not a frame length. */
  readonly declaredSize: number
  readonly width: number
  readonly height: number
  /** `width * height / 2`, in bytes. */
  readonly frameSize: number
  readonly paletteSlot: number
  readonly shadowSize: number
  readonly inanimate: boolean
  readonly disableReflectionPaletteLoad: boolean
  readonly tracks: number
  readonly animationTablePointer: number
  readonly animationTableOffset: number | null
  readonly imageTablePointer: number
  readonly imageTableOffset: number
  readonly rig: ObjectGraphicsRig
  /**
   * Every validated frame, measured from the image table rather than assumed:
   * the walk stops at the first entry that is not a ROM pointer declaring
   * exactly `frameSize` bytes, and never crosses into the next known table.
   */
  readonly frames: readonly ObjectGraphicsFrame[]
  /** The decoded animation table; empty when it cannot be read safely. */
  readonly animations: readonly ObjectAnimationSequence[]
  /** Highest frame index any animation plays, plus one; 0 when none decode. */
  readonly animationFrameSpan: number
  /** Every id naming the same descriptor, including this id. */
  readonly descriptorSharedByIds: readonly number[]
  /** Every id naming the same SpriteFrameImage table, including this id. */
  readonly imageSharedByIds: readonly number[]
  /** Every decoded id naming the same animation table, including this id. */
  readonly animationSharedByIds: readonly number[]
}

/** One valid, non-sentinel entry in `sObjectEventSpritePalettes`. */
export interface ObjectGraphicsPalette {
  readonly tableIndex: number
  readonly tableEntryOffset: number
  readonly tag: number
  readonly dataPointer: number
  readonly dataOffset: number
  /** Sixteen little-endian BGR555 colours (32 bytes). */
  readonly data: Uint8Array
  /** Every graphics id affected when these shared data bytes are edited. */
  readonly graphicsIds: readonly number[]
  /** Graphics ids which directly select this entry's tag. */
  readonly tagGraphicsIds: readonly number[]
  /** Slots paired with this entry's tag by its direct consumers. */
  readonly paletteSlots: readonly number[]
  /** Entries whose data pointer is identical, including this entry. */
  readonly dataSharedByTableIndices: readonly number[]
  /** Entries carrying the same tag, including this entry. */
  readonly tagSharedByTableIndices: readonly number[]
}

export interface ObjectGraphicsInventoryIssue {
  readonly scope: 'graphics-root' | 'palette-root' | 'descriptor' | 'palette'
  readonly detail: string
  readonly graphicsId?: number
  readonly paletteTableIndex?: number
}

export interface ObjectGraphicsInventory {
  readonly entries: readonly ObjectGraphicsInventoryEntry[]
  readonly palettes: readonly ObjectGraphicsPalette[]
  /** Null when no unique, repeated structural mode can be established. */
  readonly standardHumanAnimationTablePointer: number | null
  readonly issues: readonly ObjectGraphicsInventoryIssue[]
}

interface ParsedDescriptor {
  readonly graphicsId: number
  readonly descriptorPointer: number
  readonly descriptorOffset: number
  readonly tileTag: number
  readonly paletteTag: number
  readonly reflectionPaletteTag: number
  readonly declaredSize: number
  readonly width: number
  readonly height: number
  readonly frameSize: number
  readonly paletteSlot: number
  readonly shadowSize: number
  readonly inanimate: boolean
  readonly disableReflectionPaletteLoad: boolean
  readonly tracks: number
  readonly animationTablePointer: number
  readonly animationTableOffset: number | null
  readonly imageTablePointer: number
  readonly imageTableOffset: number
  readonly firstFrame: ObjectGraphicsFrame
}

interface ParsedPalette {
  readonly tableIndex: number
  readonly tableEntryOffset: number
  readonly tag: number
  readonly dataPointer: number
  readonly dataOffset: number
  readonly data: Uint8Array
}

interface PaletteConsumer {
  readonly graphicsId: number
  readonly paletteTag: number
  readonly paletteSlot: number
}

/**
 * Reads the complete static overworld graphics catalogue without mutating ROM.
 *
 * There is no frame-count field in `ObjectEventGraphicsInfo`. The dominant
 * 16x32 animation family keeps its structural nine-frame guarantee (all nine
 * `SpriteFrameImage` records must independently validate); every other
 * descriptor's frame extent is measured — a validated walk of its image table,
 * bounded by the next known table's start — and its animation table is decoded
 * the same way. See `object-animations.ts` for why the walks terminate.
 */
export function readObjectGraphicsInventory(
  rom: RomImage,
  profile: MapProfileDefinition
): ObjectGraphicsInventory {
  const issues: ObjectGraphicsInventoryIssue[] = []
  const space = new GbaAddressSpace(rom.size)
  const graphicsRoot = locateRoot(rom, profile.roots.objectEventGraphics)
  const paletteRoot = locateRoot(rom, profile.roots.objectEventPalettes)

  for (const issue of [...graphicsRoot.issues, ...graphicsRoot.warnings]) {
    issues.push({ scope: 'graphics-root', detail: issue.detail })
  }
  for (const issue of [...paletteRoot.issues, ...paletteRoot.warnings]) {
    issues.push({ scope: 'palette-root', detail: issue.detail })
  }

  const parsed: ParsedDescriptor[] = []
  const paletteConsumers: PaletteConsumer[] = []
  if (graphicsRoot.offset !== null) {
    const count =
      profile.roots.objectEventGraphics.entryCount ??
      Math.floor(profile.roots.objectEventGraphics.byteLength / 4)

    for (let graphicsId = 0; graphicsId < count; graphicsId += 1) {
      const pointerEntry = graphicsRoot.offset + graphicsId * 4
      if (!rangeFits(rom, pointerEntry, 4)) {
        issues.push({
          scope: 'descriptor',
          graphicsId,
          detail: 'Graphics pointer table ends before this entry'
        })
        break
      }

      const descriptorPointer = rom.readU32LE(pointerEntry)
      const descriptorOffset = space.tryToOffset(descriptorPointer)
      if (
        descriptorOffset === null ||
        !rangeFits(rom, descriptorOffset, OBJECT_GRAPHICS_INFO_SIZE)
      ) {
        issues.push({
          scope: 'descriptor',
          graphicsId,
          detail: 'Descriptor pointer does not name a complete ObjectEventGraphicsInfo'
        })
        continue
      }

      const behavior = rom.readU8(descriptorOffset + 0x0c)
      const paletteTag = rom.readU16LE(descriptorOffset + 2)
      // Palette impact comes from descriptor metadata and remains knowable
      // even if malformed frame geometry keeps a graphic out of the atlas.
      paletteConsumers.push({
        graphicsId,
        paletteTag,
        paletteSlot: behavior & 0x0f
      })

      const width = rom.readS16LE(descriptorOffset + 8)
      const height = rom.readS16LE(descriptorOffset + 10)
      if (!validSpriteDimensions(width, height)) {
        issues.push({
          scope: 'descriptor',
          graphicsId,
          detail: `Invalid sprite dimensions ${width}x${height}`
        })
        continue
      }

      const frameSize = (width * height) / 2
      // `ObjectEventGraphicsInfo.size` controls OBJ tile allocation. It is
      // usually one frame, but player/berry descriptors legitimately reserve
      // more. SpriteFrameImage.size is the authority for a frame's extent.
      const declaredSize = rom.readU16LE(descriptorOffset + 6)

      const imageTablePointer = rom.readU32LE(descriptorOffset + 0x1c)
      const imageTableOffset = space.tryToOffset(imageTablePointer)
      if (imageTableOffset === null) {
        issues.push({
          scope: 'descriptor',
          graphicsId,
          detail: 'Image-table pointer does not point inside ROM'
        })
        continue
      }

      const firstFrame = readFrame(rom, space, imageTableOffset, frameSize, 0)
      if (firstFrame === null) {
        issues.push({
          scope: 'descriptor',
          graphicsId,
          detail: `Frame zero is missing, out of bounds, or does not declare ${frameSize} bytes`
        })
        continue
      }

      const animationTablePointer = rom.readU32LE(descriptorOffset + 0x18)
      parsed.push({
        graphicsId,
        descriptorPointer,
        descriptorOffset,
        tileTag: rom.readU16LE(descriptorOffset),
        paletteTag,
        reflectionPaletteTag: rom.readU16LE(descriptorOffset + 4),
        declaredSize,
        width,
        height,
        frameSize,
        paletteSlot: behavior & 0x0f,
        shadowSize: (behavior >>> 4) & 0x03,
        inanimate: (behavior & 0x40) !== 0,
        disableReflectionPaletteLoad: (behavior & 0x80) !== 0,
        tracks: rom.readU8(descriptorOffset + 0x0d),
        animationTablePointer,
        animationTableOffset: space.tryToOffset(animationTablePointer),
        imageTablePointer,
        imageTableOffset,
        firstFrame
      })
    }
  }

  const standardHumanAnimationTablePointer = dominantStandardAnimationPointer(parsed)
  const descriptorAliases = idsGroupedBy(parsed, (entry) => entry.descriptorPointer)
  const imageAliases = idsGroupedBy(parsed, (entry) => entry.imageTablePointer)
  const animationAliases = idsGroupedBy(parsed, (entry) => entry.animationTablePointer)

  // Tables carry no length field, but every table's start is known: the packed
  // declarations mean the next table's start bounds this one's extent. Both
  // walks are additionally validated entry by entry, so the gap is a ceiling,
  // never trusted alone.
  const imageTableStarts = sortedUnique(parsed.map((entry) => entry.imageTableOffset))
  const animationTableStarts = sortedUnique(
    parsed
      .map((entry) => entry.animationTableOffset)
      .filter((offset): offset is number => offset !== null)
  )

  const entries: ObjectGraphicsInventoryEntry[] = parsed.map((entry) => {
    const standardFrames =
      standardHumanAnimationTablePointer !== null &&
      entry.width === 16 &&
      entry.height === 32 &&
      !entry.inanimate &&
      entry.animationTablePointer === standardHumanAnimationTablePointer
        ? readFrames(
            rom,
            space,
            entry.imageTableOffset,
            entry.frameSize,
            STANDARD_OBJECT_FRAME_COUNT
          )
        : null
    const rig: ObjectGraphicsRig = standardFrames ? 'standard-human-16x32' : 'unknown'

    const measuredFrames =
      standardFrames ??
      readMeasuredFrames(
        rom,
        space,
        entry.imageTableOffset,
        entry.frameSize,
        nextStartAfter(imageTableStarts, entry.imageTableOffset)
      )
    const animations =
      entry.animationTableOffset === null
        ? []
        : readAnimationTable(
            rom,
            space,
            entry.animationTableOffset,
            animationEntryBound(
              nextStartAfter(animationTableStarts, entry.animationTableOffset),
              entry.animationTableOffset
            ),
            measuredFrames.length
          )

    return {
      graphicsId: entry.graphicsId,
      descriptorPointer: entry.descriptorPointer,
      descriptorOffset: entry.descriptorOffset,
      tileTag: entry.tileTag,
      paletteTag: entry.paletteTag,
      reflectionPaletteTag: entry.reflectionPaletteTag,
      declaredSize: entry.declaredSize,
      width: entry.width,
      height: entry.height,
      frameSize: entry.frameSize,
      paletteSlot: entry.paletteSlot,
      shadowSize: entry.shadowSize,
      inanimate: entry.inanimate,
      disableReflectionPaletteLoad: entry.disableReflectionPaletteLoad,
      tracks: entry.tracks,
      animationTablePointer: entry.animationTablePointer,
      animationTableOffset: entry.animationTableOffset,
      imageTablePointer: entry.imageTablePointer,
      imageTableOffset: entry.imageTableOffset,
      rig,
      frames: measuredFrames,
      animations,
      animationFrameSpan: animationFrameSpan(animations),
      descriptorSharedByIds: descriptorAliases.get(entry.descriptorPointer) ?? [entry.graphicsId],
      imageSharedByIds: imageAliases.get(entry.imageTablePointer) ?? [entry.graphicsId],
      animationSharedByIds: animationAliases.get(entry.animationTablePointer) ?? [entry.graphicsId]
    }
  })

  const parsedPalettes =
    paletteRoot.offset === null
      ? []
      : readPaletteTable(rom, space, paletteRoot.offset, profile, issues)
  const dataAliases = indicesGroupedBy(parsedPalettes, (palette) => palette.dataPointer)
  const tagAliases = indicesGroupedBy(parsedPalettes, (palette) => palette.tag)
  const firstPaletteByTag = new Map<number, number>()
  for (const palette of parsedPalettes) {
    if (!firstPaletteByTag.has(palette.tag)) firstPaletteByTag.set(palette.tag, palette.tableIndex)
  }

  const palettes: ObjectGraphicsPalette[] = parsedPalettes.map((palette) => {
    const tagConsumers = paletteConsumers.filter(
      (entry) =>
        entry.paletteTag === palette.tag &&
        firstPaletteByTag.get(palette.tag) === palette.tableIndex
    )
    const sharedTableIndices = dataAliases.get(palette.dataPointer) ?? [palette.tableIndex]
    const dataConsumers = paletteConsumers.filter((entry) => {
      const firstTableIndex = firstPaletteByTag.get(entry.paletteTag)
      return firstTableIndex !== undefined && sharedTableIndices.includes(firstTableIndex)
    })
    return {
      ...palette,
      graphicsIds: dataConsumers.map((entry) => entry.graphicsId),
      tagGraphicsIds: tagConsumers.map((entry) => entry.graphicsId),
      paletteSlots: [...new Set(tagConsumers.map((entry) => entry.paletteSlot))].sort(
        (left, right) => left - right
      ),
      dataSharedByTableIndices: sharedTableIndices,
      tagSharedByTableIndices: tagAliases.get(palette.tag) ?? [palette.tableIndex]
    }
  })

  return { entries, palettes, standardHumanAnimationTablePointer, issues }
}

/**
 * How an overworld object is drawn on the map canvas.
 *
 * This compact view remains for callers that need only the standing pose.
 */
export interface ObjectEventSprite {
  readonly graphicsId: number
  readonly width: number
  readonly height: number
  /** Uncompressed 4bpp pixels for the frame this facing shows. */
  readonly tiles: Uint8Array
  /** 16 BGR555 colours. */
  readonly palette: Uint8Array
  readonly paletteTag: number
  /**
   * Which way the person is looking in these pixels.
   *
   * Null when the caller asked for no direction and got the sprite's first
   * frame, which is not the same question — see the `facing` parameter.
   */
  readonly facing: Facing | null
  /**
   * Whether the frame is drawn mirrored.
   *
   * East is not its own frame for 134 of the 135 turnable sprites the maps
   * use: it is the west frame with `hFlip` set, exactly as the ROM's animation
   * table says. Carrying the flag rather than pre-mirroring the pixels keeps
   * the decoded frame identical to what is in the ROM.
   */
  readonly hFlip: boolean
}

/**
 * Reads the frame of an object's overworld sprite that faces a given way.
 *
 * Which frame that is comes from the sprite's own animation table — `anims[0]`
 * faces south, `[1]` north, `[2]` west, `[3]` east — because the frame numbers
 * are not a convention that holds. One sprite the maps use resolves to
 * `0/0/0/3` where every other resolves to `0/1/2/2-flipped`, and 21 more have
 * fewer than four animations because they do not turn at all.
 */
export function readObjectEventSprite(
  rom: RomImage,
  profile: MapProfileDefinition,
  graphicsId: number,
  /**
   * Which way the person should be looking, or nothing for the first frame.
   *
   * The two are genuinely different questions and conflating them broke an
   * allocator invariant. `claimed-spans.ts` deliberately claims only frame 0
   * for rigs it has not proven the shape of, so a caller that just wants "this
   * sprite's pixels" must get frame 0 — while a caller that wants a person
   * facing south must get whatever that sprite's south animation shows, which
   * for graphics 137 is frame 8.
   */
  facing?: Facing
): ObjectEventSprite | null {
  const space = new GbaAddressSpace(rom.size)

  const table = locateRoot(rom, profile.roots.objectEventGraphics)
  const palettes = locateRoot(rom, profile.roots.objectEventPalettes)
  if (table.offset === null || palettes.offset === null) return null

  const entryCount = profile.roots.objectEventGraphics.entryCount ?? 0
  if (graphicsId < 0 || (entryCount > 0 && graphicsId >= entryCount)) return null

  const infoPointerOffset = table.offset + graphicsId * 4
  if (!rangeFits(rom, infoPointerOffset, 4)) return null

  const infoOffset = space.tryToOffset(rom.readU32LE(infoPointerOffset))
  if (infoOffset === null || !rangeFits(rom, infoOffset, OBJECT_GRAPHICS_INFO_SIZE)) return null

  const paletteTag = rom.readU16LE(infoOffset + 2)
  const width = rom.readS16LE(infoOffset + 8)
  const height = rom.readS16LE(infoOffset + 10)
  if (!validSpriteDimensions(width, height)) return null

  const frameBytes = (width * height) / 2
  const imagesOffset = space.tryToOffset(rom.readU32LE(infoOffset + 0x1c))
  if (imagesOffset === null) return null

  const shown =
    facing === undefined
      ? { frameIndex: 0, hFlip: false }
      : facingFrame(
          rom,
          space,
          infoOffset,
          facing,
          countFrames(rom, space, imagesOffset, frameBytes)
        )
  // Frame 0 if the chosen one will not read. A sprite whose animation table
  // names a frame it does not have should be drawn as itself facing the wrong
  // way, not as nothing at all.
  const frame =
    readFrame(rom, space, imagesOffset, frameBytes, shown.frameIndex) ??
    readFrame(rom, space, imagesOffset, frameBytes, 0)
  if (frame === null) return null

  const palette = findSpritePalette(rom, palettes.offset, profile, paletteTag)
  if (!palette) return null

  return {
    graphicsId,
    width,
    height,
    tiles: frame.tiles,
    palette,
    paletteTag,
    facing: facing ?? null,
    hFlip: shown.hFlip
  }
}

/**
 * Which frame this sprite shows when facing that way, and whether it mirrors.
 *
 * Falls back to frame 0 unmirrored whenever the animation table cannot answer:
 * a sprite that does not turn, a table that does not decode, an index past its
 * end. Frame 0 is the south-facing frame in every rig measured, so the fallback
 * is the old behaviour rather than a guess.
 */
function facingFrame(
  rom: RomImage,
  space: GbaAddressSpace,
  infoOffset: RomOffset,
  facing: Facing,
  frameCount: number
): { readonly frameIndex: number; readonly hFlip: boolean } {
  const plain = { frameIndex: 0, hFlip: false }

  const animationsOffset = space.tryToOffset(rom.readU32LE(infoOffset + 0x18))
  if (animationsOffset === null) return plain

  const wanted = FACE_ANIMATION[facing]
  // The frame count is the bound that stops the walk running off the end of a
  // short table. The truck has one animation and one frame; without this the
  // walker read on into the next sprite's animation data, found an "east"
  // sequence there naming a frame the truck does not have, and the whole sprite
  // then failed to read — so the map drew a marker where a truck should be.
  const sequences = readAnimationTable(rom, space, animationsOffset, wanted + 1, frameCount)
  const sequence = sequences[wanted]
  if (!sequence) return plain

  const first = sequence.commands.find((command) => command.kind === 'frame')
  if (!first || first.kind !== 'frame') return plain
  return { frameIndex: first.frameIndex, hFlip: first.hFlip }
}

function readPaletteTable(
  rom: RomImage,
  space: GbaAddressSpace,
  tableOffset: number,
  profile: MapProfileDefinition,
  issues: ObjectGraphicsInventoryIssue[]
): ParsedPalette[] {
  const palettes: ParsedPalette[] = []
  const count =
    profile.roots.objectEventPalettes.entryCount ??
    Math.floor(profile.roots.objectEventPalettes.byteLength / SPRITE_PALETTE_ENTRY_SIZE)

  for (let tableIndex = 0; tableIndex < count; tableIndex += 1) {
    const tableEntryOffset = tableOffset + tableIndex * SPRITE_PALETTE_ENTRY_SIZE
    if (!rangeFits(rom, tableEntryOffset, SPRITE_PALETTE_ENTRY_SIZE)) {
      issues.push({
        scope: 'palette',
        paletteTableIndex: tableIndex,
        detail: 'Palette table ends before this entry'
      })
      break
    }

    const dataPointer = rom.readU32LE(tableEntryOffset)
    const tag = rom.readU16LE(tableEntryOffset + 4)
    // Emerald's declared count includes a zero-initialised sentinel. The tag
    // has no meaning once the data pointer is null (vanilla stores zero too).
    if (dataPointer === 0) break

    const dataOffset = space.tryToOffset(dataPointer)
    if (dataOffset === null || !rangeFits(rom, dataOffset, SPRITE_PALETTE_BYTES)) {
      issues.push({
        scope: 'palette',
        paletteTableIndex: tableIndex,
        detail: 'Palette data pointer does not name a complete 16-colour palette'
      })
      continue
    }

    palettes.push({
      tableIndex,
      tableEntryOffset,
      tag,
      dataPointer,
      dataOffset,
      data: rom.readBytes(dataOffset, SPRITE_PALETTE_BYTES)
    })
  }

  return palettes
}

/**
 * Finds a sprite palette by tag.
 *
 * The table is `{ const u16 *data; u16 tag; }` pairs. Tags are not indices and
 * are not ordered, so this is a search rather than a lookup.
 */
function findSpritePalette(
  rom: RomImage,
  tableOffset: number,
  profile: MapProfileDefinition,
  tag: number
): Uint8Array | null {
  const space = new GbaAddressSpace(rom.size)
  const count =
    profile.roots.objectEventPalettes.entryCount ??
    Math.floor(profile.roots.objectEventPalettes.byteLength / SPRITE_PALETTE_ENTRY_SIZE)

  for (let index = 0; index < count; index += 1) {
    const entry = tableOffset + index * SPRITE_PALETTE_ENTRY_SIZE
    if (!rangeFits(rom, entry, SPRITE_PALETTE_ENTRY_SIZE)) break
    const dataPointer = rom.readU32LE(entry)
    const entryTag = rom.readU16LE(entry + 4)
    if (dataPointer === 0) break
    if (entryTag !== tag) continue

    const dataOffset = space.tryToOffset(dataPointer)
    if (dataOffset === null || !rangeFits(rom, dataOffset, SPRITE_PALETTE_BYTES)) return null
    return rom.readBytes(dataOffset, SPRITE_PALETTE_BYTES)
  }

  return null
}

function dominantStandardAnimationPointer(entries: readonly ParsedDescriptor[]): number | null {
  // Count descriptor identities, not graphics ids: aliases must not be allowed
  // to manufacture a majority for an otherwise uncommon animation family.
  const descriptorsByAnimation = new Map<number, Set<number>>()
  for (const entry of entries) {
    if (
      entry.width !== 16 ||
      entry.height !== 32 ||
      entry.inanimate ||
      entry.animationTableOffset === null
    ) {
      continue
    }
    const descriptors = descriptorsByAnimation.get(entry.animationTablePointer) ?? new Set<number>()
    descriptors.add(entry.descriptorOffset)
    descriptorsByAnimation.set(entry.animationTablePointer, descriptors)
  }

  const ranked = [...descriptorsByAnimation.entries()].sort(
    (left, right) => right[1].size - left[1].size
  )
  if (ranked.length === 0 || ranked[0]![1].size < 2) return null
  if (ranked[1] && ranked[1][1].size === ranked[0]![1].size) return null
  return ranked[0]![0]
}

/**
 * Walks the image table from frame zero, keeping every consecutive entry that
 * validates, stopping at the ceiling the next known table imposes.
 *
 * Frame zero always validates here: parsing already refused descriptors whose
 * first frame does not, so the result is never empty.
 */
function readMeasuredFrames(
  rom: RomImage,
  space: GbaAddressSpace,
  tableOffset: number,
  frameSize: number,
  nextTableStart: number | null
): ObjectGraphicsFrame[] {
  const gapBound =
    nextTableStart === null
      ? MAX_OBJECT_FRAME_COUNT
      : Math.floor((nextTableStart - tableOffset) / SPRITE_FRAME_IMAGE_SIZE)
  const limit = Math.min(Math.max(gapBound, 1), MAX_OBJECT_FRAME_COUNT)

  const frames: ObjectGraphicsFrame[] = []
  for (let index = 0; index < limit; index += 1) {
    const frame = readFrame(rom, space, tableOffset, frameSize, index)
    if (frame === null) break
    frames.push(frame)
  }
  return frames
}

function animationEntryBound(nextTableStart: number | null, tableOffset: number): number | null {
  if (nextTableStart === null) return null
  return Math.max(Math.floor((nextTableStart - tableOffset) / 4), 1)
}

function sortedUnique(values: readonly number[]): number[] {
  return [...new Set(values)].sort((left, right) => left - right)
}

/** The smallest known start strictly after `offset`, or null when none is. */
function nextStartAfter(sortedStarts: readonly number[], offset: number): number | null {
  let low = 0
  let high = sortedStarts.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sortedStarts[middle]! <= offset) low = middle + 1
    else high = middle
  }
  return low < sortedStarts.length ? sortedStarts[low]! : null
}

function readFrames(
  rom: RomImage,
  space: GbaAddressSpace,
  tableOffset: number,
  frameSize: number,
  count: number
): ObjectGraphicsFrame[] | null {
  const frames: ObjectGraphicsFrame[] = []
  for (let index = 0; index < count; index += 1) {
    const frame = readFrame(rom, space, tableOffset, frameSize, index)
    if (frame === null) return null
    frames.push(frame)
  }
  return frames
}

function readFrame(
  rom: RomImage,
  space: GbaAddressSpace,
  tableOffset: number,
  frameSize: number,
  index: number
): ObjectGraphicsFrame | null {
  const tableEntryOffset = tableOffset + index * SPRITE_FRAME_IMAGE_SIZE
  if (!rangeFits(rom, tableEntryOffset, SPRITE_FRAME_IMAGE_SIZE)) return null

  const dataPointer = rom.readU32LE(tableEntryOffset)
  const declaredSize = rom.readU16LE(tableEntryOffset + 4)
  if (declaredSize !== frameSize) return null

  const dataOffset = space.tryToOffset(dataPointer)
  if (dataOffset === null || !rangeFits(rom, dataOffset, declaredSize)) return null

  return {
    index,
    tableEntryOffset,
    dataPointer,
    dataOffset,
    size: declaredSize,
    tiles: rom.readBytes(dataOffset, declaredSize)
  }
}

/**
 * How many frames a sprite's image table actually holds.
 *
 * The table carries no length. Every entry is `{ pointer, u16 size }`, and all
 * frames of one sprite share a size, so the run of entries declaring *this*
 * sprite's frame size is the table — the first entry that does not is somebody
 * else's data.
 */
function countFrames(
  rom: RomImage,
  space: GbaAddressSpace,
  imagesOffset: RomOffset,
  frameBytes: number
): number {
  let count = 0
  while (count < MAX_OBJECT_FRAME_COUNT) {
    if (readFrame(rom, space, imagesOffset, frameBytes, count) === null) break
    count += 1
  }
  return count
}

function validSpriteDimensions(width: number, height: number): boolean {
  return width > 0 && height > 0 && width % 8 === 0 && height % 8 === 0
}

function rangeFits(rom: RomImage, offset: number, length: number): boolean {
  return (
    Number.isSafeInteger(offset) &&
    Number.isSafeInteger(length) &&
    offset >= 0 &&
    length >= 0 &&
    offset + length <= rom.size
  )
}

function idsGroupedBy(
  entries: readonly ParsedDescriptor[],
  key: (entry: ParsedDescriptor) => number
): ReadonlyMap<number, readonly number[]> {
  const groups = new Map<number, number[]>()
  for (const entry of entries) {
    const identity = key(entry)
    const ids = groups.get(identity) ?? []
    ids.push(entry.graphicsId)
    groups.set(identity, ids)
  }
  return groups
}

function indicesGroupedBy(
  entries: readonly ParsedPalette[],
  key: (entry: ParsedPalette) => number
): ReadonlyMap<number, readonly number[]> {
  const groups = new Map<number, number[]>()
  for (const entry of entries) {
    const identity = key(entry)
    const indices = groups.get(identity) ?? []
    indices.push(entry.tableIndex)
    groups.set(identity, indices)
  }
  return groups
}
