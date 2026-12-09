import { romIsCleanEmerald } from './vanilla-fixture'
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage, type RomOffset } from '@gen3/rom-core'
import {
  classifyUndeclared,
  referencesToEach,
  RomPointerScan,
  type ClassifiedReference,
  type DeclaredReference,
  type UndeclaredClassification
} from '@gen3/rom-alloc'
import {
  EMERALD_US_MAP_PROFILE,
  MAP_EVENTS_SIZE,
  mapKeyToString,
  readMapIndex
} from '@gen3/rom-maps'
import { collectScriptOperandOffsets, type ScriptOperandSurvey } from './script-operands'

/**
 * Acceptance item 12: the vanilla residue does not grow.
 *
 * The number this file exists to pin is four. Classify every `MapEvents`
 * structure in a clean Emerald and exactly four undeclared referrers survive
 * the discriminator, over three spans, and §2.5 identifies each of them as a
 * coincidence on independent evidence. It was measured and then left unguarded,
 * which is the worst state for a number to be in: a regression in any
 * declaration source — the map index, the script walk, the scan's shape —
 * moves it without anything noticing.
 *
 * A *larger* number is the failure the spec names. A smaller one is a failure
 * too, and a quieter one: it would mean the scan stopped seeing words it used
 * to see, which is the discriminator being weakened rather than the ROM being
 * cleaner.
 *
 * Opt-in via GEN3_EMERALD_ROM. The image is copyrighted and stays untracked.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

/** §2.5, measured: nineteen undeclared words, fifteen of them stored unaligned. */
const EXPECTED_UNDECLARED = 19
const EXPECTED_RESIDUE = 4
const EXPECTED_RESIDUE_SPANS = 3

interface SpanResidue {
  readonly target: RomOffset
  readonly maps: readonly string[]
  readonly classification: UndeclaredClassification
}

