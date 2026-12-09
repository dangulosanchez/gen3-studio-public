import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeSetPreview, ProjectRegionArtView } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import { base64FromBytes, bytesFromBase64, keyOutTopLeftColor } from '../sprites/sprite-model'
import './project-region-art.css'

/**
 * The picture the region map is drawn from.
 *
 * Three files — an 8bpp PNG of tiles, a tilemap of which tile sits where, and a
 * JASC palette — and until now the app could draw all three and change none of
 * them. This is the one graphics domain in the project backend where **the
 * palette is safe to write**: each `.pal` here is named by exactly one
 * declaration in `region_map.c`, so recolouring Hoenn recolours Hoenn. An
 * overworld sprite's palette is shared by sixty-five others and the writer
 * refuses it; this one is not.
 *
 * Two things the panel states rather than quietly honouring:
 *
 * **The build ships fewer tiles than the sheet holds.** Hoenn's `map.png` is
 * 240 tiles and its `INCGFX` line says `-num_tiles 233`. Art in the last seven
 * is art the game never reads — reported, not refused, because the fix is to
 * change the declaration rather than the picture.
 *
 * **The Pokédex area screen is a different picture.** Its own sheet, its own
 * palette, its own `-num_tiles`. Replacing the Pokénav map leaves it alone, and
 * somebody who redrew Hoenn and then opened the Pokédex would otherwise read
 * that as a half-failed write.
 */
