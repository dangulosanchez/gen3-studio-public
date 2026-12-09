import type { MapRender, TilesetEditResult } from '@gen3/contracts'
import { importTiledGraphics, type ImportedGraphics } from '@gen3/gba-graphics/import'
import React, { useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { PixelGrid } from '../graphics/PixelGrid'
import { useTilesetCapacity } from './tileset-capacity'

/**
 * Turning an image into tileset art.
 *
 * Every stage of the conversion reports what it cost, because this is a
 * constrained optimization and the interesting answer is usually "it fits, but
 * you lost these two colours" rather than a yes or no. A black box that emitted
 * "done" would be exactly what makes existing tools untrustworthy.
 *
 * Placement is deliberate rather than automatic: the destination defaults to
 * the first free run big enough, and the free runs are measured across *every*
 * map that shares the tileset — a slot the open map never draws is very likely
 * drawn by another of the two hundred that load the same primary.
 */
export function ImportPanel({
  render,
  sessionId,
  mapRef,
  which,
  onSaved
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly which: 'primary' | 'secondary'
  readonly onSaved: () => void
}): React.JSX.Element {
  const { capacity, error: capacityError } = useTilesetCapacity(sessionId, mapRef, which, render)
  const [source, setSource] = useState<{ name: string; width: number; height: number } | null>(null)
  const [converted, setConverted] = useState<ImportedGraphics | null>(null)
  const [tileBase, setTileBase] = useState(0)
  const [metatileBase, setMetatileBase] = useState(0)
  const [paletteBase, setPaletteBase] = useState(0)
  const [result, setResult] = useState<TilesetEditResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptShared, setAcceptShared] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const load = async (file: File): Promise<void> => {
    setError(null)
    setResult(null)
    try {
      // The browser decodes whatever format it knows; the pipeline only ever
      // sees RGBA, so PNG, GIF, and BMP all arrive the same way.
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not read the image')
      context.drawImage(bitmap, 0, 0)

      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height)
      const banks = capacity?.freePaletteBanks.length ?? 1

      const graphics = importTiledGraphics(new Uint8Array(pixels.data.buffer), {
        width: bitmap.width,
        height: bitmap.height,
        maxBanks: Math.max(1, banks),
        maxTiles: capacity?.tileCount ?? 512,
        reserveTransparent: true
      })

      setSource({ name: file.name, width: bitmap.width, height: bitmap.height })
      setConverted(graphics)

      // Default to the earliest run that fits, which keeps later gaps intact.
      const tiles = Math.floor(graphics.tiles.length / 32)
      const metatiles =
        (graphics.report.slice.tilesWide / 2) * (graphics.report.slice.tilesTall / 2)
      setTileBase(firstFit(capacity?.freeTileRuns ?? [], tiles) ?? 0)
      setMetatileBase(firstFit(capacity?.freeMetatileRuns ?? [], metatiles) ?? 0)
      setPaletteBase(capacity?.freePaletteBanks[0] ?? 0)
    } catch (cause) {
      setSource(null)
      setConverted(null)
      setError(cause instanceof Error ? cause.message : 'That image could not be converted.')
    }
  }

  const write = async (): Promise<void> => {
    if (!converted) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewTilesetImport({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          tileset: which,
          tileBase,
          metatileBase,
          paletteBase,
          acceptShared,
          tilesBase64: toBase64(converted.tiles),
          palettesBase64: toBase64(paletteBytes(converted.palettes)),
          entries: converted.entries.map((entry) => ({ ...entry })),
          tilesWide: converted.report.slice.tilesWide,
          tilesTall: converted.report.slice.tilesTall
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the import failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!result?.preview) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, result.preview.id)
      setResult(null)
      setConverted(null)
      setSource(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the import failed.')
    } finally {
      setBusy(false)
    }
  }

  const uniqueTiles = converted ? Math.floor(converted.tiles.length / 32) : 0
  const metatiles = converted
    ? (converted.report.slice.tilesWide / 2) * (converted.report.slice.tilesTall / 2)
    : 0
  const oddSize =
    converted !== null &&
    (converted.report.slice.tilesWide % 2 !== 0 || converted.report.slice.tilesTall % 2 !== 0)

  return (
    <div className="import-panel">
      <input
        accept="image/*"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void load(file)
        }}
        ref={fileRef}
        style={{ display: 'none' }}
        type="file"
      />

      <button className="ghost-button" onClick={() => fileRef.current?.click()} type="button">
        {source ? `Replace ${source.name}` : 'Choose an image…'}
      </button>

      {capacity ? (
        <p className="crud-command-note">
          {capacity.mapsUsing} map{capacity.mapsUsing === 1 ? '' : 's'} load this {which} tileset ·{' '}
          {capacity.tileCount} tiles · {capacity.metatileCount} blocks ·{' '}
          {capacity.freePaletteBanks.length} unused palette bank
          {capacity.freePaletteBanks.length === 1 ? '' : 's'}
        </p>
      ) : null}

      {(error ?? capacityError) ? (
        <span className="map-head-problem">{error ?? capacityError}</span>
      ) : null}

      {converted && source ? (
        <>
          <Stages converted={converted} source={source} />

          {converted.problems.map((problem, index) => (
            <p className="map-note" key={index}>
              {problem}
            </p>
          ))}

          {oddSize ? (
            <p className="map-note">
              A metatile is two tiles square, so the image must be a whole number of 16-pixel
              blocks. This one is {converted.report.slice.tilesWide}×
              {converted.report.slice.tilesTall} tiles.
            </p>
          ) : null}

          <span className="eyebrow">Imported tiles</span>
          <div className="import-preview">
            {Array.from({ length: Math.min(uniqueTiles, 64) }, (_, tile) => (
              <PixelGrid
                height={8}
                key={tile}
                palette={bankOf(converted.palettes, 0)}
                pixels={unpack(converted.tiles, tile)}
                scale={4}
                showGrid={false}
                width={8}
              />
            ))}
          </div>

          <span className="eyebrow">Where it goes</span>
          <div className="import-destination">
            <Destination
              label="First tile"
              onChange={setTileBase}
              runs={capacity?.freeTileRuns ?? []}
              needed={uniqueTiles}
              value={tileBase}
            />
            <Destination
              label="First block"
              onChange={setMetatileBase}
              runs={capacity?.freeMetatileRuns ?? []}
              needed={metatiles}
              value={metatileBase}
            />
            <label className="event-field">
              <span className="field-label">First palette bank</span>
              <input
                max={15}
                min={0}
                onChange={(event) => setPaletteBase(Number(event.target.value))}
                type="number"
                value={paletteBase}
              />
            </label>
          </div>

          {(capacity?.mapsUsing ?? 0) > 1 && !result ? (
            <label className="map-toggle">
              <input
                checked={acceptShared}
                onChange={(event) => setAcceptShared(event.target.checked)}
                type="checkbox"
              />
              {capacity?.mapsUsing} maps load this tileset — change all of them
            </label>
          ) : null}

          <div className="event-editor-actions">
            <span className="overview-datum">
              {result?.preview
                ? `${result.preview.changedByteCount} ${result.preview.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
                : ''}
            </span>
            {result?.preview ? (
              <button
                className="button button--primary"
                disabled={busy}
                onClick={() => void apply()}
                type="button"
              >
                Apply
              </button>
            ) : (
              <button
                className="button button--primary"
                disabled={busy || oddSize || ((capacity?.mapsUsing ?? 0) > 1 && !acceptShared)}
                onClick={() => void write()}
                type="button"
              >
                Prepare import
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="crud-command-note">Choose an image to convert it into tiles and palettes.</p>
      )}
    </div>
  )
}

/** What each stage of the conversion did. */
function Stages({
  converted,
  source
}: {
  readonly converted: ImportedGraphics
  readonly source: { readonly width: number; readonly height: number }
}): React.JSX.Element {
  const { quantize, slice, fit, dedup } = converted.report

  const rows: readonly [string, string][] = [
    ['Decode', `${source.width} × ${source.height} pixels`],
    [
      'Quantize',
      `${quantize.colorsBefore} → ${quantize.colorsAfter} colours` +
        (quantize.worstShift > 0 ? `, worst channel moved ${quantize.worstShift}` : ', exact')
    ],
    ['Slice', `${slice.tilesWide} × ${slice.tilesTall} = ${slice.tiles} tiles`],
    [
      'Fit palettes',
      `${fit.banksUsed} bank${fit.banksUsed === 1 ? '' : 's'}, ${fit.merges} merge${
        fit.merges === 1 ? '' : 's'
      }` + (fit.tilesLosingColour > 0 ? `, ${fit.tilesLosingColour} tiles lost colour` : '')
    ],
    [
      'Deduplicate',
      `${slice.tiles} → ${dedup.unique} tiles (${Math.round(dedup.ratio * 100)}% saved)` +
        (dedup.flipped > 0 ? `, ${dedup.flipped} via flips` : '')
    ]
  ]

  return (
    <div className="import-stages">
      {rows.map(([stage, detail]) => (
        <div className="import-stage" key={stage}>
          <span className="import-stage-name">{stage}</span>
          <span className="overview-datum">{detail}</span>
        </div>
      ))}
    </div>
  )
}

/** A destination slot, with the free runs that could hold the import. */
function Destination({
  label,
  value,
  needed,
  runs,
  onChange
}: {
  readonly label: string
  readonly value: number
  readonly needed: number
  readonly runs: readonly { readonly start: number; readonly length: number }[]
  readonly onChange: (value: number) => void
}): React.JSX.Element {
  const fitting = [...runs].filter((run) => run.length >= needed).sort((a, b) => a.start - b.start)

  return (
    <label className="event-field">
      <span className="field-label">
        {label} <span className="overview-datum">needs {needed}</span>
      </span>
      <input
        min={0}
        onChange={(event) => onChange(Number(event.target.value))}
        type="number"
        value={value}
      />
      <span className="overview-datum">
        {fitting.length === 0
          ? 'no free run is long enough'
          : `free from ${fitting
              .slice(0, 3)
              .map((run) => `${run.start} (${run.length})`)
              .join(', ')}`}
      </span>
    </label>
  )
}

function firstFit(
  runs: readonly { readonly start: number; readonly length: number }[],
  needed: number
): number | null {
  return (
    [...runs].sort((a, b) => a.start - b.start).find((run) => run.length >= needed)?.start ?? null
  )
}

function unpack(tiles: Uint8Array, tile: number): number[] {
  const pixels: number[] = []
  for (let index = 0; index < 64; index += 1) {
    const packed = tiles[tile * 32 + (index >>> 1)] ?? 0
    pixels.push(index & 1 ? packed >>> 4 : packed & 0x0f)
  }
  return pixels
}

function bankOf(palettes: Uint16Array, bank: number): number[] {
  return Array.from({ length: 16 }, (_, index) => palettes[bank * 16 + index] ?? 0)
}

function paletteBytes(palettes: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(palettes.length * 2)
  palettes.forEach((color, index) => {
    bytes[index * 2] = color & 0xff
    bytes[index * 2 + 1] = (color >> 8) & 0xff
  })
  return bytes
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
