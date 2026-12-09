import type { Facing, MapRender, MapSummary, ObjectSpritePayload } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { useSessionState } from '../shell/session-state'
import { BorderEditor } from './BorderEditor'
import { MetatilePicker, type MetatileSelection } from './MetatilePicker'
import { HealLocationPanel } from './HealLocationPanel'
import { PermissionAudit } from './PermissionAudit'
import { PrefabPanel } from './PrefabControls'
import type { MirrorAxis } from './mirror'
import type { PaintPattern } from './tools'
import {
  ConnectionsPanel,
  EncountersPanel,
  EventsPanel,
  type EventsWhere,
  Fact,
  LayoutPanel,
  MusicPanel,
  WeatherPanel,
  PropertiesPanel,
  ViewLegend
} from './MapPanels'
import { RegionLocator } from './RegionLocator'
import { requireStudioApi } from '../studio-api'
import { TilesInspector } from './TilesView'
import type { MapRef, SelectedEvent } from './map-identity'
import type { EventDraft } from './event-draft'
import {
  COLLISION_COLORS,
  elevationColor,
  paintsElevation,
  paintsTerrain,
  type HoveredCell,
  type MapViewMode
} from './overlays'
import { elevationHint, elevationName, type LevelMap } from './elevation'
import { TERRAIN, TERRAIN_BRUSHES, type TerrainKind, type TerrainSummary } from './terrain'
import type { MapMode } from './modes'
import type {
  OpenCreatorDraftRequest,
  OpenPoryRequest,
  OpenScriptRequest
} from '../shell/script-target'
import { MapProblemsPanel } from './MapProblemsPanel'

interface MapInspectorProps {
  /** The unapplied event form, so the rows show what the canvas shows. */
  readonly eventDraft?: EventDraft | null
  readonly onEventDraft?: (draft: EventDraft | null) => void
  readonly facingByMovementType?: readonly Facing[]
  readonly draftSprites?: readonly ObjectSpritePayload[]
  readonly mode: MapMode
  readonly map: MapSummary
  readonly render: MapRender | null
  readonly sessionId: string
  /** Invalidates ROM-derived reports after any document change. */
  readonly revision: number
  /** The region lifted off a map, which is a prefab that has no name yet. */
  readonly clipboard: PaintPattern | null
  readonly setClipboard: (pattern: PaintPattern | null) => void
  readonly hover: HoveredCell | null
  readonly view: MapViewMode
  readonly setView: (view: MapViewMode) => void
  /** The ground grouped into areas, for the Levels view; null everywhere else. */
  readonly levels: LevelMap | null
  /** What the map is made of, for the Terrain view; null everywhere else. */
  readonly terrain: TerrainSummary | null
  /** Stages a collision proposal as unapplied paint. */
  readonly onStageCollision?: (edits: readonly { index: number; collision: number }[]) => void
  readonly selectedMetatile: number
  readonly setSelectedMetatile: (metatileId: number) => void
  /** A rectangle dragged out of the palette, which the brush stamps as a block. */
  readonly metatileSelection: MetatileSelection | null
  readonly setMetatileSelection: (selection: MetatileSelection | null) => void
  /** Mirrors the palette's rectangle in place, swapping each block for its twin. */
  readonly mirrorSelection?: (axis: MirrorAxis) => void
  /** Most recently painted blocks, newest first. */
  readonly recentMetatiles: readonly number[]
  readonly collisionValue: number
  readonly setCollisionValue: (value: number) => void
  readonly elevationValue: number
  readonly setElevationValue: (value: number) => void
  readonly terrainKind: TerrainKind
  readonly setTerrainKind: (kind: TerrainKind) => void
  readonly selectedEvent: SelectedEvent
  readonly onSelectEvent: (event: SelectedEvent) => void
  /** Where new events land and what the events filter's scopes mean. */
  readonly eventsWhere?: EventsWhere
  readonly onNavigate: (key: string, arrival?: SelectedEvent) => void
  readonly onReload: () => void
  /** Opens the resize dialog, which the Layout panel now hosts. */
  readonly onResize: () => void
  /** Shows the neighbouring maps, and restores the view when it stops. */
  readonly onShowNeighbours: () => () => void
  /** Every map in the ROM, for pickers that name a destination. */
  readonly maps: readonly MapSummary[]
  /** Hands an event's script to the Script Debugger. Absent outside the shell. */
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onOpenScript?: OpenScriptRequest
  readonly onOpenPory?: OpenPoryRequest
  /** Jumps to the Region Map workspace with a section armed. Absent outside the shell. */
  readonly onEditRegionPlacement?: (sectionId: number) => void
  /** Paint's palette: blocks, or materials to paint with. Absent where nothing paints. */
  readonly palette?: {
    readonly kind: 'blocks' | 'materials'
    readonly onKind: (kind: 'blocks' | 'materials') => void
    readonly materials: React.ReactNode
  }
}

