import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { readMapIndex } from './map-index'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readTilesetPair } from './map-image'
import { draftFromGraphics, diffDraft } from './tileset-draft'
import { validateTilesetDraft, type TilesetDiagnostic } from './tileset-validate'
import type { TilesetGraphics } from './tileset'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The validator, calibrated against every tileset the game ships.
 *
 * This is the most important test in the tileset editor. If the validator flags
 * shipped Nintendo data as impossible, the validator is wrong, not the ROM —
 * and a rule that fires on hundreds of vanilla metatiles is a bad rule that
 * would nag a user forever. Convention findings are therefore counted and
 * recorded rather than asserted to zero.
 */
describe.skipIf(!romPath)('validating every tileset in the ROM', () => {
  let rom: RomImage
  let tilesets: Map<number, TilesetGraphics>

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))

    const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
    const layouts = readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE)
    tilesets = new Map()

    for (const descriptor of index.maps) {
      const layout = layoutForMap(layouts, descriptor.header)
      if (!layout) continue

      const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
      for (const graphics of [pair.primary, pair.secondary]) {
        if (graphics) tilesets.set(graphics.tileset.address, graphics)
      }
    }
  })

  function diagnose(graphics: TilesetGraphics): readonly TilesetDiagnostic[] {
    const draft = draftFromGraphics(rom, graphics)
    return validateTilesetDraft(draft, EMERALD_US_MAP_PROFILE, {
      pairedTileCount: EMERALD_US_MAP_PROFILE.tileset.tilesTotal,
      sharedByMapCount: 1,
      animationCallback: graphics.tileset.callback
    })
  }

  it('finds the tilesets the game actually loads', () => {
    // 3 primary and 70 secondary across 518 maps. A hack will differ; the
    // counts below describe vanilla, while the structural checks hold for both.
    expect(tilesets.size).toBe(73)
  })

  it('reports no hardware or format problem in any of them', () => {
    const offenders: string[] = []

    for (const [address, graphics] of tilesets) {
      for (const diagnostic of diagnose(graphics)) {
        if (diagnostic.severity !== 'hardware' && diagnostic.severity !== 'format') continue
        offenders.push(`0x${address.toString(16).toUpperCase()} ${diagnostic.code}`)
      }
    }

    expect(offenders).toEqual([])
  })

  it('gives every diagnostic a reason, because that is the teaching', () => {
    for (const graphics of tilesets.values()) {
      for (const diagnostic of diagnose(graphics)) {
        expect(diagnostic.reason.length, diagnostic.code).toBeGreaterThan(20)
        expect(diagnostic.message.length, diagnostic.code).toBeGreaterThan(0)
      }
    }
  })

  it('records what vanilla trips at convention level', () => {
    // Not an assertion about quality — a record of which rules describe real
    // conventions and which are our assumptions. A rule firing on a large
    // fraction of vanilla belongs at advisory, or nowhere.
    const counts = new Map<string, number>()
    for (const graphics of tilesets.values()) {
      for (const diagnostic of diagnose(graphics)) {
        if (diagnostic.severity !== 'convention') continue
        counts.set(diagnostic.code, (counts.get(diagnostic.code) ?? 0) + 1)
      }
    }

    // Vanilla primaries never borrow from a secondary: that is exactly the
    // convention the rule exists to protect.
    expect(counts.get('cross-tileset-tile') ?? 0).toBe(0)
    expect(counts.get('cross-tileset-palette') ?? 0).toBe(0)
    expect(counts.get('layer-type-undocumented') ?? 0).toBe(0)

    // One secondary tileset draws metatile 74 in palette bank 14, past the 13
    // a tileset loads. Nintendo shipped it, so the rule warns rather than
    // blocking — the first thing this calibration caught.
    expect(counts.get('palette-beyond-tileset') ?? 0).toBe(8)
  })

  it('round-trips every tileset: an untouched draft writes nothing', () => {
    // The strongest single check on the draft layer. If reading a tileset and
    // diffing it against its own source produces any write, the encoder and the
    // decoder disagree somewhere.
    for (const [address, graphics] of tilesets) {
      const draft = draftFromGraphics(rom, graphics)
      const diff = diffDraft(rom, graphics, draft)

      expect(diff.writes, `0x${address.toString(16).toUpperCase()}`).toEqual([])
      expect(diff.changedTiles, `0x${address.toString(16).toUpperCase()}`).toBe(0)
    }
  })
})
