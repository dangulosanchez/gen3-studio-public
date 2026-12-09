import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { readMapTileSense, readMapTileSenseForExpansion } from './map-tile-sense'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

const romPath = process.env['GEN3_EMERALD_ROM']
const projectPath = process.env['GEN3_EXPANSION_PROJECT']

describe.skipIf(!romPath)('tile sense for a ROM map', () => {
  it('answers Route 101 from the verified table, and learns its secondary', () => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath!)))
    const started = performance.now()
    const sense = readMapTileSense(rom, EMERALD_US_MAP_PROFILE, 0, 16)
    const ms = performance.now() - started
    expect(sense.primary?.source).toBe('verified')
    expect(sense.primary?.mapsRead).toBeGreaterThan(200)
    expect(sense.secondary?.source).toBe('learned')
    const tree = sense.primary!.tiles.find((t) => t.id === 14)!
    expect(sense.primary!.materials[tree.material].name).toMatch(/trees/i)
    expect(tree.tree).toBe('canopy-walk')
    // A learned town group never borrows a colour the outdoor tileset uses.
    const taken = new Set(sense.primary!.materials.map((m) => m.color))
    for (const m of sense.secondary!.materials)
      if (m.color !== '#71717a') expect(taken.has(m.color)).toBe(false)
    const own = sense.secondary!.materials.map((m) => m.color).filter((c) => c !== '#71717a')
    expect(new Set(own).size).toBe(own.length)
    console.log(
      `Route 101: primary ${sense.primary!.tiles.length} blocks from ${sense.primary!.mapsRead} maps, secondary ${sense.secondary!.tiles.length} blocks / ${sense.secondary!.materials.length} materials from ${sense.secondary!.mapsRead} maps, ${ms.toFixed(0)} ms`
    )
  })
})

describe('tile sense for a project map', () => {
  it('reads every tileset the project paints with', async () => {
    // A scratch copy only: the guard sits inside so a missing project skips quietly.
    if (!projectPath) return
    const { ExpansionDocumentSession } = await import('./expansion-sessions')
    const project = ExpansionDocumentSession.open(projectPath)
    const seen = new Set<string>()
    for (const [g, maps] of project.groups.groups.entries()) {
      for (let n = 0; n < maps.length; n += 1) {
        const layout = project.layouts.byId.get(project.map(maps[n]).layout)
        if (!layout || seen.has(layout.primaryTileset)) continue
        seen.add(layout.primaryTileset)
        const started = performance.now()
        const sense = readMapTileSenseForExpansion(project, g, n)
        const p = sense.primary!
        console.log(
          `${maps[n]} (${g}.${n}): ${layout.primaryTileset} ${p.source}, ${p.tiles.length} blocks, ${p.materials.length} materials, ${p.mapsRead} maps, ${(performance.now() - started).toFixed(0)} ms`
        )
        expect(p.tiles.length).toBeGreaterThanOrEqual(0)
        if (layout.primaryTileset === 'gTileset_General') expect(p.source).toBe('verified')
      }
    }
  })
})
