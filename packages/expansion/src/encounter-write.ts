import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PATHS } from './format-profile'
import type { SymbolRegistry } from './symbols'
import { resolveValue } from './symbols'

/**
 * Editing a project's wild encounters.
 *
 * `wild_encounters.json` is Tier 1 and round-trips exactly under
 * `JSON.stringify(value, null, 2)`, the same as `map.json`, so the shape of
 * this is the shape of the map writer: read, change, re-emit whole, unknown
 * fields carried through untouched.
 *
 * **The version problem is what makes this more than that.** The project builds
 * three games from one checkout: a `base_label` containing `FireRed` or
 * `LeafGreen` wraps its table in an `#ifdef`, and 124 of this checkout's 240
 * encountered maps have *only* FRLG entries. So "Route 101's encounters" is not
 * one row — it can be two rows for different games, or one row that is not the
 * game you think you are editing. An edit that picks the first match will
 * sometimes change FireRed's table while the editor shows Emerald's, and
 * nothing will say so.
 *
 * Every function here therefore takes the entry to edit, and
 * `selectEncounterEntryIndex` is the one place that decides which that is.
 */

export type AreaKind = 'land' | 'water' | 'rockSmash' | 'fishing'

/** Contract area name to the key the file uses. */
const AREA_KEYS: Readonly<Record<AreaKind, string>> = {
  land: 'land_mons',
  water: 'water_mons',
  rockSmash: 'rock_smash_mons',
  fishing: 'fishing_mons'
}

/**
 * How many slots each area has, and it is not negotiable.
 *
 * The generator turns `encounter_rates` from the group's `fields` block into
 * cumulative thresholds, one per slot. A table with the wrong number of slots
 * builds and then distributes encounters against the wrong thresholds — every
 * rarity in that area silently wrong. So a new area is created full, and a slot
 * count is never inferred from whatever happens to be there.
 */
const SLOT_COUNTS: Readonly<Record<AreaKind, number>> = {
  land: 12,
  water: 5,
  rockSmash: 5,
  fishing: 10
}

export class EncounterWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncounterWriteError'
  }
}

export interface EncounterWritePlan {
  readonly path: string
  readonly before: string
  readonly after: string
  readonly reason: string
  readonly unchanged: boolean
}

interface EncounterDocument {
  readonly document: Record<string, unknown>
  readonly groups: Record<string, unknown>[]
}

/**
 * Which entry an edit means, when a map has more than one.
 *
 * Prefers a row whose label names neither FireRed nor LeafGreen, because that
 * is the Emerald table and Emerald is what this project builds by default. A
 * map that has only FRLG rows returns the first of those — editing it is still
 * the right thing, and the caller is told which label it got so the preview can
 * say so rather than leaving somebody to wonder why their change did nothing in
 * the game they were playing.
 */
export function selectEncounterEntryIndex(
  groups: readonly Record<string, unknown>[],
  mapId: string
): { readonly group: number; readonly entry: number; readonly label: string } | null {
  const candidates: { group: number; entry: number; label: string; frlg: boolean }[] = []

  groups.forEach((group, groupIndex) => {
    const entries = group.encounters
    if (!Array.isArray(entries)) return

    entries.forEach((entry, entryIndex) => {
      if (typeof entry !== 'object' || entry === null) return
      const record = entry as Record<string, unknown>
      if (record.map !== mapId) return

      const label = typeof record.base_label === 'string' ? record.base_label : ''
      candidates.push({
        group: groupIndex,
        entry: entryIndex,
        label,
        frlg: /FireRed|LeafGreen/.test(label)
      })
    })
  })

  if (candidates.length === 0) return null
  const chosen = candidates.find((candidate) => !candidate.frlg) ?? candidates[0]
  return { group: chosen.group, entry: chosen.entry, label: chosen.label }
}

export function planEncounterEdit(
  rootPath: string,
  mapId: string,
  reason: string,
  change: (entry: Record<string, unknown>) => void
): EncounterWritePlan {
  const path = join(rootPath, PATHS.wildEncounters)
  const before = readFileSync(path, 'utf8')
  const { document, groups } = parse(before)

  const at = selectEncounterEntryIndex(groups, mapId)
  if (!at) throw new EncounterWriteError(`${mapId} has no encounter table to edit`)

  const entries = groups[at.group].encounters as Record<string, unknown>[]
  change(entries[at.entry])

  const after = `${JSON.stringify(document, null, 2)}\n`
  const versioned = /FireRed|LeafGreen/.test(at.label) ? ` (${at.label})` : ''

  return { path, before, after, reason: `${reason}${versioned}`, unchanged: after === before }
}

