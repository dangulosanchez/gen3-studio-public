import { readProjectFlavourTables } from '@gen3/expansion'
import type { FlavourTablesView } from '@gen3/contracts'
import { NATURE_STATS } from './flavour-tables'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Berries and natures for a project, in the shape the existing panel reads.
 *
 * `flavours.ts` in `@gen3/expansion` does the reading; this layer only turns
 * its results into the view the bridge carries, which is why it is small. The
 * two decisions that are not mechanical:
 *
 * **The nature column order is the ROM's, and the project agrees.** `enum Stat`
 * runs `STAT_HP, STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF`, and
 * the nature columns are that enum without HP — the same five in the same order
 * `NATURE_STATS` names. So the headings are shared rather than restated, and if
 * one backend's order ever moves, it moves in one place.
 *
 * **A field the reader could not evaluate becomes an issue, not a zero on
 * screen with nothing said.** The panel already shows `issues` as notices, and
 * an unrecognised macro in `.maxYield` is exactly the thing a person needs told
 * — quietly rendering 0 is how a reader lies.
 */
export function readFlavourTablesForProject(session: ExpansionDocumentSession): FlavourTablesView {
  const tables = readProjectFlavourTables(session.rootPath)

  const unresolved = [
    ...tables.berries.flatMap((berry) =>
      berry.unresolved.map((field) => `${berry.name}: ${field.field} reads ${field.text}`)
    ),
    ...tables.natures.flatMap((nature) =>
      nature.unresolved.map((field) => `${nature.name}: ${field.field} reads ${field.text}`)
    )
  ]

  return {
    berries: tables.berries.map((berry) => ({
      id: berry.id,
      name: berry.name,
      nameCapacity: tables.nameCapacity,
      firmness: berry.firmness,
      firmnessName: berry.firmnessName,
      size: berry.size,
      maxYield: berry.maxYield,
      minYield: berry.minYield,
      // Reported as the project states it — hours for the whole plant — and
      // labelled as such below. Dividing by `growthStages` here would put a
      // number on screen that the file does not contain.
      stageDuration: berry.growthDuration,
      spicy: berry.spicy,
      dry: berry.dry,
      sweet: berry.sweet,
      bitter: berry.bitter,
      sour: berry.sour,
      smoothness: berry.smoothness
    })),
    natures: tables.natures.map((nature) => ({
      id: nature.id,
      name: nature.name,
      modifiers: [...nature.modifiers]
    })),
    statLabels: [...NATURE_STATS],
    firmnessLabels: [...tables.firmnessLabels],
    stageDurationLabel: `Hours to grow · ${tables.growthStages} stages`,
    // No writer: a project's berry table is C with build-configuration macros
    // in it, and putting a number back through `YIELD_RATE(3, 5, 15, 20)` is a
    // different job from reading which of the four this build compiles.
    canEdit: false,
    issues: [...tables.issues, ...unresolved]
  }
}
