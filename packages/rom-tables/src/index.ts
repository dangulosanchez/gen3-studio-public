import type {
  EditorEntity,
  EditorEntitySummary,
  EditorValue,
  EntityPage,
  EntityQuery
} from '@gen3/editor-core'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { resolveTableAnchor, type RomIdentity } from '@gen3/rom-profiles'
import type { OffsetAnchorMap } from './anchors'
import { decodeGen3Text, encodeGen3Text } from '@gen3/rom-text'
import { expandLigatureGlyphs } from './ligature-glyphs'
import type { CryDetailsDefinition } from './cries'
import type { SongDetailsDefinition } from './songs'
import type { ItemDetailsDefinition } from './items'
import type { SpeciesDetailsDefinition } from './species'
import type { TrainerDetailsDefinition } from './trainers'
import type { TypeGraphicsDefinition } from './type-graphics'

export type TableIntegerKind = 'u8' | 's8' | 'u16le' | 'u32le'

export interface TableSourceDefinition {
  readonly id: string
  readonly symbol: string
  /**
   * Offset in the reference build.
   *
   * Used directly only when `referenceSites` is absent. When sites are given,
   * this is the baseline a relocation is measured against.
   */
  readonly romOffset: number
  /**
   * Offsets of the literal-pool words holding this table's address.
   *
   * The GBA cannot encode a 32-bit constant inline, so each table address sits
   * in a pool word near the code that uses it, and a repointing tool rewrites
   * those words. Reading them finds the table wherever a hack moved it.
   */
  readonly referenceSites?: readonly number[]
  readonly byteLength: number
  readonly entryStride: number
  readonly entryCount: number
}

interface BaseTableFieldDefinition {
  readonly key: string
  readonly label: string
}

export interface IndexTableFieldDefinition extends BaseTableFieldDefinition {
  readonly kind: 'index'
}

export interface IntegerTableFieldDefinition extends BaseTableFieldDefinition {
  readonly kind: TableIntegerKind
  readonly sourceId: string
  readonly offset: number
}

export interface BitFieldTableFieldDefinition extends BaseTableFieldDefinition {
  readonly kind: 'bitfield'
  readonly sourceId: string
  readonly offset: number
  readonly storage: 'u8' | 'u16le'
  readonly mask: number
  readonly shift: number
}

export interface FixedTextTableFieldDefinition extends BaseTableFieldDefinition {
  readonly kind: 'fixed-text'
  readonly sourceId: string
  readonly offset: number
  readonly length: number
  readonly codec: 'gen3-western'
}

export type TableFieldDefinition =
  | IndexTableFieldDefinition
  | IntegerTableFieldDefinition
  | BitFieldTableFieldDefinition
  | FixedTextTableFieldDefinition

export interface TableProbeDefinition {
  readonly id: string
  readonly description: string
  readonly entityIndex: number
  readonly fieldKey: string
  readonly expected: EditorValue
}

export interface EntityTableDefinition {
  readonly editorId: string
  readonly entityCount: number
  readonly labelField: string
  readonly sources: readonly TableSourceDefinition[]
  readonly fields: readonly TableFieldDefinition[]
  readonly probes: readonly TableProbeDefinition[]
}

/**
 * Entity table addresses for one known ROM.
 *
 * The identity is held by reference, so game code, revision, hash, and symbol
 * provenance have exactly one definition in `@gen3/rom-profiles` rather than a
 * copy per capability package.
 */
export interface TableProfileDefinition {
  readonly identity: RomIdentity
  readonly tables: Readonly<Record<string, EntityTableDefinition>>
  readonly songDetails?: SongDetailsDefinition
  readonly cryDetails?: CryDetailsDefinition
  readonly speciesDetails?: SpeciesDetailsDefinition
  readonly itemDetails?: ItemDetailsDefinition
  readonly trainerDetails?: TrainerDetailsDefinition
  readonly typeGraphics?: TypeGraphicsDefinition
  /**
   * Literal-pool sites for this profile's reference-build offsets.
   *
   * Applying `resolveAnchoredOffsets` to a profile rewrites every offset in it
   * to where the open ROM actually keeps that table, so readers never need to
   * know a hack moved anything.
   */
  readonly anchors?: OffsetAnchorMap
  /**
   * Embedded foreign binaries whose words are not pointers into this ROM.
   *
   * Emerald carries whole GBA programs to multiboot onto a linked console.
   * Their instruction and data words are addressed for the *receiving*
   * console, so one that happens to equal a host ROM address is a proven
   * coincidence, not a reference — the exact case a pointer-scan veto must
   * be allowed to dismiss. Consumers must verify the blob still carries a
   * multiboot header before trusting the span (a hack may repurpose it).
   */
  readonly opaqueBlobs?: readonly OpaqueBlobDefinition[]
}