describe.skipIf(!romIsCleanEmerald())(
  'Undeclared referrers to MapEvents in a clean Emerald',
  () => {
    let rom: RomImage
    let operands: ScriptOperandSurvey
    let residues: SpanResidue[]
    let undeclaredTotal: number

    beforeAll(() => {
      rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
      operands = collectScriptOperandOffsets(rom, { mapProfile: EMERALD_US_MAP_PROFILE })

      // Every distinct MapEvents address in the game, with the map-header field
      // that names it declared. Distinct rather than per-map because §2.3
      // measures 518 maps sharing 507 structures, and asking about the same span
      // twice would double-count its residue.
      const space = new GbaAddressSpace(rom.size)
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const declaredByTarget = new Map<RomOffset, DeclaredReference[]>()
      const namesByTarget = new Map<RomOffset, string[]>()

      for (const map of index.maps) {
        const target = space.tryToOffset(map.header.events)
        if (target === null) continue
        const name = mapKeyToString(map.key)
        const declared = declaredByTarget.get(target) ?? []
        declared.push({ offset: map.headerOffset + 4, describedBy: `map ${name} header +0x04` })
        declaredByTarget.set(target, declared)
        namesByTarget.set(target, [...(namesByTarget.get(target) ?? []), name])
      }

      const targets = [...declaredByTarget.keys()].sort((left, right) => left - right)
      const reports = referencesToEach(
        rom,
        targets.map((target) => ({
          span: { start: target, length: MAP_EVENTS_SIZE },
          declared: declaredByTarget.get(target) as DeclaredReference[]
        })),
        { pointerScan: RomPointerScan.of(rom) }
      )

      undeclaredTotal = reports.reduce((sum, report) => sum + report.undeclared.length, 0)
      residues = reports.map((report, index) => ({
        target: targets[index] as RomOffset,
        maps: namesByTarget.get(targets[index] as RomOffset) ?? [],
        classification: classifyUndeclared(report.span, report.undeclared, {
          scriptOperandOffsets: operands.offsets
        })
      }))

      const blocked = residues.filter((entry) => !entry.classification.clear)
      console.log(
        [
          '\nItem 12 — undeclared referrers to MapEvents, clean Emerald',
          `  script operand offsets       ${operands.offsets.size} ` +
            `(${operands.pointerOperands} pointer, ${operands.wordOperands} word) ` +
            `from ${operands.blocksWalked} blocks`,
          `  distinct MapEvents spans     ${targets.length}`,
          `  undeclared words found       ${undeclaredTotal}`,
          `  spans still blocked          ${blocked.length}`,
          ...blocked.flatMap((entry) => [
            `    0x${entry.target.toString(16)} <- ${entry.maps.join(', ')}`,
            ...[...entry.classification.scriptOperands, ...entry.classification.unexplained].map(
              (reference) =>
                `      stored at 0x${reference.match.offset.toString(16)} -> ` +
                `+${reference.intoSpan}  ${reference.verdict}`
            )
          ]),
          ''
        ].join('\n')
      )
    })

    it('finds the nineteen undeclared words §2.5 measured, before classifying', () => {
      // The input to the discriminator, pinned separately from its output. If
      // this moves, the scan or the map index changed and the residue below is
      // measuring something different rather than regressing.
      expect(undeclaredTotal).toBe(EXPECTED_UNDECLARED)
    })

    it('leaves exactly the four §2.5 residue referrers, over three spans', () => {
      // Acceptance item 12. Four is the number; three is the number of structures
      // it is spread over, and both are asserted because a shift in either
      // direction means a declaration source moved.
      const residue = residues.flatMap((entry) => [
        ...entry.classification.scriptOperands,
        ...entry.classification.unexplained
      ])
      const blocked = residues.filter((entry) => !entry.classification.clear)

      expect(residue).toHaveLength(EXPECTED_RESIDUE)
      expect(blocked).toHaveLength(EXPECTED_RESIDUE_SPANS)
    })

    it('finds no undeclared script operand, which would mean a missing declaration', () => {
      // The loud half of the verdict table. A pointer stored inside a decoded
      // script command and pointing at a MapEvents structure would mean the
      // declared set is incomplete in a way nothing else here would catch.
      for (const entry of residues) {
        expect(
          entry.classification.scriptOperands,
          `0x${entry.target.toString(16)} has an undeclared script operand`
        ).toEqual([])
      }
    })

    it('dismisses fifteen unaligned words, which is what the discriminator buys', () => {
      // Without the alignment rule all nineteen block, over thirteen spans, on a
      // ROM nobody has edited. That is the measurement in §6/Q3 that turned
      // "block on anything undeclared" from a safety rule into an off switch.
      const dismissed = residues.flatMap((entry) => entry.classification.dismissed)
      const spansWithAnything = residues.filter((entry) => entry.classification.all.length > 0)

      expect(dismissed).toHaveLength(EXPECTED_UNDECLARED - EXPECTED_RESIDUE)
      expect(spansWithAnything).toHaveLength(13)
    })

    it('leaves a residue that is aligned and lands where §2.5 says it lands', () => {
      // The evidence that the four are coincidences rather than referrers, kept
      // beside the count so the count means something. Every survivor is aligned
      // — an unaligned survivor could only be a script operand, and the test
      // above proves there are none.
      const residue: ClassifiedReference[] = residues.flatMap(
        (entry) => entry.classification.unexplained
      )

      for (const reference of residue) {
        expect(reference.match.aligned).toBe(true)
        expect(reference.verdict).toBe('unexplained')
      }

      // §2.5's third line of evidence, re-measured: an aligned coincidence has no
      // pointer table around it, where a real reference site would have
      // neighbours. Counted over storage positions rather than targets, which is
      // the opposite question from the one `referrersInto` answers.
      const space = new GbaAddressSpace(rom.size)
      for (const reference of residue) {
        let neighbours = 0
        for (let at = reference.match.offset - 16; at <= reference.match.offset + 16; at += 1) {
          if (at < 0 || at + 4 > rom.size || at === reference.match.offset) continue
          if (space.tryToOffset(rom.readU32LE(at)) !== null) neighbours += 1
        }
        expect(
          neighbours,
          `0x${reference.match.offset.toString(16)} has pointer-shaped neighbours`
        ).toBe(0)
      }
    })

    it('would block thirteen spans if the discriminator were removed', () => {
      // The counterfactual, asserted rather than described. This is the number
      // §4.2 calls unusable, and it must stay visible: if it ever drops to four
      // on its own, the scan stopped seeing unaligned words and the whole
      // classifier is dead weight.
      const unfiltered = residues.filter((entry) => entry.classification.all.length > 0)

      expect(unfiltered.length).toBeGreaterThan(EXPECTED_RESIDUE_SPANS)
      expect(unfiltered).toHaveLength(13)
    })
  }
)
