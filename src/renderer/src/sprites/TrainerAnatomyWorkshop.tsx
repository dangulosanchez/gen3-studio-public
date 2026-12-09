import { bgr555ToCss } from '@gen3/gba-graphics/color'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { PixelGrid } from '../graphics/PixelGrid'
import {
  EMERALD_TRAINER_PORTRAIT_NAMES,
  TRAINER_ANATOMY_LAYERS,
  TRAINER_ANATOMY_STUDY_SET,
  assignTrainerAnatomyBrush,
  clearTrainerAnatomyLayer,
  floodAssignTrainerAnatomy,
  floodAssignTrainerAnatomyPart,
  pixelsForTrainerAnatomyLayer,
  resolveStoredTrainerAnatomy,
  seedTrainerAnatomy,
  serializeStoredTrainerAnatomy,
  trainerAnatomyCounts,
  trainerAnatomyLandmarks,
  trainerAnatomyLegacyStorageKey,
  trainerAnatomyStorageKey,
  type TrainerAnatomyLayer
} from './trainer-anatomy-model'

type AnatomyTool = 'brush' | 'material' | 'part'

/** A joint drawn across the canvas: a label and the sprite row it sits on. */
interface JointGuide {
  readonly label: string
  readonly at: number
}

interface StudyThumbnail {
  readonly id: number
  readonly image: string
}

interface AnatomySnapshot {
  readonly ownership: Uint8Array
  readonly authored: boolean
}

function AnatomyMaskCanvas({
  guides,
  height,
  onPaint,
  onPaintEnd,
  onPaintStart,
  onPick,
  ownership,
  paintOnDrag,
  palette,
  pixels,
  scale,
  selectedLayer,
  width
}: {
  readonly guides: readonly JointGuide[]
  readonly height: number
  readonly onPaint: (pixel: number) => void
  readonly onPaintEnd: () => void
  readonly onPaintStart: () => void
  readonly onPick: (pixel: number) => void
  readonly ownership: ArrayLike<number>
  readonly paintOnDrag: boolean
  readonly palette: readonly number[]
  readonly pixels: readonly number[]
  readonly scale: number
  readonly selectedLayer: TrainerAnatomyLayer
  readonly width: number
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const paintingRef = useRef(false)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    canvas.width = width * scale
    canvas.height = height * scale
    context.imageSmoothingEnabled = false

    for (let offset = 0; offset < width * height; offset += 1) {
      const x = offset % width
      const y = Math.floor(offset / width)
      const paletteIndex = pixels[offset] ?? 0
      if (paletteIndex === 0) {
        context.fillStyle = (x + y) % 2 === 0 ? '#2c313f' : '#383e4e'
      } else {
        context.fillStyle = bgr555ToCss(palette[paletteIndex] ?? 0)
      }
      context.fillRect(x * scale, y * scale, scale, scale)

      if (paletteIndex === 0) continue
      const owner = ownership[offset] ?? 0
      const layer = TRAINER_ANATOMY_LAYERS[owner] ?? TRAINER_ANATOMY_LAYERS[0]
      context.globalAlpha = owner === selectedLayer ? 0.5 : owner === 0 ? 0.2 : 0.28
      context.fillStyle = layer.color
      context.fillRect(x * scale, y * scale, scale, scale)
      context.globalAlpha = 1
      if (owner === selectedLayer) {
        context.strokeStyle = 'rgba(255,255,255,.82)'
        context.lineWidth = Math.max(1, Math.floor(scale / 7))
        context.strokeRect(x * scale + 1, y * scale + 1, scale - 2, scale - 2)
      }
    }

    if (scale >= 6) {
      context.strokeStyle = 'rgba(255,255,255,.14)'
      context.lineWidth = 1
      context.beginPath()
      for (let x = 1; x < width; x += 1) {
        context.moveTo(x * scale + 0.5, 0)
        context.lineTo(x * scale + 0.5, height * scale)
      }
      for (let y = 1; y < height; y += 1) {
        context.moveTo(0, y * scale + 0.5)
        context.lineTo(width * scale, y * scale + 0.5)
      }
      context.stroke()
    }

    // The joints the builder lines parts up by, as the mask now has them.
    context.font = `${Math.max(9, scale + 3)}px sans-serif`
    context.textBaseline = 'bottom'
    for (const guide of guides) {
      const y = Math.round(guide.at * scale) + 0.5
      context.strokeStyle = 'rgba(255,255,255,.75)'
      context.lineWidth = 1
      context.setLineDash([scale / 2, scale / 2])
      context.beginPath()
      context.moveTo(0, y)
      context.lineTo(width * scale, y)
      context.stroke()
      context.setLineDash([])
      context.fillStyle = 'rgba(12,16,22,.78)'
      context.fillRect(2, y - scale - 4, context.measureText(guide.label).width + 6, scale + 4)
      context.fillStyle = 'rgba(255,255,255,.92)'
      context.fillText(guide.label, 5, y - 1)
    }
  }, [guides, height, ownership, palette, pixels, scale, selectedLayer, width])

  const pixelAt = (event: React.MouseEvent<HTMLCanvasElement>): number | null => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const bounds = canvas.getBoundingClientRect()
    const x = Math.floor(((event.clientX - bounds.left) / bounds.width) * width)
    const y = Math.floor(((event.clientY - bounds.top) / bounds.height) * height)
    return x < 0 || y < 0 || x >= width || y >= height ? null : y * width + x
  }

  return (
    <canvas
      aria-label="Trainer anatomy ownership canvas"
      className="trainer-anatomy-mask-canvas"
      onMouseDown={(event) => {
        if (event.button !== 0) return
        const pixel = pixelAt(event)
        if (pixel === null) return
        // Alt-click reads the part under the cursor instead of painting it.
        if (event.altKey) {
          onPick(pixel)
          return
        }
        paintingRef.current = true
        onPaintStart()
        onPaint(pixel)
      }}
      onMouseLeave={(event) => {
        if (!paintOnDrag || !paintingRef.current || !(event.buttons & 1)) return
        paintingRef.current = false
        onPaintEnd()
      }}
      onMouseMove={(event) => {
        if (!paintingRef.current || !(event.buttons & 1)) return
        const pixel = pixelAt(event)
        if (pixel !== null) onPaint(pixel)
      }}
      onMouseUp={() => {
        if (!paintingRef.current) return
        paintingRef.current = false
        onPaintEnd()
      }}
      ref={canvasRef}
    />
  )
}

