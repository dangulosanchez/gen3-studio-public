import type { MapGroupSummary, MapList, MapSummary, RegionMapPayload } from '@gen3/contracts'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useSessionState } from '../shell/session-state'
import { useRevealWhenSelected } from '../shell/reveal'
import { mapKey, mapLabel } from './map-identity'
import { fromBase64 } from './payload'
import { MapThumbnail } from './MapThumbnail'
import { readRegionMapCached } from './region-cache'

const TILE = 8
const SCREEN_TILES_WIDE = 30
const SCREEN_TILES_TALL = 20

/**
 * How a map is found.
 *
 * Three answers to the same question, because "which map do I want" has three
 * shapes depending on what the user already knows:
 *
 * - **Banks** — the ROM's own structure, which is what every other Gen III tool
 *   shows and what a map key like `0.9` refers to.
 * - **Name** — flat and alphabetical, for when the name is known but not where
 *   the game filed it.
 * - **Region** — click Hoenn. For anything the player can walk to, this is how
 *   a person actually thinks about location.
 */
export type MapTreeView = 'banks' | 'name' | 'region'

const VIEWS: readonly {
  readonly id: MapTreeView
  readonly glyph: string
  readonly label: string
}[] = [
  { id: 'banks', glyph: '▤', label: 'Banks' },
  { id: 'name', glyph: 'A', label: 'Name' },
  { id: 'region', glyph: '◉', label: 'Region' }
]

