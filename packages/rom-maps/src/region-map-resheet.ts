import type { ImportedSheetGraphics } from '@gen3/gba-graphics/region-import'
import { BYTES_PER_8BPP_TILE } from '@gen3/gba-graphics/tiles'
import type { RegionMapDraft } from './region-map-draft'
import { RegionMapDraftError } from './region-map-draft'

/**
 * Replacing the tile graphics while keeping the painted arrangement.
 *
 * The other import shapes replace the whole background. This one serves the
 * opposite workflow — the arrangement lives in the ROM and is edited with the
 * studio's own painting, while the artwork lives in a sheet file an artist
 * keeps drawing in. Pushing a new sheet must not disturb the map.
 *
 * The problem is that the ROM's tile numbering and the sheet's need not agree:
 * a background that arrived through the picture pipeline was numbered by its
 * deduplicator, not by the sheet. So the plan matches every tile the tilemap
 * actually uses to a sheet position *by its pixels* — colours, not indices, so
 * neither side's palette ordering matters — and rewrites the tilemap to the
 * sheet's numbering in the same change. After one adoption the blob is in
 * sheet order, every later match is exact, and the sheet file has become the
 * tileset's source of truth.
 *
 * A used tile with no exact twin in the sheet is the artist-edited-it case:
 * it maps to the *closest* sheet tile and the plan says so, with the pixel
 * distance and how many cells show it — a re-skin is a thing the user accepts
 * looking at a preview, never something that happens quietly.
 */
export interface SheetRetileMatch {
  /** The tile id the tilemap uses today. */
  readonly romTile: number
  /** The sheet position it becomes. */
  readonly sheetTile: number
  readonly kind: 'exact' | 'closest'
  /** Pixels whose colour differs between the two, 0 when exact. */
  readonly differingPixels: number
  /** Tilemap cells currently naming `romTile`. */
  readonly cells: number
}

export interface SheetRetilePlan {
  /** 8bpp pixels as indices into `palette`, in sheet order. */
  readonly tiles: Uint8Array
  readonly tileCount: number
  readonly palette: Uint16Array
  /** The arrangement, renumbered to sheet positions. Same cells, same art. */
  readonly tilemap: Uint8Array
  readonly matches: readonly SheetRetileMatch[]
  readonly exact: number
  readonly approximate: number
  /** Cells whose drawn pixels change — the sum over approximate matches. */
  readonly changedCells: number
  /**
   * Sheet tiles past what the ROM's stream can hold, dropped from the tail.
   *
   * Exported sheets pad to whole rows, so a round-tripped sheet routinely
   * carries a few more cells than the blob has slots. Only the tail is ever
   * dropped — every kept tile keeps its sheet position — and matching never
   * selects a dropped position, so the map cannot name one.
   */
  readonly truncatedTiles: number
  /** True when nothing would change at all: blob, palette, and map identical. */
  readonly identical: boolean
}

/** A tile as 64 colour values, which is the only fair way to compare across palettes. */
type ColorTile = Int32Array

function romColorTile(draft: RegionMapDraft, id: number): ColorTile {
  const colors = new Int32Array(BYTES_PER_8BPP_TILE)
  for (let pixel = 0; pixel < BYTES_PER_8BPP_TILE; pixel += 1) {
    const value = draft.tiles[id * BYTES_PER_8BPP_TILE + pixel]
    const index = value - draft.paletteBaseIndex
    colors[pixel] =
      value === 0 || index < 0 || index >= draft.palette.length ? -1 : draft.palette[index]
  }
  return colors
}

function sheetColorTile(sheet: AlignedSheet, id: number): ColorTile {
  const colors = new Int32Array(BYTES_PER_8BPP_TILE)
  for (let pixel = 0; pixel < BYTES_PER_8BPP_TILE; pixel += 1) {
    colors[pixel] = sheet.palette[sheet.tiles[id * BYTES_PER_8BPP_TILE + pixel]] ?? -1
  }
  return colors
}

function differingPixels(left: ColorTile, right: ColorTile): number {
  let count = 0
  for (let pixel = 0; pixel < BYTES_PER_8BPP_TILE; pixel += 1) {
    if (left[pixel] !== right[pixel]) count += 1
  }
  return count
}

