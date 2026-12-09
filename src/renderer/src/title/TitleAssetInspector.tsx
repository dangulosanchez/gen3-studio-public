import { bgr555ToCss } from '@gen3/gba-graphics/color'
import { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { PixelGrid } from '../graphics/PixelGrid'
import { importTitleAsset, type TitleAssetImport } from './title-screen-import'
import { composeTitleAssetRgba } from './title-screen-render'
import {
  colorsFromBytes,
  tilePixels,
  toBase64,
  type MaterializedTitleAsset,
  type MaterializedTitlePalette,
  type TitleScreenEdit
} from './title-screen-model'

interface TitleAssetInspectorProps {
  readonly sessionId: string
  readonly asset: MaterializedTitleAsset
  readonly palette: MaterializedTitlePalette
  readonly selectedTile: number
  readonly onSelectedTileChange: (tile: number) => void
  readonly onEdits: (edits: readonly TitleScreenEdit[]) => void
  readonly onReplace: (edit: Extract<TitleScreenEdit, { kind: 'replace-asset' }>) => void
}

interface PendingImport {
  readonly name: string
  readonly result: TitleAssetImport
  readonly paletteSnapshot: Uint8Array
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

function colorAt(palette: MaterializedTitlePalette, index: number): number {
  const at = index * 2
  return (palette.colors[at] ?? 0) | ((palette.colors[at + 1] ?? 0) << 8)
}

/** A raw 4bpp tile has no palette of its own; use its first mapped bank for inspection. */
function representativePaletteBank(asset: MaterializedTitleAsset, tileId: number): number {
  if (asset.bitsPerPixel === 4 && asset.kind === 'text-bg' && asset.tilemap) {
    for (let at = 0; at + 1 < asset.tilemap.length; at += 2) {
      const entry = asset.tilemap[at] | (asset.tilemap[at + 1] << 8)
      if ((entry & 0x03ff) === tileId) return (entry >>> 12) & 0x0f
    }
  }
  return Math.floor(asset.paletteBaseIndex / 16)
}

function TilePicker({
  asset,
  palette,
  selected,
  onSelect
}: {
  readonly asset: MaterializedTitleAsset
  readonly palette: MaterializedTitlePalette
  readonly selected: number
  readonly onSelect: (tile: number) => void
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const columns = 16
  const rows = Math.ceil(asset.tileCount / columns)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingEnabled = false
    for (let tile = 0; tile < asset.tileCount; tile += 1) {
      const tileX = (tile % columns) * 8
      const tileY = Math.floor(tile / columns) * 8
      const pixels = tilePixels(asset, tile)
      const tilePaletteBank = representativePaletteBank(asset, tile)
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const local = pixels[y * 8 + x] ?? 0
          if (local === 0) {
            context.fillStyle = (x + y) & 1 ? '#313746' : '#252a36'
          } else {
            const absolute = asset.bitsPerPixel === 4 ? tilePaletteBank * 16 + local : local
            context.fillStyle = bgr555ToCss(colorAt(palette, absolute))
          }
          context.fillRect(tileX + x, tileY + y, 1, 1)
        }
      }
    }
    context.strokeStyle = '#5cf0c8'
    context.lineWidth = 1
    context.strokeRect(
      (selected % columns) * 8 + 0.5,
      Math.floor(selected / columns) * 8 + 0.5,
      7,
      7
    )
  }, [asset, palette, selected])

  return (
    <canvas
      ref={canvasRef}
      className="title-tile-picker"
      width={columns * 8}
      height={rows * 8}
      onClick={(event) => {
        const bounds = event.currentTarget.getBoundingClientRect()
        const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * columns)
        const y = Math.floor(((event.clientY - bounds.top) / bounds.height) * rows)
        const tile = y * columns + x
        if (tile < asset.tileCount) onSelect(tile)
      }}
    />
  )
}

function ImportSummary({ value }: { readonly value: PendingImport }): React.JSX.Element {
  const report = value.result.report
  const details =
    'fit' in report
      ? `${report.slice.tiles} tiles · ${report.fit.banksUsed} palette bank · ${report.dedup.unique} unique during conversion`
      : `${report.slice.tiles} tiles · ${report.palette.used}/${report.palette.capacity} colours · ${report.dedup.unique} unique during conversion`
  return (
    <div className="title-import-summary">
      <strong>{value.name}</strong>
      <span>{details}</span>
      <span>
        Output is expanded back to the asset&apos;s currently loaded positional tile stream.{' '}
        {value.result.changedSharedPalette ? 'Its complete shared palette is included.' : ''}
      </span>
    </div>
  )
}