export function MapTree({
  list,
  loading,
  sessionId,
  selectedKey,
  onSelect,
  onCollapse,
  onNewMap,
  pinned,
  onTogglePin
}: {
  readonly list: MapList | null
  readonly loading: boolean
  readonly sessionId: string
  readonly selectedKey: string | null
  readonly onSelect: (key: string) => void
  readonly onCollapse: () => void
  /** Opens the new-map dialog. Absent where adding one makes no sense. */
  readonly onNewMap?: () => void
  /** True when the list holds a column of its own instead of overlaying. */
  readonly pinned: boolean
  readonly onTogglePin: () => void
}): React.JSX.Element {
  const [view, setView] = useSessionState<MapTreeView>('map.tree.view', 'banks')
  const [search, setSearch] = useSessionState('map.tree.search', '')
  const [collapsedBanks, setCollapsedBanks] = useSessionState<ReadonlySet<number>>(
    'map.tree.collapsedBanks',
    new Set()
  )
  const [sectionId, setSectionId] = useSessionState<number | null>('map.tree.section', null)

  const groupsByIndex = useMemo(
    () => new Map((list?.groups ?? []).map((group) => [group.index, group])),
    [list]
  )

  const matches = useMemo(() => {
    const maps = list?.maps ?? []
    const needle = search.trim().toLocaleLowerCase()
    if (!needle) return maps
    return maps.filter(
      (map) =>
        mapLabel(map).toLocaleLowerCase().includes(needle) ||
        map.regionName.toLocaleLowerCase().includes(needle) ||
        mapKey(map).includes(needle) ||
        (groupsByIndex.get(map.group)?.label ?? '').toLocaleLowerCase().includes(needle)
    )
  }, [list, search, groupsByIndex])

  return (
    <aside className="entity-list-panel entity-list-panel--tree">
      <div className="entity-list-toolbar">
        <div className="entity-list-controls">
          <button
            className="panel-collapse-button"
            onClick={onCollapse}
            title="Hide the map list (M)"
            type="button"
          >
            ⟨
          </button>
          {/* Pinning trades the canvas's width for a list that stays put. The
              default is unpinned, because the list answers one question — which
              map — and then has nothing to say for the rest of the session. */}
          <button
            aria-pressed={pinned}
            className={pinned ? 'panel-collapse-button is-on' : 'panel-collapse-button'}
            onClick={onTogglePin}
            title={
              pinned ? 'Unpin: let the map fill the window' : 'Pin the list open beside the map'
            }
            type="button"
          >
            {pinned ? '📌' : '📍'}
          </button>
        </div>
        <label className="entity-search">
          <span>⌕</span>
          <input
            // Opening the list is nearly always the start of "find a map", so
            // the caret is already where the next keystroke belongs.
            autoFocus={!pinned}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              // Type, Enter, done — the whole loop for finding one of 518 maps
              // without touching the mouse.
              if (event.key === 'Enter' && matches.length > 0) {
                event.preventDefault()
                onSelect(mapKey(matches[0]))
              }
            }}
            placeholder="Search maps, groups, or 0.9"
            value={search}
          />
        </label>
      </div>

      <div className="map-tree-views" role="tablist">
        {VIEWS.map((candidate) => (
          <button
            aria-selected={view === candidate.id}
            className={view === candidate.id ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            key={candidate.id}
            onClick={() => setView(candidate.id)}
            role="tab"
            type="button"
          >
            {candidate.glyph} {candidate.label}
          </button>
        ))}
      </div>

      {view === 'region' ? (
        <RegionPicker onPick={setSectionId} sectionId={sectionId} sessionId={sessionId} />
      ) : null}

      <div className="entity-rows">
        {view === 'banks' ? (
          <BankRows
            collapsed={collapsedBanks}
            groupsByIndex={groupsByIndex}
            maps={matches}
            onSelect={onSelect}
            sessionId={sessionId}
            onToggle={(index) =>
              setCollapsedBanks((current) => {
                const next = new Set(current)
                if (next.has(index)) next.delete(index)
                else next.add(index)
                return next
              })
            }
            selectedKey={selectedKey}
          />
        ) : null}

        {view === 'name' ? (
          <NameRows
            groupsByIndex={groupsByIndex}
            maps={matches}
            onSelect={onSelect}
            selectedKey={selectedKey}
            sessionId={sessionId}
          />
        ) : null}

        {view === 'region' ? (
          <RegionRows
            groupsByIndex={groupsByIndex}
            maps={matches}
            onSelect={onSelect}
            sectionId={sectionId}
            selectedKey={selectedKey}
            sessionId={sessionId}
          />
        ) : null}

        {/* An empty list with no explanation reads as a ROM that lost its maps.
            It frightened somebody into thinking their hack was damaged, when a
            filter was simply hiding all 518 of them. */}
        {matches.length === 0 && !loading ? (
          <div className="entity-empty-state entity-empty-state--filtered">
            {search.trim() ? (
              <>
                <p>
                  No map matches <strong>{search.trim()}</strong>.
                </p>
                <p className="crud-command-note">
                  {(list?.maps.length ?? 0).toLocaleString()} maps are still here — the search is
                  hiding them.
                </p>
                <button
                  className="button button--quiet"
                  onClick={() => setSearch('')}
                  type="button"
                >
                  Clear the search
                </button>
              </>
            ) : (
              <p>
                This ROM has no maps this build can read. That is a problem with the ROM or its
                profile, not with the list.
              </p>
            )}
          </div>
        ) : null}
      </div>

      <div className="entity-list-footer">
        <span>{matches.length} maps</span>
        {onNewMap ? (
          <button className="button button--quiet" onClick={onNewMap} type="button">
            New map…
          </button>
        ) : null}
        <span>{loading ? 'Reading…' : `${list?.groups.length ?? 0} groups`}</span>
      </div>
    </aside>
  )
}

/** The ROM's own structure: banks, numbered, collapsible. */
function BankRows({
  maps,
  groupsByIndex,
  selectedKey,
  collapsed,
  sessionId,
  onSelect,
  onToggle
}: {
  readonly maps: readonly MapSummary[]
  readonly groupsByIndex: ReadonlyMap<number, MapGroupSummary>
  readonly selectedKey: string | null
  readonly collapsed: ReadonlySet<number>
  readonly sessionId: string
  readonly onSelect: (key: string) => void
  readonly onToggle: (index: number) => void
}): React.JSX.Element {
  const grouped = useMemo(() => {
    const byGroup = new Map<number, MapSummary[]>()
    for (const map of maps) {
      const existing = byGroup.get(map.group)
      if (existing) existing.push(map)
      else byGroup.set(map.group, [map])
    }
    return [...byGroup.entries()].sort(([left], [right]) => left - right)
  }, [maps])

  return (
    <>
      {grouped.map(([index, banked]) => {
        const shut = collapsed.has(index)
        return (
          <React.Fragment key={index}>
            <button
              aria-expanded={!shut}
              className={shut ? 'bank-head bank-head--closed' : 'bank-head'}
              onClick={() => onToggle(index)}
              type="button"
            >
              <span className="bank-chevron" aria-hidden="true">
                ▾
              </span>
              <span className="bank-index">{index}</span>
              <span className="bank-label">
                {groupsByIndex.get(index)?.label ?? `Group ${index}`}
              </span>
              <span className="bank-count">{banked.length}</span>
            </button>
            {shut
              ? null
              : banked.map((map) => (
                  <MapRow
                    key={mapKey(map)}
                    map={map}
                    onSelect={onSelect}
                    selected={mapKey(map) === selectedKey}
                    sessionId={sessionId}
                  />
                ))}
          </React.Fragment>
        )
      })}
    </>
  )
}

