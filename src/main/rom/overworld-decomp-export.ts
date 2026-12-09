import type { OverworldCharacterExportRequest } from '@gen3/contracts'
import { decodeBgr555, decodePalette, encodeIndexed4bppPngDataUrl } from '@gen3/gba-graphics'
import type { RomImage } from '@gen3/rom-core'
import { readObjectGraphicsInventory, type MapProfileDefinition } from '@gen3/rom-maps'
import {
  prepareOverworldCharacterExport,
  type PreparedOverworldCharacterExport
} from './overworld-export'
import {
  POKEEMERALD_REFERENCE_COMMIT,
  emeraldOverworldSourceAsset,
  emeraldOverworldSourcePalette,
  type EmeraldOverworldSourceAsset,
  type EmeraldOverworldSourcePalette
} from './emerald-overworld-source'
import { resolveOrdinaryOverworldPaletteSlot } from './overworld-edit'

const SHEET_WIDTH = 144 as const
const SHEET_HEIGHT = 32 as const

const GRAPHICS_INFO_SOURCE_PATH = 'src/data/object_events/object_event_graphics_info.h'
const DESCRIPTOR_PATCH_PATH = 'existing-id-adjustment/object-event-graphics-info.patch'

interface StockPaletteSource {
  readonly sourcePath: string
  readonly tagConstant: string
  readonly slot: number
  readonly slotConstant: string
}

const STOCK_PALETTE_SOURCES: Readonly<Record<number, StockPaletteSource>> = {
  0x1103: {
    sourcePath: 'graphics/object_events/palettes/npc_1.pal',
    tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_1',
    slot: 2,
    slotConstant: 'PALSLOT_NPC_1'
  },
  0x1104: {
    sourcePath: 'graphics/object_events/palettes/npc_2.pal',
    tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_2',
    slot: 3,
    slotConstant: 'PALSLOT_NPC_2'
  },
  0x1105: {
    sourcePath: 'graphics/object_events/palettes/npc_3.pal',
    tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_3',
    slot: 4,
    slotConstant: 'PALSLOT_NPC_3'
  },
  0x1106: {
    sourcePath: 'graphics/object_events/palettes/npc_4.pal',
    tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_4',
    slot: 5,
    slotConstant: 'PALSLOT_NPC_4'
  }
}

export interface OverworldDecompManifest {
  readonly schema: 'gen3-studio.pokeemerald-overworld-replacement'
  readonly version: 1
  readonly scope: 'existing-graphics-id-replacement'
  readonly sourceReference: {
    readonly repository: 'https://github.com/pret/pokeemerald'
    readonly commit: string
  }
  readonly target: {
    readonly graphicsId: number
    readonly label: string
    readonly constant: string
    readonly graphicsInfoSymbol: string
    readonly pictureTableSymbol: string
    readonly pictureSymbol: string
    readonly imagePath: string
    readonly imageSharedByGraphicsIds: readonly number[]
  }
  readonly sheet: {
    readonly width: 144
    readonly height: 32
    readonly bitDepth: 4
    readonly colorType: 'indexed'
    readonly transparentPaletteIndex: 0
    readonly frameOrder: readonly string[]
  }
  readonly palette: {
    readonly originalTag: number
    readonly originalSlot: number
    readonly tag: number
    readonly slot: number
    readonly colors: readonly number[]
    readonly changedFromRom: boolean
    readonly sharedByGraphicsIds: readonly number[]
    readonly sourcePath: string | null
    readonly bundlePath: string
    readonly optionalSharedWrite: true
  }
  readonly descriptor: {
    readonly sourcePath: typeof GRAPHICS_INFO_SOURCE_PATH
    readonly paletteAssignmentChanged: boolean
    readonly patchPath: typeof DESCRIPTOR_PATCH_PATH | null
  }
  readonly files: {
    readonly replacementImage: string
    readonly optionalPalette: string
    readonly descriptorPatch: typeof DESCRIPTOR_PATCH_PATH | null
    readonly recipe: 'gen3-studio/character.overworld.json'
    readonly readme: 'README.md'
  }
  readonly safety: {
    readonly createsGraphicsId: false
    readonly allocatesPalette: false
    readonly editsExistingDescriptor: boolean
    readonly mutatesRom: false
    readonly replacementOnly: true
  }
}

