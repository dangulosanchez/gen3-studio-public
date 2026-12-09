import { describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { applyChangeSet, ChangeSetBuilder, invertChangeSet, StaleRomError } from './index'

/**
 * Undo, built out of the bytes a ChangeSet already carries.
 *
 * Every patch records what it replaced, because the precondition check needs
 * it. That makes the inverse exact rather than reconstructed, and it means undo
 * inherits the same staleness protection as any other write.
 */

function rom(bytes: Record<number, number> = {}): RomImage {
  const buffer = new Uint8Array(0x100)
  for (const [offset, value] of Object.entries(bytes)) buffer[Number(offset)] = value
  return RomImage.from(buffer)
}

describe('invertChangeSet', () => {
  it('restores every byte the original changed', () => {
    const source = rom({ 0x10: 0xaa, 0x11: 0xbb, 0x40: 0x01 })
    const forward = new ChangeSetBuilder(source, 'Paint')
      .patch(0x10, Uint8Array.of(0x11, 0x22), 'two bytes')
      .patch(0x40, Uint8Array.of(0x09), 'one byte')
      .build()

    const painted = applyChangeSet(source, forward)
    const restored = applyChangeSet(painted, invertChangeSet(forward, 'Paint'))

    expect([...restored.exportBytes()]).toEqual([...source.exportBytes()])
  })

  it('leaves the ROM it inverts untouched', () => {
    const source = rom({ 0x10: 0xaa })
    const forward = new ChangeSetBuilder(source, 'Paint')
      .patch(0x10, Uint8Array.of(0x11), 'one byte')
      .build()
    const painted = applyChangeSet(source, forward)

    invertChangeSet(forward, 'Paint')

    expect(painted.readU8(0x10)).toBe(0x11)
  })

  it('gets its own id, so it can be staged alongside the original', () => {
    const forward = new ChangeSetBuilder(rom(), 'Paint').patch(0x10, Uint8Array.of(1), 'x').build()

    expect(invertChangeSet(forward, 'Paint').id).not.toBe(forward.id)
  })

  it('keeps the byte count, because it rewrites exactly the same span', () => {
    const forward = new ChangeSetBuilder(rom(), 'Paint')
      .patch(0x10, Uint8Array.of(1, 2, 3), 'x')
      .build()

    expect(invertChangeSet(forward, 'Paint').changedByteCount).toBe(forward.changedByteCount)
  })

  it('refuses when the bytes it would restore have since moved', () => {
    // Undo is not a blind rewrite. If something else changed those bytes after
    // the original was applied, putting the old ones back would silently
    // discard that later work, so the precondition must reject it.
    const source = rom({ 0x10: 0xaa })
    const forward = new ChangeSetBuilder(source, 'Paint')
      .patch(0x10, Uint8Array.of(0x11), 'one byte')
      .build()
    const painted = applyChangeSet(source, forward)

    const later = new ChangeSetBuilder(painted, 'Something else')
      .patch(0x10, Uint8Array.of(0x99), 'overwrite')
      .build()
    const moved = applyChangeSet(painted, later)

    expect(() => applyChangeSet(moved, invertChangeSet(forward, 'Paint'))).toThrow(StaleRomError)
  })

  it('inverts an inverse back to the original change', () => {
    const source = rom({ 0x10: 0xaa })
    const forward = new ChangeSetBuilder(source, 'Paint')
      .patch(0x10, Uint8Array.of(0x11), 'one byte')
      .build()

    const redo = invertChangeSet(invertChangeSet(forward, 'Undo'), 'Redo')
    const painted = applyChangeSet(source, redo)

    expect(painted.readU8(0x10)).toBe(0x11)
  })
})
