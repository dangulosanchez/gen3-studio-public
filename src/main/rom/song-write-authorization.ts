import { GBA_ROM_BASE, type RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import type { TableProfileDefinition } from '@gen3/rom-tables'
import { SONG_ENTRY_SIZE } from '@gen3/rom-audio'

/**
 * Header identity chooses a profile; it cannot authorize a music write itself.
 * Require every recorded song-table pointer to agree, including relocated tables.
 * Callers still validate the destination, surveyed allocation and exact candidate.
 */
export function songWriteAuthorization(
  image: RomImage,
  profile: TableProfileDefinition
): { readonly canApply: boolean; readonly blockedReason: string | null } {
  const details = profile.songDetails
  const sites = details ? profile.anchors?.[details.tableOffset] : undefined
  const refuse = (reason: string): { canApply: false; blockedReason: string } => ({
    canApply: false,
    blockedReason: reason
  })
  if (!details || !sites?.length) return refuse('This profile has no verified song-table anchors.')
  const { resolved } = resolveTableAnchor(image, {
    symbol: 'gSongTable',
    baselineAddress: GBA_ROM_BASE + details.tableOffset,
    referenceSites: sites
  })
  if (!resolved || resolved.agreeingSites !== sites.length) {
    return refuse(
      'The song-table pointers are missing or disagree. Music writes need a consistently resolved table.'
    )
  }
  if (
    resolved.offset % 4 !== 0 ||
    resolved.offset + details.slotCount * SONG_ENTRY_SIZE > image.size
  ) {
    return refuse('The resolved song table does not fit inside this ROM.')
  }
  return { canApply: true, blockedReason: null }
}