/** Flat and alphabetical, for when the name is known but not the bank. */
function NameRows({
  maps,
  groupsByIndex,
  selectedKey,
  sessionId,
  onSelect
}: {
  readonly maps: readonly MapSummary[]
  readonly groupsByIndex: ReadonlyMap<number, MapGroupSummary>
  readonly selectedKey: string | null
  readonly sessionId: string
  readonly onSelect: (key: string) => void
}): React.JSX.Element {
  const sorted = useMemo(
    () =>
      [...maps].sort(
        (left, right) =>
          mapLabel(left).localeCompare(mapLabel(right)) || mapKey(left).localeCompare(mapKey(right))
      ),
    [maps]
  )

  // Many maps share a region name — the game shows one label for a town and all
  // its interiors — so the bank is shown beside every row rather than as a
  // heading, since alphabetical order does not group them.
  return (
    <>
      {sorted.map((map) => (
        <MapRow
          detail={groupsByIndex.get(map.group)?.label}
          key={mapKey(map)}
          map={map}
          onSelect={onSelect}
          selected={mapKey(map) === selectedKey}
          sessionId={sessionId}
        />
      ))}
    </>
  )
}

/** Whatever the clicked region cell reports, plus everything filed under it. */
function RegionRows({
  maps,
  groupsByIndex,
  sectionId,
  selectedKey,
  sessionId,
  onSelect
}: {
  readonly maps: readonly MapSummary[]
  readonly groupsByIndex: ReadonlyMap<number, MapGroupSummary>
  readonly sectionId: number | null
  readonly selectedKey: string | null
  readonly sessionId: string
  readonly onSelect: (key: string) => void
}): React.JSX.Element {
  if (sectionId === null) {
    return (
      <p className="crud-command-note">
        Click Hoenn above. Every map whose header names that location appears here — the town and
        its interiors together, which is how a player thinks about a place and not how the ROM files
        it.
      </p>
    )
  }

  const here = maps.filter((map) => map.regionSectionId === sectionId)
  if (here.length === 0) {
    return <p className="crud-command-note">No map reports that location.</p>
  }

  return (
    <>
      {here.map((map) => (
        <MapRow
          detail={groupsByIndex.get(map.group)?.label}
          key={mapKey(map)}
          map={map}
          onSelect={onSelect}
          selected={mapKey(map) === selectedKey}
          sessionId={sessionId}
        />
      ))}
    </>
  )
}

function MapRow({
  map,
  selected,
  detail,
  sessionId,
  onSelect
}: {
  readonly map: MapSummary
  readonly selected: boolean
  readonly detail?: string
  readonly sessionId: string
  readonly onSelect: (key: string) => void
}): React.JSX.Element {
  // The map you are on is in view whenever the list is: on opening it, on
  // coming back from another tab, and after picking one from somewhere else.
  const rowRef = useRevealWhenSelected<HTMLButtonElement>(selected)

  return (
    <button
      className={selected ? 'entity-row entity-row--selected' : 'entity-row'}
      onClick={() => onSelect(mapKey(map))}
      ref={rowRef}
      type="button"
    >
      <MapThumbnail group={map.group} number={map.number} sessionId={sessionId} />
      <span className="map-row-text">
        <span className="map-row-name">{mapLabel(map)}</span>
        <span className="overview-datum">
          {map.name && map.regionName && map.regionName !== mapLabel(map) ? `${map.regionName} · ` : ''}
          {detail ? `${detail} · ` : ''}
          {mapKey(map)} · {map.width}×{map.height}
        </span>
      </span>
    </button>
  )
}

