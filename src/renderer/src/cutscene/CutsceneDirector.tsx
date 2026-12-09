import type {
  ChangeSetPreview,
  CutsceneDocumentPayload,
  MapList,
  MapRender,
  OverworldAtlas
} from '@gen3/contracts'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { DialogueTextEditor } from '../dialogue-creator/DialogueTextEditor'
import { FilterSelect } from '../overworld/FilterSelect'
import { CutsceneStage } from './CutsceneStage'
import { mapLabel } from '../map/map-identity'
import {
  createCutsceneDocument,
  cueEnd,
  defaultCue,
  replaceCue,
  spoken,
  validateCutscene,
  type CutsceneActor,
  type CutsceneCue,
  type CutsceneCueKind,
  type CutsceneDocument
} from './model'

const EMPTY_ATLAS: OverworldAtlas = {
  status: 'unavailable',
  reason: '',
  graphics: [],
  palettes: [],
  runtimeGraphicsIdBase: 240,
  issues: []
}
const CUE_KINDS: readonly { value: CutsceneCueKind; label: string }[] = [
  { value: 'move', label: 'Move actor' },
  { value: 'face', label: 'Face direction' },
  { value: 'dialogue', label: 'Dialogue' },
  { value: 'music', label: 'Music cue' },
  { value: 'flag', label: 'Story flag' },
  { value: 'wait', label: 'Wait / beat' }
]

