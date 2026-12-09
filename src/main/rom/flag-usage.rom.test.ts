import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { flagId, resolveStdScripts, variableId, walkScriptGraph } from '@gen3/rom-scripts'
import { censusSymbols, freeRuns, type SymbolCensus } from './flag-usage'
import { collectMapScriptRoots } from './script-roots'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * What every flag and variable is doing.
 *
 * The expectations below are chosen to fail loudly if any one of the three
 * sources stops being counted: a story flag proves the script walk, an NPC's
 * visibility flag proves the map-data pass, and a coord trigger proves the
 * third.
 */
describe.skipIf(!romPath)('flag and variable census', () => {
  let census: SymbolCensus
  let rom: RomImage
  let graph: ReturnType<typeof walkScriptGraph>

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    graph = walkScriptGraph(rom, collectMapScriptRoots(rom, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts: resolveStdScripts(rom)
    })
    census = censusSymbols(rom, EMERALD_US_MAP_PROFILE, graph)
  }, 300_000)

  it('walks the whole game, not a sample of it', () => {
    expect(census.mapsRead).toBe(518)
    expect(census.scriptsWalked).toBeGreaterThan(3000)
    expect(census.blocksWalked).toBeGreaterThan(3000)
  })

  it('counts a flag a script sets', () => {
    const id = flagId('FLAG_SYS_POKEMON_GET')
    expect(id).not.toBeNull()
    const record = census.flags.find((entry) => entry.id === id)
    expect(record?.uses.some((use) => use.kind === 'script')).toBe(true)
    expect(record?.grade).toBe('in-use')
  })

  it('counts a flag that only ever appears in map data', () => {
    // Object visibility flags are stored in the event record and never named by
    // a script. If the map pass regresses, this is the test that says so.
    const visibilityOnly = census.flags.filter(
      (entry) =>
        entry.uses.length > 0 && entry.uses.every((use) => use.kind === 'object-visibility')
    )
    expect(visibilityOnly.length).toBeGreaterThan(0)
  })

  it('counts a variable that only ever appears as a coord trigger', () => {
    const triggerUses = census.variables.filter((entry) =>
      entry.uses.some((use) => use.kind === 'coord-trigger')
    )
    expect(triggerUses.length).toBeGreaterThan(0)
  })

  it('counts a variable a script writes', () => {
    const id = variableId('VAR_LITTLEROOT_TOWN_STATE')
    expect(id).not.toBeNull()
    const record = census.variables.find((entry) => entry.id === id)
    expect(record?.uses.length).toBeGreaterThan(0)
  })

  it('grades an unreferenced flag by the evidence, not by the absence of it', () => {
    const declared = census.flags.filter((entry) => entry.grade === 'declared-unused')
    expect(declared.length).toBeGreaterThan(100)
    // Every one of them is named FLAG_UNUSED_* by the reference build itself.
    expect(declared.every((entry) => entry.name?.startsWith('FLAG_UNUSED'))).toBe(true)

    const named = census.flags.filter((entry) => entry.grade === 'named-unreferenced')
    // Named but unreferenced is the compiled-code case, and it is not empty:
    // FLAG_SYS_* flags are tested in C. Treating these as free would be a bug.
    expect(named.length).toBeGreaterThan(0)
    expect(named.every((entry) => entry.name !== null)).toBe(true)
  })

  it('offers contiguous runs, strongest evidence first', () => {
    const runs = freeRuns(census.flags, 'flag', 8)
    expect(runs.length).toBeGreaterThan(0)
    expect(runs[0].grade).toBe('declared-unused')
    expect(runs[0].length).toBeGreaterThanOrEqual(8)

    // Every id in the winning run really is unreferenced.
    for (let id = runs[0].start; id <= runs[0].end; id += 1) {
      expect(census.flags.find((entry) => entry.id === id)?.uses).toEqual([])
    }
  })

  it('treats a flag this project has named as spent, even with no reference', () => {
    // The sidecar is where a hack records what it called its own flags, and the
    // script viewer already merges it. A flag named there is one somebody has
    // claimed — offering it as spare is how two events end up sharing a flag.
    const spare = freeRuns(census.flags, 'flag', 1)[0]
    expect(spare).toBeDefined()
    const claimedId = spare.start

    const named = censusSymbols(rom, EMERALD_US_MAP_PROFILE, graph, {
      flagOverrides: new Map([[claimedId, 'FLAG_EXAMPLE_TOWN_INTRO']])
    })

    const record = named.flags.find((entry) => entry.id === claimedId)
    expect(record?.name).toBe('FLAG_EXAMPLE_TOWN_INTRO')
    expect(record?.grade).toBe('in-use')
    expect(record?.uses).toEqual([])

    // And it is gone from the runs, rather than merely relabelled.
    expect(
      freeRuns(named.flags, 'flag', 1).some((run) => claimedId >= run.start && claimedId <= run.end)
    ).toBe(false)
  })

  it('does not turn the reference build’s own names into claims', () => {
    // The build names nearly every id in range, `FLAG_UNUSED_0x493` included,
    // so treating "has a name" as "is spoken for" would empty the panel.
    const empty = censusSymbols(rom, EMERALD_US_MAP_PROFILE, graph, {
      flagOverrides: new Map()
    })
    expect(empty.flags.filter((entry) => entry.grade === 'declared-unused').length).toBe(
      census.flags.filter((entry) => entry.grade === 'declared-unused').length
    )
  })

  it('never offers a temporary flag as free space', () => {
    const runs = freeRuns(census.flags, 'flag', 1)
    expect(runs.every((run) => run.start >= 0x20)).toBe(true)
  })
})
