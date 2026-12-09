import type { TitleScreenAssetId } from '@gen3/contracts'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { RomPointerScan, type ClaimedSpan } from '@gen3/rom-alloc'
import type { RomImage } from '@gen3/rom-core'
import { isPayloadRefusal, planOwnedPayload, type PayloadStrategy } from './owned-payload'

/** One changed compressed title resource, ready for safe placement. */
export interface TitleStreamChange {
  readonly assetId: TitleScreenAssetId
  readonly part: 'tiles' | 'tilemap'
  readonly label: string
  readonly source: {
    readonly offset: number
    readonly length: number
    readonly ownerOffsets: readonly number[]
    readonly knownNonReferenceOffsets?: readonly number[]
  }
  /** LZ10 bytes to store. */
  readonly encoded: Uint8Array
  /** The bytes the ordinary decoder must recover. */
  readonly intended: Uint8Array
  readonly decode: (rom: RomImage, offset: number) => Uint8Array
}

export interface TitleFixedChange {
  readonly assetId: TitleScreenAssetId | null
  readonly part: 'palette'
  readonly label: string
  readonly offset: number
  readonly originalLength: number
  /** Every profile-declared pointer owner; fixed writes are verified through these too. */
  readonly ownerOffsets: readonly number[]
  /** Exact, source-proven address-like coincidences excluded from the referrer veto. */
  readonly knownNonReferenceOffsets?: readonly number[]
  readonly bytes: Uint8Array
}

export interface PlannedTitleStream {
  readonly assetId: TitleScreenAssetId | null
  readonly part: 'tiles' | 'tilemap' | 'palette'
  readonly encoded: number
  readonly originalSpan: number
  readonly destinationOffset: number
  readonly strategy: PayloadStrategy | 'in-place'
}

export interface TitleStreamPlan {
  readonly changeSet: ChangeSet
  readonly streams: readonly PlannedTitleStream[]
  readonly candidate: RomImage
}

export interface TitleStreamPlanOptions {
  readonly claims: readonly ClaimedSpan[]
  readonly scriptOperandOffsets?: ReadonlySet<number>
}

/**
 * Plans every changed title stream into one atomic ChangeSet.
 *
 * `planOwnedPayload` remains the authority for both compressed placement and
 * fixed-palette ownership/referrer validation. Plans are made successively
 * against a candidate image so two growing assets cannot receive the same free
 * run, then their non-overlapping patches are folded into one reviewable
 * operation against the original ROM.
 */
export function planTitleScreenStreams(
  rom: RomImage,
  compressed: readonly TitleStreamChange[],
  fixed: readonly TitleFixedChange[],
  options: TitleStreamPlanOptions
): TitleStreamPlan {
  let working = rom
  const componentChanges: ChangeSet[] = []
  const streams: PlannedTitleStream[] = []
  const claims = [...options.claims]

  for (const stream of compressed) {
    const owners = stream.source.ownerOffsets.map((offset, index) => ({
      offset,
      describedBy: `${stream.label} pointer ${index + 1}`
    }))
    const consumer = { id: stream.label, describedBy: stream.label }
    const outcome = planOwnedPayload(
      working,
      {
        source: { start: stream.source.offset, length: stream.source.length },
        payload: stream.encoded,
        owners,
        impact: {
          consumers: [consumer],
          requestedConsumer: consumer,
          policy: owners.length > 1 ? 'accepted-shared' : 'exclusive'
        },
        decode: stream.decode,
        intended: stream.intended,
        differences: byteDifferences,
        describedBy: stream.label
      },
      {
        claimed: claims,
        scriptOperandOffsets: options.scriptOperandOffsets,
        knownNonReferenceOffsets: new Set(stream.source.knownNonReferenceOffsets ?? []),
        pointerScan: RomPointerScan.of(working)
      }
    )

    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    const plan = outcome.plan
    componentChanges.push(plan.changeSet)
    working = applyChangeSet(working, plan.changeSet)
    claims.push({ span: plan.destination, owner: `new ${stream.label}` })
    streams.push({
      assetId: stream.assetId,
      part: stream.part,
      encoded: stream.encoded.length,
      originalSpan: stream.source.length,
      destinationOffset: plan.destination.start,
      strategy: plan.strategy
    })
  }

  for (const patch of fixed) {
    if (patch.bytes.length !== patch.originalLength) {
      throw new Error(`${patch.label} must remain exactly ${patch.originalLength} bytes`)
    }

    const owners = patch.ownerOffsets.map((offset, index) => ({
      offset,
      describedBy: `${patch.label} pointer ${index + 1}`
    }))
    const consumer = { id: patch.label, describedBy: patch.label }
    const outcome = planOwnedPayload(
      working,
      {
        source: { start: patch.offset, length: patch.originalLength },
        payload: patch.bytes,
        owners,
        impact: {
          consumers: [consumer],
          requestedConsumer: consumer,
          policy: owners.length > 1 ? 'accepted-shared' : 'exclusive'
        },
        decode: (candidate, offset) => candidate.readBytes(offset, patch.originalLength),
        intended: patch.bytes,
        differences: byteDifferences,
        describedBy: patch.label
      },
      {
        claimed: claims,
        scriptOperandOffsets: options.scriptOperandOffsets,
        knownNonReferenceOffsets: new Set(patch.knownNonReferenceOffsets ?? []),
        pointerScan: RomPointerScan.of(working)
      }
    )
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)
    if (outcome.plan.strategy !== 'in-place') {
      throw new Error(`${patch.label} unexpectedly planned as a relocation`)
    }

    componentChanges.push(outcome.plan.changeSet)
    working = applyChangeSet(working, outcome.plan.changeSet)
    streams.push({
      assetId: patch.assetId,
      part: patch.part,
      encoded: patch.bytes.length,
      originalSpan: patch.originalLength,
      destinationOffset: patch.offset,
      strategy: 'in-place'
    })
  }

  if (componentChanges.length === 0) throw new Error('That leaves the title screen unchanged')

  const combined = new ChangeSetBuilder(rom, describeTitleEdit(compressed, fixed))
  for (const component of componentChanges) {
    for (const patch of component.patches) combined.patch(patch.offset, patch.after, patch.reason)
  }
  const changeSet = combined.build()
  const candidate = applyChangeSet(rom, changeSet)

  // Successive planning and the folded atomic operation must produce the same
  // image. This catches an accidental overlap or dependency before staging.
  const expected = working.exportBytes()
  const observed = candidate.exportBytes()
  if (
    expected.length !== observed.length ||
    !expected.every((byte, index) => byte === observed[index])
  ) {
    throw new Error('The atomic title-screen plan did not reproduce its verified component plans')
  }

  return { changeSet, streams, candidate }
}

function describeTitleEdit(
  compressed: readonly TitleStreamChange[],
  fixed: readonly TitleFixedChange[]
): string {
  const assets = new Set(compressed.map((stream) => stream.label))
  if (fixed.length > 0) assets.add(fixed.length === 1 ? fixed[0].label : 'title palettes')
  return assets.size === 1 ? `Edit ${[...assets][0]}` : 'Edit title screen artwork'
}

function byteDifferences(intended: Uint8Array, observed: Uint8Array): readonly string[] {
  if (intended.length !== observed.length) {
    return [`decoded length is ${observed.length} B, expected ${intended.length} B`]
  }

  for (let offset = 0; offset < intended.length; offset += 1) {
    if (intended[offset] !== observed[offset]) {
      return [
        `decoded byte 0x${offset.toString(16)} is 0x${observed[offset].toString(16)}, ` +
          `expected 0x${intended[offset].toString(16)}`
      ]
    }
  }
  return []
}
