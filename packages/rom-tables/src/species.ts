import type { EditorEntity, EntityPage, EntityQuery } from '@gen3/editor-core'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { decompressGbaLz77 } from './gba-lz77'
import { renderTiled4bppPng } from './gba-graphics'
import { decodeGen3WesternText } from './gen3-text'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'
import { renderSpeciesFrontSprite } from './species-sprite'
import { renderTypeGraphic, type TypeGraphicsDefinition } from './type-graphics'
import { addCryValues, type CryDetailsDefinition } from './cries'

export interface TextLookupDefinition {
  readonly romOffset: number
  readonly entryCount: number
  readonly entryStride: number
  readonly textLength: number
}

export interface SpeciesDetailsDefinition {
  readonly editorIds: readonly string[]
  readonly nationalDex: {
    readonly romOffset: number
    readonly entryCount: number
  }
  readonly lookups: {
    readonly types: TextLookupDefinition
    readonly abilities: TextLookupDefinition
    readonly items: TextLookupDefinition
    readonly moves: TextLookupDefinition
  }
  readonly valueLabels: {
    readonly growthRates: readonly string[]
    readonly eggGroups: readonly string[]
    readonly bodyColors: readonly string[]
    readonly evolutionMethods: readonly string[]
  }
  readonly evolutions: {
    readonly romOffset: number
    readonly speciesStride: number
    readonly slotCount: number
    readonly slotStride: number
  }
  readonly levelUpMovePointersOffset: number
  readonly machines: {
    readonly learnsetsOffset: number
    readonly learnsetStride: number
    readonly movesOffset: number
    readonly moveCount: number
  }
  readonly tutors: {
    readonly learnsetsOffset: number
    readonly learnsetStride: number
    readonly movesOffset: number
    readonly moveCount: number
  }
  readonly pokedex: {
    readonly romOffset: number
    readonly entryCount: number
    readonly entryStride: number
  }
  readonly sprites: {
    readonly frontTableOffset: number
    readonly backTableOffset: number
    readonly normalPaletteTableOffset: number
    readonly shinyPaletteTableOffset: number
    readonly tableStride: number
    readonly width: number
    readonly height: number
  }
  /**
   * The party/box icons and their shared-palette system.
   *
   * Icons differ from battle sprites in every storage decision: bare `u8*`
   * slots (stride four, no size or tag), uncompressed pixels, and a palette
   * chosen per species by one byte indexing a table of palettes the whole
   * dex shares — vanilla splits 440 icons across three of them.
   */
  readonly icons?: {
    readonly tableOffset: number
    readonly entryCount: number
    /** One byte per species: which shared palette draws its icon. */
    readonly paletteIndicesOffset: number
    /** `SpritePalette` entries — pointer and tag — for the shared palettes. */
    readonly paletteTableOffset: number
    /** How many of those palettes the party screen actually loads. */
    readonly paletteCount: number
    readonly width: number
    readonly height: number
  }
}

/** One row of `SpeciesTableReader.roster()`; the contract's `SpeciesRosterEntry`. */
export interface SpeciesRosterRow {
  readonly id: number
  readonly name: string
  readonly types: readonly string[]
  readonly abilities: readonly string[]
  readonly stats: readonly number[]
  readonly evolvesFrom: boolean
  readonly evolvesInto: boolean
}

interface EvolutionEdge {
  readonly source: number
  readonly slot: number
  readonly method: number
  readonly parameter: number
  readonly target: number
}

interface EvolutionPath {
  readonly nodes: readonly number[]
  readonly edges: readonly EvolutionEdge[]
}

/**
 * Composes every legacy species capability over the same profile-resolved base
 * table. None of these locations escape into the IPC or renderer layers.
 */
export class SpeciesTableReader {
  readonly definition
  readonly #base: RomTableReader
  readonly #addressSpace: GbaAddressSpace

