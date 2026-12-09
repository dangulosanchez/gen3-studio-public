import type { GbaAddressSpace, RomImage } from '@gen3/rom-core'

export const ANIM_CMD_SIZE = 4
/** Safety valves, far above any vanilla table (standard has 20 anims, ≤7 cmds). */
export const MAX_ANIMATION_TABLE_ENTRIES = 64
export const MAX_ANIMATION_COMMANDS = 64

/**
 * One decoded `union AnimCmd`, 4 bytes in ROM.
 *
 * The first halfword is the discriminator: -1 ends the sequence, -2 jumps to
 * an earlier command, -3 begins a loop; anything else is a frame command whose
 * low halfword is the image-table index, with duration (bits 16-21) and flips
 * (bits 22-23) above it. Bits 24-31 of a frame command are always zero, which
 * is what makes animation data distinguishable from pointers when measuring.
 */
export type ObjectAnimationCommand =
  | {
      readonly kind: 'frame'
      readonly frameIndex: number
      readonly duration: number
      readonly hFlip: boolean
      readonly vFlip: boolean
    }
  | { readonly kind: 'loop'; readonly count: number }
  | { readonly kind: 'jump'; readonly target: number }
  | { readonly kind: 'end' }

/** One entry of a descriptor's animation table, fully decoded. */
export interface ObjectAnimationSequence {
  readonly index: number
  readonly sequencePointer: number
  readonly sequenceOffset: number
  readonly commands: readonly ObjectAnimationCommand[]
}

const CMD_END = -1
const CMD_JUMP = -2
const CMD_LOOP = -3

/**
 * Decodes one AnimCmd sequence, refusing anything the sprite engine could not
 * play: it must terminate in END or JUMP within the command cap, a JUMP must
 * target an earlier command, and every frame index must stay below
 * `frameIndexBound` when one is known.
 */
export function decodeAnimationSequence(
  rom: RomImage,
  sequenceOffset: number,
  frameIndexBound: number | null
): ObjectAnimationCommand[] | null {
  const commands: ObjectAnimationCommand[] = []
  for (let index = 0; index < MAX_ANIMATION_COMMANDS; index += 1) {
    const offset = sequenceOffset + index * ANIM_CMD_SIZE
    if (offset + ANIM_CMD_SIZE > rom.size) return null
    const word = rom.readU32LE(offset)
    const type = asS16(word & 0xffff)

    if (type === CMD_END) {
      commands.push({ kind: 'end' })
      return commands
    }
    if (type === CMD_JUMP) {
      const target = (word >>> 16) & 0x3f
      if (target >= index) return null
      commands.push({ kind: 'jump', target })
      return commands
    }
    if (type === CMD_LOOP) {
      commands.push({ kind: 'loop', count: (word >>> 16) & 0x3f })
      continue
    }
    if (type < 0) return null

    const frameIndex = word & 0xffff
    if (frameIndexBound !== null && frameIndex >= frameIndexBound) return null
    commands.push({
      kind: 'frame',
      frameIndex,
      duration: (word >>> 16) & 0x3f,
      hFlip: (word & 0x400000) !== 0,
      vFlip: (word & 0x800000) !== 0
    })
  }
  return null
}

/**
 * Reads a whole animation table by measurement rather than assumption.
 *
 * There is no length field. Two facts bound the walk: `entryBound` (from the
 * gap to the next known animation table, when the caller knows one), and the
 * shape of the data itself — a valid entry must be a ROM pointer to a sequence
 * that decodes, and no AnimCmd word can look like a ROM pointer (frame
 * commands zero bits 24-31; sentinels set the low halfword to 0xFFFD-0xFFFF),
 * so the walk stops naturally when it runs off the table into sequence data.
 */
export function readAnimationTable(
  rom: RomImage,
  space: GbaAddressSpace,
  tableOffset: number,
  entryBound: number | null,
  frameIndexBound: number | null
): ObjectAnimationSequence[] {
  const limit = Math.min(entryBound ?? MAX_ANIMATION_TABLE_ENTRIES, MAX_ANIMATION_TABLE_ENTRIES)
  const sequences: ObjectAnimationSequence[] = []
  for (let index = 0; index < limit; index += 1) {
    const entryOffset = tableOffset + index * 4
    if (entryOffset + 4 > rom.size) break
    const sequencePointer = rom.readU32LE(entryOffset)
    const sequenceOffset = space.tryToOffset(sequencePointer)
    if (sequenceOffset === null) break
    const commands = decodeAnimationSequence(rom, sequenceOffset, frameIndexBound)
    if (commands === null) break
    sequences.push({ index, sequencePointer, sequenceOffset, commands })
  }
  return sequences
}

/** Highest frame index any sequence plays, plus one; 0 when nothing plays. */
export function animationFrameSpan(sequences: readonly ObjectAnimationSequence[]): number {
  let span = 0
  for (const sequence of sequences) {
    for (const command of sequence.commands) {
      if (command.kind === 'frame' && command.frameIndex + 1 > span) span = command.frameIndex + 1
    }
  }
  return span
}

function asS16(value: number): number {
  return value >= 0x8000 ? value - 0x10000 : value
}
