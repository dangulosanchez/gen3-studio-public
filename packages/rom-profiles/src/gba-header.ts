import { decodeAscii, RomImage } from '@gen3/rom-core'
import { ROM_IDENTITY_REGISTRY, type RomIdentityRegistry } from './rom-identity'

export interface GbaHeader {
  readonly gameTitle: string
  readonly gameCode: string
  readonly makerCode: string
  readonly revision: number
}

export interface GbaHeaderIntegrity {
  readonly checksum: {
    readonly offset: number
    readonly stored: number
    readonly computed: number
    readonly valid: boolean
  }
  readonly fixedValue: {
    readonly offset: number
    readonly stored: number
    readonly expected: number
    readonly valid: boolean
  }
}

export const GBA_HEADER_OFFSETS = {
  title: 0xa0,
  gameCode: 0xac,
  makerCode: 0xb0,
  fixedValue: 0xb2,
  mainUnitCode: 0xb3,
  deviceType: 0xb4,
  revision: 0xbc,
  checksum: 0xbd,
  inspectionEnd: 0xc0
} as const

export const GBA_HEADER_FIXED_VALUE = 0x96

export interface ProfileMatch {
  readonly id: string | null
  readonly name: string
  readonly confidence: 'unsupported' | 'header-only' | 'verified'
  readonly editable: boolean
  readonly reasons: readonly string[]
}

export function inspectGbaHeader(rom: RomImage): GbaHeader {
  return {
    gameTitle: decodeAscii(rom.readBytes(GBA_HEADER_OFFSETS.title, 12)),
    gameCode: decodeAscii(rom.readBytes(GBA_HEADER_OFFSETS.gameCode, 4)),
    makerCode: decodeAscii(rom.readBytes(GBA_HEADER_OFFSETS.makerCode, 2)),
    revision: rom.readU8(GBA_HEADER_OFFSETS.revision)
  }
}

/**
 * The GBA header complement byte covers 0xA0 through 0xBC, inclusive.
 * Keeping this calculation in the profile layer lets operations consume a
 * semantic validation result instead of knowing unexplained offsets.
 */
export function computeGbaHeaderChecksum(rom: RomImage): number {
  let checksum = 0
  for (let offset = GBA_HEADER_OFFSETS.title; offset <= GBA_HEADER_OFFSETS.revision; offset += 1) {
    checksum = (checksum - rom.readU8(offset)) & 0xff
  }
  return (checksum - 0x19) & 0xff
}

export function inspectGbaHeaderIntegrity(rom: RomImage): GbaHeaderIntegrity {
  const storedChecksum = rom.readU8(GBA_HEADER_OFFSETS.checksum)
  const computedChecksum = computeGbaHeaderChecksum(rom)
  const storedFixedValue = rom.readU8(GBA_HEADER_OFFSETS.fixedValue)

  return {
    checksum: {
      offset: GBA_HEADER_OFFSETS.checksum,
      stored: storedChecksum,
      computed: computedChecksum,
      valid: storedChecksum === computedChecksum
    },
    fixedValue: {
      offset: GBA_HEADER_OFFSETS.fixedValue,
      stored: storedFixedValue,
      expected: GBA_HEADER_FIXED_VALUE,
      valid: storedFixedValue === GBA_HEADER_FIXED_VALUE
    }
  }
}

/**
 * Decides which known ROM a cartridge header refers to.
 *
 * This is the only place that turns a header into an identity. Capability
 * packages look their data up by the returned identity id, so game code and
 * revision matching is never reimplemented per feature.
 */
export function matchRomProfile(
  header: GbaHeader,
  registry: RomIdentityRegistry = ROM_IDENTITY_REGISTRY
): ProfileMatch {
  const candidates = registry.candidatesFor(header.gameCode, header.revision)

  if (candidates.length === 0) {
    return {
      id: null,
      name: 'Unsupported or unknown ROM',
      confidence: 'unsupported',
      editable: false,
      reasons: [
        `No profile matches ${header.gameCode || 'an empty game code'} revision ${header.revision}`
      ]
    }
  }

  if (candidates.length > 1) {
    return {
      id: null,
      name: 'Ambiguous ROM',
      confidence: 'unsupported',
      editable: false,
      reasons: [
        `${candidates.length} profiles share ${header.gameCode} revision ${header.revision}: ${candidates
          .map((candidate) => candidate.id)
          .join(', ')}`,
        'A hack keeps the game code of the base it was built from, so one must be chosen explicitly.'
      ]
    }
  }

  const identity = candidates[0]

  return {
    id: identity.id,
    name: identity.name,
    confidence: 'header-only',
    editable: false,
    reasons: [
      'The GBA header matches a known candidate.',
      'Editing is unavailable because this ROM has not been verified.'
    ]
  }
}