/** One embedded multiboot program: a span proven to hold no host pointers. */
export interface OpaqueBlobDefinition {
  readonly symbol: string
  readonly romOffset: number
  readonly byteLength: number
  /**
   * The blob's first sixteen bytes in the reference build, as hex.
   *
   * The identity check a consumer must pass before dismissing the span's
   * words: a hack that repurposed the space will not reproduce them. A logo
   * check would not do — the E-Reader program is stored pre-encrypted for
   * transfer and carries no GBA header at all.
   */
  readonly leadingBytesHex: string
}

export interface PlausibilityResult {
  readonly plausible: boolean
  readonly sampled: number
  readonly wordlike: number
  readonly examples: readonly string[]
  /** False when the table has no text label to judge, so the check abstained. */
  readonly checked: boolean
}

export interface TableProbeResult {
  readonly id: string
  readonly description: string
  readonly passed: boolean
  readonly expected: EditorValue
  readonly actual: EditorValue
}

/** A same-size field replacement prepared from a resolved table definition. */
export interface InPlaceTableFieldUpdate {
  readonly fieldKey: string
  readonly sourceId: string
  readonly offset: number
  readonly bytes: Uint8Array
  /** Bits owned by this field, little-endian by byte. */
  readonly affectedMask: Uint8Array
  readonly reason: string
}

export interface InPlaceTablePatch {
  readonly offset: number
  readonly bytes: Uint8Array
  readonly reason: string
}

export class TableDefinitionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TableDefinitionError'
  }
}

export class TableProbeError extends Error {
  readonly results: readonly TableProbeResult[]

  constructor(results: readonly TableProbeResult[]) {
    super('The ROM did not pass the table definition structural probes')
    this.name = 'TableProbeError'
    this.results = results
  }
}

/**
 * Looks table profiles up by identity id.
 *
 * Deliberately not a header matcher. Deciding which ROM is open — including
 * separating a vanilla ROM from a hack that shares its game code — belongs to
 * `matchRomProfile` in `@gen3/rom-profiles`. This only answers what is known
 * about entity tables once that decision has been made.
 */
export class TableProfileRegistry {
  readonly #byIdentityId: ReadonlyMap<string, TableProfileDefinition>

  constructor(profiles: readonly TableProfileDefinition[]) {
    const byIdentityId = new Map<string, TableProfileDefinition>()

    for (const profile of profiles) {
      if (byIdentityId.has(profile.identity.id)) {
        throw new TableDefinitionError(
          `A table profile for ${profile.identity.id} is registered twice`
        )
      }
      byIdentityId.set(profile.identity.id, profile)
    }

    this.#byIdentityId = byIdentityId
  }

  get(identityId: string): TableProfileDefinition | undefined {
    return this.#byIdentityId.get(identityId)
  }

  all(): readonly TableProfileDefinition[] {
    return [...this.#byIdentityId.values()]
  }
}

/**
 * Finds where a source table currently lives.
 *
 * Falls back to the reference-build offset when no literal-pool sites are
 * recorded, so definitions that have not been anchored yet keep working.
 */
function resolveSourceOffset(
  rom: RomImage,
  source: TableSourceDefinition,
  relocations: string[]
): number {
  if (!source.referenceSites || source.referenceSites.length === 0) return source.romOffset

  const { resolved } = resolveTableAnchor(rom, {
    symbol: source.symbol,
    baselineAddress: (GBA_ROM_BASE + source.romOffset) >>> 0,
    referenceSites: source.referenceSites
  })

  if (!resolved) return source.romOffset
  if (resolved.relocated) relocations.push(source.symbol)
  return resolved.offset
}

export class RomTableReader {
  readonly #sources: ReadonlyMap<string, TableSourceDefinition>
  readonly #fields: ReadonlyMap<string, TableFieldDefinition>
  readonly #offsets: ReadonlyMap<string, number>
  readonly #relocations: readonly string[]