export interface PreparedOverworldDecompBundle {
  readonly baseName: string
  readonly zip: Uint8Array
  readonly manifest: OverworldDecompManifest
  readonly indexedPng: Uint8Array
  readonly paletteText: string
}

interface BuildOverworldDecompBundleInput {
  readonly artifact: PreparedOverworldCharacterExport
  readonly request: OverworldCharacterExportRequest
  readonly source: EmeraldOverworldSourceAsset
  readonly imageSharedByGraphicsIds: readonly number[]
  readonly paletteSharedByGraphicsIds: readonly number[]
  readonly paletteChangedFromRom: boolean
  readonly sourcePalette: EmeraldOverworldSourcePalette
}

/**
 * Builds a copy-ready pokeemerald replacement archive for one existing ID.
 * It never emits pointer-table entries, constants, new descriptors, or
 * allocation snippets. When an existing stock palette is selected, it emits a
 * reviewable two-field patch for that existing descriptor.
 */
export function prepareOverworldDecompBundle(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: OverworldCharacterExportRequest
): PreparedOverworldDecompBundle {
  const artifact = prepareOverworldCharacterExport(rom, profile, request)
  const source = emeraldOverworldSourceAsset(request.graphicsId)
  if (!source) {
    throw new Error(
      `No verified pret/pokeemerald source asset is registered for graphics ID ${request.graphicsId}.`
    )
  }

  const inventory = readObjectGraphicsInventory(rom, profile)
  const graphic = inventory.entries.find((entry) => entry.graphicsId === request.graphicsId)
  const palette = inventory.palettes.find((entry) => entry.tag === request.paletteTag)
  if (!graphic || !palette) {
    throw new Error('The selected source graphic or palette disappeared during export validation.')
  }
  const expectedSlot =
    request.paletteTag === graphic.paletteTag
      ? graphic.paletteSlot
      : resolveOrdinaryOverworldPaletteSlot(profile, inventory, graphic, request.paletteTag)
  if (request.paletteSlot !== expectedSlot) {
    throw new Error(
      `Palette tag 0x${hexTag(request.paletteTag)} must use OBJ slot ${expectedSlot}, not ${request.paletteSlot}.`
    )
  }
  const sourcePalette = decodePalette(palette.data)
  const vanillaPalette = vanillaPaletteSource(request.graphicsId)

  return buildOverworldDecompBundle({
    artifact,
    request,
    source,
    imageSharedByGraphicsIds: graphic.imageSharedByIds,
    paletteSharedByGraphicsIds: palette.graphicsIds,
    paletteChangedFromRom: !arraysEqual(sourcePalette, request.paletteColors),
    sourcePalette: vanillaPalette
  })
}

