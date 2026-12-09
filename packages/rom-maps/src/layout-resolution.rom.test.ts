import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, layoutPointerAt, readMapLayoutTable } from './map-layout'
import { measureLayoutTableExtent } from './table-extents'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Two ways of resolving a layout, which must agree.
 *
 * `readMapLayoutTable` measures the table from the ROM, because creating a map
 * appends to it. `layoutPointerAt` used to bound by the count in the profile —
 * what the *reference build* had — so on a hack with two newly created layouts
 * the two disagreed: those maps drew perfectly and every operation that resized,
 * retilesetted or detached them refused with "no resolvable layout".
 */
describe.skipIf(!romPath)('resolving a map’s layout', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

  it('agrees with the table for every layout a map actually uses', () => {
    const table = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    const disagreed: string[] = []

    for (const descriptor of readMapIndex(rom, EMERALD_US_MAP_PROFILE).maps) {
      const throughTable = layoutForMap(table, descriptor.header)
      const throughPointer = layoutPointerAt(
        rom,
        EMERALD_US_MAP_PROFILE,
        descriptor.header.layoutId
      )
      if (Boolean(throughTable) !== (throughPointer !== null)) {
        disagreed.push(
          `${descriptor.key.group}.${descriptor.key.number} layout ${descriptor.header.layoutId}: ` +
            `table ${throughTable ? 'resolves' : 'null'}, pointer ${throughPointer === null ? 'null' : 'resolves'}`
        )
      }
    }

    expect(disagreed).toEqual([])
  })

  it('reaches every entry the table measures, not only the ones the profile declared', () => {
    // The bound that was wrong. A ROM whose table has grown must be readable to
    // its measured end; one that has not is unaffected.
    const extent = measureLayoutTableExtent(rom, EMERALD_US_MAP_PROFILE)
    expect(extent.entries).toBeGreaterThanOrEqual(1)
    expect(layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, extent.entries)).not.toBeNull()
    // And stops there: one past the end is still nothing.
    expect(layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, extent.entries + 1)).toBeNull()
    expect(layoutPointerAt(rom, EMERALD_US_MAP_PROFILE, 0)).toBeNull()
  })
})
