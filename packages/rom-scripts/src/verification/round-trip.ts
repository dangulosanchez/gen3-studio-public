import type { RomImage } from '@gen3/rom-core'
import { encodeCommands } from '../commands/encoder'
import type { ScriptBlockId } from '../cfg/identity'
import type { ScriptBlockRecord, ScriptGraph } from '../cfg/walker'

/**
 * The structural oracle.
 *
 * Decode a block, re-encode it, and require the bytes back. This catches
 * operand sizing, conditional payload shapes, termination, and pointer
 * serialisation — every way the decoder can misunderstand the binary.
 *
 * It cannot catch a wrong semantic label. `setflag` and `setvar` both store a
 * u16 and both round trip perfectly whichever domain they are given. That is
 * the semantic oracle's job, and it needs a different source of evidence.
 */
export interface BlockRoundTrip {
  readonly blockId: ScriptBlockId
  readonly offset: number
  readonly length: number
  readonly ok: boolean
  /** Byte index within the block where re-encoding first diverged. */
  readonly firstDifference: number | null
}

export function roundTripBlock(rom: RomImage, block: ScriptBlockRecord): BlockRoundTrip {
  const encoded = encodeCommands(block.commands)
  const base: Omit<BlockRoundTrip, 'ok' | 'firstDifference'> = {
    blockId: block.id,
    offset: block.offset,
    length: block.length
  }

  if (encoded.length !== block.length) {
    return { ...base, ok: false, firstDifference: Math.min(encoded.length, block.length) }
  }

  const original = rom.readBytes(block.offset, block.length)
  for (let index = 0; index < original.length; index += 1) {
    if (original[index] !== encoded[index]) {
      return { ...base, ok: false, firstDifference: index }
    }
  }

  return { ...base, ok: true, firstDifference: null }
}

export interface GraphRoundTrip {
  readonly ok: boolean
  readonly blocksChecked: number
  readonly failures: readonly BlockRoundTrip[]
}

export function roundTripGraph(rom: RomImage, graph: ScriptGraph): GraphRoundTrip {
  const failures: BlockRoundTrip[] = []

  for (const block of graph.blocks.values()) {
    const result = roundTripBlock(rom, block)
    if (!result.ok) failures.push(result)
  }

  return { ok: failures.length === 0, blocksChecked: graph.blocks.size, failures }
}
