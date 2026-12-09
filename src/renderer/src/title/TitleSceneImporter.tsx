import { DEFAULT_TITLE_SCREEN_PREVIEW_FRAME } from '@gen3/rom-title'
import { useMemo, useRef, useState } from 'react'
import { importTitleScene, type TitleSceneImportResult } from './title-scene-import'
import { TitleScreenPreview } from './TitleScreenPreview'
import {
  fromBase64,
  type MaterializedTitleScreen,
  type TitleScreenEdit
} from './title-screen-model'

const GBA_WIDTH = 240
const GBA_HEIGHT = 160

interface DecodedSceneImage {
  readonly name: string
  readonly rgba: Uint8Array
  readonly sourceWidth: number
  readonly sourceHeight: number
  readonly hasTransparency: boolean
}

interface PendingSceneImport {
  readonly draft: readonly TitleScreenEdit[]
  readonly result: TitleSceneImportResult
}

interface TitleSceneImporterProps {
  readonly screen: MaterializedTitleScreen
  readonly draft: readonly TitleScreenEdit[]
  readonly busy: boolean
  readonly onAddReplacements: (edits: readonly TitleScreenEdit[]) => void
}

function replacementPreview(
  screen: MaterializedTitleScreen,
  result: TitleSceneImportResult
): MaterializedTitleScreen {
  const assets = new Map(screen.assets)
  const palettes = new Map(screen.palettes)

  for (const replacement of result.replacements) {
    const asset = assets.get(replacement.assetId)
    if (!asset) continue
    const tiles = fromBase64(replacement.tilesBase64)
    assets.set(replacement.assetId, {
      ...asset,
      tiles,
      tileCount: Math.floor(tiles.length / (asset.bitsPerPixel === 8 ? 64 : 32)),
      tilemap: replacement.tilemapBase64 === null ? null : fromBase64(replacement.tilemapBase64)
    })
    if (replacement.paletteBase64 !== null) {
      const palette = palettes.get(asset.paletteId)
      if (palette) {
        palettes.set(asset.paletteId, {
          ...palette,
          colors: fromBase64(replacement.paletteBase64)
        })
      }
    }
  }

  return { assets, palettes }
}

async function decodeSceneImage(file: File): Promise<DecodedSceneImage> {
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width * 2 !== bitmap.height * 3) {
      throw new RangeError(
        `${file.name} is ${bitmap.width}×${bitmap.height}. Full-scene art must be exactly 3:2 so it can fill the GBA screen without cropping.`
      )
    }

    const canvas = document.createElement('canvas')
    canvas.width = GBA_WIDTH
    canvas.height = GBA_HEIGHT
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('The image could not be decoded.')
    context.clearRect(0, 0, GBA_WIDTH, GBA_HEIGHT)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, GBA_WIDTH, GBA_HEIGHT)
    const image = context.getImageData(0, 0, GBA_WIDTH, GBA_HEIGHT)
    const rgba = new Uint8Array(image.data.buffer.slice(0))
    let hasTransparency = false
    for (let at = 3; at < rgba.length; at += 4) {
      if (rgba[at] < 255) {
        hasTransparency = true
        break
      }
    }
    return {
      name: file.name,
      rgba,
      sourceWidth: bitmap.width,
      sourceHeight: bitmap.height,
      hasTransparency
    }
  } finally {
    bitmap.close()
  }
}

