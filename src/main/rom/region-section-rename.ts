import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { BinaryWriter, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  locateRoot,
  readRegionMapSections,
  REGION_MAP_SECTION_SIZE,
  type MapProfileDefinition,
  type RegionMapSectionTable
} from '@gen3/rom-maps'
import { encodeGen3Text } from '@gen3/rom-text'
import {
  AllocationSession,
  isRefusal,
  surveyFreeSpace,
  type DeclaredReference
} from '@gen3/rom-alloc'
import {
  planOwnedPayload,
  type Consumer,
  type OwnedPayloadOptions,
  type PayloadOutcome,
  type PayloadRefusalReason
} from './owned-payload'

/**
 * Renaming a place.
 *
 * A curious hole: `previewRegionSectionEdit` has always moved a section's
 * rectangle around the region map and never been able to change what it is
 * called. For a tool built partly for story rewrites, "turn Littleroot Town
 * into somewhere else" is close to the first thing anybody would try.
 *
 * ```c
 * struct RegionMapLocation { u8 x; u8 y; u8 width; u8 height; const u8 *name; };
 * ```
 *
 * The name is a **pointer to encoded text**, so a longer name is a relocation
 * rather than an in-place write, and the reader already produces a `nameSource`
 * with `{XX}` escapes that round-trips through `encodeGen3Text`.
 *
 * ## Sharing, which is not hypothetical here
 *
 * Measured against a real Emerald: 213 sections, **197 distinct name pointers,
 * and 7 shared** — one of them by **eleven** sections at once, every piece of
 * UNDERWATER. Renaming that string in place renames all eleven.
 *
 * So there are three shapes, and the caller chooses between the last two:
 *
 * - **Not shared** — replace the string. In place when the new name fits,
 *   relocated when it does not.
 * - **Shared, rename them all** — the same replace, with every sharing entry
 *   declared as an owner so none is left reading the old text.
 * - **Shared, rename only this one** — a fresh string, and one pointer moved.
 *   Not a replacement at all, so it does not go through `planOwnedPayload`,
 *   which would have nothing to report on.
 */

/** Where the `name` pointer sits inside a `RegionMapLocation`. */
const SECTION_NAME_POINTER_OFFSET = 4

/**
 * The longest name vanilla uses is `EVER GRANDE CITY`, at 16 characters.
 *
 * Not a hard limit in the data — the string is terminated, not fixed — but the
 * region map and the map-name popup both draw it in a fixed box, so a much
 * longer name is a name that gets clipped on screen rather than one that breaks
 * anything.
 */
export const LONGEST_VANILLA_SECTION_NAME = 16

export type SectionRenameScope = 'this-one' | 'all-sharing'

export interface RegionSectionRenameRequest {
  readonly sectionId: number
  /** Lossless form, matching `nameSource`, so `{XX}` escapes survive. */
  readonly name: string
  /** What to do when other sections share this name's storage. */
  readonly scope: SectionRenameScope
}

export interface RenamedSection {
  readonly changeSet: ChangeSet
  /** Section ids that share this name's storage, this one included. */
  readonly sharedWith: readonly number[]
  /** True when the new name is longer than anything vanilla draws. */
  readonly longerThanVanilla: boolean
}

export interface RegionSectionRenameOutcome {
  readonly outcome: PayloadOutcome<RegionMapSectionTable>
  readonly renamed: RenamedSection | null
}

function fail(reason: PayloadRefusalReason, detail: string): RegionSectionRenameOutcome {
  return { outcome: { refusal: { reason, detail, consumers: [] } }, renamed: null }
}