/**
 * The same edit, addressed by where the entry sits rather than by its map.
 *
 * `planEncounterEdit` finds an entry from a map id, which is right for the map
 * editor and wrong for a browser: **several headers can share one map
 * position**. Altering Cave has nine, chosen at run time by a variable, and a
 * map-keyed edit would silently change whichever one the selection rules picked.
 * The frontier tables have no map at all.
 *
 * So this takes the group's label and the entry's index in it, which is what
 * the file itself is organised by and what the reader hands out as a key.
 */
export function planEncounterEditAt(
  rootPath: string,
  groupLabel: string,
  index: number,
  reason: string,
  change: (entry: Record<string, unknown>) => void
): EncounterWritePlan {
  const path = join(rootPath, PATHS.wildEncounters)
  const before = readFileSync(path, 'utf8')
  const { document, groups } = parse(before)

  const group = groups.find((candidate) => candidate.label === groupLabel)
  if (!group) throw new EncounterWriteError(`This project has no encounter group ${groupLabel}`)

  const entries = group.encounters as Record<string, unknown>[]
  if (!Array.isArray(entries) || index < 0 || index >= entries.length) {
    throw new EncounterWriteError(`${groupLabel} has no entry ${index}`)
  }

  change(entries[index])

  const after = `${JSON.stringify(document, null, 2)}\n`
  return { path, before, after, reason, unchanged: after === before }
}

/** Adds an encounter entry for a map that has none. */
export function planEncounterEntryAdd(rootPath: string, mapId: string): EncounterWritePlan {
  const path = join(rootPath, PATHS.wildEncounters)
  const before = readFileSync(path, 'utf8')
  const { document, groups } = parse(before)

  if (selectEncounterEntryIndex(groups, mapId)) {
    throw new EncounterWriteError(`${mapId} already has an encounter table`)
  }

  // The first group is the one keyed by map — the others are the Battle Pyramid
  // and Pike headers, which are chosen at run time and not by map.
  const target = groups.findIndex((group) => group.for_maps === true)
  if (target < 0) throw new EncounterWriteError('No map-keyed encounter group to add to')

  const entries = groups[target].encounters
  if (!Array.isArray(entries)) throw new EncounterWriteError('That group holds no encounters array')

  entries.push({ map: mapId, base_label: labelFor(mapId) })

  const after = `${JSON.stringify(document, null, 2)}\n`
  return {
    path,
    before,
    after,
    reason: `Add an encounter table for ${mapId}`,
    unchanged: after === before
  }
}

export function planAreaAdd(
  rootPath: string,
  mapId: string,
  kind: AreaKind,
  encounterRate: number
): EncounterWritePlan {
  return planEncounterEdit(rootPath, mapId, `Add ${kind} encounters`, (entry) => {
    if (entry[AREA_KEYS[kind]] !== undefined) {
      throw new EncounterWriteError(`This map already has ${kind} encounters`)
    }

    // Full from the start. A short table builds and then reads its rarities off
    // thresholds meant for a different slot count.
    entry[AREA_KEYS[kind]] = {
      encounter_rate: encounterRate,
      mons: Array.from({ length: SLOT_COUNTS[kind] }, () => ({
        min_level: 2,
        max_level: 2,
        species: 'SPECIES_NONE'
      }))
    }
  })
}

export function planAreaRemove(
  rootPath: string,
  mapId: string,
  kind: AreaKind
): EncounterWritePlan {
  return planEncounterEdit(rootPath, mapId, `Remove ${kind} encounters`, (entry) => {
    if (entry[AREA_KEYS[kind]] === undefined) {
      throw new EncounterWriteError(`This map has no ${kind} encounters`)
    }
    delete entry[AREA_KEYS[kind]]
  })
}