  constructor(
    private readonly rom: RomImage,
    base: RomTableReader,
    private readonly details: SpeciesDetailsDefinition,
    private readonly typeGraphics?: TypeGraphicsDefinition,
    /** Absent for profiles that have not located their cry tables yet. */
    private readonly cryDetails?: CryDetailsDefinition
  ) {
    this.#base = base
    this.definition = base.definition
    this.#addressSpace = new GbaAddressSpace(rom.size)
  }

  runProbes(): readonly TableProbeResult[] {
    return this.#base.runProbes()
  }

  assertProbes(): void {
    this.#base.assertProbes()
  }

  /** Delegates the content-independent readability check to the base table. */
  checkPlausibility(sampleSize?: number): PlausibilityResult {
    return this.#base.checkPlausibility(sampleSize)
  }

  list(query: EntityQuery): EntityPage {
    return this.#base.list(query)
  }

  readEntityById(entityId: string): EditorEntity {
    const baseEntity = this.#base.readEntityById(entityId)
    const speciesId = numberValue(baseEntity.values.speciesId)
    const values = { ...baseEntity.values }

    this.addNamedBaseValues(values, speciesId)
    this.addEvolutionValues(values, speciesId)
    this.addEvolutionChainValues(values, speciesId)
    this.addLearnsetValues(values, speciesId)
    this.addPokedexValues(values, speciesId)
    this.addSpriteValues(values, speciesId)
    if (this.cryDetails) {
      addCryValues(this.rom, this.cryDetails, values, speciesId, this.#base.definition.entityCount)
    }

    values.species = this.speciesLabel(speciesId)
    values.sourceSpecies = this.speciesLabel(speciesId)

    return { ...baseEntity, values }
  }

  /**
   * Every named species with what a picker filters on, in one pass.
   *
   * `readEntityById` renders sprites and cries and scans the whole evolution
   * table per species; a picker needs none of that for 400 rows, so this reads
   * the few fields it does and walks the evolution table once. The `?` slots
   * Emerald leaves between Celebi and Treecko are not offered.
   */
  roster(): SpeciesRosterRow[] {
    const count = this.definition.entityCount
    const evolvesFrom = new Set<number>()
    const evolvesInto = new Set<number>()
    for (let source = 1; source < count; source += 1) {
      for (let slot = 0; slot < this.details.evolutions.slotCount; slot += 1) {
        const { method, target } = this.readEvolution(source, slot)
        if (method === 0 || target === 0) continue
        evolvesInto.add(source)
        evolvesFrom.add(target)
      }
    }
    const field = (id: number, key: string): number =>
      numberValue(this.#base.readNamedField(id, key))
    const bareName = (definition: TextLookupDefinition, index: number): string =>
      this.lookupLabel(definition, index).replace(/^#\d+(?: · )?/u, '')

    const rows: SpeciesRosterRow[] = []
    for (let id = 1; id < count; id += 1) {
      const name = String(this.#base.readNamedField(id, 'name')).trim()
      if (name === '' || name === '?') continue
      const types = [...new Set([field(id, 'type1'), field(id, 'type2')])]
      const abilities = [...new Set([field(id, 'ability1'), field(id, 'ability2')])].filter(
        (ability) => ability !== 0
      )
      rows.push({
        id,
        name,
        types: types.map((type) => bareName(this.details.lookups.types, type)),
        abilities: abilities.map((ability) => bareName(this.details.lookups.abilities, ability)),
        stats: ['hp', 'attack', 'defense', 'specialAttack', 'specialDefense', 'speed'].map((key) =>
          field(id, key)
        ),
        evolvesFrom: evolvesFrom.has(id),
        evolvesInto: evolvesInto.has(id)
      })
    }
    return rows
  }

  private addNamedBaseValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const type1Id = numberValue(values.type1)
    const type2Id = numberValue(values.type2)
    const ability1Id = numberValue(values.ability1)
    const ability2Id = numberValue(values.ability2)
    const commonItemId = numberValue(values.commonItem)
    const rareItemId = numberValue(values.rareItem)
    const growthRateId = numberValue(values.growthRate)
    const eggGroup1Id = numberValue(values.eggGroup1)
    const eggGroup2Id = numberValue(values.eggGroup2)
    const bodyColorId = numberValue(values.bodyColor)

    values.noFlip = numberValue(values.noFlip) !== 0
    values.nationalDex = this.readNationalDex(speciesId)
    values.type1Id = type1Id
    values.type2Id = type2Id
    values.type1 = this.lookupLabel(this.details.lookups.types, type1Id)
    values.type2 = this.lookupLabel(this.details.lookups.types, type2Id)
    if (this.typeGraphics) {
      values.type1Icon = renderTypeGraphic(this.rom, this.typeGraphics, type1Id)
      values.type2Icon = renderTypeGraphic(this.rom, this.typeGraphics, type2Id)
    }
    values.ability1Id = ability1Id
    values.ability2Id = ability2Id
    values.ability1 = this.lookupLabel(this.details.lookups.abilities, ability1Id)
    values.ability2 = this.lookupLabel(this.details.lookups.abilities, ability2Id)
    values.commonItemId = commonItemId
    values.rareItemId = rareItemId
    values.commonItem = this.itemLabel(commonItemId)
    values.rareItem = this.itemLabel(rareItemId)
    values.growthRateId = growthRateId
    values.growthRate = labelAt(this.details.valueLabels.growthRates, growthRateId)
    values.eggGroup1Id = eggGroup1Id
    values.eggGroup2Id = eggGroup2Id
    values.eggGroup1 = labelAt(this.details.valueLabels.eggGroups, eggGroup1Id)
    values.eggGroup2 = labelAt(this.details.valueLabels.eggGroups, eggGroup2Id)
    values.bodyColorId = bodyColorId
    values.bodyColor = labelAt(this.details.valueLabels.bodyColors, bodyColorId)
  }

  private addEvolutionValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const definition = this.details.evolutions
    const rules: string[] = []
    let outgoingIndex = 0
    for (let slot = 0; slot < definition.slotCount; slot += 1) {
      const { method, parameter, target } = this.readEvolution(speciesId, slot)
      if (method === 0 || target === 0) continue
      const methodName = labelAt(this.details.valueLabels.evolutionMethods, method)
      rules.push(
        `Slot ${slot + 1}: ${methodName} · parameter ${parameter} → ${this.speciesLabel(target)}`
      )
      outgoingIndex += 1
      this.addEvolutionCardValues(values, 'evolution', outgoingIndex, {
        slot,
        method,
        parameter,
        speciesId: target
      })
    }
    values.evolutionRules = rules
    values.evolutionCount = outgoingIndex

    let incomingIndex = 0
    for (let source = 1; source < this.definition.entityCount; source += 1) {
      for (let slot = 0; slot < definition.slotCount; slot += 1) {
        const { method, parameter, target } = this.readEvolution(source, slot)
        if (method === 0 || target !== speciesId) continue
        incomingIndex += 1
        this.addEvolutionCardValues(values, 'preEvolution', incomingIndex, {
          slot,
          method,
          parameter,
          speciesId: source
        })
      }
    }
    values.preEvolutionCount = incomingIndex
  }

  private readEvolution(
    speciesId: number,
    slot: number
  ): { readonly method: number; readonly parameter: number; readonly target: number } {
    const definition = this.details.evolutions
    const offset =
      definition.romOffset + speciesId * definition.speciesStride + slot * definition.slotStride
    return {
      method: this.rom.readU16LE(offset),
      parameter: this.rom.readU16LE(offset + 2),
      target: this.rom.readU16LE(offset + 4)
    }
  }

  private addEvolutionCardValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    prefix: 'evolution' | 'preEvolution',
    index: number,
    evolution: {
      readonly slot: number
      readonly method: number
      readonly parameter: number
      readonly speciesId: number
    }
  ): void {
    values[`${prefix}${index}Slot`] = evolution.slot + 1
    values[`${prefix}${index}SpeciesId`] = evolution.speciesId
    values[`${prefix}${index}Name`] = this.speciesLabel(evolution.speciesId)
    values[`${prefix}${index}Sprite`] = this.renderSpeciesFront(evolution.speciesId)
    values[`${prefix}${index}Method`] = labelAt(
      this.details.valueLabels.evolutionMethods,
      evolution.method
    )
    values[`${prefix}${index}Condition`] = this.formatEvolutionCondition(
      evolution.method,
      evolution.parameter
    )
  }

  private addEvolutionChainValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const edges = this.readAllEvolutionEdges()
    const family = new Set<number>([speciesId])
    let changed = true
    while (changed) {
      changed = false
      for (const edge of edges) {
        if (!family.has(edge.source) && !family.has(edge.target)) continue
        if (!family.has(edge.source)) {
          family.add(edge.source)
          changed = true
        }
        if (!family.has(edge.target)) {
          family.add(edge.target)
          changed = true
        }
      }
    }

    const familyEdges = edges.filter((edge) => family.has(edge.source) && family.has(edge.target))
    const roots = [...family]
      .filter((candidate) => !familyEdges.some((edge) => edge.target === candidate))
      .sort((left, right) => left - right)
    const paths: EvolutionPath[] = []
    for (const root of roots.length > 0 ? roots : [speciesId]) {
      this.collectEvolutionPaths(root, familyEdges, [root], [], new Set([root]), paths)
    }

    const uniquePaths = [...new Map(paths.map((path) => [path.nodes.join('>'), path])).values()]
    const spriteCache = new Map<number, string>()
    const spriteFor = (id: number): string => {
      const cached = spriteCache.get(id)
      if (cached) return cached
      const sprite = this.renderSpeciesFront(id)
      spriteCache.set(id, sprite)
      return sprite
    }

    values.evolutionFamilySpeciesCount = family.size
    values.evolutionFamilyRelationshipCount = familyEdges.length
    values.evolutionPathCount = uniquePaths.length
    uniquePaths.forEach((path, pathOffset) => {
      const pathIndex = pathOffset + 1
      values[`evolutionPath${pathIndex}NodeCount`] = path.nodes.length
      path.nodes.forEach((nodeSpeciesId, nodeOffset) => {
        const nodeIndex = nodeOffset + 1
        const prefix = `evolutionPath${pathIndex}Node${nodeIndex}`
        values[`${prefix}SpeciesId`] = nodeSpeciesId
        values[`${prefix}Name`] = this.speciesLabel(nodeSpeciesId)
        values[`${prefix}Sprite`] = spriteFor(nodeSpeciesId)
        values[`${prefix}Current`] = nodeSpeciesId === speciesId
      })
      path.edges.forEach((edge, edgeOffset) => {
        const stepIndex = edgeOffset + 1
        const prefix = `evolutionPath${pathIndex}Step${stepIndex}`
        values[`${prefix}Slot`] = edge.slot + 1
        values[`${prefix}Method`] = labelAt(this.details.valueLabels.evolutionMethods, edge.method)
        values[`${prefix}Condition`] = this.formatEvolutionCondition(edge.method, edge.parameter)
        values[`${prefix}Editable`] = edge.source === speciesId
      })
    })
  }