export function CutsceneDirector({
  documentVersion,
  onDraftStateChange,
  sessionId
}: {
  readonly documentVersion: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly sessionId: string | null
}): React.JSX.Element {
  const [maps, setMaps] = useState<MapList | null>(null)
  const [atlas, setAtlas] = useState<OverworldAtlas>(EMPTY_ATLAS)
  const [selectedMapKey, setSelectedMapKey] = useState('')
  const [render, setRender] = useState<MapRender | null>(null)
  const [document, setDocument] = useState<CutsceneDocument | null>(null)
  const [savedSnapshot, setSavedSnapshot] = useState('')
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selectedActorId, setSelectedActorId] = useState<string | null>(null)
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null)
  const [cueKind, setCueKind] = useState<CutsceneCueKind>('move')
  const [actorGraphicId, setActorGraphicId] = useState(0)
  const [loading, setLoading] = useState(Boolean(sessionId))
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [scriptPreview, setScriptPreview] = useState<string | null>(null)
  const [scriptBusy, setScriptBusy] = useState(false)
  const [installTriggerIndex, setInstallTriggerIndex] = useState(-1)
  const [installStaged, setInstallStaged] = useState<ChangeSetPreview | null>(null)
  const [installBusy, setInstallBusy] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const sequence = useRef(1)
  const playbackStarted = useRef<{ wall: number; scene: number } | null>(null)
  const suppressNextMapLoad = useRef(false)

  const snapshot = document ? JSON.stringify(document) : ''
  const dirty = Boolean(document && snapshot !== savedSnapshot)
  useEffect(() => {
    onDraftStateChange(
      dirty || installStaged !== null,
      document ? `cutscene “${document.title}”` : 'cutscene'
    )
  }, [dirty, document, installStaged, onDraftStateChange])
  useEffect(() => () => onDraftStateChange(false, 'cutscene'), [onDraftStateChange])

  useEffect(() => {
    let canceled = false
    if (!sessionId) return () => undefined
    void Promise.all([
      requireStudioApi().listMaps(sessionId),
      requireStudioApi().readOverworldAtlas(sessionId)
    ])
      .then(([nextMaps, nextAtlas]) => {
        if (canceled) return
        setMaps(nextMaps)
        setAtlas(nextAtlas)
        setActorGraphicId(nextAtlas.graphics[0]?.graphicsId ?? 0)
        setSelectedMapKey((current) => current || mapKey(nextMaps.maps[0]))
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(messageOf(cause, 'Cutscene resources could not be read.'))
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })
    return () => {
      canceled = true
    }
  }, [documentVersion, sessionId])

  useEffect(() => {
    let canceled = false
    if (!sessionId || !selectedMapKey) return () => undefined
    if (suppressNextMapLoad.current) {
      suppressNextMapLoad.current = false
      return () => undefined
    }
    const key = parseMapKey(selectedMapKey)
    if (!key) return () => undefined
    void requireStudioApi()
      .readMapRender(sessionId, key.group, key.number)
      .then((nextRender) => {
        if (canceled) return
        if (nextRender.status !== 'ready') throw new Error(nextRender.reason)
        const summary = maps?.maps.find(
          (map) => map.group === key.group && map.number === key.number
        )
        const next = {
          ...createCutsceneDocument(nextRender),
          title: `${summary ? mapLabel(summary) : `Map ${key.group}.${key.number}`} scene`,
          map: {
            group: key.group,
            number: key.number,
            name: summary ? mapLabel(summary) : `Map ${key.group}.${key.number}`
          }
        }
        setRender(nextRender)
        setDocument(next)
        setScriptPreview(null)
        setInstallTriggerIndex(-1)
        setInstallStaged(null)
        setInstallError(null)
        setSavedSnapshot(JSON.stringify(next))
        setSelectedActorId(next.actors[0]?.id ?? null)
        setSelectedCueId(null)
        setTime(0)
        setPlaying(false)
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(messageOf(cause, 'The selected map could not be staged.'))
      })
    return () => {
      canceled = true
    }
  }, [maps, selectedMapKey, sessionId])

  useEffect(() => {
    if (!playing || !document) {
      playbackStarted.current = null
      return () => undefined
    }
    const started = playbackStarted.current
    if (!started) return () => undefined
    let frame = 0
    const tick = (now: number): void => {
      const next = started.scene + (now - started.wall) / 1000
      if (next >= document.duration) {
        setTime(document.duration)
        setPlaying(false)
        return
      }
      setTime(next)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [document, playing])

  const mapOptions = useMemo(
    () =>
      (maps?.maps ?? []).map((map) => ({
        value: mapKey(map),
        label: `${mapLabel(map)} · ${map.group}.${map.number}`,
        keywords: `group ${map.group} map ${map.number} layout ${map.layoutId}`
      })),
    [maps]
  )
  const graphicOptions = useMemo(
    () =>
      atlas.graphics.map((graphic) => ({
        value: graphic.graphicsId,
        label: `#${graphic.graphicsId} · ${graphic.label}`,
        keywords: `${graphic.width}x${graphic.height} ${graphic.rig}`
      })),
    [atlas.graphics]
  )
  const selectedActor = document?.actors.find((actor) => actor.id === selectedActorId) ?? null
  const selectedCue = document?.cues.find((cue) => cue.id === selectedCueId) ?? null
  const diagnostics = useMemo(
    () => (document && render ? validateCutscene(document, render.width, render.height) : []),
    [document, render]
  )

  const commit = (next: CutsceneDocument): void => {
    setDocument(next)
    setScriptPreview(null)
    setInstallStaged(null)
    setNotice(null)
    setError(null)
  }
  const selectMap = (key: string): void => {
    if (key === selectedMapKey) return
    if (dirty && !window.confirm('Discard this unsaved cutscene and open another map?')) return
    setSelectedMapKey(key)
  }
  const addCueOf = (kind: CutsceneCueKind): void => {
    if (!document) return
    const cue = defaultCue(kind, time, selectedActor, sequence.current++)
    commit({ ...document, cues: [...document.cues, cue].sort((a, b) => a.at - b.at) })
    setSelectedCueId(cue.id)
    setNotice(
      kind === 'move'
        ? `Move cue created for ${selectedActor?.label ?? 'the selected actor'}. Click its destination on the stage.`
        : kind === 'dialogue'
          ? 'Dialogue cue created. Write the line in the Cue inspector below.'
          : `${CUE_KINDS.find((item) => item.value === kind)?.label ?? 'Cue'} added at ${formatTime(time)}.`
    )
  }
  const addCue = (): void => addCueOf(cueKind)
  const updateCue = (next: CutsceneCue): void => {
    if (document) commit(replaceCue(document, next))
  }
  const exportScene = async (format: 'director-json' | 'pokeemerald-script'): Promise<void> => {
    if (!sessionId || !document) return
    try {
      const result = await requireStudioApi().exportCutscene({
        sessionId,
        format,
        document: cutscenePayload(document)
      })
      if (result.status === 'unavailable') throw new Error(result.reason)
      if (result.status === 'saved') {
        if (format === 'director-json') setSavedSnapshot(JSON.stringify(document))
        setNotice(
          format === 'director-json'
            ? 'Director document saved.'
            : 'pokeemerald script scaffold exported. Review its TODO comments before inclusion.'
        )
      }
    } catch (cause) {
      setError(messageOf(cause, 'The cutscene could not be exported.'))
    }
  }
  const openScene = async (): Promise<void> => {
    if (!sessionId) return
    if (dirty && !window.confirm('Discard this unsaved cutscene and open another document?')) return
    try {
      const result = await requireStudioApi().openCutscene()
      if (result.status === 'unavailable') throw new Error(result.reason)
      if (result.status !== 'ready') return
      const key = `${result.document.map.group}.${result.document.map.number}`
      const nextRender = await requireStudioApi().readMapRender(
        sessionId,
        result.document.map.group,
        result.document.map.number
      )
      if (nextRender.status !== 'ready') throw new Error(nextRender.reason)
      if (key !== selectedMapKey) suppressNextMapLoad.current = true
      setSelectedMapKey(key)
      setRender(nextRender)
      setDocument(result.document as CutsceneDocument)
      setScriptPreview(null)
      setInstallTriggerIndex(-1)
      setInstallStaged(null)
      setInstallError(null)
      setSavedSnapshot(JSON.stringify(result.document))
      setSelectedActorId(result.document.actors[0]?.id ?? null)
      setSelectedCueId(null)
      setTime(0)
      setPlaying(false)
      setNotice('Director document opened.')
    } catch (cause) {
      setError(messageOf(cause, 'The cutscene could not be opened.'))
    }
  }
  const previewScript = async (): Promise<void> => {
    if (!sessionId || !document) return
    setScriptBusy(true)
    try {
      const result = await requireStudioApi().previewCutsceneScript({
        sessionId,
        format: 'pokeemerald-script',
        document: cutscenePayload(document)
      })
      setScriptPreview(result.script)
      setNotice(`Generated ${result.lineCount} lines from the current timeline.`)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause, 'The script preview could not be generated.'))
    } finally {
      setScriptBusy(false)
    }
  }

  if (!sessionId) return <EmptyDirector detail="Open a supported Emerald ROM to direct a scene." />
  if (loading || !maps) return <EmptyDirector detail="Loading maps, actors, and stage assets…" />
  if (!document || !render) return <EmptyDirector detail={error ?? 'Choose a map to begin.'} />

  const triggerOptions = render.events
    .filter(
      (event) =>
        event.kind === 'object' &&
        event.script !== null &&
        (event.fields.find((field) => field.key === 'trainerType')?.value ?? 0) === 0
    )
    .map((event) => ({
      value: event.index,
      label: `${event.label} · ${event.detail}`,
      keywords: `${event.x} ${event.y} graphics ${event.graphicsId ?? ''}`
    }))
  const guestCueActors = document.cues.flatMap((cue) => {
    if (cue.kind !== 'move' && cue.kind !== 'face') return []
    const actor = document.actors.find((item) => item.id === cue.actorId)
    return actor?.localId === null ? [actor.label] : []
  })
  const prepareInstall = async (): Promise<void> => {
    if (!sessionId || installTriggerIndex < 0) return
    const trigger = render.events.find(
      (event) => event.kind === 'object' && event.index === installTriggerIndex
    )
    if (!trigger?.script) {
      setInstallError('Choose an existing scripted object as the scene trigger.')
      return
    }
    setInstallBusy(true)
    setInstallError(null)
    try {
      setInstallStaged(
        await requireStudioApi().previewCutsceneInstall({
          sessionId,
          eventIndex: trigger.index,
          expectedScriptPointer: trigger.script,
          document: cutscenePayload(document)
        })
      )
    } catch (cause) {
      setInstallError(messageOf(cause, 'The scene could not be prepared for ROM installation.'))
    } finally {
      setInstallBusy(false)
    }
  }
  const applyInstall = async (): Promise<void> => {
    if (!sessionId || !installStaged) return
    setInstallBusy(true)
    setInstallError(null)
    // Applying broadcasts a document-version refresh. The new map catalogue is
    // still useful, but it must not rebuild and erase the scene the user just
    // installed. We reread the stage explicitly below.
    suppressNextMapLoad.current = true
    try {
      await requireStudioApi().applyChangeSet(sessionId, installStaged.id)
      const nextRender = await requireStudioApi().readMapRender(
        sessionId,
        document.map.group,
        document.map.number
      )
      if (nextRender.status !== 'ready') throw new Error(nextRender.reason)
      setRender(nextRender)
      setInstallStaged(null)
      setNotice('Scene installed. The old trigger script remains untouched and Undo is available.')
    } catch (cause) {
      suppressNextMapLoad.current = false
      setInstallError(messageOf(cause, 'The scene could not be applied.'))
    } finally {
      setInstallBusy(false)
    }
  }

  return (
    <div className="cutscene-director">
      <header className="cutscene-head">
        <div>
          <span className="eyebrow">World / Cutscene Director</span>
          <input
            aria-label="Scene title"
            onChange={(event) => commit({ ...document, title: event.target.value })}
            value={document.title}
          />
          <p>
            Block actors on a real map, author the dramatic beat, then export or install safely.
          </p>
        </div>
        <div className="cutscene-head-actions">
          <button className="button button--quiet" onClick={() => void openScene()} type="button">
            Open scene
          </button>
          <button
            className="button button--quiet"
            onClick={() => void exportScene('director-json')}
            type="button"
          >
            Save scene
          </button>
          <button
            className="button button--primary"
            disabled={diagnostics.some((item) => item.severity === 'error')}
            onClick={() => void exportScene('pokeemerald-script')}
            type="button"
          >
            Export script scaffold
          </button>
        </div>
      </header>

      <section className="cutscene-workflow" aria-label="Cutscene authoring workflow">
        <div className="cutscene-workflow-step is-done">
          <i>1</i>
          <span>
            <strong>Choose the stage</strong>
            <small>{document.map.name}</small>
          </span>
        </div>
        <div
          className={selectedActor ? 'cutscene-workflow-step is-done' : 'cutscene-workflow-step'}
        >
          <i>2</i>
          <span>
            <strong>Select an actor</strong>
            <small>{selectedActor?.label ?? 'Click someone on the map'}</small>
          </span>
        </div>
        <div
          className={
            document.cues.length ? 'cutscene-workflow-step is-done' : 'cutscene-workflow-step'
          }
        >
          <i>3</i>
          <span>
            <strong>Add cues</strong>
            <small>Movement, dialogue and story beats</small>
          </span>
        </div>
        <div
          className={
            !diagnostics.some((item) => item.severity === 'error') && document.cues.length
              ? 'cutscene-workflow-step is-done'
              : 'cutscene-workflow-step'
          }
        >
          <i>4</i>
          <span>
            <strong>Play and review</strong>
            <small>Scrub timing and clear Preflight errors</small>
          </span>
        </div>
        <div
          className={scriptPreview ? 'cutscene-workflow-step is-done' : 'cutscene-workflow-step'}
        >
          <i>5</i>
          <span>
            <strong>Ship the scene</strong>
            <small>Export for pokeemerald or install into this ROM</small>
          </span>
        </div>
      </section>
      <details className="cutscene-help" open={document.cues.length === 0}>
        <summary>How do I turn this into a script?</summary>
        <ol>
          <li>
            <strong>Choose a map.</strong> Its existing object events become your initial cast.
          </li>
          <li>
            <strong>Move the playhead</strong> to when an action should begin, then click its actor.
          </li>
          <li>
            <strong>Choose Move, Face, or Say something.</strong> For Move, click the destination on
            the map. Edit exact values in Cue inspector.
          </li>
          <li>
            <strong>Press Play</strong> and adjust cue start times and durations until the scene
            reads correctly.
          </li>
          <li>
            <strong>Choose how to ship it.</strong> Generate the readable <code>.inc</code> preview
            for a pokeemerald project, or use Direct ROM installation to attach the same scene to an
            existing scripted object in the open ROM.
          </li>
        </ol>
      </details>

      <section className="cutscene-stage-panel">
        <div className="cutscene-stage-toolbar">
          <label>
            <span>Stage map</span>
            <FilterSelect
              ariaLabel="Cutscene stage map"
              onChange={selectMap}
              options={mapOptions}
              placeholder="Filter maps…"
              value={selectedMapKey}
            />
          </label>
          <div className="cutscene-transport">
            <button className="button button--quiet" onClick={() => setTime(0)} type="button">
              ↤
            </button>
            <button
              className="button button--primary"
              onClick={() => {
                if (playing) {
                  playbackStarted.current = null
                  setPlaying(false)
                  return
                }
                const start = time >= document.duration ? 0 : time
                if (start !== time) setTime(start)
                playbackStarted.current = { wall: performance.now(), scene: start }
                setPlaying(true)
              }}
              type="button"
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <strong>{formatTime(time)}</strong>
            <span>/ {formatTime(document.duration)}</span>
          </div>
        </div>
        <div className="cutscene-context-bar">
          <span>
            {selectedActor ? (
              <>
                <strong>{selectedActor.label}</strong> selected
              </>
            ) : (
              'Select an actor to direct'
            )}
          </span>
          <button
            className="button button--quiet"
            disabled={!selectedActor}
            onClick={() => addCueOf('move')}
            type="button"
          >
            Move…
          </button>
          <button
            className="button button--quiet"
            disabled={!selectedActor}
            onClick={() => addCueOf('face')}
            type="button"
          >
            Face…
          </button>
          <button
            className="button button--quiet"
            disabled={!selectedActor}
            onClick={() => addCueOf('dialogue')}
            type="button"
          >
            Say something…
          </button>
          <small>Actions are inserted at {formatTime(time)}.</small>
        </div>
        <CutsceneStage
          atlas={atlas}
          document={document}
          onSelectActor={setSelectedActorId}
          onPlace={(x, y) => {
            if (selectedCue?.kind === 'move') {
              updateCue({ ...selectedCue, toX: x, toY: y })
              setNotice(`Movement destination set to ${x},${y}.`)
              return
            }
            if (!selectedActor) return
            commit({
              ...document,
              actors: document.actors.map((actor) =>
                actor.id === selectedActor.id ? { ...actor, x, y } : actor
              )
            })
            setNotice(`${selectedActor.label} blocked at ${x},${y}.`)
          }}
          render={render}
          selectedActorId={selectedActorId}
          time={time}
        />
        <p className="cutscene-stage-hint">
          Click an actor to select it. Click the map to block its starting position—or, with a
          movement cue selected, to set that cue’s destination.
        </p>
      </section>

      <section className="cutscene-timeline-panel">
        <div className="cutscene-section-title">
          <div>
            <span className="eyebrow">Timeline</span>
            <strong>{document.cues.length} authored cues</strong>
          </div>
          <label>
            Duration
            <input
              min="1"
              onChange={(event) => commit({ ...document, duration: Number(event.target.value) })}
              step="0.5"
              type="number"
              value={document.duration}
            />
            sec
          </label>
        </div>
        <input
          aria-label="Cutscene playhead"
          className="cutscene-scrubber"
          max={document.duration}
          min="0"
          onChange={(event) => {
            setPlaying(false)
            playbackStarted.current = null
            setTime(Number(event.target.value))
          }}
          step="0.01"
          type="range"
          value={time}
        />
        <Timeline
          document={document}
          onSelect={(cue) => {
            setSelectedCueId(cue.id)
            setTime(cue.at)
          }}
          selectedCueId={selectedCueId}
          selectedActorId={selectedActorId}
          time={time}
        />
        <div className="cutscene-add-cue">
          <FilterSelect
            ariaLabel="Cutscene cue type"
            onChange={setCueKind}
            options={CUE_KINDS}
            value={cueKind}
          />
          <button className="button button--primary" onClick={addCue} type="button">
            Add at {formatTime(time)}
          </button>
        </div>
      </section>

      <div className="cutscene-lower">
        <section className="cutscene-actors-panel">
          <div className="cutscene-section-title">
            <div>
              <span className="eyebrow">Cast</span>
              <strong>{document.actors.length} actors on this stage</strong>
            </div>
          </div>
          <div className="cutscene-actor-list">
            {document.actors.map((actor) => (
              <button
                aria-pressed={selectedActorId === actor.id}
                key={actor.id}
                onClick={() => setSelectedActorId(actor.id)}
                type="button"
              >
                <strong>{actor.label}</strong>
                <span>
                  gfx #{actor.graphicsId} · {actor.x},{actor.y}
                </span>
              </button>
            ))}
          </div>
          <div className="cutscene-add-actor">
            <FilterSelect
              ariaLabel="Add actor graphic"
              onChange={setActorGraphicId}
              options={graphicOptions}
              placeholder="Filter overworld cast…"
              value={actorGraphicId}
            />
            <button
              className="button button--quiet"
              onClick={() => {
                const graphic = atlas.graphics.find((item) => item.graphicsId === actorGraphicId)
                if (!graphic) return
                const actor: CutsceneActor = {
                  id: `guest-${sequence.current++}`,
                  label: graphic.label,
                  graphicsId: graphic.graphicsId,
                  localId: null,
                  x: Math.floor(render.width / 2),
                  y: Math.floor(render.height / 2),
                  direction: 'south',
                  visible: true
                }
                commit({ ...document, actors: [...document.actors, actor] })
                setSelectedActorId(actor.id)
              }}
              type="button"
            >
              Add guest actor
            </button>
          </div>
          {selectedActor ? (
            <ActorInspector
              actor={selectedActor}
              onChange={(actor) =>
                commit({
                  ...document,
                  actors: document.actors.map((item) => (item.id === actor.id ? actor : item))
                })
              }
            />
          ) : null}
        </section>

        <section className="cutscene-inspector-panel">
          <div className="cutscene-section-title">
            <div>
              <span className="eyebrow">Cue inspector</span>
              <strong>{selectedCue ? cueLabel(selectedCue) : 'Select a timeline cue'}</strong>
            </div>
            {selectedCue ? (
              <button
                className="button button--danger"
                onClick={() => {
                  commit({
                    ...document,
                    cues: document.cues.filter((cue) => cue.id !== selectedCue.id)
                  })
                  setSelectedCueId(null)
                }}
                type="button"
              >
                Delete
              </button>
            ) : null}
          </div>
          {selectedCue ? (
            <CueInspector actors={document.actors} cue={selectedCue} onChange={updateCue} />
          ) : (
            <p className="crud-command-note">Add or select a cue to edit its timing and payload.</p>
          )}
          <details className="cutscene-diagnostics" open>
            <summary>
              Preflight · {diagnostics.length} finding{diagnostics.length === 1 ? '' : 's'}
            </summary>
            {diagnostics.length ? (
              diagnostics.map((item, index) => (
                <button
                  className={`cutscene-diagnostic cutscene-diagnostic--${item.severity}`}
                  key={`${item.cueId}:${index}`}
                  onClick={() => item.cueId && setSelectedCueId(item.cueId)}
                  type="button"
                >
                  {item.message}
                </button>
              ))
            ) : (
              <p>No structural problems detected.</p>
            )}
          </details>
          {notice ? <p className="cutscene-notice">{notice}</p> : null}
          {error ? <p className="map-head-problem">{error}</p> : null}
        </section>
      </div>
      <section className="cutscene-script-panel">
        <div className="cutscene-section-title">
          <div>
            <span className="eyebrow">Generated script</span>
            <strong>See exactly what the timeline will export</strong>
          </div>
          <div className="cutscene-script-actions">
            <button
              className="button button--quiet"
              disabled={scriptBusy || diagnostics.some((item) => item.severity === 'error')}
              onClick={() => void previewScript()}
              type="button"
            >
              {scriptBusy ? 'Generating…' : scriptPreview ? 'Refresh preview' : 'Generate preview'}
            </button>
            <button
              className="button button--primary"
              disabled={!scriptPreview || diagnostics.some((item) => item.severity === 'error')}
              onClick={() => void exportScene('pokeemerald-script')}
              type="button"
            >
              Export .inc
            </button>
          </div>
        </div>
        <p>
          This translates cues into event commands, movement blocks and text labels. The comments at
          the top identify anything you must review before including it in pokeemerald.
        </p>
        {scriptPreview ? (
          <pre>{scriptPreview}</pre>
        ) : (
          <div className="cutscene-script-empty">
            Add cues, clear Preflight errors, then generate a readable script preview here.
          </div>
        )}
      </section>
      <section className="cutscene-install-panel">
        <div>
          <span className="eyebrow">Direct ROM installation</span>
          <h2>Attach this scene to an existing object</h2>
          <p>
            The Director compiles script commands, movement programs and dialogue into one new
            bundle. It preserves the old script and repoints only the selected trigger.
          </p>
        </div>
        <div className="cutscene-install-controls">
          <label>
            Scene trigger
            <FilterSelect
              ariaLabel="Cutscene ROM trigger"
              onChange={(index) => {
                setInstallTriggerIndex(index)
                setInstallStaged(null)
                setInstallError(null)
              }}
              options={triggerOptions}
              placeholder="Filter scripted objects…"
              value={installTriggerIndex}
            />
          </label>
          <div className="cutscene-install-safety">
            <span>✓ Existing actors are addressed by their map-local IDs</span>
            <span>✓ New bytes go only into verified free space</span>
            <span>✓ The candidate script and movements are decoded again before Apply</span>
            <span>✓ Apply participates in the normal ROM Undo history</span>
          </div>
        </div>
        {guestCueActors.length ? (
          <p className="map-head-problem">
            Guest actors are preview-only: {guestCueActors.join(', ')} needs an existing map object
            before its movement can be installed.
          </p>
        ) : null}
        {installError ? <p className="map-head-problem">{installError}</p> : null}
        {installStaged ? (
          <div className="trainer-installer-preview">
            <strong>Ready · {installStaged.changedByteCount} changed bytes</strong>
            <span>{installStaged.patches.map((patch) => patch.reason).join(' · ')}</span>
            <small>
              Nothing has changed yet. Apply writes the prepared bytes and creates a normal Undo
              entry.
            </small>
          </div>
        ) : null}
        <footer>
          <button
            className="button button--quiet"
            disabled={!installStaged || installBusy}
            onClick={() => setInstallStaged(null)}
            type="button"
          >
            Discard prepared install
          </button>
          <button
            className="button button--quiet"
            disabled={
              installBusy ||
              installTriggerIndex < 0 ||
              document.cues.length === 0 ||
              diagnostics.some((item) => item.severity === 'error') ||
              guestCueActors.length > 0
            }
            onClick={() => void prepareInstall()}
            type="button"
          >
            {installBusy ? 'Working…' : 'Prepare ROM install'}
          </button>
          <button
            className="button button--primary"
            disabled={!installStaged?.canApply || installBusy}
            onClick={() => void applyInstall()}
            type="button"
          >
            Apply scene to trigger
          </button>
        </footer>
      </section>
    </div>
  )
}

