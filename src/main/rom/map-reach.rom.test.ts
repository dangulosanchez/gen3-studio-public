import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import {
  EMERALD_US_MAP_PROFILE,
  REACH_MIN_AREA,
  REACH_MIN_SEALED,
  readMapIndex
} from '@gen3/rom-maps'
import { readRomReach } from './map-reach'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The reach check over every map of a clean Emerald, which has no mistakes
 * in it to find: whatever it reports that nothing reaches is a false alarm.
 * Land that needs Surf is reported too, and on retail that is true and meant
 * (the islands of the sea routes), so it is counted, not asserted away.
 *
 * ```
 * GEN3_EMERALD_ROM=<a copy of retail Emerald> \
 *   npx vitest run src/main/rom/map-reach.rom.test.ts --disable-console-intercept
 * ```
 *
 * Measured 2026-10-20 at 8/100: 17 can't-be-reached on 518 maps, two of
 * them outdoors — Route 119's 126 squares behind its waterfall (true:
 * Waterfall is not modelled) and 47 squares of level-4 rock along Mossdeep's
 * north shore beside level-3 shallows (a false alarm). The rest are inside:
 * Shoal Cave's tide rooms (66, 72, 21, 20), Cave of Origin (28), the Safari
 * Zone's Acro Bike corner (12), and sealed areas a script, a cracked floor
 * or a puzzle opens — Mt. Pyre 100, New Mauville 180 and 113, Sky Pillar
 * 241, Artisan Cave 224, a Battle Frontier room 137, Faraway Island 125,
 * Navel Rock 302 and 1,421. 79 areas on 26 maps need Surf, all islands
 * meant to be surfed to. 60 maps have nothing leading onto them and are
 * walked from their largest stretch of ground.
 */
describe.skipIf(!romPath)('reach on retail Emerald', () => {
  const rom = romPath ? RomImage.from(new Uint8Array(readFileSync(romPath))) : null
  const profile = EMERALD_US_MAP_PROFILE

  it('reports almost nothing a clean game cannot reach', () => {
    if (!rom) return
    const owner = {}
    const alarms: string[] = []
    let outdoors = 0
    let surf = 0
    let surfMaps = 0
    let maps = 0
    for (const d of readMapIndex(rom, profile).maps) {
      let report
      try {
        report = readRomReach(owner, rom, profile, d.key.group, d.key.number)
      } catch {
        continue
      }
      maps += 1
      const surfHere = report.areas.filter((a) => a.kind === 'surf').length
      surf += surfHere
      if (surfHere) surfMaps += 1
      for (const area of report.areas) {
        if (area.kind === 'surf') continue
        alarms.push(`${d.key.group}.${d.key.number} ${area.squares.length} squares`)
        if (d.key.group === 0) outdoors += 1
      }
    }
    console.log(
      `reach, ${maps} retail maps at ${REACH_MIN_AREA}/${REACH_MIN_SEALED}: ${alarms.length} can't-be-reached ` +
        `(${outdoors} outdoors), ${surf} need Surf on ${surfMaps} maps\n  ${alarms.join('\n  ')}`
    )
    expect(maps).toBe(518)
    expect(outdoors).toBeLessThanOrEqual(2)
    expect(alarms.length).toBeLessThanOrEqual(17)
  })

  it('finds nothing on Route 104, and cuts nothing off there', () => {
    if (!rom) return
    const report = readRomReach({}, rom, profile, 0, 19)
    expect(report).toEqual({
      areas: [],
      wallsCutOff: 0,
      wallsCutOffSquares: [],
      fromLargestGround: false
    })
  })
})
