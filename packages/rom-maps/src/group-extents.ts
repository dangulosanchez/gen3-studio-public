import { GbaAddressSpace, type RomImage, type RomOffset } from '@gen3/rom-core'
import { locateRoot, type MapIndexIssue } from './map-index'
import type { MapProfileDefinition } from './map-profile'

/**
 * How many maps each group holds, measured from the ROM.
 *
 * A map's number is its index into its group's pointer array, so the tool has
 * to know where each array ends. `measureLayoutTableExtent` answers the same
 * question for layouts by collecting claims — a map header naming layout 442
 * proves the table is at least 442 long. **No such evidence exists for groups.**
 * Nothing claims a map number; a warp that leads to 27.2 only proves 27.2 is
 * reachable, and a map nothing warps to is still a map.
 *
 * The evidence is different, and it is structural. `data/maps/groups.inc` emits
 * every group's array back to back and puts `gMapGroups` last:
 *
 * ```
 * gMapGroup_TownsAndRoutes:: .4byte …57 headers…
 * gMapGroup_IndoorLittleroot:: .4byte …5 headers…
 * …
 * gMapGroups:: .4byte gMapGroup_TownsAndRoutes, …
 * ```
 *
 * So **a group's array ends where the next one begins**, and the last ends
 * where `gMapGroups` itself does. Measured across a stock Emerald and a heavily
 * edited hack, that rule reproduces all 34 counts exactly.
 *
 * ## Why the packing has to be preserved
 *
 * The rule only holds while the arrays stay packed, which is why growing a
 * group rewrites **the whole block** rather than relocating one array. Move a
 * single array into free space and its end becomes unmeasurable — the tool
 * would be able to add a map once and never read it back.
 *
 * When the block is not packed, this reports the profile's counts and says so,
 * rather than inventing a number: a hack that rearranged these by hand is
 * readable, it just cannot be grown by this route.
 */

/**
 * How far from the profile's count a measurement is still believable.
 *
 * Generous, because a hack may legitimately have added many maps; finite,
 * because the alternative to a bound is trusting arithmetic over a ROM whose
 * shape this code has already failed to recognise.
 *
 * **Symmetric on purpose.** It was a ceiling at first, which silently forbade
 * removing a map: taking a group below the count the profile shipped with made
 * the measurement "implausible", so the reader fell back to the profile and
 * reported the removed map as still present. The tests missed it because they
 * removed a map they had just added, landing exactly back on the declared
 * count; the app found it in a minute.
 */
const MAX_MEASURED_DRIFT = 512

export interface GroupExtent {
  readonly index: number
  /** Maps in the group, measured where possible. */
  readonly count: number
  /** What the profile expected, for comparison. */
  readonly declared: number
  readonly offset: RomOffset
}

export interface MeasuredGroups {
  readonly groups: readonly GroupExtent[]
  /**
   * The contiguous span holding every array followed by `gMapGroups`.
   *
   * Null when the arrays are not packed, which is exactly when growing a group
   * is refused.
   */
  readonly packedBlock: { readonly start: RomOffset; readonly length: number } | null
  /** Where `gMapGroups` sits inside that block, as a byte offset from start. */
  readonly tableWithinBlock: number | null
  readonly issues: readonly MapIndexIssue[]
}

export function measureGroupExtents(rom: RomImage, profile: MapProfileDefinition): MeasuredGroups {
  const root = profile.roots.mapGroups
  const declaredCounts = new Map(profile.mapGroups.map((group) => [group.index, group.mapCount]))
  const issues: MapIndexIssue[] = []

  const fallback = (detail?: string): MeasuredGroups => {
    if (detail) issues.push({ root: root.symbol, detail })
    return {
      groups: profile.mapGroups.map((group) => ({
        index: group.index,
        count: group.mapCount,
        declared: group.mapCount,
        offset: 0
      })),
      packedBlock: null,
      tableWithinBlock: null,
      issues
    }
  }

  const located = locateRoot(rom, root)
  if (located.offset === null) return fallback()

  const tableOffset = located.offset
  const entries = root.entryCount ?? Math.floor(root.byteLength / 4)
  const space = new GbaAddressSpace(rom.size)

  const starts: { index: number; offset: RomOffset }[] = []
  for (let index = 0; index < entries; index += 1) {
    const slot = tableOffset + index * 4
    if (slot + 4 > rom.size) return fallback(`${root.symbol} runs past the end of the ROM.`)
    const offset = space.tryToOffset(rom.readU32LE(slot))
    if (offset === null) {
      return fallback(`Group ${index}'s array does not address this ROM.`)
    }
    starts.push({ index, offset })
  }

  // Address order, which is the order the generator emits them in — not group
  // order, because nothing guarantees the two agree in an edited ROM.
  const byAddress = [...starts].sort((left, right) => left.offset - right.offset)

  const groups: GroupExtent[] = []
  let packed = true
  for (const [at, entry] of byAddress.entries()) {
    const next = at + 1 < byAddress.length ? byAddress[at + 1].offset : tableOffset
    const span = next - entry.offset
    if (span <= 0 || span % 4 !== 0) {
      packed = false
      break
    }
    groups.push({
      index: entry.index,
      count: span / 4,
      declared: declaredCounts.get(entry.index) ?? span / 4,
      offset: entry.offset
    })
  }

  // The arrays must run right up to the table with nothing between them, or the
  // "ends where the next begins" rule is measuring a gap rather than an array.
  if (packed && byAddress.length > 0) {
    const first = byAddress[0].offset
    const total = groups.reduce((sum, group) => sum + group.count * 4, 0)
    if (first + total !== tableOffset) packed = false
  }

  // A plausibility bound, for the same reason `measureLayoutTableExtent` has
  // one. With a single group the packing check passes trivially — the one array
  // "ends" at the table however far away that is — so a ROM laid out differently
  // measured a group of two million maps rather than admitting it could not
  // tell. A measurement is believed only when it reproduces what the profile
  // expects or modestly exceeds it; anything else means the packing assumption
  // does not hold here, and every group falls back together.
  if (packed) {
    const implausible = groups.find(
      (group) => Math.abs(group.count - group.declared) > MAX_MEASURED_DRIFT
    )
    if (implausible) {
      return fallback(
        `Group ${implausible.index} measures ${implausible.count} maps against the ` +
          `${implausible.declared} this ROM's profile expects, which is too far apart to be a ` +
          'group somebody edited. The arrays are read as the profile describes them instead.'
      )
    }
  }

  if (!packed) {
    return fallback(
      `${root.symbol}'s arrays are not packed one after another, so a group's length cannot be ` +
        'measured from where the next one starts. The profile’s counts are used instead, and ' +
        'adding a map to this ROM is refused rather than guessed.'
    )
  }

  for (const group of groups) {
    if (group.count !== group.declared) {
      issues.push({
        root: root.symbol,
        detail: `Group ${group.index} holds ${group.count} maps, not the ${group.declared} this ROM's profile expects.`
      })
    }
  }

  const blockStart = byAddress[0].offset
  return {
    groups: groups.sort((left, right) => left.index - right.index),
    packedBlock: { start: blockStart, length: tableOffset + entries * 4 - blockStart },
    tableWithinBlock: tableOffset - blockStart,
    issues
  }
}
