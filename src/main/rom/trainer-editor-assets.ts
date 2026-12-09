import {
  readTrainerClassNames,
  renderItemIcon,
  renderSpeciesFrontSprite,
  renderTrainerPortrait,
  type ItemDetailsDefinition,
  type SpeciesSpriteTables,
  type TrainerDetailsDefinition
} from '@gen3/rom-tables'
import type { RomImage } from '@gen3/rom-core'

/**
 * Pictures and name catalogues for the trainer editor's *pending* choices.
 *
 * The trainer entity carries pictures for the party the ROM currently holds.
 * That is the wrong set for an editor: the moment someone opens the species
 * picker they are looking at a Pokémon the record does not contain yet, and a
 * card that cannot show it is asking them to pick by name from memory. So the
 * graphics a person is *considering* are fetched by id, separately from the
 * record.
 *
 * Everything here degrades to a blank image or a bare `#id` label rather than
 * failing. A hack may have moved or freed any of these tables, and losing a
 * picture must not cost the field it decorates.
 */

export interface TrainerGraphic {
  readonly id: number
  /** PNG data URL, or `''` when this ROM cannot supply the picture. */
  readonly image: string
}

export interface TrainerAssetRequest {
  readonly speciesIds: readonly number[]
  readonly itemIds: readonly number[]
  readonly portraitIds: readonly number[]
}

export interface TrainerAssets {
  readonly species: readonly TrainerGraphic[]
  readonly items: readonly TrainerGraphic[]
  readonly portraits: readonly TrainerGraphic[]
}

export interface TrainerAssetSources {
  readonly trainerDetails?: TrainerDetailsDefinition
  readonly itemDetails?: ItemDetailsDefinition
  readonly speciesSprites?: SpeciesSpriteTables
}

export interface TrainerNamedValue {
  readonly value: number
  readonly label: string
}

export interface TrainerFieldChoices {
  readonly classes: readonly TrainerNamedValue[]
  readonly encounterMusic: readonly TrainerNamedValue[]
  /** `value` is a bit position in `aiFlags`, not an id. */
  readonly aiFlags: readonly TrainerNamedValue[]
  /** How many trainer portraits this ROM has; 0 when it cannot be measured. */
  readonly portraitCount: number
}

/**
 * How many portraits the ROM holds, measured rather than assumed.
 *
 * The palette table follows the graphics table, so the distance between them is
 * the graphics table's length. In vanilla Emerald that gives 93, and id 93
 * renders blank — the boundary is exact. A hack that has moved either table
 * apart breaks the arithmetic, so an implausible answer becomes "unknown" and
 * the editor keeps its plain number input rather than inventing a bound.
 */
export function measurePortraitCount(portraits: TrainerDetailsDefinition['portraits']): number {
  const span = portraits.paletteTableOffset - portraits.graphicsTableOffset
  if (span <= 0 || span % portraits.tableStride !== 0) return 0
  const count = span / portraits.tableStride
  return count > 0 && count <= 1024 ? count : 0
}

/** Renders each requested id once, in request order, duplicates collapsed. */
function renderEach(
  ids: readonly number[],
  render: (id: number) => string
): readonly TrainerGraphic[] {
  const seen = new Map<number, string>()
  for (const id of ids) {
    if (!Number.isInteger(id) || id < 0 || seen.has(id)) continue
    seen.set(id, render(id))
  }
  return [...seen].map(([id, image]) => ({ id, image }))
}

export function readTrainerAssets(
  rom: RomImage,
  sources: TrainerAssetSources,
  request: TrainerAssetRequest
): TrainerAssets {
  const { trainerDetails, itemDetails, speciesSprites } = sources
  return {
    species: speciesSprites
      ? renderEach(request.speciesIds, (id) => renderSpeciesFrontSprite(rom, speciesSprites, id))
      : [],
    items: itemDetails
      ? renderEach(request.itemIds, (id) => renderItemIcon(rom, itemDetails, id))
      : [],
    portraits: trainerDetails
      ? renderEach(request.portraitIds, (id) =>
          renderTrainerPortrait(rom, trainerDetails.portraits, id)
        )
      : []
  }
}

/**
 * Names for the two trainer fields a person otherwise edits by typing a number.
 *
 * Every id in range is listed, including the ones whose name is blank — they
 * appear as their bare number. A picker that silently dropped them could not
 * represent a record that already holds one, and would then be lying about the
 * ROM the moment it met a hack that uses it.
 */
export function readTrainerFieldChoices(
  rom: RomImage,
  trainerDetails: TrainerDetailsDefinition
): TrainerFieldChoices {
  const classNames = readTrainerClassNames(rom, trainerDetails.classNames)
  return {
    classes: classNames.map((label, value) => ({ value, label: label.trim() || `#${value}` })),
    encounterMusic: trainerDetails.encounterMusicLabels.map((label, value) => ({
      value,
      label: label.trim() || `#${value}`
    })),
    aiFlags: (trainerDetails.aiFlagLabels ?? []).map((entry) => ({
      value: entry.bit,
      label: entry.label
    })),
    portraitCount: measurePortraitCount(trainerDetails.portraits)
  }
}
