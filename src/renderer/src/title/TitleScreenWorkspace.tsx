import type {
  TitleScreenAssetId,
  TitleScreenEditResult,
  TitleScreenPayload,
  TitleScreenSceneId
} from '@gen3/contracts'
import {
  DEFAULT_TITLE_SCREEN_PREVIEW_FRAME,
  TITLE_SCREEN_FINAL_PHASE_FRAME,
  titleScreenTimelineStateAt
} from '@gen3/rom-title'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { TitleAssetInspector } from './TitleAssetInspector'
import { TitleSceneImporter } from './TitleSceneImporter'
import { TitleScreenPreview, type TitleLayerVisibility } from './TitleScreenPreview'
import { TitleTilemapEditor } from './TitleTilemapEditor'
import {
  appendAssetReplacement,
  hasAssetEdits,
  hasPaletteEdits,
  materializeTitleScreen,
  upsertTitleEdits,
  type TitleScreenEdit
} from './title-screen-model'
import './title-screen.css'

const TITLE_VERSION_PHASE_FRAME = 256
/** One full 256-frame final pulse after the two finite intro phases. */
const TITLE_TIMELINE_FRAMES = TITLE_SCREEN_FINAL_PHASE_FRAME + 256

const ASSET_ORDER: readonly TitleScreenAssetId[] = [
  'pokemon-logo',
  'rayquaza',
  'clouds',
  'emerald-version',
  'press-start',
  'logo-shine'
]

const ALL_VISIBLE: TitleLayerVisibility = {
  'pokemon-logo': true,
  rayquaza: true,
  clouds: true,
  'emerald-version': true,
  'press-start': true,
  'logo-shine': true
}

/** The three named animation phases, each exported at a frame representative of that phase. */
const TITLE_SCENES: ReadonlyArray<{
  readonly id: TitleScreenSceneId
  readonly label: string
  readonly frame: number
}> = [
  { id: 'logo-shine', label: 'Logo shine', frame: 0 },
  { id: 'version-drop', label: 'Version drop', frame: TITLE_VERSION_PHASE_FRAME },
  { id: 'final-loop', label: 'Final loop', frame: DEFAULT_TITLE_SCREEN_PREVIEW_FRAME }
]

/** Retail Emerald US calls m4aSongNumStart(MUS_TITLE) directly in CB2_InitTitleScreen. */
const TITLE_MUSIC = { songId: 413, label: 'Title', symbol: 'MUS_TITLE' } as const

const ASSET_NOTES: Readonly<Record<TitleScreenAssetId, string>> = {
  'pokemon-logo': '8bpp affine background · 32×32 byte map',
  rayquaza: '4bpp stationary BG0 · audited expansion to 512 tiles',
  clouds: '4bpp scrolling/waving BG1 · audited expansion to 128 tiles',
  'emerald-version': '8bpp 1D OBJ · two 64×32 blocks',
  'press-start': '4bpp 1D OBJ · prompt and copyright',
  'logo-shine': '4bpp OBJ-window mask · colour is not rendered'
}