  constructor(
    private readonly rom: RomImage,
    readonly definition: EntityTableDefinition
  ) {
    this.#sources = new Map(definition.sources.map((source) => [source.id, source]))
    this.#fields = new Map(definition.fields.map((field) => [field.key, field]))

    const offsets = new Map<string, number>()
    const relocations: string[] = []
    for (const source of definition.sources) {
      offsets.set(source.id, resolveSourceOffset(rom, source, relocations))
    }
    this.#offsets = offsets
    this.#relocations = relocations

    validateDefinition(rom, definition, this.#sources, this.#fields, this.#offsets)
  }

  /** Sources this ROM has moved away from the reference build. */
  get relocations(): readonly string[] {
    return this.#relocations
  }

  private offsetOf(source: TableSourceDefinition): number {
    return this.#offsets.get(source.id) ?? source.romOffset
  }

  resolvedSourceOffset(sourceId: string): number {
    return this.offsetOf(this.requireSource(sourceId))
  }

  prepareInPlaceFieldUpdate(
    entityId: string,
    fieldKey: string,
    value: EditorValue
  ): InPlaceTableFieldUpdate {
    const index = this.entityIndexFromId(entityId)
    const field = this.requireField(fieldKey)
    if (field.kind === 'index') {
      throw new TableDefinitionError(`Field ${fieldKey} is a derived table index`)
    }

    let bytes: Uint8Array
    let affectedMask: Uint8Array
    if (field.kind === 'fixed-text') {
      if (typeof value !== 'string') throw new TypeError(`Field ${fieldKey} must be text`)
      bytes = encodeGen3Text(value, { fixedLength: field.length })
      affectedMask = new Uint8Array(field.length).fill(0xff)
    } else {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new RangeError(`Field ${fieldKey} must be a safe integer`)
      }
      bytes = encodeNumericField(this.rom, offsetForField(this, index, field), field, value)
      affectedMask = numericFieldMask(field)
    }

    const source = this.requireSource(field.sourceId)
    const offset = this.offsetOf(source) + index * source.entryStride + field.offset
    return {
      fieldKey,
      sourceId: field.sourceId,
      offset,
      bytes,
      affectedMask,
      reason: `Update ${this.definition.editorId} ${index} ${field.label}`
    }
  }

  runProbes(): readonly TableProbeResult[] {
    return this.definition.probes.map((probe) => {
      const actual = this.readField(probe.entityIndex, this.requireField(probe.fieldKey))
      return {
        id: probe.id,
        description: probe.description,
        passed: editorValuesEqual(actual, probe.expected),
        expected: probe.expected,
        actual
      }
    })
  }

  /**
   * Checks the table looks like real data, independently of its content.
   *
   * Vanilla-value probes cannot tell a renamed entry from a relocated table:
   * both simply differ from the reference build. This asks a different
   * question, "do these labels read like names at all", which a hack that
   * renames everything still passes and a wrong address does not.
   */
  checkPlausibility(sampleSize = 24): PlausibilityResult {
    const labelField = this.#fields.get(this.definition.labelField)
    if (!labelField || labelField.kind !== 'fixed-text') {
      return { plausible: true, sampled: 0, wordlike: 0, examples: [], checked: false }
    }

    const step = Math.max(1, Math.floor(this.definition.entityCount / sampleSize))
    const labels: string[] = []
    for (
      let index = 1;
      index < this.definition.entityCount && labels.length < sampleSize;
      index += step
    ) {
      const value = this.readField(index, labelField)
      if (typeof value === 'string') labels.push(value)
    }

    const wordlike = labels.filter(isWordlike).length
    return {
      plausible: labels.length === 0 || wordlike * 2 >= labels.length,
      sampled: labels.length,
      wordlike,
      examples: labels.slice(0, 4),
      checked: true
    }
  }

  assertProbes(): void {
    const results = this.runProbes()
    if (results.some((probe) => !probe.passed)) throw new TableProbeError(results)
  }

