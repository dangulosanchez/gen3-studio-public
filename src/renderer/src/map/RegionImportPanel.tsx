import type {
  RegionMapGraphicsPayload,
  RegionMapImportResult,
  RegionMapRomImportResult
} from '@gen3/contracts'
import {
  composeSheetTilemap,
  importRegionGraphics,
  importSheetGraphics,
  plausibleTilemapWidths,
  type ImportedRegionGraphics,
  type ImportedSheetGraphics
} from '@gen3/gba-graphics/region-import'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import { planSheetRetile, type RegionMapDraft, type SheetRetilePlan } from '@gen3/rom-maps'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { fromBase64 } from './payload'

/** The community convention for "empty" in a tile sheet. */
const MAGENTA_KEY = { r: 163, g: 73, b: 164 }

/** A picture the browser has decoded for us. */
interface Decoded {
  readonly name: string
  readonly rgba: Uint8Array
  readonly width: number
  readonly height: number
}

/**
 * Replacing the region map's artwork with an image.
 *
 * The same glass-box discipline as the tileset importer: every stage reports
 * what it cost, because the interesting answer is almost never yes or no but
 * "it fits, and here are the three pixels it changed".
 *
 * Two things differ from importing tileset art, and both make this *easier*
 * rather than harder. An 8bpp background has one flat palette, so there is no
 * per-tile bank to fit — the hardest step of the 4bpp pipeline does not exist.
 * In exchange, a one-byte tilemap entry has no flip bits, so a mirrored tile
 * genuinely costs a second slot and the dedup ratio is lower than the same art
 * would achieve in a tileset.
 *
 * The semantic MAPSEC grid is deliberately untouched. Redrawing Hoenn does not
 * move where the cursor thinks Rustboro is, and quietly rewriting the grid to
 * match new artwork would be a guess this tool has no basis for.
 */
