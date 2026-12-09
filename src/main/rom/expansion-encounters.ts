import {
  findUnresolvedSpecies,
  projectItemIcon,
  projectSpeciesFrontPic,
  readSpeciesDisplayNames,
  resolveValue,
  speciesDisplayName
} from '@gen3/expansion'
import type { ProjectEncountersView } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project's wild encounters, as something that can cross the bridge.
 *
 * The reader's records carry two things the renderer cannot have. `raw` is the
 * parsed document each record came from — it exists so a *write* can merge into
 * it, and sending a copy of the file with every slot would be absurd. `byMap` is
 * a `Map`, which does not survive the structured clone the bridge does; the
 * panel joins by map itself from entries in file order.
 *
 * **Species numbers are resolved here and left null when they will not be.**
 * `toEncounterAreas`, the conversion the map canvas uses, coerces an
 * unresolvable species to zero — correct there, because a canvas has to draw
 * *something*. Here it would turn a name the project does not define into
 * Pokémon zero, which renders as an empty slot and looks like data rather than
 * like a defect. `unresolvedSpecies` names them instead.
 */
export const ENCOUNTERS_UNAVAILABLE: ProjectEncountersView = {
  status: 'unavailable',
  reason: "Wild encounters come from a project's wild_encounters.json; this session is a ROM",
  sourcePath: '',
  groups: [],
  fields: [],
  entries: [],
  unresolvedSpecies: []
}

export function readEncountersForProject(session: ExpansionDocumentSession): ProjectEncountersView {
  const file = session.encounters
  const registry = session.encounterSymbols

  // The same two readers the map render uses, so a species is spelled and drawn
  // the same wherever it appears. Held for this read: 7,051 slots across 429
  // headers draw on a few hundred distinct species, and decoding a front
  // picture once per slot would decode most of them twenty times.
  // Where a MAP_ constant actually lives, so a header can be named the way the
  // map editor names a map rather than by its constant.
  const locate = (reference: string): { mapDirectory: string; mapKey: string } => {
    const directory = session.groups.positions.has(reference)
      ? reference
      : (session.mapIds.get(reference) ?? '')
    const at = directory === '' ? undefined : session.groups.positions.get(directory)
    return {
      mapDirectory: directory,
      mapKey: at ? `${at.group}.${at.number}` : ''
    }
  }

  const rods = new Map<string, string>()
  const rodFor = (label: string): string => {
    const held = rods.get(label)
    if (held !== undefined) return held
    let picture = ''
    try {
      picture = projectItemIcon(session.rootPath, label)
    } catch {
      picture = ''
    }
    rods.set(label, picture)
    return picture
  }

  const names = readSpeciesDisplayNames(session.rootPath)
  const drawn = new Map<string, string>()
  const spriteFor = (symbol: string): string => {
    const held = drawn.get(symbol)
    if (held !== undefined) return held
    let picture = ''
    try {
      picture = projectSpeciesFrontPic(session.rootPath, symbol)
    } catch {
      picture = ''
    }
    drawn.set(symbol, picture)
    return picture
  }

  return {
    status: 'ready',
    reason: '',
    sourcePath: file.sourcePath,
    groups: file.groups.map((group) => ({
      label: group.label,
      forMaps: group.forMaps,
      declaresFields: group.declaresFields,
      entryCount: group.entries.length
    })),
    fields: file.fields.map((field) => ({
      type: field.type,
      kind: field.kind,
      rates: [...field.rates],
      groups: [...field.groups]
    })),
    entries: file.groups.flatMap((group) =>
      group.entries.map((entry) => ({
        // Stable across a re-read without depending on array position across
        // groups: the group names itself and the index is the header's own.
        key: `${group.label}:${entry.index}`,
        groupLabel: entry.groupLabel,
        index: entry.index,
        map: entry.map,
        ...locate(entry.map ?? ''),
        baseLabel: entry.baseLabel,
        sharedLabel: entry.sharedLabel,
        timeOfDay: entry.timeOfDay,
        version: entry.version,
        areas: entry.areas.map((area) => ({
          type: area.type,
          kind: area.kind,
          encounterRate: area.encounterRate,
          slots: area.slots.map((slot) => ({
            slot: slot.slot,
            species: slot.species,
            speciesNumber: resolveValue(registry, slot.species),
            speciesName: speciesDisplayName(names, slot.species),
            speciesSprite: spriteFor(slot.species),
            groupSprite: slot.group === null ? '' : rodFor(slot.group),
            minLevel: slot.minLevel,
            maxLevel: slot.maxLevel,
            weight: slot.weight,
            group: slot.group
          }))
        }))
      }))
    ),
    unresolvedSpecies: findUnresolvedSpecies(file, registry)
  }
}