function hexOffset(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`
}

export function TitleScreenWorkspace({
  documentVersion,
  sessionId,
  onDraftStateChange,
  onOpenSong
}: {
  readonly documentVersion: number
  readonly sessionId: string | null
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly onOpenSong: (songId: number) => void
}): React.JSX.Element {
  const [payload, setPayload] = useState<TitleScreenPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readTitleScreen(sessionId)
      .then((result) => {
        if (!canceled) {
          setError(null)
          setPayload(result)
        }
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the title screen failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [documentVersion, sessionId, version])

  if (!sessionId) {
    return (
      <div className="title-workspace title-empty-state">
        <div className="title-empty-glyph">◆</div>
        <p>Open a ROM to inspect its title screen.</p>
      </div>
    )
  }

  if (error || (payload && payload.status !== 'ready')) {
    return (
      <div className="title-workspace title-load-state">
        <span className="title-breadcrumb">World / Title Screen</span>
        <div className="title-load-error">
          {error ?? payload?.reason ?? 'This ROM does not expose a supported title screen.'}
        </div>
      </div>
    )
  }

  if (!payload) {
    return (
      <div className="title-workspace title-empty-state">
        <span className="title-loading-orbit" />
        <p>Reading title assets directly from ROM…</p>
      </div>
    )
  }

  return (
    <TitleScreenEditor
      key={`${documentVersion}:${version}`}
      payload={payload}
      sessionId={sessionId}
      onDraftStateChange={onDraftStateChange}
      onOpenSong={onOpenSong}
      onReload={() => setVersion((current) => current + 1)}
    />
  )
}

function TitleScreenEditor({
  payload,
  sessionId,
  onDraftStateChange,
  onOpenSong,
  onReload
}: {
  readonly payload: TitleScreenPayload
  readonly sessionId: string
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly onOpenSong: (songId: number) => void
  readonly onReload: () => void
}): React.JSX.Element {
  const isProject = payload.backend === 'project'
  const [selectedAssetId, setSelectedAssetId] = useState<TitleScreenAssetId>('pokemon-logo')
  const [selectedTile, setSelectedTile] = useState(0)
  const [edits, setEdits] = useState<readonly TitleScreenEdit[]>([])
  const [prepared, setPrepared] = useState<TitleScreenEditResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [writeError, setWriteError] = useState<string | null>(null)
  const [exportBusyScene, setExportBusyScene] = useState<TitleScreenSceneId | null>(null)
  const [exportNotice, setExportNotice] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [visibility, setVisibility] = useState<TitleLayerVisibility>(ALL_VISIBLE)
  const [frame, setFrame] = useState(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME)
  const [playing, setPlaying] = useState(false)
  const [zoom, setZoom] = useState(2)
  const lastAnimationAt = useRef<number | null>(null)
  const busyRef = useRef(false)
  const editRevision = useRef(0)
  const materialized = useMemo(() => materializeTitleScreen(payload, edits), [edits, payload])
  const selectedAsset = materialized.assets.get(selectedAssetId) ?? null
  const selectedPalette = selectedAsset
    ? (materialized.palettes.get(selectedAsset.paletteId) ?? null)
    : null
  const dirty = edits.length > 0 || prepared !== null

  useEffect(() => {
    onDraftStateChange(dirty, 'title-screen artwork')
  }, [dirty, onDraftStateChange])

  useEffect(() => () => onDraftStateChange(false, 'title-screen artwork'), [onDraftStateChange])

  useEffect(() => {
    if (!playing) {
      lastAnimationAt.current = null
      return () => undefined
    }
    let request = 0
    const animate = (now: number): void => {
      if (lastAnimationAt.current === null) {
        lastAnimationAt.current = now
        request = requestAnimationFrame(animate)
        return
      }
      const previous = lastAnimationAt.current
      const elapsedFrames = Math.max(1, Math.round(((now - previous) * 60) / 1000))
      if (now - previous >= 1000 / 60) {
        setFrame((current) => (current + elapsedFrames) % TITLE_TIMELINE_FRAMES)
        lastAnimationAt.current = now
      }
      request = requestAnimationFrame(animate)
    }
    request = requestAnimationFrame(animate)
    return () => cancelAnimationFrame(request)
  }, [playing])

  const addEdits = (incoming: readonly TitleScreenEdit[]): void => {
    if (busyRef.current || incoming.length === 0) return
    editRevision.current += 1
    setEdits((current) => upsertTitleEdits(current, incoming))
    setPrepared(null)
    setWriteError(null)
  }

  const addReplacement = (
    replacement: Extract<TitleScreenEdit, { kind: 'replace-asset' }>
  ): void => {
    if (busyRef.current || !selectedAsset) return
    editRevision.current += 1
    setEdits((current) => appendAssetReplacement(current, selectedAsset, replacement))
    setPrepared(null)
    setWriteError(null)
  }

  const addSceneReplacements = (incoming: readonly TitleScreenEdit[]): void => {
    if (busyRef.current || incoming.length === 0) return
    editRevision.current += 1
    setEdits((current) => {
      let next = [...current]
      for (const edit of incoming) {
        if (edit.kind !== 'replace-asset') {
          next = upsertTitleEdits(next, [edit])
          continue
        }
        const asset = payload.assets.find((candidate) => candidate.id === edit.assetId)
        next = asset ? appendAssetReplacement(next, asset, edit) : upsertTitleEdits(next, [edit])
      }
      return next
    })
    setPrepared(null)
    setWriteError(null)
  }

  const prepare = async (): Promise<void> => {
    if (busyRef.current || edits.length === 0) return
    busyRef.current = true
    const requestedRevision = editRevision.current
    setBusy(true)
    setWriteError(null)
    try {
      const result = await requireStudioApi().previewTitleScreenEdit({
        sessionId,
        edits: [...edits]
      })
      if (editRevision.current === requestedRevision) setPrepared(result)
    } catch (cause) {
      if (editRevision.current === requestedRevision) {
        setWriteError(cause instanceof Error ? cause.message : 'Preparing the title edits failed.')
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (busyRef.current || !prepared?.preview?.canApply) return
    busyRef.current = true
    setBusy(true)
    setWriteError(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, prepared.preview.id)
      setEdits([])
      setPrepared(null)
      onReload()
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : 'Applying the title edits failed.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const exportScene = async (scene: TitleScreenSceneId, sceneFrame: number): Promise<void> => {
    if (exportBusyScene) return
    setExportBusyScene(scene)
    setExportNotice(null)
    setExportError(null)
    try {
      const result = await requireStudioApi().exportTitleScenePng({
        sessionId,
        scene,
        frame: sceneFrame,
        edits: [...edits]
      })
      if (result.status === 'unavailable') setExportError(result.reason)
      else if (result.status === 'saved') {
        setExportNotice(
          `${TITLE_SCENES.find((candidate) => candidate.id === scene)?.label ?? scene} scene saved.`
        )
      }
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : 'Exporting the scene failed.')
    } finally {
      setExportBusyScene(null)
    }
  }

  const frameState = titleScreenTimelineStateAt(frame)

  return (
    <main className={busy ? 'title-workspace is-busy' : 'title-workspace'} aria-busy={busy}>
      <header className="title-workspace-head">
        <div>
          <span className="title-breadcrumb">World / Title Screen</span>
          <h1>Emerald title compositor</h1>
          <p>
            Six {isProject ? 'source-native' : 'live ROM'} assets, one hardware-faithful 240×160
            preview, and the stock choreography.
          </p>
        </div>
        <div className="title-rom-badge">
          <span>{isProject ? 'Source project' : 'Direct ROM'}</span>
          <strong>{payload.profileId ?? 'Detected profile'}</strong>
        </div>
      </header>

      {isProject && payload.sourceFiles && payload.sourceFiles.length > 0 && (
        <details className="title-source-card">
          <summary>
            <span>
              <strong>Source ownership</strong>
              <small>
                {payload.sourceFiles.filter((file) => file.role === 'authoritative').length}{' '}
                authoritative inputs ·{' '}
                {payload.sourceFiles.filter((file) => file.role === 'generated').length} generated
                outputs
              </small>
            </span>
            <span>Inspect files</span>
          </summary>
          <div className="title-source-grid">
            {payload.sourceFiles.map((file) => (
              <div className={`title-source-row is-${file.role}`} key={`${file.role}:${file.path}`}>
                <span>{file.role === 'authoritative' ? 'Edit' : 'Generated'}</span>
                <code>{file.path}</code>
                <small>
                  {file.role === 'generated'
                    ? `Built from ${file.generatedFrom}${file.generatedBy ? ` by ${file.generatedBy}` : ''}`
                    : file.declaredBy.length > 0
                      ? `Declared by ${file.declaredBy.join(', ')}`
                      : 'Authoritative source asset'}
                </small>
              </div>
            ))}
          </div>
        </details>
      )}

      {payload.issues.length > 0 && (
        <div className="title-reader-issues">
          {payload.issues.map((issue, index) => (
            <p key={index}>
              <strong>{issue.root}</strong> — {issue.detail}
            </p>
          ))}
        </div>
      )}

      <div className="title-editor-grid">
        <aside className="title-layer-rail">
          <div className="title-rail-head">
            <span className="title-kicker">Scene stack</span>
            <strong>Layers & assets</strong>
          </div>
          {ASSET_ORDER.map((id, index) => {
            const asset = materialized.assets.get(id)
            if (!asset) return null
            const assetDirty = hasAssetEdits(edits, id)
            const paletteDirty = hasPaletteEdits(edits, asset.paletteId)
            return (
              <div
                key={id}
                className={
                  selectedAssetId === id ? 'title-layer-item is-selected' : 'title-layer-item'
                }
              >
                <button
                  type="button"
                  className="title-layer-select"
                  onClick={() => {
                    setSelectedAssetId(id)
                    setSelectedTile(0)
                  }}
                >
                  <span className="title-layer-index">{String(index + 1).padStart(2, '0')}</span>
                  <span>
                    <strong>{id === 'logo-shine' ? 'Logo shine mask' : asset.label}</strong>
                    <small>{ASSET_NOTES[id]}</small>
                  </span>
                  {(assetDirty || paletteDirty) && <i title="Edited in this draft" />}
                </button>
                <label className="title-layer-toggle" title={`Toggle ${asset.label} preview`}>
                  <input
                    type="checkbox"
                    checked={visibility[id]}
                    onChange={(event) =>
                      setVisibility((current) => ({ ...current, [id]: event.target.checked }))
                    }
                  />
                  <span aria-hidden="true" />
                </label>
              </div>
            )
          })}
          <div className="title-music-note">
            <div>
              <strong>Title music</strong>
              <span>
                {TITLE_MUSIC.label} · song #{TITLE_MUSIC.songId}
              </span>
            </div>
            <button
              type="button"
              className="title-secondary-button"
              onClick={() => onOpenSong(TITLE_MUSIC.songId)}
            >
              Edit in Songs →
            </button>
          </div>
          <div className="title-constraint-note">
            <strong>Hardware contract</strong>
            <span>
              Formats stay hardware-bound. Full Scene Import can expand BG0 to 512 tiles and BG1 to
              128; palette edits affect every layer that names the edited bank.
            </span>
          </div>
        </aside>

        <div className="title-stage-column">
          <section className="title-card title-stage-card">
            <div className="title-section-heading">
              <div>
                <span className="title-kicker">Layered preview</span>
                <h2>{frameState.phase}</h2>
              </div>
              <div className="title-zoom-control">
                <span>Zoom</span>
                {[1, 2, 3].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={zoom === value ? 'is-active' : ''}
                    onClick={() => setZoom(value)}
                  >
                    {value}×
                  </button>
                ))}
              </div>
            </div>
            <div className="title-preview-scroll">
              <TitleScreenPreview
                screen={materialized}
                frame={frame}
                zoom={zoom}
                visibility={visibility}
              />
            </div>
            <div className="title-transport">
              <button
                type="button"
                className="title-play-button"
                aria-label={playing ? 'Pause title animation' : 'Play title animation'}
                onClick={() => setPlaying((current) => !current)}
              >
                {playing ? 'Ⅱ' : '▶'}
              </button>
              <input
                type="range"
                min={0}
                max={TITLE_TIMELINE_FRAMES - 1}
                value={frame}
                aria-label="Title animation frame"
                onChange={(event) => {
                  setFrame(Number(event.target.value))
                  setPlaying(false)
                }}
              />
              <output>{frame}</output>
            </div>
            <div className="title-timeline-markers">
              {[
                [0, 'Logo shine'],
                [TITLE_VERSION_PHASE_FRAME, 'Version drop'],
                [TITLE_SCREEN_FINAL_PHASE_FRAME, 'Final loop']
              ].map(([at, label]) => (
                <button
                  key={String(label)}
                  type="button"
                  onClick={() => {
                    setFrame(Number(at))
                    setPlaying(false)
                  }}
                >
                  <i style={{ left: `${(Number(at) / (TITLE_TIMELINE_FRAMES - 1)) * 100}%` }} />
                  {label}
                </button>
              ))}
            </div>
            <div className="title-scene-actions">
              <span>
                {exportError ??
                  exportNotice ??
                  (isProject
                    ? 'The live hardware preview includes unapplied source edits; scene export remains on the ROM backend for now.'
                    : 'Export each phase as a 240×160 PNG, including any unapplied draft edits.')}
              </span>
              {!isProject && (
                <div>
                  {TITLE_SCENES.map((scene) => (
                    <button
                      key={scene.id}
                      type="button"
                      className="title-secondary-button"
                      disabled={exportBusyScene !== null}
                      onClick={() => void exportScene(scene.id, scene.frame)}
                    >
                      {exportBusyScene === scene.id ? 'Exporting…' : `Export ${scene.label}`}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          <TitleSceneImporter
            screen={materialized}
            draft={edits}
            busy={busy}
            onAddReplacements={addSceneReplacements}
          />

          {selectedAsset?.tilemap && selectedPalette && (
            <TitleTilemapEditor
              key={selectedAsset.id}
              asset={selectedAsset}
              palette={selectedPalette}
              selectedTile={Math.min(selectedTile, selectedAsset.tileCount - 1)}
              onSelectedTileChange={setSelectedTile}
              onEdits={addEdits}
            />
          )}

          {(prepared || writeError) && (
            <section className="title-card title-preflight-card">
              <div className="title-section-heading">
                <div>
                  <span className="title-kicker">Preflight</span>
                  <h3>
                    {prepared?.status === 'ready'
                      ? isProject
                        ? 'Source files ready'
                        : 'Streams fit'
                      : 'Attention required'}
                  </h3>
                </div>
                {prepared?.preview && (
                  <span className="title-chip">
                    {prepared.preview.changedByteCount} bytes changed
                  </span>
                )}
              </div>
              {writeError && <p className="title-inline-error">{writeError}</p>}
              {prepared?.diagnostics.map((diagnostic, index) => (
                <div className={`title-diagnostic is-${diagnostic.severity}`} key={index}>
                  <strong>{diagnostic.message}</strong>
                  <span>{diagnostic.reason}</span>
                  <small>{diagnostic.where}</small>
                </div>
              ))}
              {prepared && prepared.streams.length > 0 && (
                <div className="title-stream-table">
                  <div className="title-stream-row is-heading">
                    <span>Stream</span>
                    <span>{isProject ? 'New / old bytes' : 'Encoded / span'}</span>
                    <span>{isProject ? 'Destination' : 'Placement'}</span>
                  </div>
                  {prepared.streams.map((stream, index) => (
                    <div
                      className="title-stream-row"
                      key={`${stream.assetId}:${stream.part}:${index}`}
                    >
                      <span>
                        <strong>{stream.assetId ?? 'shared'}</strong> · {stream.part}
                      </span>
                      <span>
                        {stream.changed
                          ? `${stream.encoded} / ${stream.originalSpan}`
                          : 'unchanged'}
                      </span>
                      <span className={`is-${stream.strategy}`}>
                        {stream.strategy}
                        {stream.strategy === 'relocated'
                          ? ` → ${hexOffset(stream.destinationOffset)}`
                          : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {prepared?.preview?.blockedReason && (
                <p className="title-inline-error">{prepared.preview.blockedReason}</p>
              )}
            </section>
          )}
        </div>

        {selectedAsset && selectedPalette && (
          <aside className="title-inspector">
            <div className="title-inspector-head">
              <span className="title-kicker">Selected asset</span>
              <h2>{selectedAssetId === 'logo-shine' ? 'Logo shine mask' : selectedAsset.label}</h2>
              <p>{ASSET_NOTES[selectedAssetId]}</p>
              <div>
                <span>
                  {selectedAsset.width}×{selectedAsset.height}px
                </span>
                <span>
                  {selectedAsset.tileCount}/{selectedAsset.maxTiles} tiles
                </span>
              </div>
            </div>
            <TitleAssetInspector
              key={selectedAsset.id}
              sessionId={sessionId}
              asset={selectedAsset}
              palette={selectedPalette}
              selectedTile={Math.min(selectedTile, selectedAsset.tileCount - 1)}
              onSelectedTileChange={setSelectedTile}
              onEdits={addEdits}
              onReplace={addReplacement}
            />
          </aside>
        )}
      </div>

      {edits.length > 0 && (
        <footer className="title-draft-bar">
          <div>
            <span className="title-draft-pulse" />
            <span>
              <strong>{edits.length}</strong> batched edit{edits.length === 1 ? '' : 's'}
            </span>
            {prepared?.preview && (
              <span>
                {prepared.preview.changedByteCount} {isProject ? 'source' : 'ROM'} bytes ready
              </span>
            )}
          </div>
          <div>
            <button
              type="button"
              className="title-secondary-button"
              disabled={busy}
              onClick={() => {
                editRevision.current += 1
                setEdits([])
                setPrepared(null)
                setWriteError(null)
              }}
            >
              Discard
            </button>
            {prepared?.preview ? (
              <button
                type="button"
                className="title-primary-button"
                disabled={busy || !prepared.preview.canApply}
                onClick={() => void apply()}
              >
                {busy ? 'Applying…' : isProject ? 'Write source files' : 'Apply to ROM'}
              </button>
            ) : (
              <button
                type="button"
                className="title-primary-button"
                disabled={busy}
                onClick={() => void prepare()}
              >
                {busy ? 'Preparing…' : 'Prepare changes'}
              </button>
            )}
          </div>
        </footer>
      )}
    </main>
  )
}