export function planSheetRetile(
  draft: RegionMapDraft,
  sheet: ImportedSheetGraphics
): SheetRetilePlan {
  const capacity = Math.min(Math.floor(draft.tiles.length / BYTES_PER_8BPP_TILE), 0x100)
  if (sheet.palette.length > draft.palette.length) {
    throw new RegionMapDraftError(
      `The sheet needs ${sheet.palette.length} colours where this ROM's span holds ` +
        `${draft.palette.length}`
    )
  }

  const usable = Math.min(sheet.tileCount, capacity)
  const truncatedTiles = sheet.tileCount - usable
  const aligned = alignSheetToDraft(draft, sheet, usable)

  const sheetTiles: ColorTile[] = []
  for (let id = 0; id < usable; id += 1) sheetTiles.push(sheetColorTile(aligned, id))

  // How many cells use each current tile — both the match weighting and the
  // honest "this reaches N cells" number.
  const cellsPerTile = new Map<number, number>()
  for (const id of draft.tilemap) cellsPerTile.set(id, (cellsPerTile.get(id) ?? 0) + 1)

  const matches: SheetRetileMatch[] = []
  const mapping = new Map<number, number>()

  for (const [romTile, cells] of [...cellsPerTile.entries()].sort((a, b) => a[0] - b[0])) {
    const current = romColorTile(draft, romTile)
    let best = 0
    let bestDiffering = Number.POSITIVE_INFINITY
    for (let candidate = 0; candidate < sheetTiles.length; candidate += 1) {
      const differing = differingPixels(current, sheetTiles[candidate])
      if (differing >= bestDiffering) continue
      bestDiffering = differing
      best = candidate
      if (differing === 0) break
    }

    mapping.set(romTile, best)
    matches.push({
      romTile,
      sheetTile: best,
      kind: bestDiffering === 0 ? 'exact' : 'closest',
      differingPixels: bestDiffering,
      cells
    })
  }

  const tilemap = new Uint8Array(draft.tilemap.length)
  for (let cell = 0; cell < draft.tilemap.length; cell += 1) {
    tilemap[cell] = mapping.get(draft.tilemap[cell]) ?? 0
  }

  const exact = matches.filter((match) => match.kind === 'exact').length
  const approximate = matches.length - exact
  const changedCells = matches
    .filter((match) => match.kind === 'closest')
    .reduce((total, match) => total + match.cells, 0)

  // "Identical" is judged the only way that cannot lie: the blob bytes, the
  // palette, and the arrangement all unchanged. A sheet that merely *draws*
  // the same is still worth writing, because it renumbers the blob into sheet
  // order and that is the point of adopting it.
  const identical = sameBytes(tilemap, draft.tilemap) && sameRomForm(draft, aligned)

  return {
    tiles: aligned.tiles,
    tileCount: usable,
    palette: aligned.palette,
    tilemap,
    matches,
    exact,
    approximate,
    changedCells,
    truncatedTiles,
    identical
  }
}

/** A sheet after palette alignment: indices rewritten, palette in draft order. */
interface AlignedSheet {
  readonly tiles: Uint8Array
  readonly tileCount: number
  readonly palette: Uint16Array
}

/**
 * Rewrites the sheet's palette indices onto the draft's slot order.
 *
 * The sheet importer numbers colours by use; the ROM's palette has whatever
 * order its history gave it. Left unaligned, re-importing a sheet that draws
 * the identical picture would still rewrite every pixel index and palette
 * slot — a byte-churning no-op. So colours both sides share keep the draft's
 * slot, genuinely new colours take the lowest slot no kept colour claims, and
 * a repeated import of an unchanged sheet becomes byte-identical.
 */
function alignSheetToDraft(
  draft: RegionMapDraft,
  sheet: ImportedSheetGraphics,
  usable: number
): AlignedSheet {
  const slotOf = new Map<number, number>()
  draft.palette.forEach((color, slot) => {
    if (!slotOf.has(color)) slotOf.set(color, slot)
  })

  const taken = new Set<number>()
  const mapping = new Int32Array(sheet.palette.length).fill(-1)

  sheet.palette.forEach((color, index) => {
    const slot = slotOf.get(color)
    if (slot !== undefined && !taken.has(slot)) {
      mapping[index] = slot
      taken.add(slot)
    }
  })

  const palette = draft.palette.slice()
  for (let index = 0; index < sheet.palette.length; index += 1) {
    if (mapping[index] >= 0) {
      palette[mapping[index]] = sheet.palette[index]
      continue
    }
    let free = 0
    while (taken.has(free)) free += 1
    if (free >= palette.length) {
      throw new RegionMapDraftError(
        `The sheet's colours need more than the ${palette.length} slots this ROM's palette holds`
      )
    }
    mapping[index] = free
    taken.add(free)
    palette[free] = sheet.palette[index]
  }

  const tiles = new Uint8Array(usable * BYTES_PER_8BPP_TILE)
  for (let byte = 0; byte < tiles.length; byte += 1) {
    tiles[byte] = mapping[sheet.tiles[byte]]
  }

  return { tiles, tileCount: usable, palette }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * Whether the sheet, written into ROM form, reproduces the blob byte for byte.
 *
 * Mirrors the write transform exactly: every sheet byte gains the palette
 * base — index 0 included, so a zero-padded blob region inside the sheet's
 * extent reads as different even though nothing visible changes — and bytes
 * beyond the sheet are zero padding.
 */
function sameRomForm(draft: RegionMapDraft, sheet: AlignedSheet): boolean {
  for (let byte = 0; byte < draft.tiles.length; byte += 1) {
    const expected =
      byte < sheet.tiles.length ? (sheet.tiles[byte] + draft.paletteBaseIndex) & 0xff : 0
    if (draft.tiles[byte] !== expected) return false
  }
  for (let index = 0; index < draft.palette.length; index += 1) {
    if ((sheet.palette[index] ?? 0) !== draft.palette[index]) return false
  }
  return true
}