export function TrainerAnatomyWorkshop({
  assetId,
  label,
  onSelectSource,
  palette,
  pixels,
  studyThumbnails
}: {
  readonly assetId: number
  readonly label: string
  readonly onSelectSource: (id: number) => void
  readonly palette: readonly number[]
  readonly pixels: readonly number[]
  readonly studyThumbnails: readonly StudyThumbnail[]
}): React.JSX.Element {
  const width = 64
  const height = 64
  const storageKey = useMemo(() => trainerAnatomyStorageKey(assetId, pixels), [assetId, pixels])
  const initialMask = useMemo(
    () =>
      resolveStoredTrainerAnatomy(
        window.localStorage.getItem(storageKey),
        window.localStorage.getItem(trainerAnatomyLegacyStorageKey(assetId, pixels)),
        pixels,
        palette,
        width,
        height
      ),
    [assetId, palette, pixels, storageKey]
  )
  const [ownership, setOwnership] = useState<Uint8Array>(initialMask.ownership)
  const [authored, setAuthored] = useState(initialMask.authored)
  const [selectedLayer, setSelectedLayer] = useState<TrainerAnatomyLayer>(6)
  const [tool, setTool] = useState<AnatomyTool>('brush')
  const [brushRadius, setBrushRadius] = useState(1)
  const [zoom, setZoom] = useState(7)
  const [history, setHistory] = useState<{
    past: AnatomySnapshot[]
    future: AnatomySnapshot[]
  }>({
    past: [],
    future: []
  })
  const strokeStartRef = useRef<Uint8Array | null>(null)

  useEffect(() => {
    window.localStorage.setItem(storageKey, serializeStoredTrainerAnatomy(ownership, authored))
  }, [authored, ownership, storageKey])

  const counts = useMemo(() => trainerAnatomyCounts(pixels, ownership), [pixels, ownership])
  const isolated = useMemo(
    () => pixelsForTrainerAnatomyLayer(pixels, ownership, selectedLayer),
    [ownership, pixels, selectedLayer]
  )
  const coverageComparison = useMemo(
    () =>
      Uint8Array.from(pixels, (pixel, offset) =>
        pixel !== 0 && (ownership[offset] ?? 0) === 0 ? 1 : 0
      ),
    [ownership, pixels]
  )
  const recomposed = useMemo(
    () => pixels.map((pixel, offset) => ((ownership[offset] ?? 0) === 0 ? 0 : pixel)),
    [ownership, pixels]
  )
  // Read from the mask as it stands, so a correction shows where it moved
  // the joint: repaint the legs higher and the waist line follows.
  const guides = useMemo<JointGuide[]>(() => {
    const joints = trainerAnatomyLandmarks(pixels, palette, ownership, width, height)
    return joints
      ? [
          { label: 'eyes', at: joints.eyeLine + 0.5 },
          { label: 'chin', at: joints.chin + 1 },
          { label: 'waist', at: joints.hipLine },
          { label: 'ankle', at: joints.shoeLine }
        ]
      : []
  }, [ownership, palette, pixels])

  const pushHistory = (snapshot: AnatomySnapshot): void => {
    setHistory((state) => ({ past: [...state.past.slice(-63), snapshot], future: [] }))
  }

  const paint = (pixel: number): void => {
    if ((pixels[pixel] ?? 0) === 0) return
    setAuthored(true)
    if (tool === 'material') {
      setOwnership((current) =>
        floodAssignTrainerAnatomy(current, pixels, palette, width, height, pixel, selectedLayer)
      )
      return
    }
    if (tool === 'part') {
      setOwnership((current) =>
        floodAssignTrainerAnatomyPart(current, pixels, width, height, pixel, selectedLayer)
      )
      return
    }
    setOwnership((current) =>
      assignTrainerAnatomyBrush(current, pixels, width, height, pixel, selectedLayer, brushRadius)
    )
  }

  const beginStroke = (): void => {
    strokeStartRef.current = ownership
    pushHistory({ ownership, authored })
  }

  const undo = (): void => {
    const previous = history.past[history.past.length - 1]
    if (!previous) return
    setHistory({
      past: history.past.slice(0, -1),
      future: [{ ownership, authored }, ...history.future]
    })
    setOwnership(previous.ownership)
    setAuthored(previous.authored)
  }

  const redo = (): void => {
    const next = history.future[0]
    if (!next) return
    setHistory({
      past: [...history.past, { ownership, authored }],
      future: history.future.slice(1)
    })
    setOwnership(next.ownership)
    setAuthored(next.authored)
  }

  const replaceMask = (next: Uint8Array, nextAuthored = true): void => {
    pushHistory({ ownership, authored })
    setOwnership(next)
    setAuthored(nextAuthored)
  }

  const selectedDefinition = TRAINER_ANATOMY_LAYERS[selectedLayer]
  const thumbnailById = new Map(studyThumbnails.map((thumbnail) => [thumbnail.id, thumbnail.image]))

  return (
    <div className="trainer-anatomy-workshop">
      <section className="trainer-anatomy-study">
        <div className="trainer-anatomy-section-head">
          <div>
            <h2>Emerald study shelf</h2>
            <p>Shortcuts only—the workshop accepts every trainer portrait in the ROM catalog.</p>
          </div>
          <span>{TRAINER_ANATOMY_STUDY_SET.length} varied sources</span>
        </div>
        <div className="trainer-anatomy-study-list">
          {TRAINER_ANATOMY_STUDY_SET.map((source) => (
            <button
              className={source.id === assetId ? 'is-active' : ''}
              key={source.id}
              onClick={() => onSelectSource(source.id)}
              title={source.reason}
              type="button"
            >
              {thumbnailById.get(source.id) ? (
                <img alt="" src={thumbnailById.get(source.id)} />
              ) : null}
              <span>
                <strong>{EMERALD_TRAINER_PORTRAIT_NAMES[source.id]}</strong>
                <small>
                  #{source.id} · {source.family}
                </small>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="trainer-anatomy-layers">
        <div className="trainer-anatomy-section-head">
          <div>
            <h2>Pixel ownership · {EMERALD_TRAINER_PORTRAIT_NAMES[assetId] ?? label}</h2>
            <p>Paint ownership over the untouched ROM pixels. One pixel, one part.</p>
          </div>
          <span className={counts.unassigned === 0 ? 'is-complete' : ''}>
            {counts.assigned}/{counts.opaque} opaque pixels assigned
          </span>
        </div>
        <div className="trainer-anatomy-layer-list">
          {TRAINER_ANATOMY_LAYERS.map((layer) => (
            <button
              aria-pressed={selectedLayer === layer.id}
              className={selectedLayer === layer.id ? 'is-active' : ''}
              key={layer.id}
              onClick={() => setSelectedLayer(layer.id)}
              type="button"
            >
              <i style={{ background: layer.color }} />
              <span>{layer.label}</span>
              <small>{counts.byLayer[layer.id] ?? 0}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="trainer-anatomy-tools">
        <span className="sprite-studio-group">
          <button
            className={tool === 'brush' ? 'is-active' : ''}
            onClick={() => setTool('brush')}
            type="button"
          >
            brush
          </button>
          <button
            className={tool === 'material' ? 'is-active' : ''}
            onClick={() => setTool('material')}
            title="One click: the piece of cloth, hair or skin under the cursor, shading included, as far as it is labelled the same"
            type="button"
          >
            fill material
          </button>
          <button
            className={tool === 'part' ? 'is-active' : ''}
            onClick={() => setTool('part')}
            title="One click: everything joined to the cursor that has the same label now"
            type="button"
          >
            fill part
          </button>
        </span>
        {tool === 'brush' && (
          <label>
            Brush
            <select
              onChange={(event) => setBrushRadius(Number(event.target.value))}
              value={brushRadius}
            >
              <option value={0}>1 pixel</option>
              <option value={1}>3 pixels</option>
              <option value={2}>5 pixels</option>
            </select>
          </label>
        )}
        <label>
          Zoom
          <input
            max={10}
            min={4}
            onChange={(event) => setZoom(Number(event.target.value))}
            type="range"
            value={zoom}
          />
        </label>
        <span className="sprite-studio-group">
          <button disabled={history.past.length === 0} onClick={undo} type="button">
            Undo
          </button>
          <button disabled={history.future.length === 0} onClick={redo} type="button">
            Redo
          </button>
          <button
            disabled={selectedLayer === 0 || (counts.byLayer[selectedLayer] ?? 0) === 0}
            onClick={() => replaceMask(clearTrainerAnatomyLayer(ownership, selectedLayer))}
            type="button"
          >
            Clear {selectedDefinition.label.toLowerCase()}
          </button>
          <button
            onClick={() => replaceMask(seedTrainerAnatomy(pixels, palette, width, height), false)}
            title="Replace this mask with a broad silhouette-aware starting pass"
            type="button"
          >
            Reseed
          </button>
          <button onClick={() => replaceMask(new Uint8Array(pixels.length))} type="button">
            Start blank
          </button>
        </span>
      </section>

      <div className="trainer-anatomy-stage">
        <section className="trainer-anatomy-editor-pane">
          <h3>Assign on source</h3>
          <p>
            White cells are the selected owner. Choose <strong>Unassigned</strong> to erase a
            mistaken boundary. Alt-click picks the part under the cursor. The dashed lines are the
            joints the builder lines parts up by; they follow the mask.
          </p>
          <div className="trainer-anatomy-canvas-scroll">
            <AnatomyMaskCanvas
              guides={guides}
              height={height}
              onPaint={paint}
              onPaintEnd={() => {
                strokeStartRef.current = null
              }}
              onPaintStart={beginStroke}
              onPick={(pixel) => {
                if ((pixels[pixel] ?? 0) === 0) return
                setSelectedLayer((ownership[pixel] ?? 0) as TrainerAnatomyLayer)
              }}
              ownership={ownership}
              paintOnDrag={tool === 'brush'}
              palette={palette}
              pixels={pixels}
              scale={zoom}
              selectedLayer={selectedLayer}
              width={width}
            />
          </div>
        </section>

        <aside className="trainer-anatomy-audit">
          <section>
            <h3>{selectedDefinition.label} isolated</h3>
            <div className="trainer-anatomy-preview">
              <PixelGrid
                height={height}
                palette={palette}
                pixels={isolated}
                scale={3}
                showGrid={false}
                width={width}
              />
            </div>
            <p>{counts.byLayer[selectedLayer] ?? 0} owned opaque pixels.</p>
          </section>
          <section>
            <h3>Coverage audit</h3>
            <div className="trainer-anatomy-preview">
              <PixelGrid
                comparison={coverageComparison}
                height={height}
                palette={palette}
                pixels={recomposed}
                scale={3}
                showGrid={false}
                width={width}
              />
            </div>
            <p>
              {counts.unassigned === 0
                ? 'Complete: every opaque source pixel has one owner.'
                : `${counts.unassigned} opaque pixels remain red/unassigned.`}
            </p>
          </section>
        </aside>
      </div>

      <p className="trainer-anatomy-persistence">
        This anatomy mask is editor metadata, not a ROM edit. It is saved locally against this exact
        sprite fingerprint while we validate the layer system.
      </p>
    </div>
  )
}