  readEntity(index: number): EditorEntity {
    this.assertEntityIndex(index)
    const values = Object.fromEntries(
      this.definition.fields.map((field) => [field.key, this.readField(index, field)])
    )

    return {
      id: `${this.definition.editorId}:${index}`,
      revision: createEntityRevision(this.rom, this.definition.sources, index, this.#offsets),
      values
    }
  }

  readEntityById(entityId: string): EditorEntity {
    return this.readEntity(this.entityIndexFromId(entityId))
  }

  /**
   * Reads one named field of one entity without materialising the rest.
   *
   * For wrappers that decorate list summaries — a list() over hundreds of
   * rows can afford one extra field per row, but not a readEntity() each.
   */
  readNamedField(index: number, fieldKey: string): EditorValue {
    this.assertEntityIndex(index)
    return this.readField(index, this.requireField(fieldKey))
  }

  private entityIndexFromId(entityId: string): number {
    const prefix = `${this.definition.editorId}:`
    if (!entityId.startsWith(prefix))
      throw new Error(`Entity ${entityId} belongs to another editor`)
    const indexText = entityId.slice(prefix.length)
    if (!/^(0|[1-9]\d*)$/u.test(indexText)) {
      throw new Error(`Entity ${entityId} does not contain a canonical table index`)
    }
    const index = Number(indexText)
    this.assertEntityIndex(index)
    return index
  }

  list(query: EntityQuery): EntityPage {
    if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
      throw new RangeError('Entity query offset must be a non-negative integer')
    }
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new RangeError('Entity query limit must be a positive integer')
    }

    const normalizedSearch = query.search.trim().toLocaleLowerCase()
    const matches: EditorEntitySummary[] = []
    const labelField = this.requireField(this.definition.labelField)

    for (let index = 0; index < this.definition.entityCount; index += 1) {
      const entityId = `${this.definition.editorId}:${index}`
      const labelValue = this.readField(index, labelField)
      // Expanded here rather than in `readField`, which stays lossless because
      // its values are written back. A list label is read, never written.
      const label = expandLigatureGlyphs(
        typeof labelValue === 'string' ? labelValue : String(labelValue ?? entityId)
      )
      if (normalizedSearch && !label.toLocaleLowerCase().includes(normalizedSearch)) continue
      matches.push({ id: entityId, label, description: `#${index}` })
    }

    return {
      items: matches.slice(query.offset, query.offset + query.limit),
      total: matches.length
    }
  }

  private readField(index: number, field: TableFieldDefinition): EditorValue {
    if (field.kind === 'index') return index

    const source = this.requireSource(field.sourceId)
    const baseOffset = this.offsetOf(source) + index * source.entryStride + field.offset

    if (field.kind === 'fixed-text') {
      const bytes = this.rom.readBytes(baseOffset, field.length)
      if (field.codec === 'gen3-western') return decodeGen3Text(bytes)
    }

    if (field.kind === 'bitfield') {
      const stored =
        field.storage === 'u8' ? this.rom.readU8(baseOffset) : this.rom.readU16LE(baseOffset)
      return (stored & field.mask) >>> field.shift
    }

    if (field.kind === 'u8') return this.rom.readU8(baseOffset)
    if (field.kind === 's8') {
      const value = this.rom.readU8(baseOffset)
      return value > 0x7f ? value - 0x100 : value
    }
    if (field.kind === 'u16le') return this.rom.readU16LE(baseOffset)
    return this.rom.readU32LE(baseOffset)
  }

  private requireSource(sourceId: string): TableSourceDefinition {
    const source = this.#sources.get(sourceId)
    if (!source) throw new TableDefinitionError(`Unknown table source ${sourceId}`)
    return source
  }

  private requireField(fieldKey: string): TableFieldDefinition {
    const field = this.#fields.get(fieldKey)
    if (!field) throw new TableDefinitionError(`Unknown table field ${fieldKey}`)
    return field
  }

  private assertEntityIndex(index: number): void {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.definition.entityCount) {
      throw new RangeError(
        `Entity index ${index} is outside ${this.definition.editorId} table bounds`
      )
    }
  }
}

