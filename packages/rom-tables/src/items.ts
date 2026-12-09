import type { EditorEntity, EntityPage, EntityQuery } from '@gen3/editor-core'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './gba-lz77'
import { renderTiled4bppPng } from './gba-graphics'
import { decodeGen3WesternText } from './gen3-text'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'

export interface ItemDetailsDefinition {
  readonly iconTableOffset: number
  readonly iconTableStride: number
  readonly iconWidth: number
  readonly iconHeight: number
  readonly descriptionPointerOffset: number
  readonly pocketLabels: readonly string[]
}

export class ItemTableReader {
  readonly definition
  readonly #addressSpace: GbaAddressSpace

  constructor(
    private readonly rom: RomImage,
    private readonly base: RomTableReader,
    private readonly details: ItemDetailsDefinition
  ) {
    this.definition = base.definition
    this.#addressSpace = new GbaAddressSpace(rom.size)
  }

  runProbes(): readonly TableProbeResult[] {
    return this.base.runProbes()
  }

  assertProbes(): void {
    this.base.assertProbes()
  }

  /** Delegates the content-independent readability check to the base table. */
  checkPlausibility(sampleSize?: number): PlausibilityResult {
    return this.base.checkPlausibility(sampleSize)
  }

  list(query: EntityQuery): EntityPage {
    return this.base.list(query)
  }

  readEntityById(entityId: string): EditorEntity {
    const entity = this.base.readEntityById(entityId)
    const itemId = entity.values.itemId
    if (typeof itemId !== 'number') throw new TypeError('Item table did not return a numeric ID')

    const iconEntry = this.details.iconTableOffset + itemId * this.details.iconTableStride
    const graphicsPointer = this.rom.readU32LE(iconEntry)
    const palettePointer = this.rom.readU32LE(iconEntry + 4)
    const graphics = decompressGbaLz77(this.rom, this.#addressSpace.toOffset(graphicsPointer))
    const palette = decompressGbaLz77(this.rom, this.#addressSpace.toOffset(palettePointer))

    const itemsSource = this.definition.sources.find((source) => source.id === 'items')
    if (!itemsSource) throw new Error('Item details require an items table source')
    const itemOffset = itemsSource.romOffset + itemId * itemsSource.entryStride
    const descriptionPointer = this.rom.readU32LE(
      itemOffset + this.details.descriptionPointerOffset
    )
    const descriptionOffset = this.#addressSpace.tryToOffset(descriptionPointer)
    const pocket = entity.values.pocket

    return {
      ...entity,
      values: {
        ...entity.values,
        icon: renderTiled4bppPng(
          graphics,
          palette,
          this.details.iconWidth,
          this.details.iconHeight
        ),
        description: descriptionOffset === null ? '' : this.readTerminatedText(descriptionOffset),
        pocketName:
          typeof pocket === 'number'
            ? (this.details.pocketLabels[pocket] ?? `Unknown (${pocket})`)
            : 'Unknown'
      }
    }
  }

  private readTerminatedText(offset: number): string {
    const bytes: number[] = []
    for (let index = 0; index < 2048; index += 1) {
      const byte = this.rom.readU8(offset + index)
      bytes.push(byte)
      if (byte === 0xff) break
    }
    return decodeGen3WesternText(Uint8Array.from(bytes))
  }
}

/**
 * One item's inventory icon as a PNG data URL, or `''` when it cannot be read.
 *
 * Standalone rather than a method so a caller that wants only the picture — a
 * held-item row in the trainer party editor — does not have to build a full
 * item entity, which also decodes the description and the pocket.
 *
 * Never throws, unlike the reader above. The reader is answering "show me this
 * item", where a broken icon means the record is broken; this answers "decorate
 * this row", where losing the image must not lose the row.
 */
export function renderItemIcon(
  rom: RomImage,
  details: ItemDetailsDefinition,
  itemId: number
): string {
  try {
    const addressSpace = new GbaAddressSpace(rom.size)
    const entry = details.iconTableOffset + itemId * details.iconTableStride
    const graphics = addressSpace.tryToOffset(rom.readU32LE(entry))
    const palette = addressSpace.tryToOffset(rom.readU32LE(entry + 4))
    if (graphics === null || palette === null) return ''
    return renderTiled4bppPng(
      decompressGbaLz77(rom, graphics),
      decompressGbaLz77(rom, palette),
      details.iconWidth,
      details.iconHeight
    )
  } catch {
    return ''
  }
}
