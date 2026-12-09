import { expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { drumMap } from './drum-map'
it('names resolved kit keys using their nested bank, with honest unknown-key fallbacks', () => {
  const bytes = new Uint8Array(0x1000).fill(0xff),
    view = new DataView(bytes.buffer)
  bytes[0x100] = 0x80
  view.setUint32(0x104, 0x08000300, true)
  for (const key of [36, 38]) {
    const at = 0x300 + key * 12
    bytes.fill(0, at, at + 12)
    view.setUint32(at + 4, 0x08000c00, true)
  }
  const result = drumMap(RomImage.from(bytes), 0x100, 0, (bank, key) =>
    bank === 0x08000300 && key === 36 ? 'Bass drum' : null
  )
  expect(result).toEqual([
    { key: 36, label: 'Bass drum' },
    { key: 38, label: 'Key 38 · directSound' }
  ])
})
