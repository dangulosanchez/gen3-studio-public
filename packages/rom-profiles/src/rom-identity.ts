/**
 * Where structural addresses for a ROM come from.
 *
 * Symbol names are refactored over time, so the exact commit matters as much as
 * the URL.
 */
export interface SymbolProvenance {
  readonly source: string
  readonly commit: string
  readonly retrieved: string
}

/**
 * One known ROM image.
 *
 * This is the single answer to "which ROM is this". Capability packages such as
 * map roots or entity tables reference an identity rather than restating a game
 * code, revision, or provenance of their own — two descriptions of the same ROM
 * eventually disagree, and the disagreement is silent.
 */
export interface RomIdentity {
  readonly id: string
  readonly name: string
  readonly gameCode: string
  readonly revision: number
  /** SHA-1 of the clean image, or null when no hash has been verified yet. */
  readonly sha1: string | null
  readonly expectedRomSize: number | null
  /** Null until structural addresses have been sourced for this ROM. */
  readonly provenance: SymbolProvenance | null
}

export class UnknownRomIdentityError extends Error {
  constructor(id: string) {
    super(`No ROM identity is registered under ${id}`)
    this.name = 'UnknownRomIdentityError'
  }
}

export class DuplicateRomIdentityError extends Error {
  constructor(id: string) {
    super(`ROM identity ${id} is registered twice`)
    this.name = 'DuplicateRomIdentityError'
  }
}

export class RomIdentityRegistry {
  readonly #byId: ReadonlyMap<string, RomIdentity>
  readonly #byHeader: ReadonlyMap<string, readonly RomIdentity[]>

  constructor(identities: readonly RomIdentity[]) {
    const byId = new Map<string, RomIdentity>()
    const byHeader = new Map<string, RomIdentity[]>()

    for (const identity of identities) {
      if (byId.has(identity.id)) throw new DuplicateRomIdentityError(identity.id)
      byId.set(identity.id, identity)

      const key = headerKey(identity.gameCode, identity.revision)
      const matches = byHeader.get(key) ?? []
      matches.push(identity)
      byHeader.set(key, matches)
    }

    this.#byId = byId
    this.#byHeader = byHeader
  }

  get(id: string): RomIdentity | undefined {
    return this.#byId.get(id)
  }

  require(id: string): RomIdentity {
    const identity = this.#byId.get(id)
    if (!identity) throw new UnknownRomIdentityError(id)
    return identity
  }

  all(): readonly RomIdentity[] {
    return [...this.#byId.values()]
  }

  /**
   * Identities a cartridge header could refer to.
   *
   * More than one is possible: a hack that relocates its tables keeps the game
   * code of the base it was built from, so the header alone cannot separate
   * them. Resolving that ambiguity is the caller's problem, not each capability
   * package's.
   */
  candidatesFor(gameCode: string, revision: number): readonly RomIdentity[] {
    return this.#byHeader.get(headerKey(gameCode, revision)) ?? []
  }
}

function headerKey(gameCode: string, revision: number): string {
  return `${gameCode}:${revision}`
}

export const EMERALD_US_IDENTITY: RomIdentity = {
  id: 'emerald-us-1.0',
  name: 'Pokémon Emerald (US, revision 0)',
  gameCode: 'BPEE',
  revision: 0,
  // Recorded by pret/pokeemerald as rom.sha1, the hash its matching build must
  // reproduce. Same value published by No-Intro for Emerald (USA, Europe).
  sha1: 'f3ae088181bf583e55daf962a92bb46f4f1d07b7',
  expectedRomSize: 0x0100_0000,
  provenance: {
    source: 'https://github.com/pret/pokeemerald/tree/symbols — pokeemerald.sym',
    commit: '9acaa0b2f60d835dcaac9feb554583c0b766c3f4',
    retrieved: '2026-08-09'
  }
}

const HEADER_ONLY_IDENTITIES: readonly RomIdentity[] = [
  {
    id: 'firered-us-1.0',
    name: 'Pokémon FireRed (US, revision 0)',
    gameCode: 'BPRE',
    revision: 0,
    sha1: null,
    expectedRomSize: null,
    provenance: null
  },
  {
    id: 'ruby-us-1.0',
    name: 'Pokémon Ruby (US, revision 0)',
    gameCode: 'AXVE',
    revision: 0,
    sha1: null,
    expectedRomSize: null,
    provenance: null
  },
  {
    id: 'sapphire-us-1.0',
    name: 'Pokémon Sapphire (US, revision 0)',
    gameCode: 'AXPE',
    revision: 0,
    sha1: null,
    expectedRomSize: null,
    provenance: null
  }
]

export const ROM_IDENTITY_REGISTRY = new RomIdentityRegistry([
  EMERALD_US_IDENTITY,
  ...HEADER_ONLY_IDENTITIES
])
