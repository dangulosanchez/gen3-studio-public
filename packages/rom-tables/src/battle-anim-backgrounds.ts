import { decompressGbaLz77 } from '@gen3/gba-graphics/lz77'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import { resolveTableAnchor } from '@gen3/rom-profiles'
import {
  BATTLE_ANIM_BACKGROUND_TABLE,
  BATTLE_BACKGROUND_LABELS,
  BATTLE_BACKGROUND_TILEMAP_WIDTH,
  type BattleAnimBackgroundTableAnchor
} from './profiles/emerald-us-battle-backgrounds'

/** Refuses obviously wrong streams without trusting their declared size. */
const MAX_DECODED_BYTES = 1024 * 1024

export interface BattleAnimBackgroundEntry {
  readonly id: number
  readonly symbol: string
  readonly label: string
  readonly usedByMoves: readonly string[]
  /** Tile-major 4bpp pixels. */
  readonly tiles: Uint8Array
  /** One u16 (LE) per cell: 10-bit tile id, H/V flip, 4-bit palette bank. */
  readonly tilemap: Uint8Array
  readonly tilemapWidth: number
  readonly tilemapHeight: number
  /** Raw little-endian BGR555 pairs, exactly as stored. */
  readonly palette: Uint8Array
}

export interface BattleAnimBackgroundIssue {
  readonly symbol: string
  readonly detail: string
}

export interface BattleAnimBackgroundsReadResult {
  readonly backgrounds: readonly BattleAnimBackgroundEntry[]
  readonly issues: readonly BattleAnimBackgroundIssue[]
}

/**
 * Reads every battle-animation background out of the currently open ROM.
 *
 * Each entry fails independently — a hack that repointed one background's art
 * still yields the other 26, and the failing one is reported as an issue
 * rather than aborting the whole read. Mirrors the philosophy of
 * `packages/rom-maps/src/region-map-graphics.ts`'s `readCompressed`, which
 * decodes the same LZ77-tiles/tilemap/palette triple shape for the region
 * map's affine background.
 */
export function readBattleAnimBackgrounds(
  rom: RomImage,
  table: BattleAnimBackgroundTableAnchor = BATTLE_ANIM_BACKGROUND_TABLE
): BattleAnimBackgroundsReadResult {
  const issues: BattleAnimBackgroundIssue[] = []
  const { resolved, issues: anchorIssues, warnings: anchorWarnings } = resolveTableAnchor(rom, table)

  for (const issue of [...anchorIssues, ...anchorWarnings]) {
    issues.push({ symbol: issue.symbol, detail: issue.detail })
  }
  if (!resolved) return { backgrounds: [], issues }

  const byteLength = table.entryCount * table.entryStride
  if (resolved.offset + byteLength > rom.size) {
    issues.push({ symbol: table.symbol, detail: 'The table runs past the end of the ROM' })
    return { backgrounds: [], issues }
  }

  const space = new GbaAddressSpace(rom.size)
  const backgrounds: BattleAnimBackgroundEntry[] = []

  for (const meta of BATTLE_BACKGROUND_LABELS) {
    const entryOffset = resolved.offset + meta.id * table.entryStride
    const imagePointer = rom.readU32LE(entryOffset)
    const palettePointer = rom.readU32LE(entryOffset + 4)
    const tilemapPointer = rom.readU32LE(entryOffset + 8)

    const imageOffset = space.tryToOffset(imagePointer)
    const paletteOffset = space.tryToOffset(palettePointer)
    const tilemapOffset = space.tryToOffset(tilemapPointer)

    if (imageOffset === null || paletteOffset === null || tilemapOffset === null) {
      issues.push({
        symbol: meta.symbol,
        detail: `${meta.symbol} has a pointer outside this ROM and could not be read`
      })
      continue
    }

    try {
      const tiles = decompressGbaLz77(rom, imageOffset, MAX_DECODED_BYTES)
      const palette = decompressGbaLz77(rom, paletteOffset, MAX_DECODED_BYTES)
      const tilemap = decompressGbaLz77(rom, tilemapOffset, MAX_DECODED_BYTES)

      const entryCount = tilemap.length / 2
      if (!Number.isInteger(entryCount) || entryCount % BATTLE_BACKGROUND_TILEMAP_WIDTH !== 0) {
        issues.push({
          symbol: meta.symbol,
          detail: `${meta.symbol}'s tilemap decompressed to ${tilemap.length} bytes, which is not whole 32-tile-wide rows`
        })
        continue
      }

      backgrounds.push({
        id: meta.id,
        symbol: meta.symbol,
        label: meta.label,
        usedByMoves: meta.usedByMoves,
        tiles,
        tilemap,
        tilemapWidth: BATTLE_BACKGROUND_TILEMAP_WIDTH,
        tilemapHeight: entryCount / BATTLE_BACKGROUND_TILEMAP_WIDTH,
        palette
      })
    } catch (cause) {
      issues.push({
        symbol: meta.symbol,
        detail: cause instanceof Error ? cause.message : `${meta.symbol} could not be decoded`
      })
    }
  }

  return { backgrounds, issues }
}
