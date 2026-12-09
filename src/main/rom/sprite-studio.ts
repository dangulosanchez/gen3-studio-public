import { compressGbaLz77, decompressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { decodePalette } from '@gen3/gba-graphics/tiles'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { RomPointerScan, type ClaimedSpan } from '@gen3/rom-alloc'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { renderTiled4bppPng } from '@gen3/gba-graphics'
import {
  decodeGen3WesternText,
  expandLigatureGlyphs,
  renderSpeciesFrontSprite,
  renderTrainerPortrait,
  type OpaqueBlobDefinition,
  type SpeciesDetailsDefinition,
  type SpeciesSpriteTables,
  type TextLookupDefinition,
  type TrainerDetailsDefinition
} from '@gen3/rom-tables'
import { measurePortraitCount } from './trainer-editor-assets'
import { isPayloadRefusal, planOwnedPayload, type PayloadStrategy } from './owned-payload'
import type { TextEditContext } from './read-script'

/**
 * Reading and replacing the LZ77-compressed battle sprites: trainer portraits
 * and species front/back pics with their normal and shiny palettes.
 *
 * These differ from overworld sprites in exactly one way that matters: each
 * one is a compressed stream behind a pointer-table slot, so an edit usually
 * changes the stream's stored size and has to relocate rather than overwrite.
 * `planOwnedPayload` is the authority for that, one call per changed stream,
 * planned successively against a candidate image the way the title screen
 * already does — two growing streams can never be handed the same free run.
 *
 * Everything is measured from the ROM rather than assumed: how many portraits
 * exist (the gap between the two trainer tables), how tall a sprite sheet is
 * (its decompressed byte count — Castform's front pic is four frames and its
 * palette four banks), and which slots share one stream (25 placeholder
 * species between Celebi and Treecko point at a single question-mark pic).
 *
 * Deliberately left alone: `gMonStillFrontPicTable`. In vanilla Emerald it
 * holds its own separate copies of every front pic and its only consumer is
 * the Pokémon Jump minigame, so editing the animated table does not strand
 * anything a battle or the Pokédex shows.
 */

export type SpriteAssetKind = 'trainer-portrait' | 'species' | 'species-icon'
export type SpriteGraphicPart = 'front' | 'back'
export type SpritePaletteVariant = 'normal' | 'shiny'

export type SpeciesIconTables = NonNullable<SpeciesDetailsDefinition['icons']>

export interface SpriteStudioTables {
  readonly portraits: TrainerDetailsDefinition['portraits'] | null
  readonly species: SpeciesSpriteTables | null
  readonly icons: SpeciesIconTables | null
  readonly speciesNames: TextLookupDefinition | null
  /** Embedded multiboot programs whose words are never host pointers. */
  readonly opaqueBlobs?: readonly OpaqueBlobDefinition[] | null
}

export interface SpriteAssetSummary {
  readonly id: number
  readonly label: string
  /** PNG data URL, or `''` when this slot cannot be drawn. */
  readonly image: string
}

export interface SpriteAssetGraphic {
  readonly part: SpriteGraphicPart
  /** Packed 4bpp tiles for the whole sheet, frames stacked vertically. */
  readonly tiles: Uint8Array
  readonly width: number
  readonly height: number
  /** Every asset id whose table slot points at this same stream, self included. */
  readonly sharedWithIds: readonly number[]
}

export interface SpriteAssetPalette {
  readonly variant: SpritePaletteVariant
  /** BGR555 colours; a multiple of sixteen (Castform carries four banks). */
  readonly colors: readonly number[]
  readonly sharedWithIds: readonly number[]
}

export interface SpriteAssetDetail {
  readonly kind: SpriteAssetKind
  readonly id: number
  readonly label: string
  readonly graphics: readonly SpriteAssetGraphic[]
  readonly palettes: readonly SpriteAssetPalette[]
  /**
   * False for icons, whose palettes a third of the dex shares each — the
   * per-species choice is which palette, not what its colours are.
   */
  readonly paletteEditable: boolean
  /** Which shared icon palette this species uses. Icons only. */
  readonly iconPaletteIndex?: number
  readonly iconPaletteCount?: number
}

export interface SpriteAssetEditRequest {
  readonly kind: SpriteAssetKind
  readonly id: number
  readonly graphics: readonly { readonly part: SpriteGraphicPart; readonly tiles: Uint8Array }[]
  readonly palettes: readonly {
    readonly variant: SpritePaletteVariant
    readonly colors: readonly number[]
  }[]
  /** Reassigns which shared icon palette this species uses. Icons only. */
  readonly iconPaletteIndex?: number
  /** Required when a changed stream is shared with other asset ids. */
  readonly acceptShared: boolean
}

export interface PlannedSpriteStream {
  readonly part: string
  readonly strategy: PayloadStrategy
  readonly encoded: number
  readonly originalSpan: number
  readonly destinationOffset: number
}

export interface SpriteAssetEditPlan {
  readonly changeSet: ChangeSet
  readonly streams: readonly PlannedSpriteStream[]
  readonly candidate: RomImage
}

const MAX_SHEET_BYTES = 0x8000
const MAX_PALETTE_BYTES = 0x200

/** One table column of an asset kind: which slots exist and what they hold. */
interface AssetShape {
  readonly kind: SpriteAssetKind
  readonly count: number
  readonly width: number
  readonly stride: number
  /** How the streams are stored; `none` carries a fixed byte length. */
  readonly compression: 'lz77' | 'none'
  readonly graphicsByteLength?: number
  readonly graphics: readonly { readonly part: SpriteGraphicPart; readonly tableOffset: number }[]
  readonly palettes: readonly {
    readonly variant: SpritePaletteVariant
    readonly tableOffset: number
  }[]
}

interface ResolvedStream {
  /** Where the pointer to the stream is stored for the requested id. */
  readonly slotOffset: number
  readonly dataOffset: number
  /** The stream's stored (compressed) length in the ROM. */
  readonly compressedLength: number
  readonly bytes: Uint8Array
  readonly sharedWithIds: readonly number[]
}

function shapeFor(tables: SpriteStudioTables, kind: SpriteAssetKind): AssetShape {
  if (kind === 'trainer-portrait') {
    const portraits = tables.portraits
    if (!portraits) throw new Error('This ROM profile does not describe trainer portraits.')
    const count = measurePortraitCount(portraits)
    if (count === 0) {
      throw new Error('The trainer portrait tables could not be measured on this ROM.')
    }
    return {
      kind,
      count,
      width: portraits.width,
      stride: portraits.tableStride,
      compression: 'lz77',
      graphics: [{ part: 'front', tableOffset: portraits.graphicsTableOffset }],
      palettes: [{ variant: 'normal', tableOffset: portraits.paletteTableOffset }]
    }
  }

  if (kind === 'species-icon') {
    const icons = tables.icons
    if (!icons) throw new Error('This ROM profile does not describe party icons.')
    return {
      kind,
      count: icons.entryCount,
      width: icons.width,
      stride: 4,
      compression: 'none',
      graphicsByteLength: (icons.width * icons.height) / 2,
      graphics: [{ part: 'front', tableOffset: icons.tableOffset }],
      // The shared palettes are not per-species streams; they are read and
      // reassigned through the icon-specific fields, never edited here.
      palettes: []
    }
  }

  const species = tables.species
  if (!species) throw new Error('This ROM profile does not describe species sprites.')
  const count = tables.speciesNames?.entryCount ?? 0
  if (count === 0) throw new Error('This ROM profile does not name its species.')
  return {
    kind,
    count,
    width: species.width,
    stride: species.tableStride,
    compression: 'lz77',
    graphics: [
      { part: 'front', tableOffset: species.frontTableOffset },
      { part: 'back', tableOffset: species.backTableOffset }
    ],
    palettes: [
      { variant: 'normal', tableOffset: species.normalPaletteTableOffset },
      { variant: 'shiny', tableOffset: species.shinyPaletteTableOffset }
    ]
  }
}

function assetLabel(
  rom: RomImage,
  tables: SpriteStudioTables,
  kind: SpriteAssetKind,
  id: number
): string {
  if (kind === 'trainer-portrait') return `Trainer portrait #${id}`
  const names = tables.speciesNames
  if (names && id >= 0 && id < names.entryCount) {
    try {
      const name = expandLigatureGlyphs(
        decodeGen3WesternText(
          rom.readBytes(names.romOffset + id * names.entryStride, names.textLength)
        )
      ).trim()
      if (name) return `#${id} ${name}`
    } catch {
      // A slot whose name cannot be decoded still has a sprite worth editing.
    }
  }
  return `#${id}`
}

/**
 * Follows one table slot to its compressed stream.
 *
 * `sharedWithIds` is measured by scanning the same table for slots holding the
 * identical pointer — that is the domain fact `planOwnedPayload` cannot infer:
 * every one of those ids draws these bytes, so all of their slots are owners.
 */
function resolveStream(
  rom: RomImage,
  shape: AssetShape,
  tableOffset: number,
  id: number,
  what: string,
  maxDecodedBytes: number
): ResolvedStream {
  const space = new GbaAddressSpace(rom.size)
  const slotOffset = tableOffset + id * shape.stride
  if (slotOffset < 0 || slotOffset + 4 > rom.size) {
    throw new Error(`${what}: table slot ${id} is outside this ROM.`)
  }
  const pointer = rom.readU32LE(slotOffset)
  const dataOffset = space.tryToOffset(pointer)
  if (dataOffset === null) {
    throw new Error(
      `${what}: slot ${id} holds 0x${(pointer >>> 0).toString(16).toUpperCase()}, ` +
        'which does not address this ROM.'
    )
  }
  let compressedLength: number
  let bytes: Uint8Array
  if (shape.compression === 'none') {
    // An uncompressed stream has no header to measure; its length is the
    // format's fixed frame size, and the stored span equals the decoded one.
    const length = shape.graphicsByteLength ?? 0
    if (length <= 0 || dataOffset + length > rom.size) {
      throw new Error(`${what}: the fixed-size data does not fit this ROM.`)
    }
    compressedLength = length
    bytes = rom.readBytes(dataOffset, length)
  } else {
    const measured = measureGbaLz77(rom, dataOffset)
    if (measured === null) {
      throw new Error(
        `${what}: the data at 0x${dataOffset.toString(16).toUpperCase()} does not read as an LZ77 stream.`
      )
    }
    compressedLength = measured
    bytes = decompressGbaLz77(rom, dataOffset, maxDecodedBytes)
  }

  const sharedWithIds: number[] = []
  for (let other = 0; other < shape.count; other += 1) {
    const otherSlot = tableOffset + other * shape.stride
    if (otherSlot + 4 <= rom.size && rom.readU32LE(otherSlot) === pointer) sharedWithIds.push(other)
  }
  return { slotOffset, dataOffset, compressedLength, bytes, sharedWithIds }
}

function sheetHeight(bytes: Uint8Array, width: number, what: string): number {
  // 4bpp stores two pixels per byte, so a sheet's height is its byte count
  // divided by half its width — and it must land on a whole tile row.
  const height = (bytes.length * 2) / width
  if (!Number.isInteger(height) || height <= 0 || height % 8 !== 0) {
    throw new Error(
      `${what}: ${bytes.length} decompressed bytes is not a whole ${width}px-wide sheet.`
    )
  }
  return height
}

/** One shared icon palette's sixteen colours, decoded through its table slot. */
function readIconPaletteBytes(
  rom: RomImage,
  icons: SpeciesIconTables,
  palette: number
): Uint8Array {
  const space = new GbaAddressSpace(rom.size)
  const pointer = rom.readU32LE(icons.paletteTableOffset + palette * 8)
  const offset = space.tryToOffset(pointer)
  if (offset === null || offset + 32 > rom.size) {
    throw new Error(`Icon palette ${palette} does not resolve inside this ROM.`)
  }
  return rom.readBytes(offset, 32)
}

/** A never-throws icon thumbnail: the first 32×32 frame in its own palette. */
function renderIconThumbnail(rom: RomImage, icons: SpeciesIconTables, id: number): string {
  try {
    const space = new GbaAddressSpace(rom.size)
    const dataOffset = space.tryToOffset(rom.readU32LE(icons.tableOffset + id * 4))
    if (dataOffset === null) return ''
    const palette = rom.readU8(icons.paletteIndicesOffset + id)
    return renderTiled4bppPng(
      rom.readBytes(dataOffset, (icons.width * icons.width) / 2),
      readIconPaletteBytes(rom, icons, palette),
      icons.width,
      icons.width
    )
  } catch {
    return ''
  }
}

export function listSpriteAssets(
  rom: RomImage,
  tables: SpriteStudioTables,
  kind: SpriteAssetKind
): readonly SpriteAssetSummary[] {
  const shape = shapeFor(tables, kind)
  const first = kind === 'trainer-portrait' ? 0 : 1
  const assets: SpriteAssetSummary[] = []
  for (let id = first; id < shape.count; id += 1) {
    const image =
      kind === 'trainer-portrait'
        ? renderTrainerPortrait(rom, tables.portraits!, id)
        : kind === 'species-icon'
          ? renderIconThumbnail(rom, tables.icons!, id)
          : renderSpeciesFrontSprite(rom, tables.species!, id)
    assets.push({ id, label: assetLabel(rom, tables, kind, id), image })
  }
  return assets
}

export function readSpriteAssetDetail(
  rom: RomImage,
  tables: SpriteStudioTables,
  kind: SpriteAssetKind,
  id: number
): SpriteAssetDetail {
  const shape = shapeFor(tables, kind)
  if (!Number.isInteger(id) || id < 0 || id >= shape.count) {
    throw new Error(`${kind} #${id} is outside this ROM's table of ${shape.count} entries.`)
  }
  const label = assetLabel(rom, tables, kind, id)

  const graphics = shape.graphics.map((column) => {
    const stream = resolveStream(
      rom,
      shape,
      column.tableOffset,
      id,
      `${label} ${column.part} sprite`,
      MAX_SHEET_BYTES
    )
    return {
      part: column.part,
      tiles: stream.bytes,
      width: shape.width,
      height: sheetHeight(stream.bytes, shape.width, `${label} ${column.part} sprite`),
      sharedWithIds: stream.sharedWithIds
    }
  })

  const palettes = shape.palettes.map((column) => {
    const stream = resolveStream(
      rom,
      shape,
      column.tableOffset,
      id,
      `${label} ${column.variant} palette`,
      MAX_PALETTE_BYTES
    )
    if (stream.bytes.length % 32 !== 0 || stream.bytes.length === 0) {
      throw new Error(
        `${label} ${column.variant} palette decompresses to ${stream.bytes.length} bytes, ` +
          'which is not whole sixteen-colour banks.'
      )
    }
    return {
      variant: column.variant,
      colors: decodePalette(stream.bytes, stream.bytes.length / 2),
      sharedWithIds: stream.sharedWithIds
    }
  })

  if (kind === 'species-icon') {
    const icons = tables.icons!
    // Every shared palette travels as banks of one read-only entry, so the
    // editor can show them all and preview a reassignment without a refetch.
    const bytes = new Uint8Array(icons.paletteCount * 32)
    for (let palette = 0; palette < icons.paletteCount; palette += 1) {
      bytes.set(readIconPaletteBytes(rom, icons, palette), palette * 32)
    }
    return {
      kind,
      id,
      label,
      graphics,
      palettes: [
        {
          variant: 'normal' as const,
          colors: decodePalette(bytes, bytes.length / 2),
          sharedWithIds: []
        }
      ],
      paletteEditable: false,
      iconPaletteIndex: rom.readU8(icons.paletteIndicesOffset + id),
      iconPaletteCount: icons.paletteCount
    }
  }

  return { kind, id, label, graphics, palettes, paletteEditable: true }
}

interface StreamChange {
  readonly part: string
  readonly stream: ResolvedStream
  readonly tableOffset: number
  /** The bytes the ordinary decoder must recover after the write. */
  readonly intended: Uint8Array
}

function encodePaletteBytes(colors: readonly number[], what: string): Uint8Array {
  const bytes = new Uint8Array(colors.length * 2)
  colors.forEach((color, index) => {
    if (!Number.isInteger(color) || color < 0 || color > 0x7fff) {
      throw new Error(`${what}: colour ${index} is not a 15-bit BGR555 value.`)
    }
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = color >>> 8
  })
  return bytes
}

/**
 * Every aligned word offset inside a still-verified embedded multiboot
 * program, for `knownNonReferenceOffsets`.
 *
 * The profile names the spans; this trusts one only after checking the blob
 * still opens with the reference build's exact leading bytes — a hack that
 * repurposed the space may have put real pointers there, and those must keep
 * their veto. Found the honest way: a word inside the Berry Glitch Fix
 * program happens to decode as a pointer into trainer portrait #0's stream.
 */
function opaqueBlobWordOffsets(
  rom: RomImage,
  blobs: readonly OpaqueBlobDefinition[]
): ReadonlySet<number> {
  const offsets = new Set<number>()
  for (const blob of blobs) {
    if (blob.romOffset < 0 || blob.romOffset + blob.byteLength > rom.size) continue
    const expected = Uint8Array.from(
      blob.leadingBytesHex.match(/../g)?.map((pair) => parseInt(pair, 16)) ?? []
    )
    if (expected.length === 0) continue
    if (!bytesEqual(rom.readBytes(blob.romOffset, expected.length), expected)) continue
    const start = (blob.romOffset + 3) & ~3
    for (let offset = start; offset + 4 <= blob.romOffset + blob.byteLength; offset += 4) {
      offsets.add(offset)
    }
  }
  return offsets
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function byteDifferences(intended: Uint8Array, observed: Uint8Array): readonly string[] {
  if (intended.length !== observed.length) {
    return [`decoded length is ${observed.length} B, expected ${intended.length} B`]
  }
  for (let offset = 0; offset < intended.length; offset += 1) {
    if (intended[offset] !== observed[offset]) {
      return [
        `decoded byte 0x${offset.toString(16)} is 0x${observed[offset].toString(16)}, ` +
          `expected 0x${intended[offset].toString(16)}`
      ]
    }
  }
  return []
}

/**
 * Plans every changed stream of one asset into a single atomic ChangeSet.
 *
 * Nothing is applied to `rom`. Each stream goes through `planOwnedPayload`
 * against a successively updated candidate image, exactly the shape
 * `planTitleScreenStreams` proved: a grown stream relocates and repoints every
 * owning slot, a same-or-smaller one is written in place, and the folded
 * operation is checked byte-for-byte against the verified component plans.
 */
export function planSpriteAssetEdit(
  rom: RomImage,
  tables: SpriteStudioTables,
  request: SpriteAssetEditRequest,
  context: TextEditContext
): SpriteAssetEditPlan {
  const shape = shapeFor(tables, request.kind)
  if (!Number.isInteger(request.id) || request.id < 0 || request.id >= shape.count) {
    throw new Error(
      `${request.kind} #${request.id} is outside this ROM's table of ${shape.count} entries.`
    )
  }
  const label = assetLabel(rom, tables, request.kind, request.id)

  const changes: StreamChange[] = []

  for (const input of request.graphics) {
    const column = shape.graphics.find((candidate) => candidate.part === input.part)
    if (!column) throw new Error(`${label} has no ${input.part} sprite.`)
    const what = `${label} ${input.part} sprite`
    const stream = resolveStream(rom, shape, column.tableOffset, request.id, what, MAX_SHEET_BYTES)
    if (input.tiles.length !== stream.bytes.length) {
      throw new Error(
        `${what} is ${stream.bytes.length} decompressed bytes ` +
          `(${sheetHeight(stream.bytes, shape.width, what)}px tall); the replacement supplies ` +
          `${input.tiles.length}. Frame count and size must stay as the ROM has them.`
      )
    }
    if (bytesEqual(input.tiles, stream.bytes)) continue
    changes.push({
      part: input.part,
      stream,
      tableOffset: column.tableOffset,
      intended: Uint8Array.from(input.tiles)
    })
  }

  if (request.palettes.length > 0 && shape.kind === 'species-icon') {
    throw new Error(
      `${label}: icon palettes are shared across the whole dex, so their colours are not ` +
        'edited per species. Reassign which palette this icon uses instead.'
    )
  }

  for (const input of request.palettes) {
    const column = shape.palettes.find((candidate) => candidate.variant === input.variant)
    if (!column) throw new Error(`${label} has no ${input.variant} palette.`)
    const what = `${label} ${input.variant} palette`
    const stream = resolveStream(
      rom,
      shape,
      column.tableOffset,
      request.id,
      what,
      MAX_PALETTE_BYTES
    )
    const bytes = encodePaletteBytes(input.colors, what)
    if (bytes.length !== stream.bytes.length) {
      throw new Error(
        `${what} holds ${stream.bytes.length / 2} colours; the replacement supplies ` +
          `${bytes.length / 2}. Bank count must stay as the ROM has it.`
      )
    }
    if (bytesEqual(bytes, stream.bytes)) continue
    changes.push({
      part: `${input.variant}-palette`,
      stream,
      tableOffset: column.tableOffset,
      intended: bytes
    })
  }

  // A palette reassignment is one byte in the indices array, outside any
  // pointer-owned stream — validated here, written after the streams.
  let paletteIndexChange: { readonly offset: number; readonly value: number } | null = null
  if (request.iconPaletteIndex !== undefined) {
    const icons = tables.icons
    if (shape.kind !== 'species-icon' || !icons) {
      throw new Error(`${label} has no icon palette to reassign.`)
    }
    if (
      !Number.isInteger(request.iconPaletteIndex) ||
      request.iconPaletteIndex < 0 ||
      request.iconPaletteIndex >= icons.paletteCount
    ) {
      throw new Error(
        `${label}: icon palettes run 0-${icons.paletteCount - 1}; ` +
          `${request.iconPaletteIndex} is not one of them.`
      )
    }
    const offset = icons.paletteIndicesOffset + request.id
    if (rom.readU8(offset) !== request.iconPaletteIndex) {
      paletteIndexChange = { offset, value: request.iconPaletteIndex }
    }
  }

  if (changes.length === 0 && paletteIndexChange === null) {
    throw new Error(`That leaves ${label} unchanged.`)
  }

  // Sharing is refused, not silently propagated: every id whose slot points at
  // a changed stream will draw the new bytes, and the caller must have said so.
  const sharedIds = new Set<number>()
  for (const change of changes) {
    for (const id of change.stream.sharedWithIds) if (id !== request.id) sharedIds.add(id)
  }
  if (sharedIds.size > 0 && !request.acceptShared) {
    const names = [...sharedIds]
      .sort((left, right) => left - right)
      .map((id) => assetLabel(rom, tables, request.kind, id))
    throw new Error(
      `${label} shares its data with ${names.join(', ')}. ` +
        'Editing it changes all of them; acknowledge the shared impact first.'
    )
  }

  let working = rom
  const componentChanges: ChangeSet[] = []
  const streams: PlannedSpriteStream[] = []
  const claims: ClaimedSpan[] = [...context.claimed]
  const knownNonReferenceOffsets = opaqueBlobWordOffsets(rom, tables.opaqueBlobs ?? [])

  for (const change of changes) {
    const what = `${label} ${change.part.replace('-', ' ')}`
    // Uncompressed streams write their bytes as they are — same length, so
    // planOwnedPayload always keeps them in place.
    const encoded =
      shape.compression === 'lz77' ? compressGbaLz77(change.intended) : change.intended
    const decode =
      shape.compression === 'lz77'
        ? decompressGbaLz77
        : (image: RomImage, at: number): Uint8Array => image.readBytes(at, change.intended.length)
    const owners = change.stream.sharedWithIds.map((id) => ({
      offset: change.tableOffset + id * shape.stride,
      describedBy:
        id === request.id
          ? `${what} table slot`
          : `${assetLabel(rom, tables, request.kind, id)} table slot`
    }))
    const consumers = change.stream.sharedWithIds.map((id) => ({
      id: String(id),
      describedBy: assetLabel(rom, tables, request.kind, id)
    }))

    const outcome = planOwnedPayload(
      working,
      {
        source: { start: change.stream.dataOffset, length: change.stream.compressedLength },
        payload: encoded,
        owners,
        impact: {
          consumers,
          requestedConsumer: consumers.find((entry) => entry.id === String(request.id))!,
          policy: owners.length > 1 ? 'accepted-shared' : 'exclusive'
        },
        decode,
        intended: change.intended,
        differences: byteDifferences,
        describedBy: what
      },
      {
        claimed: claims,
        scriptOperandOffsets: context.scriptOperandOffsets,
        knownNonReferenceOffsets,
        pointerScan: RomPointerScan.of(working)
      }
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const plan = outcome.plan
    componentChanges.push(plan.changeSet)
    working = applyChangeSet(working, plan.changeSet)
    claims.push({ span: plan.destination, owner: `new ${what}` })
    streams.push({
      part: change.part,
      strategy: plan.strategy,
      encoded: encoded.length,
      originalSpan: change.stream.compressedLength,
      destinationOffset: plan.destination.start
    })
  }

  if (paletteIndexChange !== null) {
    const builder = new ChangeSetBuilder(working, `Reassign ${label} icon palette`)
    builder.patch(
      paletteIndexChange.offset,
      Uint8Array.of(paletteIndexChange.value),
      `${label} icon palette index`
    )
    const component = builder.build()
    componentChanges.push(component)
    working = applyChangeSet(working, component)
    streams.push({
      part: 'palette-index',
      strategy: 'in-place',
      encoded: 1,
      originalSpan: 1,
      destinationOffset: paletteIndexChange.offset
    })
  }

  const combined = new ChangeSetBuilder(rom, `Edit ${label}`)
  for (const component of componentChanges) {
    for (const patch of component.patches) combined.patch(patch.offset, patch.after, patch.reason)
  }
  const changeSet = combined.build()
  const candidate = applyChangeSet(rom, changeSet)

  // Successive planning and the folded atomic operation must produce the same
  // image; a mismatch means an overlap or dependency slipped past.
  const expected = working.exportBytes()
  const observed = candidate.exportBytes()
  if (
    expected.length !== observed.length ||
    !expected.every((byte, index) => byte === observed[index])
  ) {
    throw new Error(`The atomic plan for ${label} did not reproduce its verified component plans.`)
  }

  // Follow the ordinary reader across the whole asset one last time: the
  // per-stream checks proved each write; this proves the asset still reads.
  const readBack = readSpriteAssetDetail(candidate, tables, request.kind, request.id)
  for (const input of request.graphics) {
    const observedPart = readBack.graphics.find((entry) => entry.part === input.part)
    if (!observedPart || !bytesEqual(Uint8Array.from(input.tiles), observedPart.tiles)) {
      throw new Error(`${label}: the ${input.part} sprite did not read back as requested.`)
    }
  }
  for (const input of request.palettes) {
    const observedPalette = readBack.palettes.find((entry) => entry.variant === input.variant)
    if (
      !observedPalette ||
      observedPalette.colors.length !== input.colors.length ||
      !observedPalette.colors.every((color, index) => color === input.colors[index])
    ) {
      throw new Error(`${label}: the ${input.variant} palette did not read back as requested.`)
    }
  }
  if (
    request.iconPaletteIndex !== undefined &&
    readBack.iconPaletteIndex !== request.iconPaletteIndex
  ) {
    throw new Error(`${label}: the icon palette assignment did not read back as requested.`)
  }

  return { changeSet, streams, candidate }
}