  private readAllEvolutionEdges(): readonly EvolutionEdge[] {
    const edges: EvolutionEdge[] = []
    for (let source = 1; source < this.definition.entityCount; source += 1) {
      for (let slot = 0; slot < this.details.evolutions.slotCount; slot += 1) {
        const { method, parameter, target } = this.readEvolution(source, slot)
        if (method === 0 || target === 0) continue
        edges.push({ source, slot, method, parameter, target })
      }
    }
    return edges
  }

  private collectEvolutionPaths(
    speciesId: number,
    edges: readonly EvolutionEdge[],
    nodes: readonly number[],
    pathEdges: readonly EvolutionEdge[],
    visited: ReadonlySet<number>,
    paths: EvolutionPath[]
  ): void {
    const outgoing = edges.filter((edge) => edge.source === speciesId && !visited.has(edge.target))
    if (outgoing.length === 0) {
      paths.push({ nodes, edges: pathEdges })
      return
    }

    for (const edge of outgoing) {
      this.collectEvolutionPaths(
        edge.target,
        edges,
        [...nodes, edge.target],
        [...pathEdges, edge],
        new Set([...visited, edge.target]),
        paths
      )
    }
  }

  private formatEvolutionCondition(method: number, parameter: number): string {
    if (method === 1) return 'Level up with high friendship'
    if (method === 2) return 'Level up with high friendship during the day'
    if (method === 3) return 'Level up with high friendship at night'
    if (method === 4) return `Reach level ${parameter}`
    if (method === 5) return 'Trade'
    if (method === 6) return `Trade while holding ${this.itemLabel(parameter)}`
    if (method === 7) return `Use ${this.itemLabel(parameter)}`
    if (method >= 8 && method <= 14) return `Reach level ${parameter}`
    if (method === 15) return `Level up with Beauty at least ${parameter}`
    return parameter === 0 ? 'No parameter' : `Parameter ${parameter}`
  }