/** Combines bitfields that share one storage word into non-overlapping patches. */
export function mergeInPlaceFieldUpdates(
  rom: RomImage,
  updates: readonly InPlaceTableFieldUpdate[]
): readonly InPlaceTablePatch[] {
  const groups: Array<{
    readonly offset: number
    readonly bytes: Uint8Array
    readonly fieldKeys: string[]
  }> = []

  for (const update of updates) {
    if (update.bytes.byteLength !== update.affectedMask.byteLength) {
      throw new Error(`Field ${update.fieldKey} returned an invalid affected-byte mask`)
    }
    const end = update.offset + update.bytes.byteLength
    const exact = groups.find(
      (group) =>
        group.offset === update.offset && group.bytes.byteLength === update.bytes.byteLength
    )
    const partial = groups.find(
      (group) =>
        update.offset < group.offset + group.bytes.byteLength &&
        group.offset < end &&
        group !== exact
    )
    if (partial) throw new Error('Two writable fields partially overlap in the table definition')

    const group =
      exact ??
      (() => {
        const created = {
          offset: update.offset,
          bytes: rom.readBytes(update.offset, update.bytes.byteLength),
          fieldKeys: [] as string[]
        }
        groups.push(created)
        return created
      })()
    for (let index = 0; index < update.bytes.byteLength; index += 1) {
      const mask = update.affectedMask[index]
      group.bytes[index] = (group.bytes[index] & ~mask) | (update.bytes[index] & mask)
    }
    group.fieldKeys.push(update.fieldKey)
  }

  return groups.map((group) => ({
    offset: group.offset,
    bytes: group.bytes,
    reason: `Update ${group.fieldKeys.join(', ')}`
  }))
}

function offsetForField(
  reader: RomTableReader,
  index: number,
  field: IntegerTableFieldDefinition | BitFieldTableFieldDefinition
): number {
  const source = reader.definition.sources.find((candidate) => candidate.id === field.sourceId)
  if (!source) throw new TableDefinitionError(`Unknown table source ${field.sourceId}`)
  return reader.resolvedSourceOffset(field.sourceId) + index * source.entryStride + field.offset
}

function encodeNumericField(
  rom: RomImage,
  offset: number,
  field: IntegerTableFieldDefinition | BitFieldTableFieldDefinition,
  value: number
): Uint8Array {
  if (field.kind === 'bitfield') {
    const maximum = field.mask >>> field.shift
    if (value < 0 || value > maximum) {
      throw new RangeError(`Field ${field.key} must be between 0 and ${maximum}`)
    }
    const stored = field.storage === 'u8' ? rom.readU8(offset) : rom.readU16LE(offset)
    const encoded = ((stored & ~field.mask) | ((value << field.shift) & field.mask)) >>> 0
    return field.storage === 'u8'
      ? Uint8Array.of(encoded)
      : Uint8Array.of(encoded & 0xff, (encoded >>> 8) & 0xff)
  }

  const [minimum, maximum] = integerRange(field.kind)
  if (value < minimum || value > maximum) {
    throw new RangeError(`Field ${field.key} must be between ${minimum} and ${maximum}`)
  }
  if (field.kind === 'u8' || field.kind === 's8') return Uint8Array.of(value & 0xff)
  if (field.kind === 'u16le') return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff)
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  )
}

function numericFieldMask(
  field: IntegerTableFieldDefinition | BitFieldTableFieldDefinition
): Uint8Array {
  if (field.kind === 'bitfield') {
    return field.storage === 'u8'
      ? Uint8Array.of(field.mask & 0xff)
      : Uint8Array.of(field.mask & 0xff, (field.mask >>> 8) & 0xff)
  }
  if (field.kind === 'u16le') return Uint8Array.of(0xff, 0xff)
  if (field.kind === 'u32le') return Uint8Array.of(0xff, 0xff, 0xff, 0xff)
  return Uint8Array.of(0xff)
}

function integerRange(kind: TableIntegerKind): readonly [number, number] {
  if (kind === 'u8') return [0, 0xff]
  if (kind === 's8') return [-0x80, 0x7f]
  if (kind === 'u16le') return [0, 0xffff]
  return [0, 0xffffffff]
}