export function planRegionSectionRename(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: RegionSectionRenameRequest,
  options: OwnedPayloadOptions
): RegionSectionRenameOutcome {
  const space = new GbaAddressSpace(rom.size)
  const before = readRegionMapSections(rom, profile)
  const section = before.sections[request.sectionId]
  if (!section) {
    return fail('out-of-bounds', `There is no region section ${request.sectionId} to rename.`)
  }
  if (request.name.length === 0) {
    return fail('out-of-bounds', 'A place needs a name. Deleting one would leave a blank label.')
  }

  const located = locateRoot(rom, profile.roots.regionMapEntries)
  const tableOffset = located.offset
  if (tableOffset === null) {
    return fail('out-of-bounds', 'The region section table could not be located.')
  }
  const stride = profile.roots.regionMapEntries.entryStride ?? REGION_MAP_SECTION_SIZE

  let payload: Uint8Array
  try {
    payload = encodeGen3Text(request.name)
  } catch (error) {
    return fail('out-of-bounds', `That name cannot be encoded: ${(error as Error).message}`)
  }

  const nameOffset = space.tryToOffset(section.nameAddress)
  if (nameOffset === null) {
    return fail('out-of-bounds', 'That section’s name does not address this ROM.')
  }

  // Every section pointing at the same bytes. Not an edge case: eleven sections
  // share the word UNDERWATER in an untouched Emerald.
  const sharing: number[] = []
  before.sections.forEach((candidate, id) => {
    if (candidate && candidate.nameAddress === section.nameAddress) sharing.push(id)
  })

  const longerThanVanilla = request.name.length > LONGEST_VANILLA_SECTION_NAME
  const existingLength = encodeGen3Text(section.nameSource).length

  if (sharing.length > 1 && request.scope === 'this-one') {
    return renameOnlyThisOne(rom, profile, request, options, {
      payload,
      entryOffset: tableOffset + request.sectionId * stride,
      sharing,
      longerThanVanilla
    })
  }

  // Replacing the string itself: one owner when nothing shares it, and every
  // sharing entry when the caller asked to rename them together — otherwise
  // the ones left behind would keep reading text that is no longer there.
  const owners: DeclaredReference[] = sharing.map((id) => ({
    offset: tableOffset + id * stride + SECTION_NAME_POINTER_OFFSET,
    describedBy: `region section ${id} name pointer`
  }))

  const consumers: Consumer[] = sharing.map((id) => ({
    id: String(id),
    describedBy: `${before.sections[id]?.name ?? `section ${id}`}`
  }))
  const requestedConsumer =
    consumers.find((consumer) => consumer.id === String(request.sectionId)) ?? consumers[0]

  const outcome = planOwnedPayload<RegionMapSectionTable>(
    rom,
    {
      source: { start: nameOffset, length: existingLength },
      payload,
      owners,
      impact: {
        consumers,
        requestedConsumer,
        policy: sharing.length > 1 ? 'accepted-shared' : 'exclusive'
      },
      decode: (image) => readRegionMapSections(image, profile),
      intended: before,
      differences: (intended, observed) => {
        const problems: string[] = []
        const now = observed.sections[request.sectionId]
        if (!now) {
          problems.push(`section ${request.sectionId} no longer reads`)
        } else if (now.nameSource !== request.name) {
          problems.push(`section ${request.sectionId} reads back as "${now.name}"`)
        }
        // Every section that did *not* share this string must be untouched: the
        // region map is one table and a stray write renames somewhere else.
        intended.sections.forEach((was, id) => {
          if (!was || sharing.includes(id)) return
          const then = observed.sections[id]
          if (then && then.name !== was.name) {
            problems.push(`section ${id} changed from "${was.name}" to "${then.name}"`)
          }
        })
        for (const issue of observed.issues) problems.push(issue.detail)
        return problems
      },
      describedBy: `the name of ${section.name}`
    },
    { ...options, alignment: options.alignment ?? 1 }
  )

  if ('refusal' in outcome) return { outcome, renamed: null }
  return {
    outcome,
    renamed: { changeSet: outcome.plan.changeSet, sharedWith: sharing, longerThanVanilla }
  }
}

/**
 * Giving one section a name of its own.
 *
 * The detach shape rather than the replace shape: nothing is being replaced, so
 * `planOwnedPayload` has no source span to report on and would correctly refuse.
 * A fresh string is allocated and exactly one pointer moves; the shared text
 * stays exactly where it is for everyone still reading it.
 */
function renameOnlyThisOne(
  rom: RomImage,
  profile: MapProfileDefinition,
  request: RegionSectionRenameRequest,
  options: OwnedPayloadOptions,
  context: {
    readonly payload: Uint8Array
    readonly entryOffset: number
    readonly sharing: readonly number[]
    readonly longerThanVanilla: boolean
  }
): RegionSectionRenameOutcome {
  const space = new GbaAddressSpace(rom.size)
  const survey =
    options.survey ??
    surveyFreeSpace(rom, {
      claims: options.claimed,
      fillByte: options.fillByte ?? 0xff,
      pointerScan: options.pointerScan
    })

  const proposal = new AllocationSession(survey, { minOffset: options.minOffset }).propose(
    context.payload.length,
    1,
    `Name for region section ${request.sectionId}`
  )
  if (isRefusal(proposal)) {
    return fail('no-space', `No room for the new name: ${proposal.refusal.detail}.`)
  }

  const at = proposal.allocation.span.start
  const builder = new ChangeSetBuilder(rom, `Rename region section ${request.sectionId}`)
  builder.patch(at, context.payload, `The name "${request.name}"`)
  builder.patch(
    context.entryOffset + SECTION_NAME_POINTER_OFFSET,
    new BinaryWriter(4).u32(space.toPointer(at)).toBytes(),
    `Point section ${request.sectionId} at its own name`
  )

  let changeSet: ChangeSet
  let candidate: RomImage
  try {
    changeSet = builder.build()
    candidate = applyChangeSet(rom, changeSet)
  } catch (error) {
    return fail('verification-failed', (error as Error).message)
  }

  const observed = readRegionMapSections(candidate, profile)
  const now = observed.sections[request.sectionId]
  if (!now || now.nameSource !== request.name) {
    return fail(
      'verification-failed',
      `The section reads back as "${now?.name ?? 'unreadable'}", not "${request.name}".`
    )
  }
  // The whole point of this shape: everyone else keeps the old name.
  const before = readRegionMapSections(rom, profile)
  for (const id of context.sharing) {
    if (id === request.sectionId) continue
    if (observed.sections[id]?.name !== before.sections[id]?.name) {
      return fail('verification-failed', `Renaming one section also renamed section ${id}.`)
    }
  }

  return {
    outcome: {
      plan: {
        changeSet,
        authorization: { canApply: true, blockedReason: null },
        strategy: 'relocated',
        source: { start: at, length: 0 },
        destination: { start: at, length: context.payload.length },
        observed,
        impact: {
          consumers: [],
          requestedConsumer: { id: String(request.sectionId), describedBy: 'this place' },
          policy: 'exclusive'
        },
        references: { declared: [], undeclared: [], mismatched: [] },
        classification: { clear: true, undeclared: [] }
      } as unknown as PayloadOutcome<RegionMapSectionTable> extends { plan: infer P } ? P : never
    },
    renamed: {
      changeSet,
      sharedWith: context.sharing,
      longerThanVanilla: context.longerThanVanilla
    }
  }
}
