import type { MapEventSummary, MapList, MapRender, MapSummary } from '@gen3/contracts'
import React from 'react'
import { FilterSelect } from '@renderer/overworld/FilterSelect'
import { requireStudioApi } from '@renderer/studio-api'
import { emptyReason, eventScriptSources } from './event-script-sources'
import { mapLabel } from '../map/map-identity'

export interface EventScriptSource {
  readonly id: string
  /** The ROM address, or 0 where the script is named rather than addressed. */
  readonly pointer: number
  /**
   * The project's script label, or null on a ROM.
   *
   * Additive on purpose: `pointer` keeps its type and its meaning, so nothing
   * that already reads one changes. A reader that can follow a *named* script
   * checks this first; one that cannot, refuses on it instead of decoding
   * address zero.
   */
  readonly scriptLabel: string | null
  readonly title: string
  readonly map: MapSummary
  readonly event: MapEventSummary | null
  readonly render: MapRender
}

export function EventSourcePicker({
  sessionId,
  documentVersion,
  objectsOnly = false,
  onChange
}: {
  readonly sessionId: string | null
  readonly documentVersion: number
  readonly objectsOnly?: boolean
  readonly onChange: (source: EventScriptSource | null) => void
}): React.JSX.Element {
  const [maps, setMaps] = React.useState<MapList | null>(null)
  const [mapKey, setMapKey] = React.useState('')
  const [renderAnswer, setRenderAnswer] = React.useState<{
    readonly key: string
    readonly render: MapRender | null
    readonly error: string
  } | null>(null)
  const [sourceId, setSourceId] = React.useState('')

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    requireStudioApi()
      .listMaps(sessionId)
      .then((answer) => {
        if (live) setMaps(answer)
      })
      .catch(() => {
        if (live) setMaps(null)
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  React.useEffect(() => {
    if (!sessionId || !mapKey) return
    const [group, number] = mapKey.split(':').map(Number)
    let live = true
    requireStudioApi()
      .readMapRender(sessionId, group, number)
      .then((render) => {
        if (live) setRenderAnswer({ key: mapKey, render, error: '' })
      })
      .catch((cause: unknown) => {
        if (live)
          setRenderAnswer({
            key: mapKey,
            render: null,
            error: cause instanceof Error ? cause.message : String(cause)
          })
      })
    return () => {
      live = false
    }
  }, [documentVersion, mapKey, sessionId])

  const map = maps?.maps.find((entry) => `${entry.group}:${entry.number}` === mapKey) ?? null
  const render = renderAnswer?.key === mapKey ? renderAnswer.render : null
  const sources = React.useMemo(
    () => eventScriptSources(render, objectsOnly),
    [objectsOnly, render]
  )

  React.useEffect(() => {
    const selected = sources.find((entry) => entry.value === sourceId)
    onChange(
      selected && map && render
        ? {
            id: selected.value,
            pointer: selected.pointer,
            scriptLabel: selected.scriptLabel,
            title: selected.label,
            map,
            event: selected.event,
            render
          }
        : null
    )
  }, [map, onChange, render, sourceId, sources])

  if (!sessionId)
    return <div className="event-source-empty">Open an Emerald ROM to choose an event script.</div>

  const mapOptions = (maps?.maps ?? []).map((entry) => ({
    value: `${entry.group}:${entry.number}`,
    label: `${mapLabel(entry)} · ${entry.group}.${entry.number}`,
    keywords: `${entry.group} ${entry.number} ${entry.regionSectionId}`
  }))
  return (
    <div className="event-source-picker">
      <label>
        <span>Map</span>
        <FilterSelect
          ariaLabel="map"
          onChange={(value) => {
            setMapKey(value)
            setSourceId('')
          }}
          options={mapOptions}
          placeholder="Filter maps by name or number…"
          value={mapKey}
        />
      </label>
      <label>
        <span>{objectsOnly ? 'NPC script' : 'Entry script'}</span>
        <FilterSelect
          ariaLabel={objectsOnly ? 'NPC script' : 'entry script'}
          disabled={!render || render.status !== 'ready'}
          emptyLabel={emptyReason(render, mapKey !== '', renderAnswer?.error ?? '', objectsOnly)}
          onChange={setSourceId}
          options={sources}
          placeholder="Filter events and scripts…"
          value={sourceId}
        />
      </label>
      {renderAnswer?.key === mapKey && renderAnswer.error ? (
        <p className="workbench-error">{renderAnswer.error}</p>
      ) : null}
    </div>
  )
}