function validateDefinition(
  rom: RomImage,
  definition: EntityTableDefinition,
  sources: ReadonlyMap<string, TableSourceDefinition>,
  fields: ReadonlyMap<string, TableFieldDefinition>,
  offsets: ReadonlyMap<string, number>
): void {
  if (!Number.isSafeInteger(definition.entityCount) || definition.entityCount < 1) {
    throw new TableDefinitionError(`Table ${definition.editorId} must contain at least one entity`)
  }
  if (sources.size !== definition.sources.length) {
    throw new TableDefinitionError(`Table ${definition.editorId} contains duplicate source IDs`)
  }
  if (fields.size !== definition.fields.length) {
    throw new TableDefinitionError(`Table ${definition.editorId} contains duplicate field keys`)
  }
  if (!fields.has(definition.labelField)) {
    throw new TableDefinitionError(`Table ${definition.editorId} label field does not exist`)
  }

  for (const source of definition.sources) {
    if (!Number.isSafeInteger(source.romOffset) || source.romOffset < 0) {
      throw new TableDefinitionError(`Source ${source.id} has an invalid ROM offset`)
    }
    if (!Number.isSafeInteger(source.byteLength) || source.byteLength < 1) {
      throw new TableDefinitionError(`Source ${source.id} has an invalid byte length`)
    }
    if (!Number.isSafeInteger(source.entryStride) || source.entryStride < 1) {
      throw new TableDefinitionError(`Source ${source.id} has an invalid entry stride`)
    }
    if (!Number.isSafeInteger(source.entryCount) || source.entryCount < 1) {
      throw new TableDefinitionError(`Source ${source.id} has an invalid entry count`)
    }
    if (source.entryCount < definition.entityCount) {
      throw new TableDefinitionError(`Source ${source.id} does not contain every entity`)
    }
    if (source.entryStride * source.entryCount > source.byteLength) {
      throw new TableDefinitionError(`Source ${source.id} entries exceed its declared byte length`)
    }
    rom.readBytes(offsets.get(source.id) ?? source.romOffset, source.byteLength)
  }

  for (const field of definition.fields) {
    if (field.kind === 'index') continue
    const source = sources.get(field.sourceId)
    if (!source)
      throw new TableDefinitionError(`Field ${field.key} uses unknown source ${field.sourceId}`)
    const width = fieldWidth(field)
    if (
      !Number.isSafeInteger(field.offset) ||
      field.offset < 0 ||
      !Number.isSafeInteger(width) ||
      width < 1 ||
      field.offset + width > source.entryStride
    ) {
      throw new TableDefinitionError(`Field ${field.key} exceeds source ${source.id} entry bounds`)
    }
    if (field.kind === 'bitfield') validateBitField(field)
  }

  const probeIds = definition.probes.map((probe) => probe.id)
  if (new Set(probeIds).size !== probeIds.length) {
    throw new TableDefinitionError(`Table ${definition.editorId} contains duplicate probe IDs`)
  }
  for (const probe of definition.probes) {
    if (!fields.has(probe.fieldKey)) {
      throw new TableDefinitionError(`Probe ${probe.id} uses unknown field ${probe.fieldKey}`)
    }
    if (probe.entityIndex < 0 || probe.entityIndex >= definition.entityCount) {
      throw new TableDefinitionError(`Probe ${probe.id} uses an out-of-range entity index`)
    }
  }
}

function validateBitField(field: BitFieldTableFieldDefinition): void {
  const storageMask = field.storage === 'u8' ? 0xff : 0xffff
  if (
    !Number.isSafeInteger(field.mask) ||
    field.mask < 1 ||
    field.mask > storageMask ||
    !Number.isSafeInteger(field.shift) ||
    field.shift < 0 ||
    field.shift > (field.storage === 'u8' ? 7 : 15) ||
    field.mask >>> field.shift === 0
  ) {
    throw new TableDefinitionError(`Field ${field.key} has an invalid bitfield mask or shift`)
  }
}

function fieldWidth(field: Exclude<TableFieldDefinition, IndexTableFieldDefinition>): number {
  if (field.kind === 'fixed-text') return field.length
  if (field.kind === 'u16le') return 2
  if (field.kind === 'u32le') return 4
  if (field.kind === 'bitfield') return field.storage === 'u8' ? 1 : 2
  return 1
}

/**
 * A label that reads like a name: starts with a letter and is mostly ordinary
 * word characters. Garbage read from a wrong address fails on both counts.
 */
