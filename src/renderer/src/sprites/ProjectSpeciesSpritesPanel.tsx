import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  ProjectSpeciesGraphicsView,
  ProjectSpeciesPalette,
  ProjectSpeciesSheetData
} from '@gen3/contracts'
import { encodeBgr555, unpackBgr555 } from '@gen3/gba-graphics/color'
import { scaleFiveBit } from '@gen3/gba-graphics/tiles'
import { requireStudioApi } from '../studio-api'
import { SpeciesPicker } from '@renderer/species/SpeciesPicker'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { base64FromBytes, bytesFromBase64, keyOutTopLeftColor } from './sprite-model'
import './project-species-sprites.css'

/**
 * A species' battle sprites, as the PNGs the build reads.
 *
 * Sprite Studio does this for a ROM. On a project the same five things — front
 * pic, back pic, icon, palette, shiny palette — are files under
 * `graphics/pokemon/`, and the panel works in their terms.
 *
 * **The palette is per species here, so it is editable.** 6,210 `.pal` files
 * and not one is named by two symbols; the only sharing is between sibling
 * forms of the same Pokémon, which the panel names when it applies. That is the
 * opposite of an overworld sprite, where sixty-five share a tag and the writer
 * refuses to touch it.
 *
 * **An imported picture is mapped onto the species' own palette** rather than
 * bringing one. The `.pal` file is what the game loads — a PNG's own `PLTE` is
 * ignored by the build — so an import that quantized to new colours would look
 * right here and wrong in battle. Editing the colours is a separate, deliberate
 * act with its own preview.
 */
/** The three pic fields, spelled as the species entry spells them. */
type SpriteField = 'frontPic' | 'backPic' | 'iconSprite'

export function ProjectSpeciesSpritesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [species, setSpecies] = useState('SPECIES_TREECKO')
  const [typed, setTyped] = useState('SPECIES_TREECKO')
  const [view, setView] = useState<ProjectSpeciesGraphicsView | null>(null)
  const [field, setField] = useState<SpriteField>('frontPic')
  const [data, setData] = useState<ProjectSpeciesSheetData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectSpeciesGraphics({ sessionId, species })
      .then((result) => {
        if (canceled) return
        setView(result)
        setData(null)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled)
          setError(cause instanceof Error ? cause.message : 'Reading the species failed.')
      })
    return () => {
      canceled = true
    }
  }, [sessionId, species, version])

  useEffect(() => {
    if (!sessionId || view === null || view.status !== 'ready') return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectSpeciesSheet({ sessionId, species, field })
      .then((result) => {
        if (!canceled) setData(result)
      })
      .catch((cause: unknown) => {
        if (!canceled)
          setError(cause instanceof Error ? cause.message : 'Reading the sheet failed.')
      })
    return () => {
      canceled = true
    }
  }, [sessionId, species, field, view, version])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to edit the art its Pokémon are drawn from.</p>
      </div>
    )
  }

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Pokémon Sprites</h2>
        <p className="crud-command-note">
          Front pics, back pics, icons and palettes, as the PNGs and JASC palettes the build reads.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <section className="card card--wide">
        <label className="field-label">
          Which Pokémon <em>a species constant</em>
        </label>
        <div className="project-sprite__import">
          {/* A list rather than a memory test. Getting this constant wrong is
              not a bad edit here — it is a blank panel — so the names are
              offered, including when the last attempt failed. */}
          <SpeciesPicker
            ariaLabel="Choose which Pokémon"
            onChange={(chosen) => {
              if (!chosen.constant) return
              setTyped(chosen.constant)
              setSpecies(chosen.constant)
            }}
            sessionId={sessionId}
            value={species}
          />
          <input
            aria-label="Species constant"
            className="heal__constant"
            list="project-species-constants"
            onChange={(changeEvent) => setTyped(changeEvent.target.value)}
            onKeyDown={(keyEvent) => {
              if (keyEvent.key === 'Enter') setSpecies(typed.trim().toUpperCase())
            }}
            placeholder="SPECIES_TREECKO"
            type="text"
            value={typed}
          />
          <datalist id="project-species-constants">
            {(view?.speciesChoices ?? []).map((constant) => (
              <option key={constant} value={constant} />
            ))}
          </datalist>
          <button
            className="button"
            onClick={() => setSpecies(typed.trim().toUpperCase())}
            type="button"
          >
            Show it
          </button>
        </div>

        {view !== null && view.status === 'unavailable' ? (
          // 243 of the project's species designators are written through a
          // macro that names no fields — the file genuinely does not say where
          // their art is, and this says so rather than showing an empty pane.
          <div className="error-card error-card--compact">{view.reason}</div>
        ) : view !== null ? (
          <>
            <p className="crud-command-note">
              Declared in <code>{view.sourcePath}</code>.{' '}
              {view.palettes
                .map((palette) => `${palette.field}: ${palette.colors.length} colours`)
                .join(' · ')}
            </p>

            <label className="field-label">Which picture</label>
            <select
              aria-label="Which sprite"
              onChange={(changeEvent) => setField(changeEvent.target.value as SpriteField)}
              value={field}
            >
              {view.sheets.map((sheet) => (
                <option key={sheet.field} value={sheet.field}>
                  {sheet.field} — {sheet.sheetWidth}×{sheet.sheetHeight}, {sheet.frameCount}{' '}
                  {sheet.frameCount === 1 ? 'frame' : 'frames'} at {sheet.bitDepth}bpp
                </option>
              ))}
            </select>

            {data !== null && (
              <SheetEditor
                data={data}
                field={field}
                key={`${species}:${field}:${version}`}
                sessionId={sessionId}
                species={species}
              />
            )}

            <div className="project-species-palettes">
              {view.palettes.map((palette) => (
                <PaletteWorkbench
                  key={`${species}:${palette.field}:${version}`}
                  palette={palette}
                  sessionId={sessionId}
                  sheetData={data}
                  species={species}
                />
              ))}
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}

function PaletteWorkbench({
  palette,
  sessionId,
  sheetData,
  species
}: {
  readonly palette: ProjectSpeciesPalette
  readonly sessionId: string
  readonly sheetData: ProjectSpeciesSheetData | null
  readonly species: string
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const original = useMemo(
    () => palette.colors.map((color) => encodeBgr555(color.red, color.green, color.blue)),
    [palette.colors]
  )
  const [colors, setColors] = useState<number[]>(original)
  const [selected, setSelected] = useState<PaletteSlot | null>({ bank: 0, index: 1 })
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const changed = colors.reduce(
    (total, color, index) => total + (color === original[index] ? 0 : 1),
    0
  )
  const selectedIndex = selected ? selected.bank * 16 + selected.index : null

  useEffect(() => {
    const target = canvas.current
    if (!target || sheetData === null) return
    const context = target.getContext('2d')
    if (!context) return
    const { sheet } = sheetData
    const indices = bytesFromBase64(sheetData.indicesBase64)
    const image = context.createImageData(sheet.frameWidth, sheet.frameHeight)
    for (let y = 0; y < sheet.frameHeight; y += 1) {
      for (let x = 0; x < sheet.frameWidth; x += 1) {
        const source = y * sheet.sheetWidth + x
        const destination = (y * sheet.frameWidth + x) * 4
        const index = indices[source]
        const color = colors[index]
        const channels = unpackBgr555(color ?? 0)
        image.data[destination] = scaleFiveBit(channels.red)
        image.data[destination + 1] = scaleFiveBit(channels.green)
        image.data[destination + 2] = scaleFiveBit(channels.blue)
        image.data[destination + 3] = index === 0 ? 0 : 255
      }
    }
    context.clearRect(0, 0, sheet.frameWidth, sheet.frameHeight)
    context.putImageData(image, 0, 0)
  }, [colors, sheetData])

  const updateColor = (index: number, color: number): void => {
    setColors((held) => held.map((value, at) => (at === index ? color : value)))
    setPreview(null)
    setProblem(null)
  }

  const stage = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      const result = await requireStudioApi().previewProjectSpeciesGraphicsEdit({
        sessionId,
        species,
        edit: {
          kind: 'palette',
          field: palette.field,
          colors: colors.map((color, index) => {
            // The project's JASC files often use eight-bit values that are not
            // the canonical widening of their five-bit hardware colour. Keep
            // every untouched line byte-for-byte; only a colour the person
            // actually moved is widened back out for the source writer.
            if (color === original[index]) return palette.colors[index]
            const channels = unpackBgr555(color)
            return {
              red: scaleFiveBit(channels.red),
              green: scaleFiveBit(channels.green),
              blue: scaleFiveBit(channels.blue)
            }
          })
        }
      })
      setPreview(result)
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the palette failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    setProblem(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the palette failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="project-species-palette-card">
      <header>
        <div>
          <span>{palette.field === 'shinyPalette' ? 'Shiny palette' : 'Normal palette'}</span>
          <strong>{palette.colors.length} hardware colours</strong>
        </div>
        <code>{palette.path}</code>
      </header>

      {palette.usedBy.length > 1 && (
        <p className="project-species-palette-shared">
          Shared by {palette.usedBy.join(', ')}. This recolours every named form.
        </p>
      )}
      {palette.notes.map((note) => (
        <p className="crud-command-note" key={note}>
          {note}
        </p>
      ))}

      {sheetData !== null && sheetData.sheet.field !== 'iconSprite' && (
        <div className="project-species-palette-stage">
          <span>
            <strong>Hardware preview</strong>
            <small>{sheetData.sheet.field} · first frame</small>
          </span>
          <canvas
            aria-label={`${palette.field} sprite preview`}
            height={sheetData.sheet.frameHeight}
            ref={canvas}
            style={{
              width: sheetData.sheet.frameWidth * 2,
              height: sheetData.sheet.frameHeight * 2
            }}
            width={sheetData.sheet.frameWidth}
          />
        </div>
      )}
      {sheetData?.sheet.field === 'iconSprite' && (
        <p className="crud-command-note">
          Normal and shiny battle palettes do not colour the menu icon; its shared icon-palette
          table is a separate asset.
        </p>
      )}

      <PaletteEditor
        bankLabel={() => `${palette.field} from ${palette.path}`}
        colors={colors}
        onChange={(slot, color) => updateColor(slot.bank * 16 + slot.index, color)}
        onSelect={setSelected}
        selected={selected}
      />
      {selectedIndex !== null && colors[selectedIndex] !== undefined && (
        <div className="project-species-palette-picker">
          <div>
            <span>Colour {selectedIndex}</span>
            <small>Stored as 5-bit red, green and blue</small>
          </div>
          <ColorPicker
            color={colors[selectedIndex]}
            disabled={busy}
            onChange={(color) => updateColor(selectedIndex, color)}
          />
        </div>
      )}

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}
      {preview !== null && (
        <div className="project-species-palette-preview">
          <div>
            <strong>{preview.title}</strong>
            <span>{preview.files?.[0]?.summary}</span>
          </div>
          <span>{preview.changedByteCount} source bytes changed</span>
        </div>
      )}

      <footer>
        <span>
          <strong>{changed}</strong> changed {changed === 1 ? 'colour' : 'colours'}
        </span>
        <div>
          <button
            className="button button--quiet"
            disabled={busy || changed === 0}
            onClick={() => {
              setColors(original)
              setPreview(null)
              setProblem(null)
            }}
            type="button"
          >
            Reset
          </button>
          {preview === null ? (
            <button
              className="button"
              disabled={busy || changed === 0}
              onClick={() => void stage()}
              type="button"
            >
              {busy ? 'Preparing…' : 'Preview palette'}
            </button>
          ) : (
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              {busy ? 'Writing…' : 'Write palette file'}
            </button>
          )}
        </div>
      </footer>
    </section>
  )
}

function SheetEditor({
  data,
  field,
  sessionId,
  species
}: {
  readonly data: ProjectSpeciesSheetData
  readonly field: string
  readonly sessionId: string
  readonly species: string
}): React.JSX.Element {
  const sheet = data.sheet
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [indices, setIndices] = useState<number[]>(() => [...bytesFromBase64(data.indicesBase64)])
  const [keyOut, setKeyOut] = useState(true)
  const [notice, setNotice] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)

  const original = useMemo(() => [...bytesFromBase64(data.indicesBase64)], [data.indicesBase64])

  useEffect(() => {
    const target = canvas.current
    if (!target) return
    const context = target.getContext('2d')
    if (!context) return
    const image = context.createImageData(sheet.sheetWidth, sheet.sheetHeight)
    for (let at = 0; at < indices.length; at += 1) {
      const color = data.colors[indices[at]]
      image.data[at * 4] = color?.red ?? 0
      image.data[at * 4 + 1] = color?.green ?? 0
      image.data[at * 4 + 2] = color?.blue ?? 0
      // Index 0 is the transparent one on every one of these sheets; drawing it
      // opaque shows a colour the game never puts on screen.
      image.data[at * 4 + 3] = indices[at] === 0 ? 0 : 255
    }
    context.clearRect(0, 0, sheet.sheetWidth, sheet.sheetHeight)
    context.putImageData(image, 0, 0)
  }, [data.colors, indices, sheet.sheetHeight, sheet.sheetWidth])

  const changed = useMemo(
    () => indices.reduce((total, value, at) => total + (value === original[at] ? 0 : 1), 0),
    [indices, original]
  )

  const importPng = useCallback(
    async (file: File): Promise<void> => {
      setProblem(null)
      setNotice(null)
      try {
        const bitmap = await createImageBitmap(file)
        if (bitmap.width !== sheet.sheetWidth || bitmap.height !== sheet.sheetHeight) {
          throw new Error(
            `${file.name} is ${bitmap.width}×${bitmap.height}; this sheet is ${sheet.sheetWidth}×${sheet.sheetHeight} — ${sheet.frameCount} ${sheet.frameCount === 1 ? 'frame' : 'frames'} of ${sheet.frameWidth}×${sheet.frameHeight}. Nothing here crops or pads.`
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

        // Onto the species' own palette. The `.pal` file is what the game
        // loads; a PNG's PLTE is ignored by the build, so an import that
        // brought its own colours would look right here and wrong in battle.
        const mapped: number[] = []
        let worst = 0
        for (let at = 0; at < rgba.length; at += 4) {
          if (rgba[at + 3] < 128) {
            mapped.push(0)
            continue
          }
          let best = 1
          let bestDistance = Number.POSITIVE_INFINITY
          for (let slot = 1; slot < data.colors.length; slot += 1) {
            const color = data.colors[slot]
            const dr = color.red - rgba[at]
            const dg = color.green - rgba[at + 1]
            const db = color.blue - rgba[at + 2]
            const distance = dr * dr + dg * dg + db * db
            if (distance < bestDistance) {
              bestDistance = distance
              best = slot
            }
          }
          worst = Math.max(worst, Math.round(Math.sqrt(bestDistance)))
          mapped.push(best)
        }
        setIndices(mapped)
        setNotice(
          `${file.name}: mapped onto ${species}'s own ${data.colors.length} colours — worst colour moved ${worst}/255.`
        )
      } catch (cause: unknown) {
        setProblem(cause instanceof Error ? cause.message : 'Reading that image failed.')
      }
    },
    [data.colors, keyOut, sheet, species]
  )

  const stage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectSpeciesGraphicsEdit({
          sessionId,
          species,
          edit: {
            kind: 'sheet',
            field,
            frameIndex: null,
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
  }, [field, indices, sessionId, sheet.sheetHeight, sheet.sheetWidth, species])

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
      <p className="crud-command-note">
        <code>{sheet.path}</code>
        {sheet.drawnWidth !== null
          ? ` · drawn at ${sheet.drawnWidth}×${sheet.drawnHeight}, which is the rectangle the battle screen uses rather than the size of the data`
          : ''}
      </p>

      {sheet.usedBy.length > 1 && (
        <div className="error-card error-card--compact">
          This art is also used by {sheet.usedBy.filter((name) => name !== species).join(', ')}.
          Anything written here changes them too.
        </div>
      )}
      {sheet.notes.map((note) => (
        <p className="crud-command-note" key={note}>
          {note}
        </p>
      ))}

      <canvas
        aria-label="Species sheet"
        className="project-sprite__canvas"
        height={sheet.sheetHeight}
        ref={canvas}
        style={{ width: sheet.sheetWidth * 2, height: sheet.sheetHeight * 2 }}
        width={sheet.sheetWidth}
      />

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
          aria-label="Import a sprite PNG"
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
          disabled={busy || changed === 0}
          onClick={() => void stage()}
          type="button"
        >
          Preview {changed.toLocaleString()} pixels
        </button>
        <button
          className="button button--quiet"
          disabled={busy || changed === 0}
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
    </>
  )
}
