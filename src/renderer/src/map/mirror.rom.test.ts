import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  layoutForMap,
  readMapIndex,
  readMapLayoutTable,
  readMetatile,
  readTilesetPair
} from '@gen3/rom-maps'
import { buildTwinTable } from './mirror'

/**
 * How many blocks of a real pair have a mirrored counterpart, and what finding
 * them costs. Littleroot (0.9) over the general primary is the pair a new
 * mapper meets first. Skips without `GEN3_EMERALD_ROM`; point it at a copy.
 */
const romPath = process.env['GEN3_EMERALD_ROM']

describe('twins on retail Emerald', () => {
  it('measures the general + Littleroot pair', () => {
    if (!romPath) return
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath)))
    const profile = EMERALD_US_MAP_PROFILE
    const header = readMapIndex(rom, profile).get({ group: 0, number: 9 })!.header
    const layout = layoutForMap(readMapLayoutTable(rom, profile), header)!
    const pair = readTilesetPair(rom, layout, profile)
    const split = profile.tileset.metatilesInPrimary
    const count = split + (pair.secondary?.metatileCount ?? 0)
    const metatileFor = (id: number): ReturnType<typeof readMetatile> => {
      const graphics = id < split ? pair.primary : pair.secondary
      return graphics ? readMetatile(rom, graphics, id < split ? id : id - split) : null
    }
    const capacities = {
      tilesInPrimary: profile.tileset.tilesInPrimary,
      palettesInPrimary: profile.tileset.palettesInPrimary
    }

    const started = performance.now()
    const table = buildTwinTable(count, metatileFor, pair, capacities)
    const elapsed = performance.now() - started

    const tally = (twins: Int32Array): { twin: number; self: number } => {
      let twin = 0
      let self = 0
      twins.forEach((other, id) => {
        if (other >= 0) twin += 1
        if (other === id) self += 1
      })
      return { twin, self }
    }
    const horizontal = tally(table.horizontal)
    const vertical = tally(table.vertical)
    console.log(
      `${count} blocks · horizontal twin ${horizontal.twin} (${horizontal.self} symmetric) · ` +
        `vertical twin ${vertical.twin} (${vertical.self} symmetric) · ${elapsed.toFixed(1)} ms`
    )
    expect(horizontal.twin).toBeGreaterThan(0)
  })
})