function SceneImageCanvas({
  scene,
  overlay
}: {
  readonly scene: DecodedSceneImage
  readonly overlay: DecodedSceneImage | null
}): React.JSX.Element {
  const drawCanvas = (canvas: HTMLCanvasElement | null): void => {
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    context.putImageData(
      new ImageData(new Uint8ClampedArray(scene.rgba), GBA_WIDTH, GBA_HEIGHT),
      0,
      0
    )
    if (!overlay) return
    const overlayCanvas = document.createElement('canvas')
    overlayCanvas.width = GBA_WIDTH
    overlayCanvas.height = GBA_HEIGHT
    const overlayContext = overlayCanvas.getContext('2d')
    if (!overlayContext) return
    overlayContext.putImageData(
      new ImageData(new Uint8ClampedArray(overlay.rgba), GBA_WIDTH, GBA_HEIGHT),
      0,
      0
    )
    context.drawImage(overlayCanvas, 0, 0)
  }

  return (
    <canvas
      ref={drawCanvas}
      className="title-scene-preview-canvas"
      width={GBA_WIDTH}
      height={GBA_HEIGHT}
      aria-label="Downsampled scene source preview"
    />
  )
}

function FileChoice({
  kind,
  image,
  busy,
  decoding,
  required,
  onChoose,
  onRemove
}: {
  readonly kind: 'Stationary scene' | 'Animated overlay'
  readonly image: DecodedSceneImage | null
  readonly busy: boolean
  readonly decoding: boolean
  readonly required: boolean
  readonly onChoose: (file: File) => void
  readonly onRemove?: () => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className={image ? 'title-scene-file is-ready' : 'title-scene-file'}>
      <input
        ref={inputRef}
        hidden
        type="file"
        accept="image/*"
        disabled={busy || decoding}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) onChoose(file)
          event.currentTarget.value = ''
        }}
      />
      <div>
        <span>{kind}</span>
        <strong>{image?.name ?? (required ? 'Required' : 'Optional')}</strong>
        {image && (
          <small>
            {image.sourceWidth}×{image.sourceHeight} → {GBA_WIDTH}×{GBA_HEIGHT}
          </small>
        )}
      </div>
      <div className="title-scene-file-actions">
        {image && onRemove && (
          <button
            type="button"
            className="title-scene-remove"
            disabled={busy || decoding}
            onClick={onRemove}
          >
            Remove
          </button>
        )}
        <button
          type="button"
          className="title-secondary-button"
          disabled={busy || decoding}
          onClick={() => inputRef.current?.click()}
        >
          {decoding ? 'Reading…' : image ? 'Replace…' : 'Choose image…'}
        </button>
      </div>
    </div>
  )
}

