import { overworldAtlasSchema, type OverworldAtlas } from '@gen3/contracts'
import { decodePalette } from '@gen3/gba-graphics/tiles'
import type { RomImage } from '@gen3/rom-core'
import {
  RUNTIME_GRAPHICS_ID_BASE,
  readMapEvents,
  readMapIndex,
  readObjectGraphicsInventory,
  summarizeMaps,
  type MapProfileDefinition,
  type ObjectGraphicsInventoryEntry,
  type ObjectGraphicsPalette
} from '@gen3/rom-maps'
import {
  EMERALD_US_OVERWORLD_PROFILE_ID,
  ORDINARY_OVERWORLD_PALETTE_SLOTS,
  ORDINARY_REFLECTION_PALETTE_TAG
} from './overworld-edit'
import { emeraldOverworldLabel } from './overworld-labels'

const STANDARD_FRAME_ROLES = [
  'face-south',
  'face-north',
  'face-west',
  'walk-south-a',
  'walk-south-b',
  'walk-north-a',
  'walk-north-b',
  'walk-west-a',
  'walk-west-b'
] as const

/**
 * Builds the renderer's serialisable atlas from the pointer-rich ROM domain model.
 *
 * Usage and sharing are resolved here because both are presentation-level joins:
 * the underlying reader deliberately remains about object graphics ownership.
 */
export function buildOverworldAtlas(rom: RomImage, profile: MapProfileDefinition): OverworldAtlas {
  const inventory = readObjectGraphicsInventory(rom, profile)
  const mapIndex = readMapIndex(rom, profile)
  const mapSummary = summarizeMaps(rom, profile)
  const summaryByKey = new Map(
    mapSummary.maps.map((map) => [`${map.key.group}.${map.key.number}`, map] as const)
  )
  const usages = new Map<
    number,
    Array<{ group: number; number: number; mapName: string; localId: number }>
  >()

  for (const descriptor of mapIndex.maps) {
    const summary = summaryByKey.get(`${descriptor.key.group}.${descriptor.key.number}`)
    const region = summary?.regionName.trim()
    const mapName = `${region || descriptor.groupSymbol} · ${descriptor.key.group}.${descriptor.key.number}`
    for (const object of readMapEvents(rom, descriptor.header).objects) {
      const current = usages.get(object.graphicsId) ?? []
      current.push({ ...descriptor.key, mapName, localId: object.localId })
      usages.set(object.graphicsId, current)
    }
  }

  const firstPaletteByTag = new Map<number, ObjectGraphicsPalette>()
  for (const palette of inventory.palettes) {
    if (!firstPaletteByTag.has(palette.tag)) firstPaletteByTag.set(palette.tag, palette)
  }

  return overworldAtlasSchema.parse({
    status: 'ready',
    reason: `Read ${inventory.entries.length} graphics and ${firstPaletteByTag.size} tag-addressed palettes`,
    graphics: inventory.entries.map((entry) => ({
      graphicsId: entry.graphicsId,
      label: emeraldOverworldLabel(entry.graphicsId),
      width: entry.width,
      height: entry.height,
      frameSize: entry.frameSize,
      paletteTag: entry.paletteTag,
      paletteSlot: entry.paletteSlot,
      shadowSize: entry.shadowSize,
      inanimate: entry.inanimate,
      tracks: entry.tracks,
      rig: entry.rig === 'standard-human-16x32' ? entry.rig : 'generic',
      animations: entry.animations.map((sequence) => ({
        index: sequence.index,
        commands: sequence.commands.map((command) => ({ ...command }))
      })),
      animationFrameSpan: entry.animationFrameSpan,
      paletteAssignmentSupported:
        profile.identity.id === EMERALD_US_OVERWORLD_PROFILE_ID &&
        entry.rig === 'standard-human-16x32' &&
        entry.reflectionPaletteTag === ORDINARY_REFLECTION_PALETTE_TAG &&
        !entry.inanimate &&
        !entry.disableReflectionPaletteLoad,
      frames: entry.frames.map((frame) => ({
        index: frame.index,
        role:
          entry.rig === 'standard-human-16x32'
            ? (STANDARD_FRAME_ROLES[frame.index] ?? 'frame')
            : 'frame',
        tilesBase64: toBase64(frame.tiles),
        linkedFrameIndices: entry.frames
          .filter((candidate) => candidate.dataOffset === frame.dataOffset)
          .map((candidate) => candidate.index)
      })),
      descriptorSharedByIds: entry.descriptorSharedByIds,
      // Include indirect frame-data sharing, not only identical image tables.
      imageSharedByIds: idsSharingAnyFrame(entry, inventory.entries),
      animationSharedByCount: entry.animationSharedByIds.length,
      usages: usages.get(entry.graphicsId) ?? []
    })),
    palettes: [...firstPaletteByTag.values()].map((palette) => {
      return {
        tableIndex: palette.tableIndex,
        tag: palette.tag,
        colors: decodePalette(palette.data),
        assignableToStandardHuman:
          profile.identity.id === EMERALD_US_OVERWORLD_PROFILE_ID &&
          ORDINARY_OVERWORLD_PALETTE_SLOTS.has(palette.tag) &&
          ORDINARY_OVERWORLD_PALETTE_SLOTS.get(palette.tag) === palette.paletteSlots[0],
        graphicsIds: palette.graphicsIds,
        paletteSlots: palette.paletteSlots
      }
    }),
    runtimeGraphicsIdBase: RUNTIME_GRAPHICS_ID_BASE,
    issues: inventory.issues.map((issue) => {
      if (issue.graphicsId !== undefined) {
        return `Graphics #${issue.graphicsId}: ${issue.detail}`
      }
      if (issue.paletteTableIndex !== undefined) {
        return `Palette entry ${issue.paletteTableIndex}: ${issue.detail}`
      }
      return issue.detail
    })
  })
}

function idsSharingAnyFrame(
  selected: ObjectGraphicsInventoryEntry,
  all: readonly ObjectGraphicsInventoryEntry[]
): number[] {
  const offsets = new Set(selected.frames.map((frame) => frame.dataOffset))
  return all
    .filter((entry) => entry.frames.some((frame) => offsets.has(frame.dataOffset)))
    .map((entry) => entry.graphicsId)
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}
