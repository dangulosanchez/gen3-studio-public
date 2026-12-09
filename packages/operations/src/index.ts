import { RomImage } from '@gen3/rom-core'

export interface BytePatch {
  readonly offset: number
  readonly before: Uint8Array
  readonly after: Uint8Array
  readonly reason: string
}

export interface ChangeSet {
  readonly id: string
  readonly title: string
  readonly patches: readonly BytePatch[]
  readonly changedByteCount: number
}

export class OverlappingPatchError extends Error {
  constructor() {
    super('A ChangeSet cannot contain overlapping byte patches')
    this.name = 'OverlappingPatchError'
  }
}

export class StaleRomError extends Error {
  constructor(offset: number) {
    super(`ROM bytes at 0x${offset.toString(16)} no longer match the ChangeSet precondition`)
    this.name = 'StaleRomError'
  }
}

export class ChangeSetBuilder {
  readonly #patches: BytePatch[] = []

  constructor(
    private readonly rom: RomImage,
    private readonly title: string
  ) {}

  patch(offset: number, after: Uint8Array, reason: string): this {
    if (after.byteLength === 0) {
      throw new Error('A byte patch cannot be empty')
    }

    const before = this.rom.readBytes(offset, after.byteLength)
    this.#patches.push({ offset, before, after: after.slice(), reason })
    return this
  }

  build(): ChangeSet {
    const patches = [...this.#patches].sort((left, right) => left.offset - right.offset)

    for (let index = 1; index < patches.length; index += 1) {
      const previous = patches[index - 1]
      const current = patches[index]
      if (previous.offset + previous.after.byteLength > current.offset) {
        throw new OverlappingPatchError()
      }
    }

    return {
      id: crypto.randomUUID(),
      title: this.title,
      patches,
      changedByteCount: patches.reduce((total, patch) => total + patch.after.byteLength, 0)
    }
  }
}

/**
 * The ChangeSet that puts a ROM back the way it was.
 *
 * Every patch already carries the bytes it replaced, because that is what the
 * precondition check needs. Swapping `before` and `after` is therefore an exact
 * inverse, and applying it goes through the same precondition path — so an undo
 * whose bytes have since moved fails loudly instead of corrupting them.
 */
export function invertChangeSet(changeSet: ChangeSet, title: string): ChangeSet {
  return {
    id: crypto.randomUUID(),
    title,
    patches: changeSet.patches.map((patch) => ({
      offset: patch.offset,
      before: patch.after,
      after: patch.before,
      reason: `Undo — ${patch.reason}`
    })),
    changedByteCount: changeSet.changedByteCount
  }
}

export function applyChangeSet(rom: RomImage, changeSet: ChangeSet): RomImage {
  const next = rom.exportBytes()

  for (const patch of changeSet.patches) {
    const current = rom.readBytes(patch.offset, patch.before.byteLength)
    if (!bytesEqual(current, patch.before)) {
      throw new StaleRomError(patch.offset)
    }
    next.set(patch.after, patch.offset)
  }

  return RomImage.from(next)
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  )
}
