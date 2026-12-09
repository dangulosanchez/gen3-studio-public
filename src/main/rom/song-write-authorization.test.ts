import { describe, expect, it } from 'vitest'
import { RomImage, GBA_ROM_BASE } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import { songWriteAuthorization } from './song-write-authorization'

const profile = EMERALD_US_TABLE_PROFILE
const sites = profile.anchors![profile.songDetails!.tableOffset]
function image(pointer = profile.songDetails!.tableOffset): Uint8Array {
  const bytes = new Uint8Array(0x1000000)
  const view = new DataView(bytes.buffer)
  for (const site of sites) view.setUint32(site, GBA_ROM_BASE + pointer, true)
  return bytes
}
describe('music write authorization', () => {
  it('authorizes a consistently resolved table, including a relocated one', () => {
    expect(songWriteAuthorization(RomImage.from(image()), profile)).toEqual({
      canApply: true,
      blockedReason: null
    })
    expect(songWriteAuthorization(RomImage.from(image(0x900000)), profile).canApply).toBe(true)
  })
  it('refuses a majority resolution when even one writer points elsewhere', () => {
    const bytes = image()
    new DataView(bytes.buffer).setUint32(sites[0], GBA_ROM_BASE + 0x900000, true)
    expect(songWriteAuthorization(RomImage.from(bytes), profile).canApply).toBe(false)
  })
  it('refuses missing, truncated and unaligned tables', () => {
    for (const bytes of [new Uint8Array(64), image(0xfffffc), image(0x900001)])
      expect(songWriteAuthorization(RomImage.from(bytes), profile).canApply).toBe(false)
  })
})