/** Pure archive builder used by focused tests after main-owned provenance is resolved. */
export function buildOverworldDecompBundle(
  input: BuildOverworldDecompBundleInput
): PreparedOverworldDecompBundle {
  const { artifact, request, source } = input
  const indexedPng = renderPokeemeraldHorizontalSheet(request)
  const paletteText = renderJascPalette(request.paletteColors)
  const replacementImage = `replacement/${source.imagePath}`
  const paletteSourcePath = STOCK_PALETTE_SOURCES[request.paletteTag]?.sourcePath ?? null
  const optionalPalette = paletteSourcePath
    ? `optional-shared-palette/${paletteSourcePath}`
    : `optional-shared-palette/palette-tag-${hexTag(request.paletteTag)}.pal`
  const paletteAssignmentChanged =
    input.sourcePalette.tag !== request.paletteTag ||
    input.sourcePalette.slot !== request.paletteSlot
  const descriptorPatch = paletteAssignmentChanged ? DESCRIPTOR_PATCH_PATH : null
  const descriptorPatchText = paletteAssignmentChanged
    ? renderDescriptorPalettePatch(
        source,
        input.sourcePalette,
        request.paletteTag,
        request.paletteSlot
      )
    : null

  const manifest: OverworldDecompManifest = {
    schema: 'gen3-studio.pokeemerald-overworld-replacement',
    version: 1,
    scope: 'existing-graphics-id-replacement',
    sourceReference: {
      repository: 'https://github.com/pret/pokeemerald',
      commit: POKEEMERALD_REFERENCE_COMMIT
    },
    target: {
      graphicsId: request.graphicsId,
      label: artifact.recipe.source.graphicLabel,
      constant: source.constant,
      graphicsInfoSymbol: source.graphicsInfoSymbol,
      pictureTableSymbol: source.pictureTableSymbol,
      pictureSymbol: source.pictureSymbol,
      imagePath: source.imagePath,
      imageSharedByGraphicsIds: [...input.imageSharedByGraphicsIds]
    },
    sheet: {
      width: SHEET_WIDTH,
      height: SHEET_HEIGHT,
      bitDepth: 4,
      colorType: 'indexed',
      transparentPaletteIndex: 0,
      frameOrder: artifact.recipe.frames.map((frame) => frame.role)
    },
    palette: {
      originalTag: input.sourcePalette.tag,
      originalSlot: input.sourcePalette.slot,
      tag: request.paletteTag,
      slot: request.paletteSlot,
      colors: [...request.paletteColors],
      changedFromRom: input.paletteChangedFromRom,
      sharedByGraphicsIds: [...input.paletteSharedByGraphicsIds],
      sourcePath: paletteSourcePath,
      bundlePath: optionalPalette,
      optionalSharedWrite: true
    },
    descriptor: {
      sourcePath: GRAPHICS_INFO_SOURCE_PATH,
      paletteAssignmentChanged,
      patchPath: descriptorPatch
    },
    files: {
      replacementImage,
      optionalPalette,
      descriptorPatch,
      recipe: 'gen3-studio/character.overworld.json',
      readme: 'README.md'
    },
    safety: {
      createsGraphicsId: false,
      allocatesPalette: false,
      editsExistingDescriptor: paletteAssignmentChanged,
      mutatesRom: false,
      replacementOnly: true
    }
  }

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`
  const readme = renderReadme(manifest)
  const zipEntries: ZipEntry[] = [
    { path: 'README.md', data: utf8(readme) },
    { path: 'manifest.json', data: utf8(manifestJson) },
    { path: replacementImage, data: indexedPng },
    { path: optionalPalette, data: utf8(paletteText) },
    { path: 'gen3-studio/character.overworld.json', data: utf8(artifact.recipeJson) }
  ]
  if (descriptorPatch && descriptorPatchText) {
    zipEntries.push({ path: descriptorPatch, data: utf8(descriptorPatchText) })
  }
  const zip = createStoredZip(zipEntries)

  return {
    baseName: `${artifact.baseName}-pokeemerald-replacement`,
    zip,
    manifest,
    indexedPng,
    paletteText
  }
}

/** Nine 16x32 source frames, left-to-right, matching `overworld_frame(..., 0..8)`. */
export function renderPokeemeraldHorizontalSheet(
  request: OverworldCharacterExportRequest
): Uint8Array {
  const indices = new Array<number>(SHEET_WIDTH * SHEET_HEIGHT).fill(0)
  for (let frameIndex = 0; frameIndex < 9; frameIndex += 1) {
    const frame = request.frames[frameIndex]
    for (let y = 0; y < 32; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        indices[y * SHEET_WIDTH + frameIndex * 16 + x] = frame[y * 16 + x]
      }
    }
  }
  const dataUrl = encodeIndexed4bppPngDataUrl(
    SHEET_WIDTH,
    SHEET_HEIGHT,
    indices,
    request.paletteColors,
    0
  )
  return Uint8Array.from(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'))
}

export function renderJascPalette(colors: readonly number[]): string {
  if (colors.length !== 16) throw new RangeError('A pokeemerald OBJ palette needs 16 colors')
  const lines = colors.map((color) => {
    const { r, g, b } = decodeBgr555(color)
    return `${r} ${g} ${b}`
  })
  return `JASC-PAL\n0100\n16\n${lines.join('\n')}\n`
}

export function renderDescriptorPalettePatch(
  source: EmeraldOverworldSourceAsset,
  original: EmeraldOverworldSourcePalette,
  targetTag: number,
  targetSlot: number
): string {
  const target = requireStockPaletteSource(targetTag, targetSlot)
  return `diff --git a/${GRAPHICS_INFO_SOURCE_PATH} b/${GRAPHICS_INFO_SOURCE_PATH}
--- a/${GRAPHICS_INFO_SOURCE_PATH}
+++ b/${GRAPHICS_INFO_SOURCE_PATH}
@@ -1,8 +1,8 @@
 const struct ObjectEventGraphicsInfo ${source.graphicsInfoSymbol} = {
     .tileTag = TAG_NONE,
-    .paletteTag = ${original.tagConstant},
+    .paletteTag = ${target.tagConstant},
     .reflectionPaletteTag = OBJ_EVENT_PAL_TAG_NONE,
     .size = 256,
     .width = 16,
     .height = 32,
-    .paletteSlot = ${original.slotConstant},
+    .paletteSlot = ${target.slotConstant},
`
}

function renderReadme(manifest: OverworldDecompManifest): string {
  const aliases = manifest.target.imageSharedByGraphicsIds.join(', ')
  const paletteConsumers = manifest.palette.sharedByGraphicsIds.join(', ')
  const paletteCopy = manifest.palette.sourcePath
    ? `cp "${manifest.files.optionalPalette}" "${manifest.palette.sourcePath}"`
    : 'The selected palette tag has no verified vanilla source path in this exporter; integrate the supplied PAL manually if needed.'
  const descriptorSummary = manifest.descriptor.paletteAssignmentChanged
    ? `It includes a reviewable two-field patch to the existing ${manifest.target.graphicsInfoSymbol} descriptor so the selected tag and runtime slot stay paired. It does not create a descriptor.`
    : 'It does not edit or create a descriptor.'
  const descriptorStep = manifest.files.descriptorPatch
    ? `    patch -p1 < "${manifest.files.descriptorPatch}"
`
    : ''
  return `# pokeemerald overworld replacement

This archive replaces the existing **${manifest.target.constant}** graphics asset (ID ${manifest.target.graphicsId}). It does not create a graphics ID, allocate a palette, or modify a ROM directly. ${descriptorSummary}

The PNG is a 144x32, 4-bit indexed sheet. Its nine 16x32 poses run left-to-right in the exact order consumed by ${manifest.target.pictureTableSymbol}. Index 0 is transparent and remains distinct from every opaque index.

## Replace the existing image

From a pokeemerald checkout matching or derived from commit ${manifest.sourceReference.commit}:

${descriptorStep}    cp "${manifest.files.replacementImage}" "${manifest.target.imagePath}"
    make

The source chain is:

    ${manifest.target.constant}
    ${manifest.target.graphicsInfoSymbol}
    ${manifest.target.pictureTableSymbol}
    ${manifest.target.pictureSymbol}
    ${manifest.target.imagePath}

The ROM inventory reports image-table sharing with graphics IDs: ${aliases || '(none reported)'}. Review those IDs before replacing a shared source asset.

${manifest.descriptor.paletteAssignmentChanged ? `The selected palette changes this existing descriptor from tag 0x${hexTag(manifest.palette.originalTag)} / slot ${manifest.palette.originalSlot} to tag 0x${hexTag(manifest.palette.tag)} / slot ${manifest.palette.slot}. Review the small patch before applying it; if your fork has already changed this descriptor, make the same two assignments manually instead.` : 'The selected palette already matches the existing descriptor, so no source descriptor patch is needed.'}

## Palette is deliberately optional

The supplied JASC-PAL snapshot uses tag 0x${hexTag(manifest.palette.tag)}, runtime slot ${manifest.palette.slot}. It ${manifest.palette.changedFromRom ? 'differs from' : 'matches'} the currently opened ROM palette. Writing it to a shared decomp palette can recolor graphics IDs: ${paletteConsumers || '(none reported)'}.

Only if that shared recolor is intentional:

    ${paletteCopy}

If you merely selected an existing palette and did not edit its colors, leave the decomp palette alone.

## Audit files

- manifest.json records symbols, aliases, palette impact, frame order, and the exact pret reference commit.
- gen3-studio/character.overworld.json retains the editable nine-pose recipe and Part Lab metadata.
- replacement/ contains the source-shaped PNG to copy.
- optional-shared-palette/ is quarantined so extracting this archive cannot silently overwrite a shared palette.
${manifest.files.descriptorPatch ? '- existing-id-adjustment/ contains only the existing descriptor palette-tag/slot patch; it creates no IDs or data.' : ''}
`
}

function requireStockPaletteSource(tag: number, slot: number): StockPaletteSource {
  const source = STOCK_PALETTE_SOURCES[tag]
  if (!source || source.slot !== slot) {
    throw new Error(
      `Palette tag 0x${hexTag(tag)} / OBJ slot ${slot} is not a canonical ordinary-NPC source pair.`
    )
  }
  return source
}

function vanillaPaletteSource(graphicsId: number): EmeraldOverworldSourcePalette {
  const source = emeraldOverworldSourcePalette(graphicsId)
  if (!source) {
    throw new Error(
      `No verified vanilla palette assignment is registered for graphics ID ${graphicsId}.`
    )
  }
  return source
}

export interface ZipEntry {
  readonly path: string
  readonly data: Uint8Array
}

/** Deterministic ZIP with stored entries; small assets do not need another dependency. */
export function createStoredZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length === 0 || entries.length > 0xffff)
    throw new RangeError('Invalid ZIP entry count')
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let localOffset = 0

  for (const entry of entries) {
    assertZipPath(entry.path)
    const name = utf8(entry.path)
    const crc = crc32(entry.data)
    const local = new Uint8Array(30 + name.length + entry.data.length)
    writeU32LE(local, 0, 0x04034b50)
    writeU16LE(local, 4, 20)
    writeU16LE(local, 6, 0x0800)
    writeU16LE(local, 8, 0)
    writeU16LE(local, 10, 0)
    writeU16LE(local, 12, 0x0021)
    writeU32LE(local, 14, crc)
    writeU32LE(local, 18, entry.data.length)
    writeU32LE(local, 22, entry.data.length)
    writeU16LE(local, 26, name.length)
    writeU16LE(local, 28, 0)
    local.set(name, 30)
    local.set(entry.data, 30 + name.length)
    localParts.push(local)

    const central = new Uint8Array(46 + name.length)
    writeU32LE(central, 0, 0x02014b50)
    writeU16LE(central, 4, 20)
    writeU16LE(central, 6, 20)
    writeU16LE(central, 8, 0x0800)
    writeU16LE(central, 10, 0)
    writeU16LE(central, 12, 0)
    writeU16LE(central, 14, 0x0021)
    writeU32LE(central, 16, crc)
    writeU32LE(central, 20, entry.data.length)
    writeU32LE(central, 24, entry.data.length)
    writeU16LE(central, 28, name.length)
    writeU16LE(central, 30, 0)
    writeU16LE(central, 32, 0)
    writeU16LE(central, 34, 0)
    writeU16LE(central, 36, 0)
    writeU32LE(central, 38, 0)
    writeU32LE(central, 42, localOffset)
    central.set(name, 46)
    centralParts.push(central)
    localOffset += local.length
  }

  const central = concatenate(centralParts)
  const end = new Uint8Array(22)
  writeU32LE(end, 0, 0x06054b50)
  writeU16LE(end, 4, 0)
  writeU16LE(end, 6, 0)
  writeU16LE(end, 8, entries.length)
  writeU16LE(end, 10, entries.length)
  writeU32LE(end, 12, central.length)
  writeU32LE(end, 16, localOffset)
  writeU16LE(end, 20, 0)
  return concatenate([...localParts, central, end])
}

function assertZipPath(path: string): void {
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) {
    throw new Error(`Unsafe ZIP path ${path}`)
  }
}

export function utf8(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'utf8'))
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function writeU16LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value
  bytes[offset + 1] = value >>> 8
}

function writeU32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value
  bytes[offset + 1] = value >>> 8
  bytes[offset + 2] = value >>> 16
  bytes[offset + 3] = value >>> 24
}

function concatenate(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function arraysEqual(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function hexTag(tag: number): string {
  return tag.toString(16).toUpperCase().padStart(4, '0')
}