/**
 * The map's own data, reachable from any mode.
 *
 * Music and weather each grew from one header value into a subject of their
 * own: what the header asks for is not what the game does. Level scripts remain with the Events panel: they and the people they
 * fire alongside are the same subject.
 */
const MAP_PANELS = [
  'Data',
  'Music',
  'Weather',
  'Layout',
  'Connections',
  'Wild Pokémon',
  'Problems'
] as const
type MapPanel = (typeof MAP_PANELS)[number]

/** What the tool side of the inspector holds in each canvas mode. */
const MODE_PANEL_LABEL: Readonly<Record<MapMode, string>> = {
  paint: 'Palette',
  permissions: 'Values',
  events: 'Events',
  tiles: 'Tileset'
}

/**
 * The side panel has two levels: the current canvas tool or the map itself.
 *
 * Modes used to be six, two of which were data wearing a tool's clothes —
 * `world` had no canvas gesture at all and `data` set `showStage: false`, so it
 * hid the very thing a mode acts on. Their contents are panels now, and a map's
 * data is one click from wherever you are rather than behind a mode switch that
 * blanks the canvas.
 *
 * See docs/architecture/map-editor-consolidation.md.
 */
export function MapInspector(props: MapInspectorProps): React.JSX.Element {
  const { mode, map, render, sessionId } = props
  const mapRef: MapRef = { group: map.group, number: map.number }
  /** `null` means the current mode's tool inspector; otherwise a map subject. */
  const [panel, setPanel] = useSessionState<MapPanel | null>('map.inspectorPanel', null)
  const [borderOpen, setBorderOpen] = useSessionState('map.borderOpen', false)

  const tabs = (
    <>
      <div
        aria-label="Inspector scope"
        className="map-view-tabs map-view-tabs--scope"
        role="tablist"
      >
        <button
          aria-selected={panel === null}
          className={panel === null ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
          onClick={() => setPanel(null)}
          role="tab"
          type="button"
        >
          Tool · {MODE_PANEL_LABEL[mode]}
        </button>
        <button
          aria-selected={panel !== null}
          className={panel !== null ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
          onClick={() => setPanel(panel ?? 'Data')}
          role="tab"
          type="button"
        >
          Map
        </button>
      </div>
      <div
        aria-label="Map subjects"
        className="map-view-tabs map-view-tabs--sub"
        hidden={panel === null}
        role="tablist"
      >
        {MAP_PANELS.map((candidate) => (
          <button
            aria-selected={panel === candidate}
            className={panel === candidate ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            key={candidate}
            onClick={() => setPanel(candidate)}
            role="tab"
            type="button"
          >
            {candidate}
            {candidate === 'Wild Pokémon' && render ? ` · ${render.encounters.length}` : ''}
          </button>
        ))}
      </div>
    </>
  )

  if (panel !== null) {
    return (
      <div className="inspector-body">
        {tabs}
        <MapDataPanels
          map={map}
          mapRef={mapRef}
          maps={props.maps}
          onEditRegionPlacement={props.onEditRegionPlacement}
          onNavigate={props.onNavigate}
          onReload={props.onReload}
          onResize={props.onResize}
          onShowNeighbours={props.onShowNeighbours}
          panel={panel}
          render={render}
          revision={props.revision}
          sessionId={sessionId}
        />
      </div>
    )
  }

  if (mode === 'paint') {
    return (
      <div className="inspector-body">
        {tabs}
        {props.palette ? (
          <div aria-label="Paint with" className="map-view-tabs" role="tablist">
            {(
              [
                ['blocks', 'Blocks', 'Paint the exact block you pick'],
                [
                  'materials',
                  'Materials',
                  'Paint grass, sand, cliffs, water… and let the edges and corners pick themselves'
                ]
              ] as const
            ).map(([kind, label, hint]) => (
              <button
                aria-selected={props.palette?.kind === kind}
                className={
                  props.palette?.kind === kind
                    ? 'map-view-tab map-view-tab--active'
                    : 'map-view-tab'
                }
                key={kind}
                onClick={() => props.palette?.onKind(kind)}
                role="tab"
                title={hint}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {props.palette?.kind === 'materials' ? (
          props.palette.materials
        ) : render?.status !== 'ready' ? (
          <p className="crud-command-note">Reading tilesets…</p>
        ) : (
          <div className="paint-inspector">
            <MetatilePicker
              onSelect={props.setSelectedMetatile}
              onSelectPattern={props.setMetatileSelection}
              onMirror={props.mirrorSelection}
              recent={props.recentMetatiles}
              render={render}
              reveal={props.clipboard?.cells[0]?.metatileId}
              selected={props.selectedMetatile}
              selection={props.metatileSelection}
            />
            {/* Prefabs sit under the palette because "the thing I built earlier"
              and "the block I just used" are the same kind of reach — and this is
              the only surface that knows which tilesets the saved ids belong to. */}
            <PrefabPanel
              clipboard={props.clipboard}
              group={map.group}
              number={map.number}
              onStamp={props.setClipboard}
              render={render}
              primaryTileset={render.primary?.address ?? 0}
              secondaryTileset={render.secondary?.address ?? 0}
              sessionId={sessionId}
            />

            {/* Folded by default, and remembered. Open, it took 40% of the
              panel on every map, which left the palette — the thing a mapper
              scrolls all day — three rows tall. The border is set once per map
              and then left alone; the palette is never left alone. */}
            <details
              className="paint-border"
              onToggle={(event) => setBorderOpen(event.currentTarget.open)}
              open={borderOpen}
            >
              <summary title="The small patch repeated forever around the edge of the map — what the player sees past the boundary, and what fills the screen at the corners. Select a metatile, then click a border cell to paint it; the block repeats beyond edges without connections.">
                Border block
              </summary>
              <BorderEditor
                mapRef={mapRef}
                onSaved={props.onReload}
                render={render}
                selectedMetatile={props.selectedMetatile}
                sessionId={sessionId}
                sharedByMapCount={map.layoutSharedBy}
              />
            </details>
          </div>
        )}
      </div>
    )
  }

  if (mode === 'permissions') {
    return (
      <div className="inspector-body">
        {tabs}
        <div className="map-view-tabs" role="tablist">
          {(
            [
              ['collision', 'Collision', 'Whether the player can walk on a square at all.'],
              ['elevation', 'Elevation', 'The raw level number on every square.'],
              [
                'terrain',
                'Terrain',
                'What each square is — water, shore, ground, a ramp, a ledge, a wall — read from its block, collision and elevation together. Painting here sets collision and elevation in one stroke.'
              ],
              [
                'levels',
                'Levels',
                'The same numbers read as areas: one colour per patch of ground you can cross without changing level. Painting still writes elevation, so a ramp you draw merges two colours as you draw it.'
              ]
            ] as const
          ).map(([candidate, title, note]) => (
            <button
              aria-selected={props.view === candidate}
              className={
                props.view === candidate ? 'map-view-tab map-view-tab--active' : 'map-view-tab'
              }
              key={candidate}
              onClick={() => props.setView(candidate)}
              role="tab"
              title={note}
              type="button"
            >
              {title}
            </button>
          ))}
        </div>

        <div className="field-grid">
          <Fact
            label="Cell"
            note="Where the pointer is, counted in squares from the top-left of the map."
            value={props.hover ? `${props.hover.x}, ${props.hover.y}` : '—'}
          />
          <Fact
            label="Metatile"
            value={
              props.hover
                ? `0x${(props.hover.raw & 0x3ff).toString(16).toUpperCase().padStart(3, '0')}`
                : '—'
            }
          />
          <Fact
            label="Collision"
            note="0 lets the player walk here. Anything else blocks them."
            value={props.hover ? String((props.hover.raw >> 10) & 3) : '—'}
          />
          <Fact
            label="Elevation"
            note="Which level the player is on. 3 is ordinary ground and 1 is water. 0 is the transition value: stepping on it makes the player level-less, so they can then step onto any level — that is how a ramp or staircase works, and it is also what every impassable square carries. 15 is the bridge value: it accepts anyone and leaves their level unchanged, so two paths can cross. Two squares at different levels never meet."
            value={
              props.hover
                ? `${(props.hover.raw >> 12) & 15} · ${elevationName((props.hover.raw >> 12) & 15)}`
                : '—'
            }
          />
        </div>

        {paintsTerrain(props.view) ? (
          <TerrainPicker chosen={props.terrainKind} onChoose={props.setTerrainKind} />
        ) : null}

        {paintsTerrain(props.view) ? null : (
          <ValuePicker
            count={paintsElevation(props.view) ? 16 : 4}
            label={paintsElevation(props.view) ? 'Elevation to paint' : 'Collision to paint'}
            onSelect={
              paintsElevation(props.view) ? props.setElevationValue : props.setCollisionValue
            }
            selected={paintsElevation(props.view) ? props.elevationValue : props.collisionValue}
            describe={
              paintsElevation(props.view)
                ? (value) => ({ name: elevationName(value), hint: elevationHint(value) })
                : undefined
            }
            swatch={(value) =>
              paintsElevation(props.view) ? elevationColor(value) : COLLISION_COLORS[value]
            }
          />
        )}

        <ViewLegend
          hover={props.hover}
          levels={props.levels}
          terrain={props.terrain}
          view={props.view}
          width={props.render?.width ?? 0}
        />

        <PermissionAudit
          mapRef={mapRef}
          onStageCollision={props.onStageCollision}
          sessionId={sessionId}
        />

        <p className="crud-command-note">
          <strong>Collision</strong> is whether the player can walk on a square.{' '}
          <strong>Elevation</strong> is which level they are on, so a bridge can cross a path and a
          ledge can be jumped down but not up.
        </p>
        <p className="crud-command-note">
          Both share each map cell with the block drawn there. Editing either leaves the art alone,
          and painting art leaves both of these alone.
        </p>
      </div>
    )
  }

  if (mode === 'events') {
    return (
      <div className="inspector-body">
        {tabs}
        <EventsPanel
          draftSprites={props.draftSprites}
          eventDraft={props.eventDraft}
          facingByMovementType={props.facingByMovementType}
          mapRef={mapRef}
          maps={props.maps}
          onEventDraft={props.onEventDraft}
          onNavigate={props.onNavigate}
          onEditInCreator={props.onEditInCreator}
          onOpenScript={props.onOpenScript}
          onOpenPory={props.onOpenPory}
          onSaved={props.onReload}
          onSelectEvent={props.onSelectEvent}
          render={render}
          selectedEvent={props.selectedEvent}
          where={props.eventsWhere}
          sessionId={sessionId}
        />
      </div>
    )
  }

  if (mode === 'tiles') {
    return (
      <div className="inspector-body">
        {tabs}
        {render?.status !== 'ready' ? (
          <p className="crud-command-note">Reading tilesets…</p>
        ) : (
          <TilesInspector
            embedded
            mapRef={mapRef}
            onSaved={props.onReload}
            render={render}
            selected={props.selectedMetatile}
            sessionId={sessionId}
          />
        )}
      </div>
    )
  }

  return <div className="inspector-body">{tabs}</div>
}

/**
 * The map's own data, in five subjects.
 *
 * Grouped by what somebody is asking rather than by how the ROM stores it:
 * *what kind of place is this*, *what plays here*, *what shape is it*, *what
 * does it join to*, *what lives here*. Music is a subject rather than one
 * header field now: editing, auditioning, sentinels, and runtime overrides all
 * live together, so burying it below the general form makes it undiscoverable.
 */
function MapDataPanels({
  panel,
  map,
  mapRef,
  maps,
  render,
  revision,
  sessionId,
  onReload,
  onResize,
  onNavigate,
  onEditRegionPlacement,
  onShowNeighbours
}: {
  readonly panel: MapPanel
  readonly map: MapSummary
  readonly mapRef: MapRef
  /** Every map, so a connection can name its other end. */
  readonly maps: readonly MapSummary[]
  readonly render: MapRender | null
  readonly revision: number
  readonly sessionId: string
  readonly onReload: () => void
  readonly onResize: () => void
  readonly onNavigate: (key: string, arrival?: SelectedEvent) => void
  /** Jumps to the Region Map workspace with a section armed. Absent outside the shell. */
  readonly onEditRegionPlacement?: (sectionId: number) => void
  /** Shows the neighbour overlay, and restores the view when it stops. */
  readonly onShowNeighbours: () => () => void
}): React.JSX.Element {
  const [respawnOpen, setRespawnOpen] = useState(false)

  if (panel === 'Data') {
    return (
      <>
        <PropertiesPanel
          map={map}
          mapRef={mapRef}
          onSaved={onReload}
          render={render}
          sessionId={sessionId}
        />

        <span className="eyebrow">Region</span>
        <RegionLocator
          onPickSection={async (sectionId) => {
            // The same write the properties grid makes, offered where the name
            // is shown — because "this map is in the wrong place" and "this
            // place has the wrong name" are different repairs and the panel
            // used to offer only the second.
            const preview = await requireStudioApi().previewMapRecordEdit({
              sessionId,
              group: mapRef.group,
              number: mapRef.number,
              target: { record: 'header' },
              changes: { regionMapSectionId: sectionId }
            })
            await requireStudioApi().applyChangeSet(sessionId, preview.id)
            onReload()
          }}
          onEditPlacement={onEditRegionPlacement}
          onSaved={onReload}
          sectionId={map.regionSectionId}
          sectionName={map.regionName}
          sections={
            render?.headerFields.find((field) => field.key === 'regionMapSectionId')?.choices ?? []
          }
          sessionId={sessionId}
        />

        <HealLocationPanel mapRef={mapRef} onSaved={onReload} sessionId={sessionId} />

        {/* The whole table, folded away. It is the only way to make a new town a
            respawn point — none can be added — but it is a rare enough errand
            that it should not sit open on every map.

            Rendered only once opened: `details` keeps its children in the DOM
            either way, so twenty-two rows were being built on every map for a
            panel nobody had asked to see. */}
        <details
          className="respawn-all"
          onToggle={(event) => setRespawnOpen(event.currentTarget.open)}
        >
          <summary>Every respawn point in this ROM</summary>
          {respawnOpen ? (
            <HealLocationPanel
              mapRef={mapRef}
              onSaved={onReload}
              scope="all"
              sessionId={sessionId}
            />
          ) : null}
        </details>
      </>
    )
  }

  if (panel === 'Music') {
    return (
      <MusicPanel
        map={map}
        mapRef={mapRef}
        onSaved={onReload}
        render={render}
        sessionId={sessionId}
      />
    )
  }

  if (panel === 'Weather') {
    return (
      <WeatherPanel
        map={map}
        mapRef={mapRef}
        onSaved={onReload}
        render={render}
        sessionId={sessionId}
      />
    )
  }

  if (panel === 'Layout') {
    return (
      <LayoutPanel
        map={map}
        mapRef={mapRef}
        render={render}
        onResize={onResize}
        onSaved={onReload}
        sessionId={sessionId}
      />
    )
  }

  if (panel === 'Connections') {
    return (
      <>
        {/* Opening this is asking to see what the map joins to, so it turns the
            neighbour view on. World mode used to do this by being a mode; the
            panel does it by being opened, which is the same intent without a
            mode that had no canvas gesture of its own. */}
        <ShowNeighboursWhileOpen onShowNeighbours={onShowNeighbours} />
        <ConnectionsPanel
          mapRef={mapRef}
          maps={maps}
          onNavigate={onNavigate}
          onSaved={onReload}
          render={render}
          sessionId={sessionId}
        />
      </>
    )
  }

  if (panel === 'Problems') {
    return (
      <MapProblemsPanel
        current={mapRef}
        onNavigate={onNavigate}
        revision={revision}
        sessionId={sessionId}
      />
    )
  }

  return (
    <EncountersPanel mapRef={mapRef} onSaved={onReload} render={render} sessionId={sessionId} />
  )
}

/**
 * Turns the neighbour overlay on for as long as the Connections panel is open.
 *
 * An effect with no render of its own, so the panel's markup stays about
 * connections rather than about view state.
 */
function ShowNeighboursWhileOpen({
  onShowNeighbours
}: {
  /** Turns the overlay on and hands back the way to put it as it was. */
  readonly onShowNeighbours: () => () => void
}): null {
  useEffect(onShowNeighbours, [onShowNeighbours])
  return null
}

/**
 * The value a permission gesture writes.
 *
 * A swatch grid rather than a number field: collision has four values and
 * elevation sixteen, and the colour is how they read on the map, so picking the
 * colour you want is more direct than typing the number behind it.
 *
 * `describe` is what stops elevation reading as sixteen interchangeable
 * numbers. Four of them are not levels at all but rules about levels, and
 * nothing on screen said so — the swatch keeps the number, and the line under
 * the grid says what the chosen one does.
 */
function ValuePicker({
  label,
  count,
  selected,
  swatch,
  describe,
  onSelect
}: {
  readonly label: string
  readonly count: number
  readonly selected: number
  readonly swatch: (value: number) => string
  /** A name and an explanation for one value, when the values mean things. */
  readonly describe?: (value: number) => { readonly name: string; readonly hint: string }
  readonly onSelect: (value: number) => void
}): React.JSX.Element {
  const described = describe?.(selected)
  return (
    <div className="value-picker">
      <span className="eyebrow">{label}</span>
      <div className="value-swatches">
        {Array.from({ length: count }, (_, value) => {
          const color = swatch(value)
          return (
            <button
              aria-pressed={selected === value}
              className={selected === value ? 'value-swatch value-swatch--active' : 'value-swatch'}
              key={value}
              onClick={() => onSelect(value)}
              style={{
                background:
                  color === 'transparent'
                    ? 'repeating-linear-gradient(45deg, #2c313f 0 4px, #383e4e 4px 8px)'
                    : color
              }}
              title={describe ? `${value} — ${describe(value).name}` : `${label}: ${value}`}
              type="button"
            >
              {value}
            </button>
          )
        })}
      </div>
      {described && (
        <p className="value-picker-meaning">
          <strong>
            {selected} · {described.name}
          </strong>{' '}
          {described.hint}
        </p>
      )}
    </div>
  )
}

/**
 * The ground type a stroke writes.
 *
 * Named ground rather than a number grid, because the numbers were never the
 * decision. "Water" is collision 0 and elevation 1 together, and the old
 * controls made you know that, find both, and set them in two passes through
 * two views. Every button here writes the pair in one stroke.
 *
 * The block is deliberately not part of it. There is no single right block for
 * "ground", and a brush that repainted the art every time somebody fixed
 * walkability would be worse than the problem it solves — so Water narrows the
 * block palette to surfable blocks and leaves the choosing to you.
 */
function TerrainPicker({
  chosen,
  onChoose
}: {
  readonly chosen: TerrainKind
  readonly onChoose: (kind: TerrainKind) => void
}): React.JSX.Element {
  const meaning = TERRAIN[chosen]
  return (
    <div className="value-picker">
      <span className="eyebrow">Ground to paint</span>
      <div className="terrain-brushes">
        {TERRAIN_BRUSHES.map((brush, at) => (
          <button
            aria-pressed={chosen === brush.kind}
            className={
              chosen === brush.kind ? 'terrain-brush terrain-brush--active' : 'terrain-brush'
            }
            key={brush.kind}
            onClick={() => onChoose(brush.kind)}
            title={`${TERRAIN[brush.kind].hint} (press ${at + 1})`}
            type="button"
          >
            <i style={{ background: TERRAIN[brush.kind].color }} />
            {TERRAIN[brush.kind].label}
            <kbd>{at + 1}</kbd>
          </button>
        ))}
      </div>
      <p className="value-picker-meaning">
        <strong>{meaning.label}</strong> {meaning.hint}{' '}
        <em>
          Writes collision {TERRAIN_BRUSHES.find((brush) => brush.kind === chosen)?.collision},
          elevation {TERRAIN_BRUSHES.find((brush) => brush.kind === chosen)?.elevation}.
        </em>
      </p>
    </div>
  )
}
