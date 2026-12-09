import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import {
  analyseCorpus,
  formatCorpusReport,
  resolveStdScripts,
  type ScriptEntryRequest
} from '@gen3/rom-scripts'
import { collectMapScriptRoots } from './script-roots'

/**
 * The structural oracle, run over every script a real Emerald image can reach.
 *
 * `rom-scripts` unit tests decode bytes the tests themselves wrote, which
 * proves the codec is self-consistent and nothing more. This is the fixture
 * that decides whether it understands the game: it walks all 518 maps for their
 * script roots, decodes everything reachable, and demands the bytes back.
 *
 * It lives here rather than in `rom-scripts` on purpose. Enumerating roots
 * needs `rom-maps`, and the two are sibling capability packages that must not
 * depend on each other. Composition belongs in main, so the corpus reporter
 * stays root-agnostic and this file supplies the map-derived roots.
 *
 * Opt-in via GEN3_EMERALD_ROM, matching the existing ROM fixtures. The image is
 * copyrighted and stays untracked.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe.skipIf(!romPath)('Gen III script corpus against a local ROM', () => {
  let rom: RomImage
  let roots: ScriptEntryRequest[]
  let report: ReturnType<typeof analyseCorpus>

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    roots = collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE)
    report = analyseCorpus(rom, roots, { stdScripts: resolveStdScripts(rom) })
    // Printed unconditionally: a passing run is the coverage evidence, and a
    // failing one needs the same numbers to be diagnosable.
    console.log('\n' + formatCorpusReport(report) + '\n')
  })

  it('resolves gStdScripts, so callstd/gotostd edges reach their target', () => {
    // Compared against the same corpus with no root supplied — `msgbox` is
    // `loadword` + `callstd`, the single most common thing a script does, so
    // this is the clearest evidence the anchor is real and not a coincidence.
    const withoutRoot = analyseCorpus(rom, roots)

    expect(report.pendingStdCalls).toBeLessThan(withoutRoot.pendingStdCalls)
    // One residual: a `callstd`/`gotostd` with index 40, well past
    // `gStdScripts`'s 11 real entries (`STD_SCRIPT_COUNT`). Honestly
    // unresolved rather than guessed at — same convention as the one
    // unknown-opcode residual below.
    expect(report.pendingStdCalls).toBe(1)
  })

  it('finds script roots across the map data', () => {
    expect(roots.length).toBeGreaterThan(1000)
    expect(report.entryPointsResolved).toBe(report.entryPointsSupplied)
  })

  it('meets no unknown opcode except where a script has no terminator', () => {
    // An unknown opcode is normally a table gap: the decoder cannot know the
    // command's length, so the walk stops and the rest of that block is
    // invisible. Emerald has exactly one place where it means something else.
    //
    // The block at 0x209A7B ends `warp; waitstate` with no `end`, because
    // control never comes back from a warp. The walk therefore runs two
    // commands into the movement data that follows and halts on its 0xFE
    // terminator. That is the walker behaving correctly on malformed-looking
    // but real data, not a definition being wrong.
    //
    // Pinned at exactly one occurrence rather than relaxed away: a genuine
    // desynchronisation from a bad operand width would push this well past 1.
    const occurrences = report.unknownOpcodes.reduce((sum, e) => sum + e.occurrences, 0)

    expect(occurrences).toBe(1)
    expect(report.unknownOpcodes[0]?.opcode).toBe(0xfe)
  })

  it('recognises every trainerbattle shape it encounters', () => {
    // The variant that mis-sizes this command desynchronises the rest of the
    // block, so an unrecognised type is the highest-severity gap in the table.
    expect(report.unknownVariants).toBe(0)
    expect(report.trainerBattleTypes.size).toBeGreaterThan(0)
  })

  it('never runs a decode past the end of the ROM', () => {
    expect(report.outOfBounds).toBe(0)
  })

  it('treats the engine string buffers as valid references, and pins the one known false positive', () => {
    // Scripts point `message` and `loadword` at gStringVar4 in EWRAM to show a
    // string built at runtime. Those are real references to a real address;
    // only a pointer into neither ROM nor work RAM is broken.
    //
    // Six residuals, newly visible now that gStdScripts resolves: `message 0`
    // inside the MSGBOX_NPC/MSGBOX_SIGN/MSGBOX_DEFAULT standard-script bodies
    // themselves — not a broken pointer. `ScrCmd_message` in the reference
    // build (src/scrcmd.c) reads the operand and, if it is NULL, falls back to
    // `ctx->data[0]` — the value a caller's own `loadword` already set. That is
    // exactly how the `msgbox` idiom's two halves communicate: the caller loads
    // the real text, the std script's `message 0` means "show what was just
    // loaded," not "show the text at address 0." The walker's resource
    // classifier does not know this convention yet — flagged as a follow-up
    // (`docs/architecture/script-model.md`), not fixed here; anchoring the
    // table root is what made it visible, but teaching every pointer-domain
    // command about its own null convention is a separate, evidence-by-command
    // piece of work.
    expect(report.brokenPointers).toBe(6)
    expect(report.workRamPointers).toBeGreaterThan(0)
  })

  it('re-encodes every decoded block byte for byte', () => {
    // The gate. If this passes, the decoder and encoder agree about every byte
    // the corpus showed them, and the eight definitions overruled against the
    // legacy table are settled in favour of the reference build.
    expect(formatCorpusReport(report)).toContain('byte-identical')
    expect(report.roundTripFailures).toEqual([])
  })

  it('exercises a substantial part of the command table', () => {
    // Not a correctness claim — a scope one. A clean run says nothing about
    // commands the corpus never reached, and this is what keeps that visible.
    expect(report.commandUsage.length).toBeGreaterThan(60)
  })

  it('reports which exercised definitions are still below verified', () => {
    // Every definition the corpus touched and round-tripped is now backed by
    // real bytes. This lists them so the table can be promoted deliberately
    // rather than by assumption.
    const names = report.unverifiedCommandsExercised.map((entry) => entry.mnemonic)
    console.log(`exercised but not yet marked verified (${names.length}): ${names.join(', ')}`)
    expect(Array.isArray(names)).toBe(true)
  })
})