function Timeline({
  document,
  time,
  selectedCueId,
  selectedActorId,
  onSelect
}: {
  readonly document: CutsceneDocument
  readonly time: number
  readonly selectedCueId: string | null
  readonly selectedActorId: string | null
  readonly onSelect: (cue: CutsceneCue) => void
}): React.JSX.Element {
  const activeActors = new Set(
    document.cues.flatMap((cue) =>
      (cue.kind === 'move' || cue.kind === 'face') && cue.actorId ? [cue.actorId] : []
    )
  )
  if (selectedActorId) activeActors.add(selectedActorId)
  if (selectedCueId) {
    const selected = document.cues.find((cue) => cue.id === selectedCueId)
    if (selected && 'actorId' in selected && selected.actorId) activeActors.add(selected.actorId)
  }
  const actorLanes = document.actors.filter((actor) => activeActors.has(actor.id))
  const lanes = [
    ...actorLanes.map((actor) => ({ id: actor.id, label: actor.label })),
    { id: 'dialogue', label: 'Dialogue' },
    { id: 'music', label: 'Music' },
    { id: 'state', label: 'State & waits' }
  ]
  return (
    <div className="cutscene-timeline">
      <div className="cutscene-ruler">
        {Array.from({ length: Math.ceil(document.duration) + 1 }, (_, second) => (
          <span key={second} style={{ left: `${(second / document.duration) * 100}%` }}>
            {second}s
          </span>
        ))}
      </div>
      {lanes.map((lane) => (
        <div className="cutscene-lane" key={lane.id}>
          <strong>{lane.label}</strong>
          <div>
            {document.cues
              .filter((cue) => cueLane(cue) === lane.id)
              .map((cue) => (
                <button
                  aria-pressed={selectedCueId === cue.id}
                  className={`cutscene-cue cutscene-cue--${cue.kind}`}
                  key={cue.id}
                  onClick={() => onSelect(cue)}
                  style={{
                    left: `${(cue.at / document.duration) * 100}%`,
                    width: `${Math.max(1.2, ((cueEnd(cue) - cue.at) / document.duration) * 100)}%`
                  }}
                  title={`${cueLabel(cue)} · ${formatTime(cue.at)}`}
                  type="button"
                >
                  {cueLabel(cue)}
                </button>
              ))}
            <i
              className="cutscene-playhead"
              style={{ left: `${(time / document.duration) * 100}%` }}
            />
          </div>
        </div>
      ))}
      {document.actors.length > actorLanes.length ? (
        <p className="cutscene-hidden-lanes">
          {document.actors.length - actorLanes.length} actors without cues are hidden from the
          timeline. Select one or give them an action to add their lane.
        </p>
      ) : null}
    </div>
  )
}

