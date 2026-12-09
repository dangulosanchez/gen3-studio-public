import type { DeclaredReference } from '@gen3/rom-alloc'
import type { ProjectSidecar } from './project-sidecar'

/**
 * Every place a table's address is stored, including this ROM's own.
 *
 * A profile records where the *reference build* keeps an address. Relocating
 * the table rewrites exactly those sites, which is correct for a clean image
 * and wrong for a hack that has hooked the game's code: such a hack usually
 * keeps its own copy of the address in its expanded region, and that pointer is
 * invisible to the profile.
 *
 * Measured on one real hack: `gWildMonHeaders` has thirteen literal-pool sites
 * in the reference build, and a fourteenth at 0x148CDB4 inside injected code
 * hooked from `CheckStandardWildEncounter` and `FishingWildEncounter`. Moving
 * the table while rewriting only thirteen would leave that patch reading
 * whatever came to occupy the old address — a fault that would surface days
 * later, in wild battles, with nothing to connect it back to the edit.
 *
 * So the sites a project declares are merged with the profile's here, once, and
 * every relocation uses the union.
 */
export function declaredReferencesFor(
  symbol: string,
  profileSites: readonly number[],
  sidecar: Pick<ProjectSidecar, 'extraReferences'>
): DeclaredReference[] {
  const fromProfile = profileSites.map((offset, position) => ({
    offset,
    describedBy: `${symbol} reference ${position + 1} of ${profileSites.length}`
  }))

  // Deduplicated: a project may declare a site the profile already knows, and
  // rewriting one address twice in a change set is an overlapping patch.
  const known = new Set(profileSites)
  const fromProject = sidecar.extraReferences
    .filter((entry) => entry.symbol === symbol && !known.has(entry.offset))
    .map((entry) => ({
      offset: entry.offset,
      describedBy: entry.why
        ? `${symbol} reference declared by this project — ${entry.why}`
        : `${symbol} reference declared by this project`
    }))

  return [...fromProfile, ...fromProject]
}
