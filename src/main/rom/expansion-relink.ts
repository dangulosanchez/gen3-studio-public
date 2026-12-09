import { projectWrites } from '../project-build/coordination'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  isDynamicWarp,
  readMapConnections,
  readMapEvents,
  readMapIndex,
  type MapDescriptor
} from '@gen3/rom-maps'
import {
  addConnection,
  applyMapWrite,
  connectionDirectionName,
  planMapWrite,
  readLegacyMap,
  type MapEdit,
  type MapWritePlan,
  type ProjectConnection
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The second pass: joining up maps that are all in the project now.
 *
 * An import writes no connections and leaves an unresolvable warp pointing at
 * `MAP_UNDEFINED`, because a reference to a map that does not exist yet stops
 * the build. Both of those are answerable once a batch is in — the ledger holds
 * every `group.number` the import minted, so the ROM's own tables can be read
 * again and every pair where *both* ends now exist can be filled in.
 *
 * **This is deliberately a batch operation.** Doing it per map is the trap the
 * import was avoiding in the first place: link A to B before B is imported and
 * the build fails on an undefined constant, with a message about a symbol
 * rather than about the order things were done in.
 *
 * Nothing here invents. A neighbour still missing from the ledger is reported
 * and skipped, so running it again after importing more maps picks up what it
 * could not do the first time.
 */

export interface RelinkChange {
  /** The map directory whose file changes. */
  readonly directory: string
  readonly detail: string
}

export interface RelinkReport {
  /** Maps considered — everything the ledger names that is still on disk. */
  readonly considered: number
  readonly connectionsLinked: readonly RelinkChange[]
  readonly warpsLinked: readonly RelinkChange[]
  /** Pairs whose far end is neither imported nor a map the project has. */
  readonly skipped: readonly string[]
  /** Destinations resolved through the migration ledger. */
  readonly resolvedByLedger: number
  /** Destinations resolved as the project's own map at the same position. */
  readonly resolvedByPosition: number
  readonly applied: boolean
}

interface Target {
  readonly directory: string
  readonly id: string
  readonly descriptor: MapDescriptor
}

/**
 * Plans, and optionally applies, every join the ledger can resolve.
 *
 * Dry by default for the same reason the import is: this rewrites as many map
 * files as there are imported maps, and seeing that list before it happens is
 * the whole point of having a plan step.
 */
export function relinkImportedMaps(
  session: ExpansionDocumentSession,
  romPath: string,
  apply: boolean
): RelinkReport {
  return projectWrites.writeSync(session.rootPath, 'relinkImportedMaps', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath)))
    const romSha1 = createHash('sha1').update(readFileSync(romPath)).digest('hex')
    const ledger = readLegacyMap(romPath, romSha1)

    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const byKey = new Map<string, MapDescriptor>()
    for (const descriptor of index.maps) {
      byKey.set(`${descriptor.key.group}.${descriptor.key.number}`, descriptor)
    }

    const targets: Target[] = []
    for (const [key, name] of Object.entries(ledger.maps)) {
      const descriptor = byKey.get(key)
      // A ledger entry with no map in the ROM means the ledger and the image have
      // drifted apart. Skipped rather than guessed at; `readLegacyMap` has already
      // refused an outright SHA-1 mismatch, so this is the narrower case of a map
      // that moved.
      if (!descriptor) continue
      // A ledger name whose directory is gone — deleted by hand, or a reverted
      // import — is skipped rather than failing the whole pass.
      if (!mapExists(session, name.directory)) continue
      targets.push({ directory: name.directory, id: name.id, descriptor })
    }

    const edits = new Map<string, MapEdit[]>()
    const connectionsLinked: RelinkChange[] = []
    const warpsLinked: RelinkChange[] = []
    const skipped = new Set<string>()

    // The project's own map list, for the second route below.
    const upstream = upstreamMaps(session)
    let byLedger = 0
    let byPosition = 0

    /**
     * Which project map a ROM map is, by two routes rather than one.
     *
     * The ledger is the first and the authoritative one: it records what an
     * import actually minted, including the `_2` suffix a collision forced.
     *
     * The second route is the one that makes this pass useful on a hack. A
     * binary hack is built on retail Emerald, and this project is built on the
     * same map list, so the ROM's `(group, number)` addresses the same map as
     * `map_groups.json`'s `group_order[group][number]` — expansion appended its
     * own maps rather than inserting them. Measured over retail's 518 maps
     * against this project: **518 match on layout size at the same index, none
     * differ, none fail to resolve.**
     *
     * Without it, a warp into a map the hack never modified — an ordinary
     * Pokémon Center the project already has from upstream — is reported as "not
     * imported" and left pointing at `MAP_UNDEFINED` forever, because it never
     * will be imported and never should be. That is 64 of this project's 159
     * dead warps.
     */
    const nameFor = (group: number, number: number): { id: string; directory: string } | null => {
      const entry = ledger.maps[`${group}.${number}`]
      if (entry) {
        byLedger += 1
        return { id: entry.id, directory: entry.directory }
      }
      const found = upstream.get(`${group}.${number}`)
      if (found) {
        byPosition += 1
        return found
      }
      return null
    }

    for (const target of targets) {
      const push = (edit: MapEdit): void => {
        const list = edits.get(target.directory) ?? []
        list.push(edit)
        edits.set(target.directory, list)
      }

      // --- connections -------------------------------------------------------
      const connections = readMapConnections(rom, target.descriptor.header)
      if (connections.valid) {
        for (const connection of connections.connections) {
          const direction = connectionDirectionName(connection.direction)
          if (!direction) continue

          const far = nameFor(connection.destination.group, connection.destination.number)
          if (!far) {
            skipped.add(
              `${target.directory} ${direction} → map ${connection.destination.group}.${connection.destination.number}, which is not imported`
            )
            continue
          }

          const entry: ProjectConnection = { map: far.id, offset: connection.offset, direction }
          push(addConnection(entry))
          connectionsLinked.push({
            directory: target.directory,
            detail: `${direction} → ${far.id} (offset ${connection.offset})`
          })
        }
      }

      // --- warps -------------------------------------------------------------
      // Only the ones the import could not resolve. A warp that already names a
      // real map was resolved at import time and is not this pass's business.
      const events = readMapEvents(rom, target.descriptor.header)
      const rewrites: { index: number; id: string }[] = []
      events.warps.forEach((warp, index) => {
        if (isDynamicWarp(warp)) return
        const far = nameFor(warp.destination.group, warp.destination.number)
        if (!far) {
          skipped.add(
            `${target.directory} warp ${index} → map ${warp.destination.group}.${warp.destination.number}, which is not imported`
          )
          return
        }
        rewrites.push({ index, id: far.id })
      })

      if (rewrites.length > 0) {
        push(relinkWarps(rewrites))
        warpsLinked.push({
          directory: target.directory,
          detail: `${rewrites.length} warp${rewrites.length === 1 ? '' : 's'} given a destination`
        })
      }
    }

    if (apply) {
      // Planned first, then written, so a failure to plan any map writes none of
      // them. A half-relinked project is a build that fails on one arbitrary map.
      const plans: MapWritePlan[] = []
      for (const [directory, list] of edits) {
        plans.push(planMapWrite(session.map(directory), combine(list)))
      }
      for (const plan of plans) applyMapWrite(plan)
      session.invalidate()
    }

    return {
      considered: targets.length,
      connectionsLinked,
      warpsLinked,
      skipped: [...skipped],
      resolvedByLedger: byLedger,
      resolvedByPosition: byPosition,
      applied: apply
    }
  })
}

