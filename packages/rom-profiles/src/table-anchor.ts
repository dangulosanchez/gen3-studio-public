import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'

/**
 * Where a table's address is stored, rather than what that address is.
 *
 * The GBA cannot encode a 32-bit constant in an instruction, so the compiler
 * parks each table address in a literal pool near the code that uses it. Those
 * pool words are what a repointing tool rewrites when it relocates a table.
 *
 * Recording the pool offsets instead of the table address means a profile keeps
 * working when a hack moves the table: the only thing hardcoded is where the
 * pointer lives, and that does not move as long as the ROM's code is not
 * recompiled.
 */
export interface TableAnchor {
  readonly symbol: string
  /**
   * The address these sites hold in the reference build.
   *
   * Used to report whether a ROM has relocated the table, and to find the sites
   * in the first place. Never used to read the table.
   */
  readonly baselineAddress: GbaPointer
  /** ROM offsets of the literal-pool words holding this table's address. */
  readonly referenceSites: readonly RomOffset[]
}

export interface ResolvedAnchor {
  readonly symbol: string
  readonly address: GbaPointer
  readonly offset: RomOffset
  /** True when this ROM points somewhere other than the reference build did. */
  readonly relocated: boolean
  readonly agreeingSites: number
  readonly totalSites: number
}

export interface AnchorIssue {
  readonly symbol: string
  readonly detail: string
}

export interface AnchorResolution {
  readonly resolved: ResolvedAnchor | null
  readonly issues: readonly AnchorIssue[]
  readonly warnings: readonly AnchorIssue[]
}

/**
 * Reads a table's current address out of the ROM.
 *
 * Every reference site is read and the sites vote. Unanimity is the normal
 * result, because a repointing tool rewrites all of them together. A split vote
 * means either a partially applied repoint or a site that was never a real
 * reference, and both are worth surfacing rather than silently picking one.
 */
export function resolveTableAnchor(rom: RomImage, anchor: TableAnchor): AnchorResolution {
  const issues: AnchorIssue[] = []
  const warnings: AnchorIssue[] = []
  const space = new GbaAddressSpace(rom.size)

  if (anchor.referenceSites.length === 0) {
    issues.push({ symbol: anchor.symbol, detail: 'No reference sites are recorded for this table' })
    return { resolved: null, issues, warnings }
  }

  const votes = new Map<number, RomOffset[]>()

  for (const site of anchor.referenceSites) {
    if (site < 0 || site + 4 > rom.size) {
      warnings.push({
        symbol: anchor.symbol,
        detail: `Reference site 0x${site.toString(16)} is outside this ROM`
      })
      continue
    }

    const value = rom.readU32LE(site)
    const sites = votes.get(value) ?? []
    sites.push(site)
    votes.set(value, sites)
  }

  const ranked = [...votes.entries()].sort((left, right) => right[1].length - left[1].length)
  const counted = ranked.reduce((total, [, sites]) => total + sites.length, 0)

  if (ranked.length === 0) {
    issues.push({ symbol: anchor.symbol, detail: 'No reference site could be read' })
    return { resolved: null, issues, warnings }
  }

  const [address, agreeing] = ranked[0]

  if (ranked.length > 1) {
    const dissent = ranked
      .slice(1)
      .map(([value, sites]) => `0x${value.toString(16)} at ${sites.length} site(s)`)
      .join(', ')
    warnings.push({
      symbol: anchor.symbol,
      detail: `Reference sites disagree: ${agreeing.length} say 0x${address.toString(16)}, but ${dissent}`
    })
  }

  if (agreeing.length * 2 <= counted) {
    issues.push({
      symbol: anchor.symbol,
      detail: 'No address holds a majority of the reference sites'
    })
    return { resolved: null, issues, warnings }
  }

  const offset = space.tryToOffset(address)
  if (offset === null) {
    issues.push({
      symbol: anchor.symbol,
      detail: `Reference sites point at 0x${address.toString(16)}, which is not inside this ROM`
    })
    return { resolved: null, issues, warnings }
  }

  return {
    resolved: {
      symbol: anchor.symbol,
      address,
      offset,
      relocated: address !== anchor.baselineAddress,
      agreeingSites: agreeing.length,
      totalSites: counted
    },
    issues,
    warnings
  }
}