  private addLearnsetValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const pointer = this.rom.readU32LE(this.details.levelUpMovePointersOffset + speciesId * 4)
    const moveOffset = this.#addressSpace.tryToOffset(pointer)
    const levelUpMoves: string[] = []
    if (moveOffset !== null) {
      for (let index = 0; index < 512; index += 1) {
        const packed = this.rom.readU16LE(moveOffset + index * 2)
        if (packed === 0xffff) break
        const moveId = packed & 0x01ff
        const level = packed >>> 9
        levelUpMoves.push(`Lv. ${level}: ${this.moveLabel(moveId)}`)
      }
    }
    values.levelUpMoves = levelUpMoves
    values.machineMoves = this.readCompatibility(
      speciesId,
      this.details.machines,
      (index) =>
        `${index < 50 ? 'TM' : 'HM'}${String(index < 50 ? index + 1 : index - 49).padStart(2, '0')}`
    )
    values.tutorMoves = this.readCompatibility(speciesId, this.details.tutors, () => 'Tutor')
  }

  private readCompatibility(
    speciesId: number,
    definition: SpeciesDetailsDefinition['machines'] | SpeciesDetailsDefinition['tutors'],
    prefix: (index: number) => string
  ): string[] {
    const result: string[] = []
    const bitsetOffset = definition.learnsetsOffset + speciesId * definition.learnsetStride
    for (let index = 0; index < definition.moveCount; index += 1) {
      const byte = this.rom.readU8(bitsetOffset + (index >>> 3))
      if ((byte & (1 << (index & 7))) === 0) continue
      const moveId = this.rom.readU16LE(definition.movesOffset + index * 2)
      result.push(`${prefix(index)} · ${this.moveLabel(moveId)}`)
    }
    return result
  }

  private addPokedexValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const nationalDex = this.readNationalDex(speciesId)
    if (nationalDex < 1 || nationalDex >= this.details.pokedex.entryCount) {
      Object.assign(values, {
        category: '',
        description: '',
        height: 0,
        weight: 0,
        pokemonScale: 0,
        pokemonOffset: 0,
        trainerScale: 0,
        trainerOffset: 0
      })
      return
    }

    const offset = this.details.pokedex.romOffset + nationalDex * this.details.pokedex.entryStride
    const descriptionPointer = this.rom.readU32LE(offset + 0x10)
    const descriptionOffset = this.#addressSpace.tryToOffset(descriptionPointer)
    Object.assign(values, {
      category: decodeGen3WesternText(this.rom.readBytes(offset, 12)),
      description: descriptionOffset === null ? '' : this.readTerminatedText(descriptionOffset),
      height: this.rom.readU16LE(offset + 0x0c),
      weight: this.rom.readU16LE(offset + 0x0e),
      pokemonScale: this.rom.readU16LE(offset + 0x16),
      pokemonOffset: this.rom.readU16LE(offset + 0x18),
      trainerScale: this.rom.readU16LE(offset + 0x1a),
      trainerOffset: this.rom.readU16LE(offset + 0x1c)
    })
  }

  private addSpriteValues(
    values: Record<string, import('@gen3/editor-core').EditorValue>,
    speciesId: number
  ): void {
    const sprites = this.details.sprites
    const front = this.tryReadCompressedTableData(sprites.frontTableOffset, speciesId)
    const back = this.tryReadCompressedTableData(sprites.backTableOffset, speciesId)
    const normalPalette = this.tryReadCompressedTableData(
      sprites.normalPaletteTableOffset,
      speciesId
    )
    const shinyPalette = this.tryReadCompressedTableData(sprites.shinyPaletteTableOffset, speciesId)

    const render = (graphics: Uint8Array | null, palette: Uint8Array | null): string =>
      graphics && palette
        ? renderTiled4bppPng(graphics, palette, sprites.width, sprites.height)
        : ''

    values.frontSprite = render(front, normalPalette)
    values.backSprite = render(back, normalPalette)
    values.frontShinySprite = render(front, shinyPalette)
    values.backShinySprite = render(back, shinyPalette)
  }

  private renderSpeciesFront(speciesId: number): string {
    return renderSpeciesFrontSprite(this.rom, this.details.sprites, speciesId)
  }

  /**
   * Reads and decompresses one sprite slot, or null when it cannot be decoded.
   *
   * A hack may point a slot at data in a format we do not read, or at space it
   * has since freed. Losing an image must not lose the record it belongs to.
   */
  private tryReadCompressedTableData(tableOffset: number, index: number): Uint8Array | null {
    try {
      const pointer = this.rom.readU32LE(tableOffset + index * this.details.sprites.tableStride)
      const offset = this.#addressSpace.tryToOffset(pointer)
      if (offset === null) return null
      return decompressGbaLz77(this.rom, offset)
    } catch {
      return null
    }
  }

  private readNationalDex(speciesId: number): number {
    if (speciesId < 1 || speciesId > this.details.nationalDex.entryCount) return 0
    return this.rom.readU16LE(this.details.nationalDex.romOffset + (speciesId - 1) * 2)
  }

  private lookupLabel(definition: TextLookupDefinition, index: number): string {
    if (index < 0 || index >= definition.entryCount) return `#${index}`
    const name = decodeGen3WesternText(
      this.rom.readBytes(
        definition.romOffset + index * definition.entryStride,
        definition.textLength
      )
    )
    return name ? `#${index} · ${name}` : `#${index}`
  }

  private moveLabel(moveId: number): string {
    return this.lookupLabel(this.details.lookups.moves, moveId)
  }

  private itemLabel(itemId: number): string {
    return itemId === 0 ? '#0 · None' : this.lookupLabel(this.details.lookups.items, itemId)
  }

  private speciesLabel(speciesId: number): string {
    const nameField = this.#base.definition.fields.find((field) => field.key === 'name')
    if (!nameField || nameField.kind !== 'fixed-text') return `#${speciesId}`
    const source = this.#base.definition.sources.find(
      (candidate) => candidate.id === nameField.sourceId
    )
    if (!source || speciesId < 0 || speciesId >= source.entryCount) return `#${speciesId}`
    const name = decodeGen3WesternText(
      this.rom.readBytes(source.romOffset + speciesId * source.entryStride, nameField.length)
    )
    return name ? `#${speciesId} · ${name}` : `#${speciesId}`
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

function numberValue(value: unknown): number {
  if (typeof value !== 'number') throw new TypeError('Expected a numeric ROM table value')
  return value
}

function labelAt(labels: readonly string[], value: number): string {
  return labels[value] ?? `Unknown (${value})`
}
