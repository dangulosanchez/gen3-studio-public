import type { RomOffset } from '@gen3/rom-core'

declare const brand: unique symbol

/**
 * Synthetic block identity.
 *
 * Deliberately not derived from an address. A block's location changes the
 * first time it is forked, and sidecar metadata, fork lineage, reference edges,
 * and renderer handles all key on the identity rather than on where the block
 * happens to live. Address is mutable location metadata; identity is not.
 */
export type ScriptBlockId = string & { readonly [brand]: 'ScriptBlockId' }
export type ScriptEntryPointId = string & { readonly [brand]: 'ScriptEntryPointId' }

/**
 * Mints identities for one decode session and remembers which ROM offset
 * produced which block, so two references to the same address converge on one
 * block rather than producing duplicates.
 *
 * The offset map is a decode-time deduplication aid, not the identity itself.
 * A persisted block keeps its ID across sessions through the project sidecar;
 * nothing here re-derives an ID from a location.
 */
export class ScriptIdentityAllocator {
  #nextBlock = 1
  #nextEntry = 1
  readonly #blocksByOrigin = new Map<RomOffset, ScriptBlockId>()

  /** The block ID for a ROM offset, minting one on first sight. */
  blockForOrigin(offset: RomOffset): ScriptBlockId {
    const existing = this.#blocksByOrigin.get(offset)
    if (existing !== undefined) return existing

    const id = this.mintBlock()
    this.#blocksByOrigin.set(offset, id)
    return id
  }

  /** A fresh block identity with no ROM origin, for created or forked blocks. */
  mintBlock(): ScriptBlockId {
    const id = `block-${this.#nextBlock}` as ScriptBlockId
    this.#nextBlock += 1
    return id
  }

  mintEntryPoint(): ScriptEntryPointId {
    const id = `entry-${this.#nextEntry}` as ScriptEntryPointId
    this.#nextEntry += 1
    return id
  }

  knownOrigin(offset: RomOffset): ScriptBlockId | undefined {
    return this.#blocksByOrigin.get(offset)
  }
}