export function ProjectRegionArtPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectRegionArtView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [variant, setVariant] = useState('hoenn')

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectRegionArt(sessionId, variant)
      .then((result) => {
        if (!canceled) setView(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the region map art failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, variant, version])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>
          Open a pokeemerald-expansion project to edit the picture its region map is drawn from.
        </p>
      </div>
    )
  }

  if (view !== null && view.status !== 'ready') {
    return (
      <div className="entity-empty-state">
        <p>{view.reason}</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="panel-heading">
        <div className="project-region-art-heading">
          <div>
            <h2>Region Map Artwork</h2>
            <p className="crud-command-note">Five source maps, each with its own owned assets.</p>
          </div>
          {view !== null && view.variants.length > 0 && (
            <label>
              <span>Source map</span>
              <select
                aria-label="Region map artwork"
                onChange={(event) => setVariant(event.target.value)}
                value={variant}
              >
                {view.variants.map((candidate) => (
                  <option key={candidate.key} value={candidate.key}>
                    {candidate.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p className="crud-command-note">
          {view === null
            ? 'Reading the region map…'
            : 'The sheet, the tilemap and the palette are files the build reads at compile time. An edit rewrites them; the next make picks it up.'}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view !== null && view.art !== null && (
        <RegionArtEditor key={`${variant}:${version}`} sessionId={sessionId} view={view} />
      )}
    </div>
  )
}

function RegionArtEditor({
  sessionId,
  view
}: {
  readonly sessionId: string
  readonly view: ProjectRegionArtView
}): React.JSX.Element {
  const art = view.art!
  const sheetCanvas = useRef<HTMLCanvasElement | null>(null)
  const mapCanvas = useRef<HTMLCanvasElement | null>(null)
  const [indices, setIndices] = useState<number[]>(() => [...bytesFromBase64(view.indicesBase64)])
  const [colors, setColors] = useState<number[]>(() => wordsFrom(view.paletteBase64))
  const [tilemap, setTilemap] = useState<number[]>(() => [...bytesFromBase64(view.tilemapBase64)])
  const [selectedTile, setSelectedTile] = useState(0)
  const [keyOut, setKeyOut] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const previewColumns = Math.min(30, art.tilemapWidth)
  const previewRows = Math.min(20, art.tilemapHeight)

  const original = useMemo(() => [...bytesFromBase64(view.indicesBase64)], [view.indicesBase64])
  const originalColors = useMemo(() => wordsFrom(view.paletteBase64), [view.paletteBase64])
  const originalTilemap = useMemo(
    () => [...bytesFromBase64(view.tilemapBase64)],
    [view.tilemapBase64]
  )

  useEffect(() => {
    const target = sheetCanvas.current
    if (!target) return
    const context = target.getContext('2d')
    if (!context) return
    const image = context.createImageData(art.sheetWidth, art.sheetHeight)
    for (let at = 0; at < indices.length; at += 1) {
      // The palette loads at an absolute BG index, so a pixel's index is an
      // offset into that window rather than into the file from zero.
      const slot = indices[at] - art.paletteBaseIndex
      const color = slot >= 0 && slot < colors.length ? colors[slot] : 0
      image.data[at * 4] = (color & 0x1f) << 3
      image.data[at * 4 + 1] = ((color >> 5) & 0x1f) << 3
      image.data[at * 4 + 2] = ((color >> 10) & 0x1f) << 3
      image.data[at * 4 + 3] = 255
    }
    context.putImageData(image, 0, 0)
  }, [art.paletteBaseIndex, art.sheetHeight, art.sheetWidth, colors, indices])

  useEffect(() => {
    const target = mapCanvas.current
    if (!target) return
    const context = target.getContext('2d')
    if (!context) return
    const width = previewColumns * 8
    const height = previewRows * 8
    const image = context.createImageData(width, height)
    const tilesAcross = art.sheetWidth / 8
    for (let cellY = 0; cellY < previewRows; cellY += 1) {
      for (let cellX = 0; cellX < previewColumns; cellX += 1) {
        const tile = tilemap[cellY * art.tilemapWidth + cellX] ?? 0
        const tileX = (tile % tilesAcross) * 8
        const tileY = Math.floor(tile / tilesAcross) * 8
        for (let pixelY = 0; pixelY < 8; pixelY += 1) {
          for (let pixelX = 0; pixelX < 8; pixelX += 1) {
            const paletteIndex = indices[(tileY + pixelY) * art.sheetWidth + tileX + pixelX] ?? 0
            const slot = paletteIndex - art.paletteBaseIndex
            const color = slot >= 0 && slot < colors.length ? colors[slot] : 0
            const at = ((cellY * 8 + pixelY) * width + cellX * 8 + pixelX) * 4
            image.data[at] = (color & 0x1f) << 3
            image.data[at + 1] = ((color >> 5) & 0x1f) << 3
            image.data[at + 2] = ((color >> 10) & 0x1f) << 3
            image.data[at + 3] = 255
          }
        }
      }
    }
    context.putImageData(image, 0, 0)
  }, [art, colors, indices, previewColumns, previewRows, tilemap])

  const pixelsChanged = useMemo(
    () => indices.reduce((total, value, at) => total + (value === original[at] ? 0 : 1), 0),
    [indices, original]
  )
  const colorsChanged = useMemo(
    () => colors.reduce((total, value, at) => total + (value === originalColors[at] ? 0 : 1), 0),
    [colors, originalColors]
  )
  const tilemapChanged = useMemo(
    () => tilemap.reduce((total, value, at) => total + (value === originalTilemap[at] ? 0 : 1), 0),
    [originalTilemap, tilemap]
  )

  const importPng = useCallback(
    async (file: File): Promise<void> => {
      setProblem(null)
      setNotice(null)
      try {
        const bitmap = await createImageBitmap(file)
        if (bitmap.width !== art.sheetWidth || bitmap.height !== art.sheetHeight) {
          throw new Error(
            `${file.name} is ${bitmap.width}×${bitmap.height}; this sheet is ${art.sheetWidth}×${art.sheetHeight}. Nothing here crops or pads.`
          )
        }
        const scratch = document.createElement('canvas')
        scratch.width = bitmap.width
        scratch.height = bitmap.height
        const context = scratch.getContext('2d')
        if (!context) throw new Error('This browser gave no 2D context to read the image with')
        context.drawImage(bitmap, 0, 0)
        const drawn = Uint8Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data)
        const rgba = keyOut ? keyOutTopLeftColor(drawn, bitmap.width, bitmap.height) : drawn

        // Mapped onto the palette this sheet already has, rather than
        // quantized to a new one. The sheet is 8bpp but its palette window is
        // only 32 colours wide and loads at an absolute BG index, so a generic
        // 4bpp import would both lose half the colours and write indices from
        // zero that the game would read out of the wrong window.
        const mapped: number[] = []
        let worst = 0
        for (let at = 0; at < rgba.length; at += 4) {
          let best = 0
          let bestDistance = Number.POSITIVE_INFINITY
          for (let slot = 0; slot < colors.length; slot += 1) {
            const word = colors[slot]
            const dr = ((word & 0x1f) << 3) - rgba[at]
            const dg = (((word >> 5) & 0x1f) << 3) - rgba[at + 1]
            const db = (((word >> 10) & 0x1f) << 3) - rgba[at + 2]
            const distance = dr * dr + dg * dg + db * db
            if (distance < bestDistance) {
              bestDistance = distance
              best = slot
            }
          }
          worst = Math.max(worst, Math.round(Math.sqrt(bestDistance)))
          mapped.push(best + art.paletteBaseIndex)
        }
        setIndices(mapped)
        setPreview(null)
        setNotice(
          `${file.name}: ${bitmap.width}×${bitmap.height}, mapped onto this map's ${colors.length} colours — worst colour moved ${worst}/255. Edit the palette below if the picture needs different ones.`
        )
      } catch (cause: unknown) {
        setProblem(cause instanceof Error ? cause.message : 'Reading that image failed.')
      }
    },
    [art.paletteBaseIndex, art.sheetHeight, art.sheetWidth, colors, keyOut]
  )

  const stage = useCallback(
    async (kind: 'tiles' | 'palette' | 'tilemap'): Promise<void> => {
      setBusy(true)
      setProblem(null)
      try {
        setPreview(
          await requireStudioApi().previewProjectRegionArtEdit({
            sessionId,
            variant: art.variant,
            edit:
              kind === 'tiles'
                ? {
                    kind: 'tiles',
                    width: art.sheetWidth,
                    height: art.sheetHeight,
                    indicesBase64: base64FromBytes(Uint8Array.from(indices))
                  }
                : kind === 'palette'
                  ? { kind: 'palette', colorsBase64: base64FromBytes(bytesOf(colors)) }
                  : {
                      kind: 'tilemap',
                      cells: tilemap.flatMap((tile, at) =>
                        tile === originalTilemap[at]
                          ? []
                          : [
                              {
                                x: at % art.tilemapWidth,
                                y: Math.floor(at / art.tilemapWidth),
                                tile
                              }
                            ]
                      )
                    }
          })
        )
      } catch (cause: unknown) {
        setPreview(null)
        setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [
      art.sheetHeight,
      art.sheetWidth,
      art.tilemapWidth,
      art.variant,
      colors,
      indices,
      originalTilemap,
      sessionId,
      tilemap
    ]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  return (
    <section className="card card--wide">
      <header className="card-heading-row">
        <h2>{art.variant}</h2>
        <code>{art.tilesPath}</code>
      </header>

      <p className="crud-command-note">
        {art.sheetWidth}×{art.sheetHeight} at {art.bitDepth}bpp · {art.sheetTileCount} tiles, of
        which the build ships{' '}
        {art.declaredTileCount === null ? 'all of them' : art.declaredTileCount}
        {art.unusedTileCount > 0
          ? ` — the last ${art.unusedTileCount} are pixels the game never reads`
          : ''}{' '}
        · tilemap {art.tilemapWidth}×{art.tilemapHeight} · palette {art.paletteColorCount} colours
        at index {art.paletteBaseIndex}
      </p>

      {art.pokedexCounterpart !== null && (
        <p className="crud-command-note">
          The Pokédex area screen draws a different picture — <code>{art.pokedexCounterpart}</code>{' '}
          — and this edit leaves it alone.
        </p>
      )}
      {art.notes.map((note) => (
        <p className="crud-command-note" key={note}>
          {note}
        </p>
      ))}

      <div className="project-region-art-compositor">
        <div className="project-region-art-stage">
          <header>
            <div>
              <span>Hardware preview</span>
              <strong>
                {previewColumns * 8}×{previewRows * 8}px GBA viewport
              </strong>
            </div>
            <small>
              First {previewColumns}×{previewRows} of {art.tilemapWidth}×{art.tilemapHeight} cells ·
              click to paint tile {selectedTile}
            </small>
          </header>
          <canvas
            aria-label="Composed region map"
            height={previewRows * 8}
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect()
              const x = Math.min(
                previewColumns - 1,
                Math.floor(((event.clientX - bounds.left) / bounds.width) * previewColumns)
              )
              const y = Math.min(
                previewRows - 1,
                Math.floor(((event.clientY - bounds.top) / bounds.height) * previewRows)
              )
              const at = y * art.tilemapWidth + x
              setTilemap((held) => held.map((tile, index) => (index === at ? selectedTile : tile)))
              setPreview(null)
            }}
            ref={mapCanvas}
            width={previewColumns * 8}
          />
        </div>

        <aside className="project-region-art-tiles">
          <header>
            <div>
              <span>Source tiles</span>
              <strong>Tile {selectedTile}</strong>
            </div>
            <small>Only 0–{art.maxTileId} can be built</small>
          </header>
          <canvas
            aria-label="Region map sheet"
            height={art.sheetHeight}
            onClick={(event) => {
              const bounds = event.currentTarget.getBoundingClientRect()
              const pixelX = Math.floor(
                ((event.clientX - bounds.left) / bounds.width) * art.sheetWidth
              )
              const pixelY = Math.floor(
                ((event.clientY - bounds.top) / bounds.height) * art.sheetHeight
              )
              const tile = Math.floor(pixelY / 8) * (art.sheetWidth / 8) + Math.floor(pixelX / 8)
              if (tile <= art.maxTileId) setSelectedTile(tile)
            }}
            ref={sheetCanvas}
            width={art.sheetWidth}
          />
          {art.unusedTileCount > 0 && (
            <p>
              The final {art.unusedTileCount} source tiles are build-excluded and cannot be painted
              into the map.
            </p>
          )}
        </aside>
      </div>

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}
      {notice !== null && <p className="crud-command-note">{notice}</p>}

      <div className="project-sprite__import">
        <label className="checkbox-label">
          <input
            checked={keyOut}
            onChange={(changeEvent) => setKeyOut(changeEvent.target.checked)}
            type="checkbox"
          />
          Treat the top-left colour as transparent
        </label>
        <input
          accept="image/png"
          aria-label="Import a region map PNG"
          onChange={(changeEvent) => {
            const file = changeEvent.target.files?.[0]
            if (file) void importPng(file)
          }}
          type="file"
        />
      </div>

      <label className="field-label">
        Palette <em>this file is not shared, so editing it recolours only this map</em>
      </label>
      <div className="region-art__swatches">
        {colors.map((color, at) => (
          <input
            aria-label={`Colour ${at}`}
            key={at}
            onChange={(changeEvent) => {
              const next = [...colors]
              next[at] = wordFromHex(changeEvent.target.value)
              setColors(next)
              setPreview(null)
            }}
            type="color"
            value={hexFromWord(color)}
          />
        ))}
      </div>

      <div className="shops__actions">
        <button
          className="button"
          disabled={busy || pixelsChanged === 0}
          onClick={() => void stage('tiles')}
          type="button"
        >
          Preview {pixelsChanged.toLocaleString()} pixels
        </button>
        <button
          className="button"
          disabled={busy || colorsChanged === 0}
          onClick={() => void stage('palette')}
          type="button"
        >
          Preview {colorsChanged} colours
        </button>
        <button
          className="button"
          disabled={busy || tilemapChanged === 0}
          onClick={() => void stage('tilemap')}
          type="button"
        >
          Preview {tilemapChanged} map {tilemapChanged === 1 ? 'cell' : 'cells'}
        </button>
        <button
          className="button button--quiet"
          disabled={busy || (pixelsChanged === 0 && colorsChanged === 0 && tilemapChanged === 0)}
          onClick={() => {
            setIndices(original)
            setColors(originalColors)
            setTilemap(originalTilemap)
            setNotice(null)
            setPreview(null)
          }}
          type="button"
        >
          Reset
        </button>
      </div>

      {preview !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{preview.title}</h2>
          </header>
          <ol className="learn__egg-moves">
            {(preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          {!preview.canApply && preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{preview.blockedReason}</div>
          )}
          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

/** Little-endian BGR555 pairs back into words. */
function wordsFrom(base64: string): number[] {
  const bytes = bytesFromBase64(base64)
  const out: number[] = []
  for (let at = 0; at + 1 < bytes.length; at += 2) out.push(bytes[at] | (bytes[at + 1] << 8))
  return out
}

function bytesOf(words: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(words.length * 2)
  words.forEach((word, at) => {
    bytes[at * 2] = word & 0xff
    bytes[at * 2 + 1] = (word >> 8) & 0xff
  })
  return bytes
}

/** BGR555 to the eight-bit hex a colour input wants, and back. */
function hexFromWord(word: number): string {
  const to8 = (five: number): number => (five << 3) | (five >> 2)
  const red = to8(word & 0x1f)
  const green = to8((word >> 5) & 0x1f)
  const blue = to8((word >> 10) & 0x1f)
  return `#${[red, green, blue].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function wordFromHex(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16)
  const five = (eight: number): number => (eight >> 3) & 0x1f
  return five((value >> 16) & 0xff) | (five((value >> 8) & 0xff) << 5) | (five(value & 0xff) << 10)
}
