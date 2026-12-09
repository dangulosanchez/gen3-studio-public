import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readRegionMapSections } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { isPayloadRefusal, type OwnedPayloadOptions } from './owned-payload'
import { planRegionSectionRename } from './region-section-rename'
import { collectClaimedSpans } from './claimed-spans'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Renaming a place.
 *
 * The failure worth catching is not a bad write, it is a write that renames
 * more places than were asked for: 213 sections share 197 name pointers, and
 * eleven of them share the word UNDERWATER.
 */
describe.skipIf(!romPath)('renaming a region section', () => {
  let rom: RomImage

  function optionsFor(image: RomImage): OwnedPayloadOptions {
    const claimed = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(image)
    return {
      claimed,
      pointerScan,
      survey: surveyFreeSpace(image, { claims: claimed, fillByte: 0xff, pointerScan })
    }
  }

  beforeEach(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  })

  function sections(image: RomImage) {
    return readRegionMapSections(image, EMERALD_US_MAP_PROFILE).sections
  }

  /** A section whose name nothing else points at. */
  function soleSection(): number {
    const all = sections(rom)
    const counts = new Map<number, number>()
    all.forEach((s) => s && counts.set(s.nameAddress, (counts.get(s.nameAddress) ?? 0) + 1))
    const id = all.findIndex((s) => s && counts.get(s.nameAddress) === 1)
    expect(id).toBeGreaterThanOrEqual(0)
    return id
  }

  /** A section sharing its name with others — eleven of them, in vanilla. */
  function sharedSection(): { id: number; sharedWith: number[] } {
    const all = sections(rom)
    const byPointer = new Map<number, number[]>()
    all.forEach((s, id) => {
      if (s) byPointer.set(s.nameAddress, [...(byPointer.get(s.nameAddress) ?? []), id])
    })
    const group = [...byPointer.values()].sort((a, b) => b.length - a.length)[0]
    expect(group.length).toBeGreaterThan(1)
    return { id: group[0], sharedWith: group }
  }

  it('vanilla shares seven name pointers, one of them eleven ways', () => {
    // Pinned because it is the reason this operation has three shapes rather
    // than one. If a future profile change made this zero, the sharing paths
    // would silently stop being exercised.
    const all = sections(rom).filter(Boolean)
    const byPointer = new Map<number, number>()
    for (const s of all) byPointer.set(s!.nameAddress, (byPointer.get(s!.nameAddress) ?? 0) + 1)
    const shared = [...byPointer.values()].filter((n) => n > 1)

    expect(all.length).toBe(213)
    expect(byPointer.size).toBe(197)
    expect(shared.length).toBe(7)
    expect(Math.max(...shared)).toBe(11)
  })

  it('renames a place nothing else shares', () => {
    const id = soleSection()
    const was = sections(rom)[id]!.name

    const planned = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: 'HOME', scope: 'this-one' },
      optionsFor(rom)
    )
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const after = sections(applyChangeSet(rom, planned.renamed!.changeSet))
    expect(after[id]!.name).toBe('HOME')
    expect(after[id]!.name).not.toBe(was)
  })

  it('takes a longer name than the one it replaces', () => {
    // The string is terminated, not fixed-length, so a longer name relocates.
    const id = soleSection()
    const longer = 'A VERY LONG PLACE NAME'

    const planned = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: longer, scope: 'this-one' },
      optionsFor(rom)
    )
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
    expect(planned.renamed!.longerThanVanilla).toBe(true)

    const after = sections(applyChangeSet(rom, planned.renamed!.changeSet))
    expect(after[id]!.name).toBe(longer)
  })

  it('renaming one of eleven leaves the other ten alone', () => {
    // The whole reason the operation has a scope. In-place would have renamed
    // every piece of UNDERWATER at once.
    const { id, sharedWith } = sharedSection()
    const before = sections(rom)

    const planned = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: 'THE DEEP', scope: 'this-one' },
      optionsFor(rom)
    )
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const after = sections(applyChangeSet(rom, planned.renamed!.changeSet))
    expect(after[id]!.name).toBe('THE DEEP')
    for (const other of sharedWith) {
      if (other === id) continue
      expect(after[other]!.name).toBe(before[other]!.name)
    }
  })

  it('renames all eleven together when that is what was asked', () => {
    const { id, sharedWith } = sharedSection()

    const planned = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: 'THE DEEP', scope: 'all-sharing' },
      optionsFor(rom)
    )
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
    expect(planned.renamed!.sharedWith.length).toBe(sharedWith.length)

    const after = sections(applyChangeSet(rom, planned.renamed!.changeSet))
    for (const other of sharedWith) expect(after[other]!.name).toBe('THE DEEP')
  })

  it('leaves every unrelated place exactly as it was', () => {
    const id = soleSection()
    const before = sections(rom)

    const planned = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: 'HOME', scope: 'this-one' },
      optionsFor(rom)
    )
    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    const after = sections(applyChangeSet(rom, planned.renamed!.changeSet))
    expect(after.length).toBe(before.length)
    before.forEach((was, at) => {
      if (at === id || !was) return
      expect(after[at]!.name).toBe(was.name)
      expect(after[at]!.x).toBe(was.x)
      expect(after[at]!.width).toBe(was.width)
    })
  })

  it('refuses an empty name and a section that is not there', () => {
    const id = soleSection()
    const empty = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: id, name: '', scope: 'this-one' },
      optionsFor(rom)
    )
    expect(isPayloadRefusal(empty.outcome)).toBe(true)

    const missing = planRegionSectionRename(
      rom,
      EMERALD_US_MAP_PROFILE,
      { sectionId: 9999, name: 'HOME', scope: 'this-one' },
      optionsFor(rom)
    )
    expect(isPayloadRefusal(missing.outcome)).toBe(true)
  })
})