export function planAreaRateEdit(
  rootPath: string,
  mapId: string,
  kind: AreaKind,
  encounterRate: number
): EncounterWritePlan {
  return planEncounterEdit(rootPath, mapId, `Set the ${kind} encounter rate`, (entry) => {
    const area = requireArea(entry, kind)
    area.encounter_rate = encounterRate
  })
}

/**
 * Changes one slot's species or level range.
 *
 * A species arrives as a number, because that is what the editor holds. Turning
 * it back into a name goes through the registry rather than through a guess:
 * writing `263` where the file wants `SPECIES_ZIGZAGOON` builds, and leaves a
 * file nobody can read next to a thousand that are readable.
 */
export function planSlotEdit(
  rootPath: string,
  registry: SymbolRegistry,
  mapId: string,
  kind: AreaKind,
  slot: number,
  changes: Readonly<{ species?: number; minLevel?: number; maxLevel?: number }>
): EncounterWritePlan {
  return planEncounterEdit(rootPath, mapId, `Edit ${kind} slot ${slot}`, (entry) => {
    const area = requireArea(entry, kind)
    const mons = area.mons
    if (!Array.isArray(mons) || slot < 0 || slot >= mons.length) {
      throw new EncounterWriteError(`This map's ${kind} table has no slot ${slot}`)
    }

    const record = mons[slot] as Record<string, unknown>

    if (changes.species !== undefined) {
      const name = speciesName(registry, changes.species)
      if (!name) {
        throw new EncounterWriteError(
          `No species constant has the value ${changes.species}; refusing to write a bare number`
        )
      }
      if (resolveValue(registry, record.species) !== changes.species) record.species = name
    }
    if (changes.minLevel !== undefined) record.min_level = changes.minLevel
    if (changes.maxLevel !== undefined) record.max_level = changes.maxLevel

    // The generator defaults a missing level to 2 and 100, so a reversed pair
    // is not caught anywhere downstream — it just produces a table that never
    // rolls the levels somebody meant.
    const low = Number(record.min_level)
    const high = Number(record.max_level)
    if (Number.isFinite(low) && Number.isFinite(high) && low > high) {
      throw new EncounterWriteError(`Minimum level ${low} is above maximum level ${high}`)
    }
  })
}

export function applyEncounterWrite(plan: EncounterWritePlan): void {
  if (plan.unchanged) return

  const current = readFileSync(plan.path, 'utf8')
  if (current !== plan.before) {
    throw new EncounterWriteError(
      `${plan.path} changed since this edit was planned; reopen the map and try again`
    )
  }
  writeFileSync(plan.path, plan.after, 'utf8')
}

export function invertEncounterWrite(plan: EncounterWritePlan): EncounterWritePlan {
  return {
    path: plan.path,
    before: plan.after,
    after: plan.before,
    reason: `Undo — ${plan.reason}`,
    unchanged: plan.unchanged
  }
}

function requireArea(entry: Record<string, unknown>, kind: AreaKind): Record<string, unknown> {
  const area = entry[AREA_KEYS[kind]]
  if (typeof area !== 'object' || area === null) {
    throw new EncounterWriteError(`This map has no ${kind} encounters`)
  }
  return area as Record<string, unknown>
}

function speciesName(registry: SymbolRegistry, value: number): string | null {
  for (const [name, held] of registry.values) {
    if (held === value && name.startsWith('SPECIES_')) return name
  }
  return null
}

/** `MAP_ROUTE101` becomes `gRoute101`, the convention every label follows. */
function labelFor(mapId: string): string {
  const bare = mapId.replace(/^MAP_/, '').toLowerCase()
  return `g${bare.replace(/(^|_)([a-z0-9])/g, (_, __, letter: string) => letter.toUpperCase())}`
}

function parse(source: string): EncounterDocument {
  let document: Record<string, unknown>
  try {
    document = JSON.parse(source) as Record<string, unknown>
  } catch (cause) {
    throw new EncounterWriteError(
      `wild_encounters.json is not valid JSON: ${(cause as Error).message}`
    )
  }

  const groups = document.wild_encounter_groups
  if (!Array.isArray(groups)) {
    throw new EncounterWriteError('wild_encounters.json has no wild_encounter_groups array')
  }

  return { document, groups: groups as Record<string, unknown>[] }
}
