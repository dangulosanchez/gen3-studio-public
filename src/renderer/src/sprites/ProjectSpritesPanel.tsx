import { importTiledGraphics } from '@gen3/gba-graphics/import'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  ProjectSpriteSheetData,
  ProjectSpriteSheetsView
} from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import {
  base64FromBytes,
  bytesFromBase64,
  expandImportedSheet,
  keyOutTopLeftColor,
  remapToPalette,
  replaceFrame
} from './sprite-model'

/**
 * An overworld character's artwork, in the PNG the build actually reads.
 *
 * The project's sprites are not bytes in a ROM: each is a PNG on disk, named by
 * an `INCGFX` call, cut into frames by a pic table. So this panel works in that
 * file's terms — which sheet, how it divides, who else draws from it — rather
 * than in the ROM panel's terms of graphics ids and image tables.
 *
 * **A palette is never written, and that is not a limitation to work around.**
 * The palette the game uses is the shared file behind the tag; 65 sprites name
 * `OBJ_EVENT_PAL_TAG_NPC_1`, so writing one to suit a character recolours
 * sixty-four others. An imported picture is therefore re-expressed in the
 * palette this sheet already has — nearest colour, index by index — and the
 * panel says so before the import rather than after.
 *
 * **A sheet can be shared too.** Fourteen PNGs in this project are drawn from
 * by more than one pic table: `mauville_old_man_1.png` is the Bard and the
 * Hipster. Replacing it changes both, which the preview names.
 */

const MAX_GRAPHICS_ID = 400