export function TitleSceneImporter({
  screen,
  draft,
  busy,
  onAddReplacements
}: TitleSceneImporterProps): React.JSX.Element {
  const [scene, setScene] = useState<DecodedSceneImage | null>(null)
  const [overlay, setOverlay] = useState<DecodedSceneImage | null>(null)
  const [decoding, setDecoding] = useState<'scene' | 'overlay' | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [pending, setPending] = useState<PendingSceneImport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const readSequence = useRef(0)
  const currentPending = pending?.draft === draft ? pending : null
  const stale = pending !== null && currentPending === null
  const previewScreen = useMemo(
    () => (currentPending ? replacementPreview(screen, currentPending.result) : null),
    [currentPending, screen]
  )

  const chooseImage = async (file: File, target: 'scene' | 'overlay'): Promise<void> => {
    const sequence = ++readSequence.current
    setDecoding(target)
    setError(null)
    setPending(null)
    try {
      const image = await decodeSceneImage(file)
      if (sequence !== readSequence.current) return
      if (target === 'scene') setScene(image)
      else setOverlay(image)
    } catch (cause) {
      if (sequence === readSequence.current) {
        setError(cause instanceof Error ? cause.message : 'The image could not be opened.')
      }
    } finally {
      if (sequence === readSequence.current) setDecoding(null)
    }
  }

  const analyze = async (): Promise<void> => {
    if (!scene || busy || decoding || analyzing) return
    const sceneAsset = screen.assets.get('rayquaza')
    const overlayAsset = screen.assets.get('clouds')
    const palette = screen.palettes.get('backgrounds')
    if (!sceneAsset || !overlayAsset || !palette) {
      setError('The scene, overlay, or shared background palette is unavailable in this ROM.')
      return
    }
    setError(null)
    setAnalyzing(true)
    try {
      // Let React paint the progress state before the CPU-bound tile conversion begins.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 20))
      setPending({
        draft,
        result: importTitleScene(
          sceneAsset,
          overlayAsset,
          palette,
          scene.rgba,
          overlay?.rgba,
          GBA_WIDTH,
          GBA_HEIGHT
        )
      })
    } catch (cause) {
      setPending(null)
      setError(cause instanceof Error ? cause.message : 'The scene could not be converted.')
    } finally {
      setAnalyzing(false)
    }
  }

  const removeOverlay = (): void => {
    setOverlay(null)
    setPending(null)
    setError(null)
  }

  return (
    <section
      className="title-card title-scene-importer"
      aria-label="Full scene import"
      aria-busy={analyzing}
    >
      <div className="title-section-heading">
        <div>
          <span className="title-kicker">Composition workflow</span>
          <h2>Full scene import</h2>
        </div>
        <span className="title-chip">240 × 160 native</span>
      </div>

      <div className="title-scene-contract">
        <span aria-hidden="true">◆</span>
        <div>
          <strong>The Pokémon logo is protected.</strong>
          <p>
            Full Scene Import uses the audited 512-tile BG0, 128-tile BG1, and background palette
            banks 5 and 14. The stock logo has no pixels in bank 5 and never uses bank 14, so its
            visible colours stay unchanged. Bank 14 colour 15 remains reserved for Emerald&apos;s
            ready-state animated accent. BG1 keeps the stock scroll and wave, so use it for stars,
            haze, sparks, or other seamless motion—not buildings or characters.
          </p>
        </div>
      </div>

      <div className="title-scene-files">
        <FileChoice
          kind="Stationary scene"
          image={scene}
          busy={busy || analyzing}
          decoding={decoding === 'scene'}
          required
          onChoose={(file) => void chooseImage(file, 'scene')}
        />
        <FileChoice
          kind="Animated overlay"
          image={overlay}
          busy={busy || analyzing}
          decoding={decoding === 'overlay'}
          required={false}
          onChoose={(file) => void chooseImage(file, 'overlay')}
          onRemove={removeOverlay}
        />
      </div>
      <p className="title-help">
        Any exact 3:2 image is accepted and downsampled automatically, including the 1536×1024
        concept JPG. A lossless, layered PNG produces cleaner palette reduction; give the optional
        overlay a transparent background. For final art, omit the Pokémon and version lettering from
        the scene image because the compositor adds them afterward. The logo stays stock; import
        ORION VERSION separately through the Version layer&apos;s whole-asset tool.
      </p>

      {error && <p className="title-inline-error">{error}</p>}
      {scene?.hasTransparency && (
        <p className="title-inline-warning">
          The stationary scene contains transparency. Fill the full canvas unless you intentionally
          want Emerald&apos;s animated backdrop colour to show through.
        </p>
      )}
      {overlay && !overlay.hasTransparency && (
        <p className="title-inline-warning">
          The overlay is fully opaque, so every pixel matching its top-left colour will be treated
          as transparent. A transparent PNG is safer for moving atmosphere.
        </p>
      )}
      {stale && (
        <p className="title-inline-warning">
          The title draft or shared palette changed. Analyze again before adding this scene.
        </p>
      )}

      {scene && (
        <div className="title-scene-preview-grid">
          <div className="title-scene-preview-panel">
            <div>
              <span>Downsampled source</span>
              <small>BG0 + BG1 before conversion</small>
            </div>
            <div className="title-scene-canvas-well">
              <SceneImageCanvas scene={scene} overlay={overlay} />
            </div>
          </div>
          <div className="title-scene-preview-panel">
            <div>
              <span>Native hardware preview</span>
              <small>
                {previewScreen ? 'Converted tiles and GBA colors' : 'Analyze to compare'}
              </small>
            </div>
            <div className="title-scene-canvas-well">
              {previewScreen ? (
                <TitleScreenPreview
                  screen={previewScreen}
                  frame={DEFAULT_TITLE_SCREEN_PREVIEW_FRAME}
                  zoom={1}
                  visibility={{
                    'pokemon-logo': true,
                    rayquaza: true,
                    clouds: true,
                    'emerald-version': true,
                    'press-start': true,
                    'logo-shine': true
                  }}
                />
              ) : (
                <div className="title-scene-preview-placeholder">
                  <span>GBA</span>
                  <small>30 × 20 tiles</small>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {currentPending && (
        <div className="title-scene-analysis">
          <div className="title-scene-metrics">
            <span
              title={
                currentPending.result.report.sceneTiles.folded > 0
                  ? 'Exact scene patterns → stored patterns after closest-tile folding'
                  : 'Stored scene patterns / hardware capacity'
              }
            >
              <strong>
                {currentPending.result.report.sceneTiles.folded > 0
                  ? `${currentPending.result.report.sceneTiles.beforeFolding}→${currentPending.result.report.sceneTiles.used}`
                  : currentPending.result.report.sceneTiles.used}
              </strong>
              /{currentPending.result.report.sceneTiles.available} scene tiles
            </span>
            <span
              title={
                currentPending.result.report.overlayTiles.folded > 0
                  ? 'Exact overlay patterns → stored patterns after closest-tile folding'
                  : 'Stored overlay patterns / hardware capacity'
              }
            >
              <strong>
                {currentPending.result.report.overlayTiles.folded > 0
                  ? `${currentPending.result.report.overlayTiles.beforeFolding}→${currentPending.result.report.overlayTiles.used}`
                  : currentPending.result.report.overlayTiles.used}
              </strong>
              /{currentPending.result.report.overlayTiles.available} overlay tiles
            </span>
            <span>
              <strong>{currentPending.result.report.quantizedPixels}</strong> scene pixels
              colour-fitted
            </span>
            <span title="Audited background banks; bank 14 colour 15 remains runtime-owned">
              <strong>{currentPending.result.report.paletteBanks.join(' + ')}</strong> palette banks
            </span>
          </div>
          {currentPending.result.warnings.map((warning, index) => (
            <p className="title-inline-warning" key={`warning:${index}`}>
              {warning}
            </p>
          ))}
          {currentPending.result.problems.map((problem, index) => (
            <p className="title-inline-error" key={`problem:${index}`}>
              {problem}
            </p>
          ))}
        </div>
      )}

      <div className="title-scene-actions">
        <span>
          {currentPending
            ? currentPending.result.problems.length === 0
              ? currentPending.result.report.sceneTiles.folded > 0 ||
                currentPending.result.report.overlayTiles.folded > 0
                ? 'Capacity fit completed. Review the folded-tile warning and native preview before adding both backgrounds.'
                : 'Both background replacements are ready as one draft operation.'
              : 'Resolve the blocking diagnostics before adding this scene.'
            : 'Analyze locally first; the ROM is not modified.'}
        </span>
        <div>
          <button
            type="button"
            className="title-secondary-button"
            disabled={!scene || busy || decoding !== null || analyzing}
            onClick={() => void analyze()}
          >
            {analyzing ? 'Converting…' : currentPending ? 'Analyze again' : 'Analyze scene'}
          </button>
          <button
            type="button"
            className="title-primary-button"
            disabled={
              busy ||
              analyzing ||
              decoding !== null ||
              !currentPending ||
              currentPending.result.problems.length > 0
            }
            onClick={() => {
              if (!currentPending || currentPending.draft !== draft) return
              onAddReplacements(currentPending.result.replacements)
              setPending(null)
            }}
          >
            Add BG0 + BG1 to draft
          </button>
        </div>
      </div>
    </section>
  )
}
