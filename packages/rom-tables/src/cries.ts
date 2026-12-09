import type { EditorEntity, EntityPage, EntityQuery, EditorValue } from '@gen3/editor-core'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  TONE_DATA_SIZE,
  encodeWavDataUrl,
  isDirectSampleVoice,
  readToneData,
  tryReadSample
} from '@gen3/rom-audio'
import { decodeGen3WesternText } from './gen3-text'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'

export interface CryDetailsDefinition {
  readonly editorIds: readonly string[]
  /** `gCryTable`: one 12-byte voice per cry. */
  readonly tableOffset: number
  /**
   * `gCryTable_Reverse`: the same samples, flagged to play backwards.
   *
   * Entry N names the same sample as entry N of the forward table — the engine
   * plays it in reverse rather than storing a second copy. Used by the game for
   * the Pokedex's reverse-cry mode.
   */
  readonly reverseTableOffset?: number
  /**
   * `gSpeciesIdToCryId`: a `u16` per species from `firstIndirectSpecies` up.
   *
   * Species below that point index the cry table directly, but Hoenn cries are
   * stored in their own order, so they have to be looked up.
   */
  readonly speciesToCryIdOffset: number
  readonly firstIndirectSpecies: number
  /** Highest species whose cry id is simply `species - 1`. */
  readonly lastDirectSpecies: number
  readonly speciesNamesOffset: number
  readonly speciesNameStride: number
  /**
   * Vanilla species count, used only when a caller has no resolved extent.
   *
   * Expansion hacks grow both the species table and this lookup — one tested
   * hack extends it well past the vanilla 135 Hoenn entries, with its first 135
   * still byte-identical. So readers pass the ROM's resolved species extent and
   * this stays a fallback, never a bound.
   */
  readonly vanillaSpeciesCount: number
}

export interface CryAudio {
  /** A `data:audio/wav` URL, ready for an `<audio>` element. */
  readonly dataUrl: string
  readonly sampleRate: number
  readonly sampleCount: number
  readonly durationSeconds: number
  readonly compressed: boolean
}

/**
 * Which cry a species uses, or null when it has none.
 *
 * Gen III leaves 25 unused species slots between Celebi and the Hoenn block.
 * They have no cry of their own, and reporting that is more honest than
 * returning whatever the engine happens to substitute.
 */
export function speciesToCryId(
  rom: RomImage,
  details: CryDetailsDefinition,
  speciesId: number,
  speciesCount: number = details.vanillaSpeciesCount
): number | null {
  if (speciesId < 1 || speciesId >= speciesCount) return null
  if (speciesId <= details.lastDirectSpecies) return speciesId - 1
  if (speciesId < details.firstIndirectSpecies) return null

  // Bounded by the ROM rather than by a vanilla entry count, so an expanded
  // lookup is followed as far as it actually goes.
  const entry = details.speciesToCryIdOffset + (speciesId - details.firstIndirectSpecies) * 2
  if (entry + 2 > rom.size) return null

  return rom.readU16LE(entry)
}

/**
 * Decodes one cry to a playable WAV.
 *
 * Returns null rather than throwing when the voice does not lead to audio: a
 * hack that repointed the cry table without populating it leaves every entry
 * aimed at erased space, and that is a normal thing for a ROM to look like, not
 * an error in reading it.
 */
export function readCryAudio(
  rom: RomImage,
  details: CryDetailsDefinition,
  cryId: number,
  /** Read from the reverse table and play the sample backwards. */
  reversed = false
): CryAudio | null {
  const table = reversed ? details.reverseTableOffset : details.tableOffset
  if (table === undefined) return null
  const entry = table + cryId * TONE_DATA_SIZE
  if (cryId < 0 || entry + TONE_DATA_SIZE > rom.size) return null

  const tone = readToneData(rom, entry)
  if (!isDirectSampleVoice(tone)) return null

  const sampleOffset = new GbaAddressSpace(rom.size).tryToOffset(tone.wave)
  if (sampleOffset === null) return null

  const sample = tryReadSample(rom, sampleOffset)
  if (!sample || sample.samples.length === 0) return null

  // The engine reverses at playback time; there is no second copy of the audio.
  const samples = reversed ? sample.samples.slice().reverse() : sample.samples

  return {
    dataUrl: encodeWavDataUrl(samples, { sampleRate: sample.sampleRate }),
    sampleRate: sample.sampleRate,
    sampleCount: samples.length,
    durationSeconds: sample.durationSeconds,
    compressed: sample.header.compressed
  }
}