export function ProjectSpritesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [graphicsId, setGraphicsId] = useState(1)
  const [view, setView] = useState<ProjectSpriteSheetsView | null>(null)
  const [sheetSymbol, setSheetSymbol] = useState<string | null>(null)
  const [data, setData] = useState<ProjectSpriteSheetData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .describeProjectSpriteSheets({ sessionId, graphicsId })
      .then((result) => {
        if (canceled) return
        setView(result)
        // Null when the sprite could not be described, which also clears the
        // sheet below rather than leaving the last sprite's pixels on screen
        // under a new sprite's name.
        setSheetSymbol(result.sheets[0]?.sheetSymbol ?? null)
        setData(null)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the sprite failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [graphicsId, sessionId, version])

  useEffect(() => {
    if (!sessionId || sheetSymbol === null) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectSpriteSheet({ sessionId, graphicsId, sheetSymbol })
      .then((result) => {
        if (!canceled) setData(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the sheet failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [graphicsId, sessionId, sheetSymbol, version])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to edit the art its overworld sprites draw from.</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Overworld Artwork</h2>
        <p className="crud-command-note">
          Every frame here comes from a PNG the build reads at compile time. An edit rewrites that
          file; nothing is patched into a ROM, and the next <code>make</code> picks it up.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <section className="card card--wide">
        <label className="field-label">
          Which sprite <em>its OBJ_EVENT_GFX graphics id</em>
        </label>
        <input
          aria-label="Graphics id"
          max={MAX_GRAPHICS_ID}
          min={0}
          onChange={(changeEvent) => {
            const next = Number.parseInt(changeEvent.target.value, 10)
            if (Number.isInteger(next)) setGraphicsId(next)
          }}
          type="number"
          value={graphicsId}
        />

        {view !== null && view.status === 'unavailable' ? (
          // The refusal is the answer. Fourteen of this project's sprites
          // cannot be written and each says why — a generated .4bpp sheet, an
          // 8bpp one, a PNG that is not a whole grid of the declared frame.
          <div className="error-card error-card--compact">{view.reason}</div>
        ) : view !== null && view.sheets.length > 1 ? (
          <>
            <label className="field-label">
              Which sheet <em>this sprite draws from {view.sheets.length}</em>
            </label>
            <select
              aria-label="Which sheet"
              onChange={(changeEvent) => setSheetSymbol(changeEvent.target.value)}
              value={sheetSymbol ?? ''}
            >
              {view.sheets.map((sheet) => (
                <option key={sheet.sheetSymbol} value={sheet.sheetSymbol}>
                  {sheet.sheetPath} ({sheet.frameCount} frames)
                </option>
              ))}
            </select>
          </>
        ) : null}

        {data !== null && (
          <SheetEditor
            data={data}
            graphicsId={graphicsId}
            key={`${data.sheet.sheetSymbol}:${version}`}
            sessionId={sessionId}
          />
        )}
      </section>
    </div>
  )
}

/** One sheet: drawn, divided into frames, and replaceable whole or by frame. */
function SheetEditor({
  data,
  graphicsId,
  sessionId
}: {
  readonly data: ProjectSpriteSheetData
  readonly graphicsId: number
  readonly sessionId: string
}): React.JSX.Element {
  const sheet = data.sheet
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [indices, setIndices] = useState<number[]>(() => [
    ...bytesFromBase64(data.image.indicesBase64)
  ])
  const [frame, setFrame] = useState(0)
  const [scope, setScope] = useState<'sheet' | 'frame'>('frame')
  const [keyOut, setKeyOut] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)

  const original = useMemo(
    () => [...bytesFromBase64(data.image.indicesBase64)],
    [data.image.indicesBase64]
  )

  const colors = useMemo(() => {
    if (data.paletteBase64 === null) return null
    const bytes = bytesFromBase64(data.paletteBase64)
    const out: number[] = []
    for (let at = 0; at + 1 < bytes.length; at += 2) out.push(bytes[at] | (bytes[at + 1] << 8))
    return out
  }, [data.paletteBase64])

  // Drawn at the sheet's own size and scaled by CSS, so a 16×32 frame stays
  // crisp instead of being resampled into mush.
  useEffect(() => {
    const target = canvas.current
    if (!target) return
    const context = target.getContext('2d')
    if (!context) return
    const image = context.createImageData(sheet.sheetWidth, sheet.sheetHeight)
    for (let at = 0; at < indices.length; at += 1) {
      const color = colors?.[indices[at]] ?? 0
      const red = (color & 0x1f) << 3
      const green = ((color >> 5) & 0x1f) << 3
      const blue = ((color >> 10) & 0x1f) << 3
      image.data[at * 4] = red
      image.data[at * 4 + 1] = green
      image.data[at * 4 + 2] = blue
      // Index 0 is the transparent one on every overworld sheet, and drawing it
      // opaque would show a colour the game never puts on screen.
      image.data[at * 4 + 3] = indices[at] === 0 ? 0 : 255
    }
    context.clearRect(0, 0, sheet.sheetWidth, sheet.sheetHeight)
    context.putImageData(image, 0, 0)
  }, [colors, indices, sheet.sheetHeight, sheet.sheetWidth])

  const changed = useMemo(
    () => indices.some((value, at) => value !== original[at]),
    [indices, original]
  )

  const importPng = useCallback(
    async (file: File): Promise<void> => {
      setProblem(null)
      setNotice(null)
      try {
        const bitmap = await createImageBitmap(file)
        const scratch = document.createElement('canvas')
        scratch.width = bitmap.width
        scratch.height = bitmap.height
        const context = scratch.getContext('2d')
        if (!context) throw new Error('This browser gave no 2D context to read the image with')
        context.drawImage(bitmap, 0, 0)
        const drawn = Uint8Array.from(context.getImageData(0, 0, bitmap.width, bitmap.height).data)
        const rgba = keyOut ? keyOutTopLeftColor(drawn, bitmap.width, bitmap.height) : drawn

        const wantWidth = scope === 'sheet' ? sheet.sheetWidth : sheet.frameWidth
        const wantHeight = scope === 'sheet' ? sheet.sheetHeight : sheet.frameHeight
        if (bitmap.width !== wantWidth || bitmap.height !== wantHeight) {
          throw new Error(
            `${file.name} is ${bitmap.width}×${bitmap.height}; ` +
              `${scope === 'sheet' ? 'the whole sheet' : 'one frame'} is ${wantWidth}×${wantHeight}. ` +
              `The size is declared by ${sheet.infoSymbol} and by the build, so nothing here crops or pads.`
          )
        }

        const imported = importTiledGraphics(rgba, {
          width: bitmap.width,
          height: bitmap.height,
          maxBanks: 1,
          maxTiles: (bitmap.width / 8) * (bitmap.height / 8),
          reserveTransparent: true
        })
        const expanded = expandImportedSheet(imported, bitmap.width, bitmap.height)

        // Re-expressed in the sheet's own palette rather than bringing one.
        // That file is shared by every sprite naming the same tag, so an import
        // that brought its colours would recolour all of them.
        const mapped =
          colors === null
            ? expanded.indices
            : remapToPalette(expanded.indices, expanded.colors, colors)

        setIndices(
          scope === 'sheet'
            ? mapped
            : replaceFrame(indices, sheet.sheetWidth, sheet.frameHeight, frame, mapped)
        )
        setNotice(
          `${file.name}: ${bitmap.width}×${bitmap.height}, ` +
            `${imported.report.quantize.colorsAfter} colours after quantizing ` +
            `(worst channel shift ${imported.report.quantize.worstShift}/255), ` +
            `re-expressed in ${sheet.paletteTag}` +
            (colors === null
              ? ' — which could not be resolved, so the indices were kept as they came'
              : '')
        )
      } catch (cause: unknown) {
        setProblem(cause instanceof Error ? cause.message : 'Reading that image failed.')
      }
    },
    [colors, frame, indices, keyOut, scope, sheet]
  )

  const stage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectSpriteEdit({
          sessionId,
          graphicsId,
          sheetSymbol: sheet.sheetSymbol,
          // Always the whole sheet's pixels: the frame path exists on the
          // writer for a caller that has only a frame, and this one has already
          // composited the frame into the sheet it is looking at.
          frameIndex: null,
          image: {
            width: sheet.sheetWidth,
            height: sheet.sheetHeight,
            indicesBase64: base64FromBytes(Uint8Array.from(indices))
          }
        })
      )
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [graphicsId, indices, sessionId, sheet])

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
    <>
      <header className="card-heading-row">
        <h2>{sheet.sheetPath.split('/').slice(-2).join('/')}</h2>
        <code>{sheet.sheetSymbol}</code>
      </header>

      <p className="crud-command-note">
        {sheet.sheetWidth}×{sheet.sheetHeight}, {sheet.frameCount}{' '}
        {sheet.frameCount === 1 ? 'frame' : 'frames'} of {sheet.frameWidth}×{sheet.frameHeight} in{' '}
        {sheet.columns}×{sheet.rows} · {sheet.picTable} ·{' '}
        {sheet.ascending ? 'ascending frames' : 'explicit frame table'}
      </p>

      {sheet.usedBy.length > 1 && (
        <div className="error-card error-card--compact">
          This PNG is also drawn from by{' '}
          {sheet.usedBy.filter((n) => n !== sheet.picTable).join(', ')}. Anything written here
          changes those characters too.
        </div>
      )}

      <p className="crud-command-note">
        Palette: <code>{sheet.paletteTag}</code>
        {sheet.palettePath === null
          ? ' — the file behind it could not be resolved, so colours below are the PNG’s own'
          : ` from ${sheet.palettePath}`}
        {sheet.paletteSharedBy > 1
          ? `, shared by ${sheet.paletteSharedBy} sprites — which is why nothing here writes it`
          : ''}
      </p>

      {sheet.notes.map((note) => (
        <p className="crud-command-note" key={note}>
          {note}
        </p>
      ))}

      <canvas
        aria-label="Sprite sheet"
        className="project-sprite__canvas"
        height={sheet.sheetHeight}
        ref={canvas}
        style={{ width: sheet.sheetWidth * 3, height: sheet.sheetHeight * 3 }}
        width={sheet.sheetWidth}
      />

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}
      {notice !== null && <p className="crud-command-note">{notice}</p>}

      <label className="field-label">Replace</label>
      <select
        aria-label="What to replace"
        onChange={(changeEvent) => setScope(changeEvent.target.value as 'sheet' | 'frame')}
        value={scope}
      >
        <option value="frame">
          One frame ({sheet.frameWidth}×{sheet.frameHeight})
        </option>
        <option value="sheet">
          The whole sheet ({sheet.sheetWidth}×{sheet.sheetHeight})
        </option>
      </select>

      {scope === 'frame' && (
        <>
          <label className="field-label">
            Which frame <em>left to right, then down</em>
          </label>
          <select
            aria-label="Which frame"
            onChange={(changeEvent) => setFrame(Number.parseInt(changeEvent.target.value, 10))}
            value={frame}
          >
            {Array.from({ length: sheet.frameCount }, (_, at) => (
              <option key={at} value={at}>
                Frame {at}
              </option>
            ))}
          </select>
        </>
      )}

      {/* Its own column: these three are inline elements and the card lays its
          children out in a row, which put the file button on top of the
          checkbox's own words. */}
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
          aria-label="Import a PNG"
          onChange={(changeEvent) => {
            const file = changeEvent.target.files?.[0]
            if (file) void importPng(file)
          }}
          type="file"
        />
      </div>

      <div className="shops__actions">
        <button
          className="button"
          disabled={busy || !changed}
          onClick={() => void stage()}
          type="button"
        >
          Preview this replacement
        </button>
        <button
          className="button button--quiet"
          disabled={busy || !changed}
          onClick={() => {
            setIndices(original)
            setNotice(null)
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
            <code>{sheet.sheetPath}</code>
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
          <p className="crud-command-note">
            A PNG’s byte count moves with its compression, so the pixel count above is the number
            that means anything here.
          </p>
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
    </>
  )
}