function isWordlike(label: string): boolean {
  const trimmed = label.trim()
  if (trimmed.length < 2) return false
  if (!/^[A-Za-z]/u.test(trimmed)) return false

  const ordinary = [...trimmed].filter((character) => /[A-Za-z0-9 '.-]/u.test(character)).length
  return ordinary * 10 >= trimmed.length * 7
}

function createEntityRevision(
  rom: RomImage,
  sources: readonly TableSourceDefinition[],
  index: number,
  offsets?: ReadonlyMap<string, number>
): string {
  let hash = 0x811c9dc5
  for (const source of sources) {
    const base = offsets?.get(source.id) ?? source.romOffset
    const bytes = rom.readBytes(base + index * source.entryStride, source.entryStride)
    for (const byte of bytes) {
      hash ^= byte
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
  }
  return `fnv1a32:${hash.toString(16).padStart(8, '0')}`
}

function editorValuesEqual(left: EditorValue, right: EditorValue): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }
  return left === right
}

export { decodeGen3WesternText } from './gen3-text'
export { expandLigatureGlyphs } from './ligature-glyphs'
export {
  applyConfiguredTableExtents,
  CONFIGURED_TABLE_EXTENT_OVERRIDES,
  type AppliedTableExtentOverride,
  type TableExtentOverride,
  type TableExtentOverrideResult
} from './extents'
export { resolveAnchoredOffsets, type AnchoredResolution, type OffsetAnchorMap } from './anchors'
export { decompressGbaLz77 } from './gba-lz77'
export { renderTiled4bppPng } from './gba-graphics'
export { ItemTableReader, renderItemIcon } from './items'
export type { ItemDetailsDefinition } from './items'
export {
  DEFAULT_DIRECT_SOUND_VOICES,
  MAX_DIRECT_SOUND_VOICES,
  directSoundVoiceLimit,
  readSongAudio,
  songLabel,
  type SongAudio,
  type SongDetailsDefinition
} from './songs'
export { SongTableReader, songCategory, type SongCategory } from './song-browser'
export {
  readSongAuditionBundle,
  readSongBundle,
  toWireBundle,
  fromWireBundle,
  type WireSongBundle
} from './song-bundle'
export { readSongLevels, type SongLevels, type TrackLevels } from './song-levels'
export {
  readSongTimeline,
  type SongTimeline,
  type TimelineControl,
  type TimelineNote,
  type TimelineTrack
} from './song-timeline'
export {
  isMusicVoicegroup,
  listVoicegroups,
  readVoice,
  readVoicePreview,
  type VoicePreviewAudio,
  type VoiceSummary,
  type VoicegroupSummary
} from './voicegroups'
export {
  EMERALD_US_VOICEGROUPS,
  voicegroupEntryName,
  voicegroupName,
  voicegroupNamingAt,
  type VoicegroupNaming
} from './profiles/emerald-us-voicegroups'
export {
  CryTableReader,
  addCryValues,
  readCryAudio,
  speciesToCryId,
  type CryAudio,
  type CryDetailsDefinition
} from './cries'
export { SpeciesTableReader } from './species'
export type { SpeciesDetailsDefinition, TextLookupDefinition } from './species'
export { renderSpeciesFrontSprite } from './species-sprite'
export type { SpeciesSpriteTables } from './species-sprite'
export { TrainerTableReader, readTrainerClassNames, renderTrainerPortrait } from './trainers'
export type { TrainerDetailsDefinition } from './trainers'
export { renderTypeGraphic, TypeTableReader } from './type-graphics'
export type { TypeGraphicsDefinition } from './type-graphics'
export {
  inPlaceWritePoliciesFor,
  tableFieldForWritePolicy,
  type InPlaceWriteFieldPolicy
} from './write-policy'
export { readBattleAnimBackgrounds } from './battle-anim-backgrounds'
export type {
  BattleAnimBackgroundEntry,
  BattleAnimBackgroundIssue,
  BattleAnimBackgroundsReadResult
} from './battle-anim-backgrounds'
export {
  BATTLE_ANIM_BACKGROUND_TABLE,
  BATTLE_BACKGROUND_LABELS,
  BATTLE_BACKGROUND_TILEMAP_WIDTH
} from './profiles/emerald-us-battle-backgrounds'
export type {
  BattleAnimBackgroundTableAnchor,
  BattleBackgroundLabel
} from './profiles/emerald-us-battle-backgrounds'