function ActorInspector({
  actor,
  onChange
}: {
  readonly actor: CutsceneActor
  readonly onChange: (actor: CutsceneActor) => void
}): React.JSX.Element {
  return (
    <div className="cutscene-form-grid">
      <label>
        <span>Name</span>
        <input
          onChange={(event) => onChange({ ...actor, label: event.target.value })}
          value={actor.label}
        />
      </label>
      <label>
        <span>X</span>
        <input
          min="0"
          onChange={(event) => onChange({ ...actor, x: Number(event.target.value) })}
          type="number"
          value={actor.x}
        />
      </label>
      <label>
        <span>Y</span>
        <input
          min="0"
          onChange={(event) => onChange({ ...actor, y: Number(event.target.value) })}
          type="number"
          value={actor.y}
        />
      </label>
      <label>
        <span>Facing</span>
        <select
          onChange={(event) =>
            onChange({ ...actor, direction: event.target.value as CutsceneActor['direction'] })
          }
          value={actor.direction}
        >
          <option value="south">South</option>
          <option value="north">North</option>
          <option value="west">West</option>
          <option value="east">East</option>
        </select>
      </label>
      <label className="map-toggle">
        <input
          checked={actor.visible}
          onChange={(event) => onChange({ ...actor, visible: event.target.checked })}
          type="checkbox"
        />
        Visible at scene start
      </label>
      {actor.localId === null ? (
        <small>Guest actor: export needs a map-local object ID before compilation.</small>
      ) : (
        <small>Map-local object #{actor.localId}</small>
      )}
    </div>
  )
}