/**
 * Hoenn, clickable.
 *
 * The artwork and the section grid are independent data — the cursor reads the
 * grid and never the pixels — so this draws the picture and reports what the
 * grid says is under the click, which is exactly what the game does.
 */
function RegionPicker({
  sessionId,
  sectionId,
  onPick
}: {
  readonly sessionId: string
  readonly sectionId: number | null
  readonly onPick: (sectionId: number | null) => void
}): React.JSX.Element {
  const [payload, setPayload] = useState<RegionMapPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let canceled = false
    void readRegionMapCached(sessionId)
      .then((result) => {
        if (!canceled) setPayload(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the region map failed.')
        }
      })

    return () => {
      canceled = true
    }
  }, [sessionId])

  const grid = useMemo(
    () => (payload?.layout ? fromBase64(payload.layout.gridBase64) : null),
    [payload]
  )

  const artwork = useMemo(() => {
    const graphics = payload?.graphics
    if (!graphics) return null

    const width = graphics.tilemapWidth * TILE
    const height = graphics.tilemapHeight * TILE
    const rgba = composeTilemap8bppRgba(
      fromBase64(graphics.tilesBase64),
      fromBase64(graphics.tilemapBase64),
      graphics.tilemapWidth,
      graphics.tilemapHeight,
      fromBase64(graphics.paletteBase64),
      graphics.paletteBaseIndex
    )
    const surface = document.createElement('canvas')
    surface.width = width
    surface.height = height
    surface
      .getContext('2d')
      ?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
    return surface
  }, [payload])

  useEffect(() => {
    const canvas = canvasRef.current
    const layout = payload?.layout
    if (!canvas) return

    const width = SCREEN_TILES_WIDE * TILE
    const height = SCREEN_TILES_TALL * TILE
    canvas.width = width
    canvas.height = height

    const context = canvas.getContext('2d')
    if (!context) return
    context.imageSmoothingEnabled = false
    context.clearRect(0, 0, width, height)

    if (artwork) context.drawImage(artwork, 0, 0, width, height, 0, 0, width, height)
    if (!layout || !grid || sectionId === null) return

    const originX = layout.cursorOffsetX * TILE
    const originY = layout.cursorOffsetY * TILE

    context.fillStyle = 'rgba(74, 184, 224, 0.45)'
    for (let y = 0; y < layout.height; y += 1) {
      for (let x = 0; x < layout.width; x += 1) {
        if (grid[y * layout.width + x] !== sectionId) continue
        context.fillRect(originX + x * TILE, originY + y * TILE, TILE, TILE)
      }
    }
  }, [artwork, payload, grid, sectionId])

  if (error) return <p className="map-note map-note--error">{error}</p>
  if (!payload || payload.status !== 'ready') {
    return <p className="crud-command-note">Reading the region map…</p>
  }

  const name =
    sectionId === null ? null : payload.sections.find((section) => section.id === sectionId)

  return (
    <div className="region-picker">
      <canvas
        className="region-picker-canvas"
        onClick={(event) => {
          const layout = payload.layout
          const canvas = canvasRef.current
          if (!layout || !grid || !canvas) return

          const bounds = canvas.getBoundingClientRect()
          const scale = canvas.width / bounds.width
          const x =
            Math.floor(((event.clientX - bounds.left) * scale) / TILE) - layout.cursorOffsetX
          const y = Math.floor(((event.clientY - bounds.top) * scale) / TILE) - layout.cursorOffsetY
          if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return

          onPick(grid[y * layout.width + x])
        }}
        ref={canvasRef}
      />
      {sectionId === null ? null : (
        <div className="region-picker-caption">
          <strong>{name?.name || `Section ${sectionId}`}</strong>
          <button className="button button--quiet" onClick={() => onPick(null)} type="button">
            Clear
          </button>
        </div>
      )}
    </div>
  )
}