/** Adds a species' decoded cry to an entity's values, if it has one. */
export function addCryValues(
  rom: RomImage,
  details: CryDetailsDefinition,
  values: Record<string, EditorValue>,
  speciesId: number,
  speciesCount?: number
): void {
  const cryId = speciesToCryId(rom, details, speciesId, speciesCount)
  values.cryId = cryId ?? ''
  const audio = cryId === null ? null : readCryAudio(rom, details, cryId)
  const reversed = cryId === null ? null : readCryAudio(rom, details, cryId, true)
  values.cry = audio?.dataUrl ?? ''
  values.cryReversed = reversed?.dataUrl ?? ''
  values.crySampleRate = audio ? `${Math.round(audio.sampleRate)} Hz` : ''
  values.cryDuration = audio ? `${audio.durationSeconds.toFixed(2)} s` : ''
}

/**
 * The cries editor: the raw voice fields from the base table, plus the decoded
 * audio and the species that use it.
 */
export class CryTableReader {
  readonly definition
  readonly #speciesByCryId: ReadonlyMap<number, readonly number[]>

  constructor(
    private readonly rom: RomImage,
    private readonly base: RomTableReader,
    private readonly details: CryDetailsDefinition,
    /** The ROM's resolved species extent; vanilla is assumed without it. */
    speciesCount?: number
  ) {
    this.definition = base.definition
    this.#speciesByCryId = buildSpeciesByCryId(rom, details, speciesCount)
  }

  runProbes(): readonly TableProbeResult[] {
    return this.base.runProbes()
  }

  assertProbes(): void {
    this.base.assertProbes()
  }

  checkPlausibility(sampleSize?: number): PlausibilityResult {
    return this.base.checkPlausibility(sampleSize)
  }

  resolvedSourceOffset(sourceId: string): number {
    return this.base.resolvedSourceOffset(sourceId)
  }

  /** Cries are tens of kilobytes each, so a list page never carries audio. */
  /**
   * The base list labels a cry by its id, so the panel read `0, 1, 2…` with no
   * way to tell Pikachu's from Mew's. The species that use each cry are
   * already known here — the detail view shows them — so the list says the
   * same thing: the species, with the id as the description.
   */
  list(query: EntityQuery): EntityPage {
    const page = this.base.list(query)
    return {
      ...page,
      items: page.items.map((item) => {
        const cryId = Number.parseInt(item.id.slice(item.id.lastIndexOf(':') + 1), 10)
        const users = Number.isInteger(cryId) ? (this.#speciesByCryId.get(cryId) ?? []) : []
        if (users.length === 0) return item
        const names = users.map((id) => this.speciesName(id)).filter((name) => name.length > 0)
        if (names.length === 0) return item
        return {
          ...item,
          // Cry 0 is the one every unused species slot points at, so it has
          // three hundred "users"; naming three of them and a count says less
          // than the first name and how many share it.
          label: names.length > 3 ? `${names[0]} and ${names.length - 1} others` : names.join(', '),
          description: `cry #${cryId}`
        }
      })
    }
  }

  readEntityById(entityId: string): EditorEntity {
    const entity = this.base.readEntityById(entityId)
    const cryId = entity.values.cryId
    if (typeof cryId !== 'number') throw new TypeError('Cry table did not return a numeric ID')

    const audio = readCryAudio(this.rom, this.details, cryId)
    const reversed = readCryAudio(this.rom, this.details, cryId, true)
    const users = this.#speciesByCryId.get(cryId) ?? []

    return {
      ...entity,
      values: {
        ...entity.values,
        cry: audio?.dataUrl ?? '',
        cryReversed: reversed?.dataUrl ?? '',
        crySampleRate: audio ? `${Math.round(audio.sampleRate)} Hz` : '',
        cryDuration: audio ? `${audio.durationSeconds.toFixed(2)} s` : '',
        crySampleCount: audio?.sampleCount ?? 0,
        cryCompressed: audio?.compressed ?? false,
        species: users.map((id) => this.speciesName(id)).join(', ')
      }
    }
  }

  private speciesName(speciesId: number): string {
    const bytes = this.rom.readBytes(
      this.details.speciesNamesOffset + speciesId * this.details.speciesNameStride,
      this.details.speciesNameStride
    )
    return decodeGen3WesternText(bytes).trim()
  }
}

/**
 * Reverses the species-to-cry mapping once per reader.
 *
 * More than one species can share a cry, so this keeps every user rather than
 * the first, and doing it up front avoids rescanning every species on each
 * entity read.
 */
function buildSpeciesByCryId(
  rom: RomImage,
  details: CryDetailsDefinition,
  speciesCount: number = details.vanillaSpeciesCount
): ReadonlyMap<number, readonly number[]> {
  const byCryId = new Map<number, number[]>()
  for (let speciesId = 1; speciesId < speciesCount; speciesId += 1) {
    const cryId = speciesToCryId(rom, details, speciesId, speciesCount)
    if (cryId === null) continue
    const users = byCryId.get(cryId)
    if (users) users.push(speciesId)
    else byCryId.set(cryId, [speciesId])
  }
  return byCryId
}