function CueInspector({
  cue,
  actors,
  onChange
}: {
  readonly cue: CutsceneCue
  readonly actors: readonly CutsceneActor[]
  readonly onChange: (cue: CutsceneCue) => void
}): React.JSX.Element {
  const actorSelect =
    'actorId' in cue ? (
      <label>
        <span>Actor</span>
        <select
          onChange={(event) =>
            onChange({
              ...cue,
              actorId:
                cue.kind === 'dialogue' && event.target.value === '' ? null : event.target.value
            } as CutsceneCue)
          }
          value={cue.actorId ?? ''}
        >
          {cue.kind === 'dialogue' ? <option value="">Narrator</option> : null}
          {actors.map((actor) => (
            <option key={actor.id} value={actor.id}>
              {actor.label}
            </option>
          ))}
        </select>
      </label>
    ) : null
  return (
    <div className="cutscene-form-grid">
      <label>
        <span>Starts at</span>
        <input
          min="0"
          onChange={(event) => onChange({ ...cue, at: Number(event.target.value) })}
          step="0.1"
          type="number"
          value={cue.at}
        />
      </label>
      {actorSelect}
      {'duration' in cue ? (
        <label>
          <span>Duration</span>
          <input
            min="0.1"
            onChange={(event) =>
              onChange({ ...cue, duration: Number(event.target.value) } as CutsceneCue)
            }
            step="0.1"
            type="number"
            value={cue.duration}
          />
        </label>
      ) : null}
      {cue.kind === 'move' ? (
        <>
          <label>
            <span>Destination X</span>
            <input
              onChange={(event) => onChange({ ...cue, toX: Number(event.target.value) })}
              type="number"
              value={cue.toX}
            />
          </label>
          <label>
            <span>Destination Y</span>
            <input
              onChange={(event) => onChange({ ...cue, toY: Number(event.target.value) })}
              type="number"
              value={cue.toY}
            />
          </label>
        </>
      ) : null}
      {cue.kind === 'face' ? (
        <label>
          <span>Direction</span>
          <select
            onChange={(event) =>
              onChange({ ...cue, direction: event.target.value as typeof cue.direction })
            }
            value={cue.direction}
          >
            <option value="south">South</option>
            <option value="north">North</option>
            <option value="west">West</option>
            <option value="east">East</option>
          </select>
        </label>
      ) : null}
      {cue.kind === 'dialogue' ? (
        // A div, not a label: a label forwards clicks on its blank space to
        // its first control, which here is the editor's "New line" button.
        <div className="cutscene-dialogue-field">
          <span>Dialogue</span>
          <DialogueTextEditor
            busy={false}
            onChange={(text) => onChange({ ...cue, text })}
            value={cue.text}
          />
        </div>
      ) : null}
      {cue.kind === 'music' ? (
        <label>
          <span>Song ID</span>
          <input
            min="0"
            onChange={(event) => onChange({ ...cue, songId: Number(event.target.value) })}
            type="number"
            value={cue.songId}
          />
        </label>
      ) : null}
      {cue.kind === 'flag' ? (
        <>
          <label>
            <span>Flag ID</span>
            <input
              min="0"
              onChange={(event) => onChange({ ...cue, flagId: Number(event.target.value) })}
              type="number"
              value={cue.flagId}
            />
          </label>
          <label className="map-toggle">
            <input
              checked={cue.value}
              onChange={(event) => onChange({ ...cue, value: event.target.checked })}
              type="checkbox"
            />
            Set flag (unchecked clears it)
          </label>
        </>
      ) : null}
    </div>
  )
}

