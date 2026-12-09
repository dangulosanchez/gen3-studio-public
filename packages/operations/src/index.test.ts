import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { applyChangeSet, ChangeSetBuilder, OverlappingPatchError, StaleRomError } from './index'

describe('ChangeSet', () => {
  it('patches only declared bytes and preserves the rest of the structure', () => {
    const rom = RomImage.from(Uint8Array.from([10, 20, 30, 40, 50]))
    const changeSet = new ChangeSetBuilder(rom, 'Change known fields')
      .patch(1, Uint8Array.of(99), 'Update one known field')
      .patch(3, Uint8Array.of(77), 'Update another known field')
      .build()

    const updated = applyChangeSet(rom, changeSet)

    expect([...updated.exportBytes()]).toEqual([10, 99, 30, 77, 50])
    expect([...rom.exportBytes()]).toEqual([10, 20, 30, 40, 50])
    expect(changeSet.changedByteCount).toBe(2)
  })

  it('rejects overlapping patches', () => {
    const rom = RomImage.from(new Uint8Array(8))
    const builder = new ChangeSetBuilder(rom, 'Invalid overlap')
      .patch(1, Uint8Array.of(1, 2, 3), 'First patch')
      .patch(3, Uint8Array.of(4, 5), 'Second patch')

    expect(() => builder.build()).toThrow(OverlappingPatchError)
  })

  it('rejects a ChangeSet when its original-byte precondition is stale', () => {
    const original = RomImage.from(Uint8Array.from([1, 2, 3]))
    const changeSet = new ChangeSetBuilder(original, 'Change middle byte')
      .patch(1, Uint8Array.of(9), 'Test patch')
      .build()
    const externallyModified = RomImage.from(Uint8Array.from([1, 8, 3]))

    expect(() => applyChangeSet(externallyModified, changeSet)).toThrow(StaleRomError)
  })
})
