import { randomUUID } from 'node:crypto'
import {
  planEncounterEditAt,
  readWildEncounterJson,
  type EncounterWritePlan
} from '@gen3/expansion'
import type { ChangeSetPreview, ProjectEncounterEditRequest } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Editing a header's wild encounters, from the panel's request to a staged write.
 *
 * Everything here works on the JSON's **own type names** — `land_mons`,
 * `water_mons` — rather than on the four kinds the map contract models. The
 * file may hold a type this tool has no kind for, and that type is still a real
 * table somebody may want to change; refusing to edit it because the contract
 * has no word for it would be the tool's vocabulary limiting the project's.
 */
export function previewProjectEncounterEdit(
  session: ExpansionDocumentSession,
  request: ProjectEncounterEditRequest
): ChangeSetPreview {
  const { groupLabel, index } = splitKey(request.entryKey)
  const plan = planFor(session, groupLabel, index, request.edit)

  const id = randomUUID()
  session.stage(id, plan)

  const relative = plan.path.startsWith(session.rootPath)
    ? plan.path.slice(session.rootPath.length + 1)
    : plan.path

  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That change leaves the file as it is' : null,
    patches: [],
    files: [
      {
        path: relative,
        summary: plan.reason,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function planFor(
  session: ExpansionDocumentSession,
  groupLabel: string,
  index: number,
  edit: ProjectEncounterEditRequest['edit']
): EncounterWritePlan {
  const root = session.rootPath

  switch (edit.kind) {
    case 'rate':
      return planEncounterEditAt(
        root,
        groupLabel,
        index,
        `Set the ${edit.area} encounter rate to ${edit.encounterRate}`,
        (entry) => {
          areaIn(entry, edit.area).encounter_rate = edit.encounterRate
        }
      )

    case 'slot':
      return planEncounterEditAt(
        root,
        groupLabel,
        index,
        `Edit ${edit.area} slot ${edit.slot}`,
        (entry) => {
          const mons = areaIn(entry, edit.area).mons
          if (!Array.isArray(mons) || edit.slot < 0 || edit.slot >= mons.length) {
            throw new Error(`That table has no slot ${edit.slot}`)
          }

          const record = mons[edit.slot] as Record<string, unknown>
          if (edit.changes.species !== undefined) record.species = edit.changes.species
          if (edit.changes.minLevel !== undefined) record.min_level = edit.changes.minLevel
          if (edit.changes.maxLevel !== undefined) record.max_level = edit.changes.maxLevel

          // The generator defaults a missing level to 2 and 100, so a reversed
          // pair is caught nowhere downstream — it produces a table that never
          // rolls the levels somebody meant.
          const low = Number(record.min_level)
          const high = Number(record.max_level)
          if (Number.isFinite(low) && Number.isFinite(high) && low > high) {
            throw new Error(`Minimum level ${low} is above maximum level ${high}`)
          }
        }
      )

    case 'add-area': {
      // How many slots the file says this kind has. Not a constant here: the
      // `fields` block is the project's own declaration and a hack can change
      // it, so reading it is the only answer that stays true.
      const slots = slotCountFor(root, edit.area)
      return planEncounterEditAt(root, groupLabel, index, `Add ${edit.area}`, (entry) => {
        if (entry[edit.area] !== undefined) {
          throw new Error(`This header already has ${edit.area}`)
        }
        // Filled, never empty. `ChooseWildMonIndex_Land` picks an index from 0
        // to 11 unconditionally and reads `mons[index]`, so an empty table
        // compiles — a zero-length array is a GNU extension — and reads past
        // its end in game. The species is the caller's because which Pokémon
        // lives somewhere is not this tool's to decide.
        entry[edit.area] = {
          encounter_rate: 0,
          mons: Array.from({ length: slots }, () => ({
            min_level: edit.minLevel,
            max_level: edit.maxLevel,
            species: edit.species
          }))
        }
      })
    }

    case 'remove-area':
      return planEncounterEditAt(root, groupLabel, index, `Remove ${edit.area}`, (entry) => {
        if (entry[edit.area] === undefined) {
          throw new Error(`This header has no ${edit.area}`)
        }
        delete entry[edit.area]
      })
  }
}

/**
 * How many slots a kind of area has, from the file's own `fields` block.
 *
 * Read rather than hardcoded. Vanilla declares 12 land, 5 water, 5 rock smash
 * and 10 fishing, and a hack is free to declare something else — a constant
 * here would be right until somebody changed their own file.
 */
function slotCountFor(rootPath: string, area: string): number {
  const file = readWildEncounterJson(rootPath)
  const field = file.fields.find((candidate) => candidate.type === area)
  if (!field || field.rates.length === 0) {
    throw new Error(
      `This project's fields block does not declare ${area}, so nothing says how many slots it has`
    )
  }
  return field.rates.length
}

/** The area object, or a message naming what the header actually has. */
function areaIn(entry: Record<string, unknown>, area: string): Record<string, unknown> {
  const found = entry[area]
  if (found === undefined || typeof found !== 'object' || found === null) {
    const present = Object.keys(entry).filter((key) => key.endsWith('_mons'))
    throw new Error(
      `This header has no ${area}${present.length > 0 ? `; it has ${present.join(', ')}` : ''}`
    )
  }
  return found as Record<string, unknown>
}

/**
 * `gWildMonHeaders:12` back into its two parts.
 *
 * Split at the *last* colon, because a group label is upstream's C identifier
 * and nothing stops one containing a colon later.
 */
function splitKey(entryKey: string): { groupLabel: string; index: number } {
  const at = entryKey.lastIndexOf(':')
  const index = Number.parseInt(entryKey.slice(at + 1), 10)
  if (at <= 0 || !Number.isInteger(index)) {
    throw new Error(`${entryKey} is not an encounter entry key`)
  }
  return { groupLabel: entryKey.slice(0, at), index }
}