function cueLane(cue: CutsceneCue): string {
  if (cue.kind === 'dialogue') return 'dialogue'
  if (cue.kind === 'music') return 'music'
  if ('actorId' in cue && cue.actorId) return cue.actorId
  return 'state'
}
function cueLabel(cue: CutsceneCue): string {
  if (cue.kind === 'move') return `Move → ${cue.toX},${cue.toY}`
  if (cue.kind === 'face') return `Face ${cue.direction}`
  // One line, read as the player reads it rather than as `{FD}{01}{FE}`.
  if (cue.kind === 'dialogue') return spoken(cue.text).replace(/\s*\n+\s*/gu, ' ') || 'Dialogue'
  if (cue.kind === 'music') return `Song 0x${cue.songId.toString(16).toUpperCase()}`
  if (cue.kind === 'flag')
    return `${cue.value ? 'Set' : 'Clear'} flag 0x${cue.flagId.toString(16).toUpperCase()}`
  return `Wait ${cue.duration}s`
}
function mapKey(map: { readonly group: number; readonly number: number } | undefined): string {
  return map ? `${map.group}.${map.number}` : ''
}
function parseMapKey(value: string): { group: number; number: number } | null {
  const match = /^(\d+)\.(\d+)$/.exec(value)
  return match ? { group: Number(match[1]), number: Number(match[2]) } : null
}
function formatTime(value: number): string {
  return `${value.toFixed(2)}s`
}
function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}
function cutscenePayload(document: CutsceneDocument): CutsceneDocumentPayload {
  return {
    ...document,
    map: { ...document.map },
    actors: document.actors.map((actor) => ({ ...actor })),
    cues: document.cues.map((cue) => ({ ...cue }))
  }
}
function EmptyDirector({ detail }: { readonly detail: string }): React.JSX.Element {
  return (
    <div className="overworld-empty">
      <span className="brand-mark">▶</span>
      <h1>Cutscene Director</h1>
      <p>{detail}</p>
    </div>
  )
}
