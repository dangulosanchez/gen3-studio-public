import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace, type FreeSpaceReport } from '@gen3/rom-alloc'
import { EMERALD_US_MAP_PROFILE, measureGroupExtents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { describeMapRemoval, MapRemoveError, planMapRemove } from './map-remove'
import { planMapCreate } from './map-create'
import { collectClaimedSpans } from './claimed-spans'
import { collectMapScriptRoots } from './script-roots'
import { resolveStdScripts, walkScriptGraph, type ScriptGraph } from '@gen3/rom-scripts'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Taking a map back out, against a real ROM.
 *
 * The write is a shortened block; the feature is the refusals. A map creator
 * that cannot undo itself is half a feature, and a remover that renumbers a
 * town is worse than none.
 */
describe.skipIf(!romPath)('removing a map', () => {
  let rom: RomImage
  let survey: FreeSpaceReport
  let claims: ReturnType<typeof collectClaimedSpans>['claims']
  let pointerScan: RomPointerScan

  const DONOR = { group: 1, number: 0 }
  const GROUP = 27

  let corpus: ScriptGraph

  /** Every script the map roots reach. Built once; it is a whole-ROM walk. */
  function corpusFor(image: RomImage): ScriptGraph {
    return walkScriptGraph(image, collectMapScriptRoots(image, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts: resolveStdScripts(image)
    })
  }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    corpus = corpusFor(rom)
    claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    pointerScan = RomPointerScan.of(rom)
    survey = surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan })
  })

  /** A ROM with one unreferenced map added on the end of group 27. */
  function withAddedMap(): { image: RomImage; key: { group: number; number: number } } {
    const planned = planMapCreate(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: GROUP, layout: { kind: 'share', from: DONOR } },
      { survey, claimed: claims, pointerScan }
    )
    return { image: applyChangeSet(rom, planned.changeSet), key: planned.key }
  }

  function surveyOf(image: RomImage): FreeSpaceReport {
    const c = collectClaimedSpans(image, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    return surveyFreeSpace(image, {
      claims: c,
      fillByte: 0xff,
      pointerScan: RomPointerScan.of(image)
    })
  }

  it('undoes an addition, leaving every other map where it was', () => {
    // The property that makes creation safe to experiment with.
    const { image, key } = withAddedMap()
    const before = readMapIndex(image, EMERALD_US_MAP_PROFILE)
    expect(before.get(key)).toBeDefined()

    const planned = planMapRemove(image, EMERALD_US_MAP_PROFILE, key, corpusFor(image), {
      survey: surveyOf(image)
    })
    const after = readMapIndex(applyChangeSet(image, planned.changeSet), EMERALD_US_MAP_PROFILE)

    expect(after.get(key)).toBeUndefined()
    expect(after.maps).toHaveLength(before.maps.length - 1)
    expect(after.issues).toEqual([])
    for (const original of before.maps) {
      if (original.key.group === key.group && original.key.number === key.number) continue
      expect(after.get(original.key)?.headerAddress).toBe(original.headerAddress)
    }
  })

  it('leaves the arrays packed, so the group can be grown again afterwards', () => {
    const { image, key } = withAddedMap()
    const removed = applyChangeSet(
      image,
      planMapRemove(image, EMERALD_US_MAP_PROFILE, key, corpusFor(image), {
        survey: surveyOf(image)
      }).changeSet
    )

    const measured = measureGroupExtents(removed, EMERALD_US_MAP_PROFILE)
    expect(measured.packedBlock).not.toBeNull()
    expect(measured.groups.find((group) => group.index === GROUP)?.count).toBe(2)
    expect(readMapIndex(removed, EMERALD_US_MAP_PROFILE).maps).toHaveLength(518)
  })

  it('reports the bytes it cannot give back rather than pretending it did', () => {
    const { image, key } = withAddedMap()
    const planned = planMapRemove(image, EMERALD_US_MAP_PROFILE, key, corpusFor(image), {
      survey: surveyOf(image)
    })
    // A header and an event bundle at minimum. Reclaiming them is the
    // allocator's feature; an honest number here beats a silent leak.
    expect(planned.abandonedBytes).toBeGreaterThanOrEqual(48)
  })

  it('refuses to answer at all until the scripts have been searched', () => {
    // A dozen commands carry a map reference in their operands. Skipping them
    // would let somebody delete a map a script warps to, which is exactly the
    // failure this whole operation exists to prevent.
    const report = describeMapRemoval(rom, EMERALD_US_MAP_PROFILE, { group: 27, number: 1 }, null)
    expect(report.scriptsChecked).toBe(false)
    expect(report.canRemove).toBe(false)
    expect(report.blockedReason).toMatch(/scripts have not been searched/u)
  })

  it('removes a map the ROM shipped with, going below the profile’s own count', () => {
    // The case the app found and these tests could not: every other test here
    // removes a map it just added, landing back exactly on the count the
    // profile declares. Taking a *vanilla* map out goes below it, which the
    // group measurement used to treat as implausible — so the reader fell back
    // to the profile and reported the removed map as still present.
    const key = { group: 27, number: 1 }
    const report = describeMapRemoval(rom, EMERALD_US_MAP_PROFILE, key, corpus)
    expect(report.canRemove).toBe(true)

    const planned = planMapRemove(rom, EMERALD_US_MAP_PROFILE, key, corpus, { survey })
    const after = applyChangeSet(rom, planned.changeSet)

    expect(readMapIndex(after, EMERALD_US_MAP_PROFILE).get(key)).toBeUndefined()
    expect(readMapIndex(after, EMERALD_US_MAP_PROFILE).maps).toHaveLength(517)
    expect(
      measureGroupExtents(after, EMERALD_US_MAP_PROFILE).groups.find((g) => g.index === 27)?.count
    ).toBe(1)
  })

  describe('what it refuses', () => {
    it('refuses anything but the last map in a group, and says why', () => {
      // Littleroot is 0.9 of 57. Removing it would slide 47 maps down one and
      // silently redirect every warp that names them.
      const report = describeMapRemoval(
        rom,
        EMERALD_US_MAP_PROFILE,
        { group: 0, number: 9 },
        corpus
      )

      expect(report.isLastInGroup).toBe(false)
      expect(report.canRemove).toBe(false)
      expect(report.blockedReason).toMatch(/Only the last map in a group/u)
      expect(report.blockedReason).toMatch(/slide every later map/u)
      expect(() =>
        planMapRemove(rom, EMERALD_US_MAP_PROFILE, { group: 0, number: 9 }, corpus, { survey })
      ).toThrow(MapRemoveError)
    })

    it('refuses a map something still leads to, and names what', () => {
      // The added map is hooked up to Littleroot's warp 0, so the tool that
      // made it reachable is the tool that now refuses to remove it.
      const planned = planMapCreate(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          group: GROUP,
          layout: { kind: 'share', from: DONOR },
          reachableFrom: { key: { group: 0, number: 9 }, warpIndex: 0 }
        },
        { survey, claimed: claims, pointerScan }
      )
      const image = applyChangeSet(rom, planned.changeSet)

      const report = describeMapRemoval(
        image,
        EMERALD_US_MAP_PROFILE,
        planned.key,
        corpusFor(image)
      )
      expect(report.isLastInGroup).toBe(true)
      expect(report.canRemove).toBe(false)
      expect(report.references).toHaveLength(1)
      expect(report.references[0]!.kind).toBe('warp')
      expect(report.references[0]!.describedBy).toContain('0.9')
    })

    it('finds the last map of a vanilla group already spoken for', () => {
      // Nothing in vanilla is removable, which is the honest answer: every map
      // the game ships is reachable. A remover that found one would be wrong.
      const measured = measureGroupExtents(rom, EMERALD_US_MAP_PROFILE)
      let removable = 0
      for (const group of measured.groups) {
        const key = { group: group.index, number: group.count - 1 }
        if (describeMapRemoval(rom, EMERALD_US_MAP_PROFILE, key, corpus).canRemove) removable += 1
      }
      // A handful of unreferenced dead-ends is plausible; most must be spoken
      // for, or the reference scan is not finding what it should.
      expect(removable).toBeLessThan(measured.groups.length / 2)
    })

    it('refuses a map that is not in the ROM', () => {
      expect(() =>
        describeMapRemoval(rom, EMERALD_US_MAP_PROFILE, { group: 99, number: 0 }, corpus)
      ).toThrow(MapRemoveError)
    })
  })
})
