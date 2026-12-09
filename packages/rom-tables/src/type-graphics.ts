import type { EditorEntity, EntityPage, EntityQuery } from '@gen3/editor-core'
import { RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './gba-lz77'
import { renderTiled4bppPng } from './gba-graphics'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'

export interface TypeGraphicsDefinition {
  readonly graphicsOffset: number
  readonly palettesOffset: number
  readonly typeCount: number
  readonly width: number
  readonly height: number
  readonly frameByteLength: number
  readonly paletteIndices: readonly number[]
}

export function renderTypeGraphic(
  rom: RomImage,
  definition: TypeGraphicsDefinition,
  typeId: number
): string {
  if (typeId < 0 || typeId >= definition.typeCount) throw new RangeError(`Unknown type ${typeId}`)

  const graphics = decompressGbaLz77(rom, definition.graphicsOffset)
  const palettes = decompressGbaLz77(rom, definition.palettesOffset)
  const frameOffset = typeId * definition.frameByteLength
  const paletteIndex = definition.paletteIndices[typeId]
  const paletteOffset = paletteIndex * 32
  return renderTiled4bppPng(
    graphics.subarray(frameOffset, frameOffset + definition.frameByteLength),
    palettes.subarray(paletteOffset, paletteOffset + 32),
    definition.width,
    definition.height
  )
}

export class TypeTableReader {
  readonly definition

  constructor(
    private readonly rom: RomImage,
    private readonly base: RomTableReader,
    private readonly graphics: TypeGraphicsDefinition
  ) {
    this.definition = base.definition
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
    const typeId = entity.values.typeId
    if (typeof typeId !== 'number') throw new TypeError('Type table did not return a numeric ID')
    return {
      ...entity,
      values: { ...entity.values, icon: renderTypeGraphic(this.rom, this.graphics, typeId) }
    }
  }
}