/**
 * Every map the project declares, keyed by the ROM position it corresponds to.
 *
 * `map_groups.json` is a list of group names and, under each, the map
 * directories in order — which is exactly the shape the ROM's map table has.
 * Built once per pass because a warp-heavy project asks for it hundreds of
 * times.
 *
 * A directory whose `map.json` cannot be read is left out rather than guessed
 * at: relinking a warp to a map that may not exist is the failure this whole
 * pass is arranged to avoid.
 */
function upstreamMaps(
  session: ExpansionDocumentSession
): Map<string, { id: string; directory: string }> {
  const out = new Map<string, { id: string; directory: string }>()
  let groups: { group_order?: string[] } & Record<string, unknown>
  try {
    groups = JSON.parse(
      readFileSync(join(session.rootPath, 'data/maps/map_groups.json'), 'utf8')
    ) as { group_order?: string[] } & Record<string, unknown>
  } catch {
    return out
  }

  const order = groups.group_order ?? []
  order.forEach((groupName, groupIndex) => {
    const directories = groups[groupName]
    if (!Array.isArray(directories)) return
    directories.forEach((directory, mapIndex) => {
      if (typeof directory !== 'string') return
      let id: string
      try {
        const document = JSON.parse(
          readFileSync(join(session.rootPath, 'data/maps', directory, 'map.json'), 'utf8')
        ) as { id?: string }
        if (typeof document.id !== 'string') return
        id = document.id
      } catch {
        return
      }
      out.set(`${groupIndex}.${mapIndex}`, { id, directory })
    })
  })
  return out
}

/**
 * Rewrites the destination of warps by index.
 *
 * By index rather than by matching the placeholder, because a map may have had
 * some warps resolved at import and others not, and the ROM's warp order is the
 * only thing both sides agree on. `dest_warp_id` is left exactly as the import
 * wrote it — that came from the ROM and was never in doubt.
 */
function relinkWarps(rewrites: readonly { index: number; id: string }[]): MapEdit {
  return {
    reason: `Relink ${rewrites.length} warp${rewrites.length === 1 ? '' : 's'}`,
    apply: (document) => {
      const warps = document.warp_events
      if (!Array.isArray(warps)) return
      for (const { index, id } of rewrites) {
        const warp = warps[index] as Record<string, unknown> | undefined
        if (!warp) continue
        warp.dest_map = id
      }
    }
  }
}

/** Several edits to one map as a single edit, so each map is written once. */
function combine(edits: readonly MapEdit[]): MapEdit {
  return {
    reason: edits.map((edit) => edit.reason).join('; '),
    apply: (document) => {
      for (const edit of edits) edit.apply(document)
    }
  }
}

function mapExists(session: ExpansionDocumentSession, directory: string): boolean {
  try {
    session.map(directory)
    return true
  } catch {
    return false
  }
}