export function TitleAssetInspector({
  sessionId,
  asset,
  palette,
  selectedTile,
  onSelectedTileChange,
  onEdits,
  onReplace
}: TitleAssetInspectorProps): React.JSX.Element {
  const fileRef = useRef<HTMLInputElement>(null)
  const [paintIndex, setPaintIndex] = useState(1)
  const [paletteSlot, setPaletteSlot] = useState<PaletteSlot | null>(null)
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const colors = colorsFromBytes(palette.colors)
  const pixels = tilePixels(asset, selectedTile)
  const selectedPaletteBank = representativePaletteBank(asset, selectedTile)
  const localPalette =
    asset.bitsPerPixel === 4
      ? Array.from({ length: 16 }, (_, index) => colors[selectedPaletteBank * 16 + index] ?? 0)
      : [...colors]
  const pixelIndexCount = asset.bitsPerPixel === 4 ? 16 : Math.min(palette.colorCount, 224)
  const expandedSceneAsset =
    (asset.id === 'rayquaza' && asset.tileCount > 256) ||
    (asset.id === 'clouds' && asset.tileCount > 112)

  const editPaletteColor = (index: number, color: number): void => {
    if (pendingImport) {
      setPendingImport(null)
      setImportError('The shared palette changed. Choose the image again to reconvert it safely.')
    }
    onEdits([{ kind: 'palette-colour', paletteId: palette.id, index, color }])
  }

  const loadImage = async (file: File): Promise<void> => {
    setImportError(null)
    if (expandedSceneAsset) {
      setPendingImport(null)
      setImportError('Expanded backgrounds must be replaced through Full Scene Import.')
      return
    }
    try {
      const bitmap = await createImageBitmap(file)
      if (bitmap.width !== asset.width || bitmap.height !== asset.height) {
        throw new RangeError(
          `${asset.label} requires exactly ${asset.width}×${asset.height} pixels; ` +
            `${file.name} is ${bitmap.width}×${bitmap.height}.`
        )
      }
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('The image could not be decoded.')
      context.drawImage(bitmap, 0, 0)
      const rgba = context.getImageData(0, 0, bitmap.width, bitmap.height).data
      setPendingImport({
        name: file.name,
        paletteSnapshot: palette.colors.slice(),
        result: importTitleAsset(
          asset,
          palette,
          new Uint8Array(rgba.buffer.slice(0)),
          bitmap.width,
          bitmap.height
        )
      })
    } catch (cause) {
      setPendingImport(null)
      setImportError(cause instanceof Error ? cause.message : 'The image could not be imported.')
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const exportAsset = async (): Promise<void> => {
    if (exportBusy || expandedSceneAsset) return
    setExportBusy(true)
    setExportError(null)
    setExportNotice(null)
    try {
      const rendered = composeTitleAssetRgba(asset, palette)
      const result = await requireStudioApi().exportTitleAssetPng({
        sessionId,
        assetId: asset.id,
        label: asset.label,
        width: asset.width,
        height: asset.height,
        rgbaBase64: toBase64(new Uint8Array(rendered))
      })
      if (result.status === 'unavailable') setExportError(result.reason)
      else if (result.status === 'saved') setExportNotice(`${asset.label} PNG saved.`)
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : 'Exporting the asset failed.')
    } finally {
      setExportBusy(false)
    }
  }

  const selectedAbsolute = paletteSlot ? paletteSlot.bank * 16 + paletteSlot.index : null
  const selectedColor = selectedAbsolute === null ? null : (colors[selectedAbsolute] ?? 0)

  return (
    <div className="title-inspector-stack">
      <section className="title-card">
        <div className="title-section-heading">
          <div>
            <span className="title-kicker">Tiles</span>
            <h3>{asset.tileCount} loaded slots</h3>
          </div>
          <span className="title-chip">{asset.bitsPerPixel}bpp</span>
        </div>
        <div className="title-tile-picker-scroll">
          <TilePicker
            asset={asset}
            palette={palette}
            selected={selectedTile}
            onSelect={onSelectedTileChange}
          />
        </div>
      </section>

      <section className="title-card">
        <div className="title-section-heading">
          <div>
            <span className="title-kicker">Pixel editor</span>
            <h3>Tile {selectedTile}</h3>
          </div>
          <span className="title-chip">Index {paintIndex}</span>
        </div>
        <div className="title-pixel-layout">
          <PixelGrid
            pixels={pixels}
            width={8}
            height={8}
            palette={localPalette}
            scale={18}
            onPaint={(pixel) =>
              onEdits([
                {
                  kind: 'tile-pixel',
                  assetId: asset.id,
                  tileId: selectedTile,
                  x: pixel % 8,
                  y: Math.floor(pixel / 8),
                  paletteIndex: paintIndex
                }
              ])
            }
          />
          <div className="title-index-palette" aria-label="Pixel palette indices">
            {Array.from({ length: pixelIndexCount }, (_, index) => {
              const absolute = asset.bitsPerPixel === 4 ? selectedPaletteBank * 16 + index : index
              return (
                <button
                  key={index}
                  type="button"
                  aria-pressed={paintIndex === index}
                  className={paintIndex === index ? 'is-selected' : ''}
                  style={{
                    background: index === 0 ? undefined : bgr555ToCss(colors[absolute] ?? 0)
                  }}
                  title={`Pixel index ${index}${index === 0 ? ' (transparent)' : ''}`}
                  onClick={() => {
                    setPaintIndex(index)
                    setPaletteSlot({ bank: Math.floor(absolute / 16), index: absolute & 15 })
                  }}
                />
              )
            })}
          </div>
        </div>
        <p className="title-help">
          {asset.bitsPerPixel === 4
            ? asset.kind === 'text-bg'
              ? `Pixels store local indices 0–15. This preview uses map bank ${selectedPaletteBank}; a reused tile can render through a different bank in another map cell.`
              : `Pixels store local indices 0–15; this asset resolves them from shared palette bank ${selectedPaletteBank}.`
            : `Pixels store absolute palette indices. This layer is constrained to ${pixelIndexCount} usable entries.`}{' '}
          Index 0 is transparent.
        </p>
      </section>

      <section className="title-card">
        <div className="title-section-heading">
          <div>
            <span className="title-kicker">Shared palette</span>
            <h3>{palette.label}</h3>
          </div>
          <span className="title-chip">{palette.colorCount} colours</span>
        </div>
        <PaletteEditor
          colors={colors}
          selected={paletteSlot}
          onSelect={setPaletteSlot}
          onChange={(slot, color) => editPaletteColor(slot.bank * 16 + slot.index, color)}
          bankLabel={(bank) =>
            palette.id === 'backgrounds'
              ? bank === 5
                ? 'Scene bank 5 · logo-safe'
                : bank === 14
                  ? 'Scene bank 14 · slot 15 animated'
                  : 'Pokémon logo bank'
              : 'OBJ palette bank'
          }
        />
        {paletteSlot && selectedColor !== null && (
          <ColorPicker
            color={selectedColor}
            onChange={(color) => editPaletteColor(paletteSlot.bank * 16 + paletteSlot.index, color)}
          />
        )}
        <p className="title-help">
          {palette.id === 'backgrounds'
            ? 'Full Scene Import targets banks 5 and 14. The audited logo does not name bank 5; bank 14 colour 15 is replaced by the stock ready-state animation. Other edits affect every layer that names their bank.'
            : 'This palette is shared. Changes immediately affect every title layer that names it.'}
        </p>
      </section>

      <section className="title-card">
        <div className="title-section-heading">
          <div>
            <span className="title-kicker">Whole asset</span>
            <h3>Replace from image</h3>
          </div>
          <span className="title-chip">
            {asset.width} × {asset.height}
          </span>
        </div>
        <input
          ref={fileRef}
          hidden
          type="file"
          accept="image/*"
          disabled={expandedSceneAsset}
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void loadImage(file)
          }}
        />
        <div className="title-scene-file-actions">
          <button
            type="button"
            className="title-secondary-button"
            disabled={expandedSceneAsset}
            onClick={() => fileRef.current?.click()}
          >
            Choose exact-size image…
          </button>
          <button
            type="button"
            className="title-secondary-button"
            disabled={expandedSceneAsset || exportBusy}
            onClick={() => void exportAsset()}
          >
            {exportBusy ? 'Exporting…' : 'Export PNG'}
          </button>
        </div>
        <p className="title-help">
          {expandedSceneAsset
            ? `This background currently uses expanded Full Scene storage (${asset.tileCount}/${asset.maxTiles} tiles). Replace it through Full Scene Import so both background maps and palette banks are regenerated together, and use the Export scenes tool above for a reference image instead.`
            : `The image must be exactly ${asset.width}×${asset.height}. This layer tool preserves its currently loaded storage layout and shared palette boundaries. PNG alpha is transparent; if the image has no transparent pixels, every pixel matching its top-left colour is treated as transparent.${asset.id === 'rayquaza' || asset.id === 'clouds' ? ' Use Full Scene Import for a native 240×160 composition and the expanded BG budgets.' : ' Export PNG saves this same currently loaded art at that exact size, ready to reimport into another ROM here.'}`}
        </p>
        {exportError && <p className="title-inline-error">{exportError}</p>}
        {exportNotice && <p className="title-help">{exportNotice}</p>}
        {importError && <p className="title-inline-error">{importError}</p>}
        {pendingImport && !expandedSceneAsset && (
          <>
            <ImportSummary value={pendingImport} />
            {pendingImport.result.problems.map((problem, index) => (
              <p className="title-inline-warning" key={index}>
                {problem}
              </p>
            ))}
            <button
              type="button"
              className="title-primary-button"
              disabled={pendingImport.result.problems.some((problem) =>
                problem.includes('fall outside')
              )}
              onClick={() => {
                if (!sameBytes(pendingImport.paletteSnapshot, palette.colors)) {
                  setPendingImport(null)
                  setImportError(
                    'The shared palette changed. Choose the image again to reconvert it safely.'
                  )
                  return
                }
                onReplace(pendingImport.result.edit)
                setPendingImport(null)
              }}
            >
              Add replacement to draft
            </button>
          </>
        )}
      </section>
    </div>
  )
}
