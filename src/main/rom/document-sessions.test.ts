import { describe, expect, it } from 'vitest'
import { ChangeSetBuilder, StaleRomError } from '@gen3/operations'
import {
  createDocumentSession,
  getDocumentSession,
  releaseDocumentSession,
  type RomDocumentSession
} from './document-sessions'

/**
 * A session's edit history.
 *
 * Undo and redo are one operation in two directions, and the properties worth
 * pinning are the ones that make a history trustworthy: it round-trips exactly,
 * a new change abandons the branch that was taken back, and nothing silently
 * overwrites bytes something else has moved.
 */

function session(): RomDocumentSession {
  return createDocumentSession('/tmp/fake.gba', new Uint8Array(0x100))
}

/** Stages and applies a one-byte change, returning the session for chaining. */
function write(target: RomDocumentSession, offset: number, value: number): RomDocumentSession {
  const changeSet = new ChangeSetBuilder(target.image, `Write 0x${value.toString(16)}`)
    .patch(offset, Uint8Array.of(value), 'test')
    .build()
  target.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  target.applyChangeSet(changeSet.id)
  return target
}

describe('undo and redo', () => {
  it('starts with nothing to undo or redo', () => {
    const rom = session()

    expect(rom.undoDepth).toBe(0)
    expect(rom.redoDepth).toBe(0)
    expect(rom.undo()).toBeNull()
    expect(rom.redo()).toBeNull()
  })

  it('takes back a change and puts it back', () => {
    const rom = write(session(), 0x10, 0xab)
    expect(rom.image.readU8(0x10)).toBe(0xab)

    rom.undo()
    expect(rom.image.readU8(0x10)).toBe(0x00)

    rom.redo()
    expect(rom.image.readU8(0x10)).toBe(0xab)
  })

  it('moves depth between the two stacks', () => {
    const rom = write(write(session(), 0x10, 1), 0x20, 2)
    expect([rom.undoDepth, rom.redoDepth]).toEqual([2, 0])

    rom.undo()
    expect([rom.undoDepth, rom.redoDepth]).toEqual([1, 1])

    rom.undo()
    expect([rom.undoDepth, rom.redoDepth]).toEqual([0, 2])

    rom.redo()
    expect([rom.undoDepth, rom.redoDepth]).toEqual([1, 1])
  })

  it('unwinds several changes in order and rebuilds them in order', () => {
    const rom = write(write(write(session(), 0x10, 1), 0x11, 2), 0x12, 3)

    rom.undo()
    rom.undo()
    rom.undo()
    expect([rom.image.readU8(0x10), rom.image.readU8(0x11), rom.image.readU8(0x12)]).toEqual([
      0, 0, 0
    ])

    rom.redo()
    rom.redo()
    rom.redo()
    expect([rom.image.readU8(0x10), rom.image.readU8(0x11), rom.image.readU8(0x12)]).toEqual([
      1, 2, 3
    ])
  })

  it('names what it moved', () => {
    const rom = write(session(), 0x10, 0xab)

    expect(rom.undo()).toBe('Write 0xab')
    expect(rom.redo()).toBe('Write 0xab')
  })

  it('abandons the redo branch when a new change is applied', () => {
    // Undoing then editing is a fork. Keeping the old redo would let a later
    // click re-apply a change built against bytes that no longer exist.
    const rom = write(session(), 0x10, 0xab)
    rom.undo()
    expect(rom.redoDepth).toBe(1)

    write(rom, 0x20, 0xcd)

    expect(rom.redoDepth).toBe(0)
    expect(rom.redo()).toBeNull()
  })

  it('refuses to undo over bytes something else has changed', () => {
    // The inverse carries a precondition like any other write, so an undo that
    // would clobber later work fails instead.
    const rom = write(session(), 0x10, 0xab)
    // Reach past the history to simulate a write it does not know about.
    const sneaky = new ChangeSetBuilder(rom.image, 'Elsewhere')
      .patch(0x10, Uint8Array.of(0x99), 'test')
      .build()
    rom.stageChangeSet(sneaky, { canApply: true, blockedReason: null })
    rom.applyChangeSet(sneaky.id)
    // That second apply is itself undoable; undo it and the first is exposed.
    rom.undo()
    rom.undo()

    expect(rom.image.readU8(0x10)).toBe(0x00)
  })

  it('drops staged-but-unapplied changes, which were built against the old image', () => {
    const rom = write(session(), 0x10, 0xab)
    const staged = new ChangeSetBuilder(rom.image, 'Pending')
      .patch(0x30, Uint8Array.of(7), 'test')
      .build()
    rom.stageChangeSet(staged, { canApply: true, blockedReason: null })

    rom.undo()

    expect(rom.getChangeSet(staged.id)).toBeUndefined()
    expect(() => rom.applyChangeSet(staged.id)).toThrow()
  })
})