export function RegionImportPanel({
  graphics,
  sessionId,
  onSaved
}: {
  readonly graphics: RegionMapGraphicsPayload
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [mode, setMode] = useState<'image' | 'sheet' | 'resheet' | 'rom'>('image')
  const [source, setSource] = useState<{ name: string; width: number; height: number } | null>(null)
  const [picture, setPicture] = useState<Decoded | null>(null)
  const [raw, setRaw] = useState<{ name: string; bytes: Uint8Array } | null>(null)
  const [widthTiles, setWidthTiles] = useState(30)
  const [converted, setConverted] = useState<ImportedRegionGraphics | null>(null)
  const [originX, setOriginX] = useState(0)
  const [originY, setOriginY] = useState(0)
  const [result, setResult] = useState<RegionMapImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const rawRef = useRef<HTMLInputElement | null>(null)

  const paletteCapacity = graphics.paletteBase64.length > 0 ? colorsIn(graphics) : 32

  /** Converts whatever the two pickers currently hold, or clears. */
  const rebuild = (
    next: Decoded | null,
    tilemap: { name: string; bytes: Uint8Array } | null,
    cellsWide: number,
    asSheet: boolean
  ): void => {
    setError(null)
    setResult(null)

    if (!next) {
      setSource(null)
      setConverted(null)
      return
    }

    try {
      // In sheet mode the pair is flattened first and the pipeline's own
      // deduplication recovers the sheet's tiles — lossless, and it keeps one
      // input shape rather than two import paths.
      const flat =
        asSheet && tilemap
          ? composeSheetTilemap({
              sheet: next.rgba,
              sheetWidth: next.width,
              sheetHeight: next.height,
              tilemap: tilemap.bytes,
              widthTiles: cellsWide
            })
          : { rgba: next.rgba, width: next.width, height: next.height }

      if (asSheet && !tilemap) {
        setConverted(null)
        setSource({ name: next.name, width: next.width, height: next.height })
        return
      }

      setConverted(
        importRegionGraphics(flat.rgba, {
          width: flat.width,
          height: flat.height,
          maxColors: paletteCapacity,
          maxTiles: graphics.tileCount
        })
      )
      setSource({ name: next.name, width: flat.width, height: flat.height })
      setOriginX(0)
      setOriginY(0)
    } catch (cause) {
      setConverted(null)
      setError(cause instanceof Error ? cause.message : 'That art could not be converted.')
    }
  }

  const loadPicture = async (file: File): Promise<void> => {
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
      const decoded: Decoded = {
        name: file.name,
        rgba: new Uint8Array(pixels.data.buffer),
        width: bitmap.width,
        height: bitmap.height
      }
      setPicture(decoded)
      rebuild(decoded, raw, widthTiles, mode === 'sheet')
    } catch (cause) {
      setPicture(null)
      setSource(null)
      setConverted(null)
      setError(cause instanceof Error ? cause.message : 'That image could not be read.')
    }
  }

  const loadRaw = async (file: File): Promise<void> => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const tilemap = { name: file.name, bytes }
    setRaw(tilemap)

    // A raw tilemap carries no header, so the width is genuinely ambiguous.
    // Lead with the likeliest divisor and let the preview settle it.
    const width = plausibleTilemapWidths(bytes.length)[0] ?? widthTiles
    setWidthTiles(width)
    rebuild(picture, tilemap, width, true)
  }

  const stage = async (): Promise<void> => {
    if (!converted) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewRegionMapImport({
          sessionId,
          tiles: [...converted.tiles],
          tilemap: [...converted.tilemap],
          tilemapWidth: converted.tilemapWidth,
          tilemapHeight: converted.tilemapHeight,
          palette: [...converted.palette],
          originX,
          originY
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

  const tooWide = converted !== null && originX + converted.tilemapWidth > graphics.tilemapWidth
  const tooTall = converted !== null && originY + converted.tilemapHeight > graphics.tilemapHeight

  return (
    <div className="import-panel">
      <input
        accept="image/*"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void loadPicture(file)
        }}
        ref={fileRef}
        style={{ display: 'none' }}
        type="file"
      />
      <input
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void loadRaw(file)
        }}
        ref={rawRef}
        style={{ display: 'none' }}
        type="file"
      />

      {/* Art arrives one of three ways. A finished picture is the simple case;
          a tile sheet plus a raw byte-per-cell tilemap is what tile editors and
          older ROM tools export, and it needs flattening before conversion; and
          another ROM is read directly — bytes as stored, no conversion at all. */}
      <div className="map-view-tabs" role="tablist">
        {(
          [
            ['image', 'One image'],
            ['sheet', 'Sheet + tilemap'],
            ['resheet', 'Sheet only'],
            ['rom', 'From a ROM']
          ] as const
        ).map(([id, label]) => (
          <button
            aria-selected={mode === id}
            className={mode === id ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            key={id}
            onClick={() => {
              setMode(id)
              if (id !== 'rom' && id !== 'resheet')
                rebuild(picture, raw, widthTiles, id === 'sheet')
            }}
            role="tab"
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'rom' ? (
        <RomImportSection onSaved={onSaved} sessionId={sessionId} />
      ) : mode === 'resheet' ? (
        <SheetOnlySection graphics={graphics} onSaved={onSaved} sessionId={sessionId} />
      ) : (
        <button className="ghost-button" onClick={() => fileRef.current?.click()} type="button">
          {picture
            ? `Replace ${picture.name}`
            : mode === 'sheet'
              ? 'Choose a tile sheet…'
              : 'Choose an image…'}
        </button>
      )}

      {mode === 'sheet' ? (
        <>
          <button className="ghost-button" onClick={() => rawRef.current?.click()} type="button">
            {raw ? `Replace ${raw.name}` : 'Choose a raw tilemap…'}
          </button>

          {raw ? (
            <label className="event-field">
              <span className="field-label">Cells per row</span>
              <select
                onChange={(event) => {
                  const width = Number(event.target.value)
                  setWidthTiles(width)
                  rebuild(picture, raw, width, true)
                }}
                value={widthTiles}
              >
                {plausibleTilemapWidths(raw.bytes.length).map((width) => (
                  <option key={width} value={width}>
                    {width} × {raw.bytes.length / width}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <p className="crud-command-note">
            {raw
              ? `${raw.bytes.length} cells. A raw tilemap has no header, so pick the width that ` +
                'makes the preview look right.'
              : 'One byte per cell, row-major, naming a tile in the sheet.'}
          </p>
        </>
      ) : null}

      <p className="crud-command-note">
        {graphics.tileCount} tiles · {paletteCapacity} colours · {graphics.tilemapWidth}×
        {graphics.tilemapHeight} screen · pixels index BG palette from {graphics.paletteBaseIndex}
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}

      {mode !== 'rom' && mode !== 'resheet' && converted && source ? (
        <>
          <Stages converted={converted} source={source} />

          {converted.problems.map((problem, index) => (
            <p className="map-note" key={index}>
              {problem}
            </p>
          ))}

          {converted.merges.length > 0 ? (
            <>
              <span className="eyebrow">Colours the budget cost</span>
              <div className="import-merges">
                {converted.merges.map((merge, index) => (
                  <div className="import-merge" key={index}>
                    <Swatch color={merge.from} />
                    <span aria-hidden="true">→</span>
                    <Swatch color={merge.to} />
                    <span className="overview-datum">
                      {merge.pixels} px · shift {merge.shift}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          <span className="eyebrow">Preview</span>
          <Preview converted={converted} baseIndex={graphics.paletteBaseIndex} />

          <span className="eyebrow">Where it goes</span>
          <div className="import-destination">
            <label className="event-field">
              <span className="field-label">Origin X</span>
              <input
                max={graphics.tilemapWidth - 1}
                min={0}
                onChange={(event) => setOriginX(Number(event.target.value))}
                type="number"
                value={originX}
              />
            </label>
            <label className="event-field">
              <span className="field-label">Origin Y</span>
              <input
                max={graphics.tilemapHeight - 1}
                min={0}
                onChange={(event) => setOriginY(Number(event.target.value))}
                type="number"
                value={originY}
              />
            </label>
          </div>

          {tooWide || tooTall ? (
            <p className="map-note">
              A {converted.tilemapWidth}×{converted.tilemapHeight} image at {originX}, {originY}{' '}
              runs off the {graphics.tilemapWidth}×{graphics.tilemapHeight} screen.
            </p>
          ) : null}

          <p className="map-note">
            This replaces the artwork only. The MAPSEC grid the cursor reads is independent data and
            is left exactly as it is.
          </p>

          {result ? <Fit result={result} /> : null}

          <div className="event-editor-actions">
            <span className="overview-datum">
              {result?.preview
                ? `${result.preview.changedByteCount} ${
                    result.preview.changedByteCount === 1 ? 'byte' : 'bytes'
                  } ready`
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
                disabled={busy || tooWide || tooTall}
                onClick={() => void stage()}
                type="button"
              >
                Prepare import
              </button>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}

/** The conversion, stage by stage, with what each one cost. */
function Stages({
  converted,
  source
}: {
  readonly converted: ImportedRegionGraphics
  readonly source: { readonly width: number; readonly height: number }
}): React.JSX.Element {
  const { quantize, slice, palette, dedup } = converted.report

  return (
    <div className="import-stages">
      <Stage
        detail={`${quantize.colorsBefore} → ${quantize.colorsAfter} colours, worst channel shift ${quantize.worstShift}`}
        label="Quantize"
      />
      <Stage
        detail={`${source.width}×${source.height} → ${slice.tilesWide}×${slice.tilesTall} = ${slice.tiles} tiles`}
        label="Slice"
      />
      <Stage
        detail={
          palette.merged === 0
            ? `${palette.used} / ${palette.capacity} colours, nothing lost`
            : `${palette.used} / ${palette.capacity} colours · ${palette.merged} merged, ${palette.pixelsShifted} px changed`
        }
        label="Palette"
      />
      <Stage
        detail={`${dedup.unique} unique (${Math.round(dedup.ratio * 100)}% removed, no flips available)`}
        label="Dedup"
      />
    </div>
  )
}

function Stage({
  detail,
  label
}: {
  readonly detail: string
  readonly label: string
}): React.JSX.Element {
  return (
    <div className="import-stage">
      <span className="field-label">{label}</span>
      <span className="overview-datum">{detail}</span>
    </div>
  )
}

/** The graphics payload as the editable draft the planners work on. */
function draftOfPayload(graphics: RegionMapGraphicsPayload): RegionMapDraft {
  const paletteBytes = fromBase64(graphics.paletteBase64)
  const palette = new Uint16Array(paletteBytes.length / 2)
  for (let index = 0; index < palette.length; index += 1) {
    palette[index] = paletteBytes[index * 2] | (paletteBytes[index * 2 + 1] << 8)
  }
  return {
    tiles: fromBase64(graphics.tilesBase64),
    tileCount: graphics.tileCount,
    tilemap: fromBase64(graphics.tilemapBase64),
    tilemapWidth: graphics.tilemapWidth,
    tilemapHeight: graphics.tilemapHeight,
    palette,
    paletteBaseIndex: graphics.paletteBaseIndex
  }
}

/**
 * Replacing the tile graphics while keeping the painted arrangement.
 *
 * The opposite contract from every other tab: the arrangement lives in the
 * ROM and is edited here, the artwork lives in a sheet file the artist keeps
 * drawing in. Every tile the map uses is matched to a sheet position by its
 * pixels, the tilemap is renumbered to the sheet's ordering in the same
 * change, and after one adoption the blob is in sheet order — from then on
 * pushing an updated sheet is exact and repeatable.
 *
 * A used tile with no exact twin (the artist edited its art) maps to the
 * closest sheet tile, and staging that requires an explicit acceptance naming
 * how many cells change appearance.
 */
function SheetOnlySection({
  graphics,
  sessionId,
  onSaved
}: {
  readonly graphics: RegionMapGraphicsPayload
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [sheetName, setSheetName] = useState<string | null>(null)
  const [sheet, setSheet] = useState<ImportedSheetGraphics | null>(null)
  const [plan, setPlan] = useState<SheetRetilePlan | null>(null)
  const [keyMagenta, setKeyMagenta] = useState(true)
  const [acceptChanges, setAcceptChanges] = useState(false)
  const [result, setResult] = useState<RegionMapImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [lastFile, setLastFile] = useState<File | null>(null)

  const paletteCapacity = graphics.paletteBase64.length > 0 ? colorsIn(graphics) : 32

  const convert = async (file: File, useKey: boolean): Promise<void> => {
    setError(null)
    setResult(null)
    setAcceptChanges(false)
    try {
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not read the image')
      context.drawImage(bitmap, 0, 0)
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height)

      const imported = importSheetGraphics(new Uint8Array(pixels.data.buffer), {
        width: bitmap.width,
        height: bitmap.height,
        maxColors: paletteCapacity,
        keyColor: useKey ? MAGENTA_KEY : undefined
      })
      setSheet(imported)
      setSheetName(file.name)
      setLastFile(file)
      setPlan(planSheetRetile(draftOfPayload(graphics), imported))
    } catch (cause) {
      setSheet(null)
      setPlan(null)
      setError(cause instanceof Error ? cause.message : 'That sheet could not be converted.')
    }
  }

  const stage = async (): Promise<void> => {
    if (!sheet || !plan) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewRegionMapImport({
          sessionId,
          tiles: [...plan.tiles],
          tilemap: [...plan.tilemap],
          tilemapWidth: graphics.tilemapWidth,
          tilemapHeight: graphics.tilemapHeight,
          palette: [...plan.palette],
          originX: 0,
          originY: 0
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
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
      setSheet(null)
      setPlan(null)
      setSheetName(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const approximate = plan?.matches.filter((match) => match.kind === 'closest') ?? []

  return (
    <>
      <input
        accept="image/*"
        aria-label="Tile sheet to adopt"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void convert(file, keyMagenta)
        }}
        ref={inputRef}
        style={{ display: 'none' }}
        type="file"
      />

      <button className="ghost-button" onClick={() => inputRef.current?.click()} type="button">
        {sheetName ? `Replace ${sheetName}` : 'Choose a tile sheet…'}
      </button>

      <label className="map-toggle">
        <input
          checked={keyMagenta}
          onChange={(event) => {
            setKeyMagenta(event.target.checked)
            if (lastFile) void convert(lastFile, event.target.checked)
          }}
          type="checkbox"
        />
        Treat magenta as empty
      </label>

      <p className="crud-command-note">
        Replaces the tile graphics only. The painted arrangement stays: every tile the map uses is
        matched to a sheet position by its pixels and the map is renumbered to the sheet&apos;s
        ordering — so the sheet file becomes the tileset&apos;s source of truth.
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}

      {sheet && plan ? (
        <>
          <div className="import-stages">
            <Stage
              detail={`${sheet.tileCount} tiles · ${sheet.palette.length} colours${sheet.keyedPixels > 0 ? ` · ${sheet.keyedPixels} px keyed` : ''}`}
              label="Sheet"
            />
            <Stage
              detail={`${plan.exact} exact${plan.approximate > 0 ? ` · ${plan.approximate} approximate (${plan.changedCells} cells change)` : ' — the picture is unchanged'}`}
              label="Matched"
            />
          </div>

          {sheet.problems.map((problem, index) => (
            <p className="map-note" key={index}>
              {problem}
            </p>
          ))}

          {plan.identical ? (
            <p className="map-note">
              This sheet already matches the ROM byte for byte — there is nothing to write.
            </p>
          ) : null}

          {approximate.length > 0 ? (
            <>
              <span className="eyebrow">Tiles with no exact twin</span>
              {approximate.map((match) => (
                <p className="overview-datum" key={match.romTile}>
                  tile {match.romTile} → sheet {match.sheetTile} · {match.differingPixels} px differ
                  · {match.cells} cell{match.cells === 1 ? '' : 's'}
                </p>
              ))}
              <label className="map-toggle">
                <input
                  checked={acceptChanges}
                  onChange={(event) => setAcceptChanges(event.target.checked)}
                  type="checkbox"
                />
                {plan.changedCells} cell{plan.changedCells === 1 ? '' : 's'} change appearance — I
                looked at the preview
              </label>
            </>
          ) : null}

          <span className="eyebrow">The map, drawn with this sheet</span>
          <Preview
            baseIndex={graphics.paletteBaseIndex}
            converted={{
              tiles: plan.tiles,
              palette: plan.palette,
              tilemap: plan.tilemap,
              tilemapWidth: graphics.tilemapWidth,
              tilemapHeight: graphics.tilemapHeight
            }}
          />

          {result ? <Fit result={result} /> : null}

          <div className="event-editor-actions">
            <span className="overview-datum">
              {result?.preview
                ? `${result.preview.changedByteCount} ${
                    result.preview.changedByteCount === 1 ? 'byte' : 'bytes'
                  } ready`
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
                disabled={busy || plan.identical || (plan.approximate > 0 && !acceptChanges)}
                onClick={() => void stage()}
                type="button"
              >
                Prepare change
              </button>
            )}
          </div>
        </>
      ) : null}
    </>
  )
}

/**
 * Importing the background from another ROM.
 *
 * The whole pipeline lives in the main process: the donor is chosen in a
 * native dialog, read through the same profile matching and anchored readers
 * as the open ROM, and staged through the same draft path as every other
 * region map write. What arrives here is the outcome — a donor preview, how
 * the donor's semantic half compares, whether the streams fit, and either a
 * staged change or the reason there is none.
 */
function RomImportSection({
  sessionId,
  onSaved
}: {
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [result, setResult] = useState<RegionMapRomImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const choose = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const outcome = await requireStudioApi().previewRegionMapRomImport(sessionId)
      // Cancelling the dialog is not an outcome worth replacing one with.
      if (outcome.status !== 'cancelled') setResult(outcome)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Reading the donor ROM failed.')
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
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the import failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button className="ghost-button" disabled={busy} onClick={() => void choose()} type="button">
        {result?.fileName ? `Replace donor (${result.fileName})` : 'Choose a donor ROM…'}
      </button>

      <p className="crud-command-note">
        Reads the region map background out of another .gba — including one this tool edited — and
        stages it for this ROM byte for byte. Nothing is resampled, and the MAPSEC grid the cursor
        reads stays as it is.
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}

      {result ? (
        <>
          {result.status === 'unavailable' && result.reason ? (
            <p className="map-head-problem">{result.reason}</p>
          ) : null}

          {result.notes.map((note, index) => (
            <p className="map-note" key={index}>
              {note}
            </p>
          ))}

          {result.status === 'blocked'
            ? result.diagnostics
                .filter((one) => one.severity === 'hardware' || one.severity === 'format')
                .map((one, index) => (
                  <p className="map-head-problem" key={index}>
                    {one.message} — {one.reason}
                  </p>
                ))
            : null}

          {result.donor ? (
            <>
              <span className="eyebrow">Donor background</span>
              <DonorPreview donor={result.donor} />
            </>
          ) : null}

          {result.tiles && result.tilemap ? (
            <Fit
              result={{
                tiles: result.tiles,
                tilemap: result.tilemap,
                changedColors: result.changedColors
              }}
            />
          ) : null}

          <div className="event-editor-actions">
            <span className="overview-datum">
              {result.preview
                ? `${result.preview.changedByteCount} ${
                    result.preview.changedByteCount === 1 ? 'byte' : 'bytes'
                  } ready`
                : ''}
            </span>
            {result.preview ? (
              <button
                className="button button--primary"
                disabled={busy}
                onClick={() => void apply()}
                type="button"
              >
                Apply
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  )
}

/** The donor background exactly as its ROM stores it, composed for the eye. */
function DonorPreview({
  donor
}: {
  readonly donor: NonNullable<RegionMapRomImportResult['donor']>
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const width = donor.tilemapWidth * 8
    const height = donor.tilemapHeight * 8
    canvas.width = width
    canvas.height = height

    const rgba = composeTilemap8bppRgba(
      fromBase64(donor.tilesBase64),
      fromBase64(donor.tilemapBase64),
      donor.tilemapWidth,
      donor.tilemapHeight,
      fromBase64(donor.paletteBase64),
      donor.paletteBaseIndex
    )

    const context = canvas.getContext('2d')
    context?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  }, [donor])

  return <canvas className="region-import-preview" ref={canvasRef} />
}

/** Whether each re-encoded stream fits the span it replaces. */
function Fit({
  result
}: {
  readonly result: Pick<RegionMapImportResult, 'tiles' | 'tilemap' | 'changedColors'>
}): React.JSX.Element {
  return (
    <div className="import-stages">
      {(['tiles', 'tilemap'] as const).map((which) => {
        const fit = result[which]
        if (!fit.changed) return <Stage detail="unchanged" key={which} label={which} />
        return (
          <Stage
            detail={
              fit.shortfall > 0
                ? `${fit.encoded} bytes — ${fit.shortfall} over the ${fit.span ?? 0} available`
                : `${fit.encoded} / ${fit.span ?? 0} bytes (${(fit.span ?? 0) - fit.encoded} spare)`
            }
            key={which}
            label={which}
          />
        )
      })}
      <Stage detail={`${result.changedColors} changed`} label="Colours" />
    </div>
  )
}

/** The imported background as it would be drawn. */
function Preview({
  baseIndex,
  converted
}: {
  readonly baseIndex: number
  readonly converted: Pick<
    ImportedRegionGraphics,
    'tiles' | 'palette' | 'tilemap' | 'tilemapWidth' | 'tilemapHeight'
  >
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const width = converted.tilemapWidth * 8
    const height = converted.tilemapHeight * 8
    canvas.width = width
    canvas.height = height

    // The compositor reads absolute indices, exactly as the ROM will, so what
    // is previewed is composed the same way the written background will be.
    const tiles = Uint8Array.from(converted.tiles, (pixel) => (pixel + baseIndex) & 0xff)
    const palette = new Uint8Array(converted.palette.length * 2)
    converted.palette.forEach((color, index) => {
      palette[index * 2] = color & 0xff
      palette[index * 2 + 1] = (color >> 8) & 0xff
    })

    const rgba = composeTilemap8bppRgba(
      tiles,
      converted.tilemap,
      converted.tilemapWidth,
      converted.tilemapHeight,
      palette,
      baseIndex
    )

    const context = canvas.getContext('2d')
    context?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  }, [baseIndex, converted])

  return <canvas className="region-import-preview" ref={canvasRef} />
}

function Swatch({ color }: { readonly color: number }): React.JSX.Element {
  const channel = (shift: number): number => Math.round((((color >> shift) & 31) * 255) / 31)
  return (
    <span
      className="import-swatch"
      style={{ background: `rgb(${channel(0)}, ${channel(5)}, ${channel(10)})` }}
    />
  )
}

/** Colours the ROM's palette span holds, which is the import's budget. */
function colorsIn(graphics: RegionMapGraphicsPayload): number {
  // base64 decodes to three bytes per four characters; the palette is BGR555
  // pairs, so half that is the colour count.
  const padding = graphics.paletteBase64.endsWith('==')
    ? 2
    : graphics.paletteBase64.endsWith('=')
      ? 1
      : 0
  return Math.floor(((graphics.paletteBase64.length / 4) * 3 - padding) / 2)
}