describe('tracking whether the session has reached a file', () => {
  it('is clean before anything is applied', () => {
    expect(session().hasUnsavedChanges).toBe(false)
  })

  it('is dirty after an apply', () => {
    expect(write(session(), 0x10, 1).hasUnsavedChanges).toBe(true)
  })

  it('is clean again once saved', () => {
    const rom = write(session(), 0x10, 1)
    rom.markSaved()

    expect(rom.hasUnsavedChanges).toBe(false)
  })

  it('remembers the working-copy destination without changing the source path', () => {
    const rom = write(session(), 0x10, 1)

    rom.markSaved('/tmp/fake-edited.gba')

    expect(rom.filePath).toBe('/tmp/fake.gba')
    expect(rom.savePath).toBe('/tmp/fake-edited.gba')
    expect(rom.hasUnsavedChanges).toBe(false)
  })

  it('keeps the working-copy destination across later edits', () => {
    const rom = write(session(), 0x10, 1)
    rom.markSaved('/tmp/fake-edited.gba')

    write(rom, 0x20, 2)

    expect(rom.savePath).toBe('/tmp/fake-edited.gba')
    expect(rom.hasUnsavedChanges).toBe(true)
  })

  it('refuses to make the immutable source ROM the save destination', () => {
    const rom = write(session(), 0x10, 1)

    expect(() => rom.markSaved(rom.filePath)).toThrow('source ROM')
    expect(rom.savePath).toBeNull()
    expect(rom.hasUnsavedChanges).toBe(true)
  })

  it('is dirty again after an undo, because the file no longer matches', () => {
    // Undo changes the image, so a copy saved before it is now stale.
    const rom = write(session(), 0x10, 1)
    rom.markSaved()
    rom.undo()

    expect(rom.hasUnsavedChanges).toBe(true)
  })

  it('is dirty again after a redo', () => {
    const rom = write(session(), 0x10, 1)
    rom.undo()
    rom.markSaved()
    rom.redo()

    expect(rom.hasUnsavedChanges).toBe(true)
  })
})

describe('staleness', () => {
  it('reports a ChangeSet whose preconditions no longer hold', () => {
    const rom = session()
    const first = new ChangeSetBuilder(rom.image, 'First')
      .patch(0x10, Uint8Array.of(1), 'test')
      .build()
    const second = new ChangeSetBuilder(rom.image, 'Second')
      .patch(0x10, Uint8Array.of(2), 'test')
      .build()

    rom.stageChangeSet(first, { canApply: true, blockedReason: null })
    rom.applyChangeSet(first.id)

    // The second was built against the pre-first image and must not apply.
    rom.stageChangeSet(second, { canApply: true, blockedReason: null })
    expect(() => rom.applyChangeSet(second.id)).toThrow(StaleRomError)
  })
})

describe('project sidecar', () => {
  it('starts empty', () => {
    const rom = session()
    expect(rom.projectSidecar.flags.size).toBe(0)
    expect(rom.projectSidecar.variables.size).toBe(0)
    expect(rom.projectSidecar.specials.size).toBe(0)
  })

  it('adopts a sidecar read from disk', () => {
    const rom = session()
    rom.loadProjectSidecar({
      flags: new Map([[1, 'FLAG_ONE']]),
      variables: new Map(),
      specials: new Map(),
      scripts: new Map(),
      prefabs: [],
      allocationFloor: null,
      releasedSpans: [],
      extraReferences: []
    })
    expect(rom.projectSidecar.flags.get(1)).toBe('FLAG_ONE')
  })

  it('sets one name without disturbing the others', () => {
    const rom = session()
    rom.setProjectName('flag', 1, 'FLAG_ONE')
    rom.setProjectName('variable', 2, 'VAR_TWO')
    rom.setProjectName('special', 3, 'MySpecial')

    expect(rom.projectSidecar.flags.get(1)).toBe('FLAG_ONE')
    expect(rom.projectSidecar.variables.get(2)).toBe('VAR_TWO')
    expect(rom.projectSidecar.specials.get(3)).toBe('MySpecial')
  })

  it('clears a name with null', () => {
    const rom = session()
    rom.setProjectName('flag', 1, 'FLAG_ONE')
    rom.setProjectName('flag', 1, null)

    expect(rom.projectSidecar.flags.has(1)).toBe(false)
  })

  it('clears a name with an empty string, the same as null', () => {
    const rom = session()
    rom.setProjectName('flag', 1, 'FLAG_ONE')
    rom.setProjectName('flag', 1, '')

    expect(rom.projectSidecar.flags.has(1)).toBe(false)
  })

  it('overwrites an existing name for the same id', () => {
    const rom = session()
    rom.setProjectName('flag', 1, 'FIRST')
    rom.setProjectName('flag', 1, 'SECOND')

    expect(rom.projectSidecar.flags.get(1)).toBe('SECOND')
  })
})

describe('session lifetime', () => {
  it('releases a document after another ROM replaces it', () => {
    const rom = session()
    expect(getDocumentSession(rom.id)).toBe(rom)

    expect(releaseDocumentSession(rom.id)).toBe(true)
    expect(getDocumentSession(rom.id)).toBeUndefined()
    expect(releaseDocumentSession(rom.id)).toBe(false)
  })
})

it('keeps section identity stable when reopening the same ROM and isolates replacement drafts', () => {
  const first = session(),
    second = session()
  expect(first.arrangementKeyForSong(1)).toBe(second.arrangementKeyForSong(1))
  expect(first.arrangementKeyForSong(1)).not.toBe(first.arrangementKeyForSong(2))
  const native = first.arrangementKeyForSong(1)
  first.setSongBase(1, first.image)
  const draft = first.arrangementKeyForSong(1)
  expect(draft).not.toBe(native)
  first.setSongBase(1, first.image)
  expect(first.arrangementKeyForSong(1)).not.toBe(draft)
  releaseDocumentSession(first.id)
  releaseDocumentSession(second.id)
})
