import type {
  ChangeSetPreview,
  Facing,
  MapConnectionSummary,
  MapEventSummary,
  MapRender,
  MapSummary,
  MapWeatherView,
  ObjectSpritePayload,
  WarpRemovePreview
} from '@gen3/contracts'
import React, { useEffect, useMemo, useState } from 'react'
import { ScriptViewer } from './ScriptViewer'
import type {
  OpenCreatorDraftRequest,
  OpenPoryRequest,
  OpenScriptRequest
} from '../shell/script-target'
import { decodeObjectSprites, spriteKey } from './object-sprites'
import { ChoiceField } from './ChoiceField'
import { SpriteBrowser } from './SpriteBrowser'
import { requireStudioApi } from '../studio-api'
import { RecordEditor } from './RecordEditor'
import { explainWeather } from './weather-explain'
import { EventMessages } from './EventMessages'
import { ProjectScriptView } from './ProjectScriptView'
import { EventRecipes } from './EventRecipes'
import { RemoveMapPanel } from './RemoveMapPanel'
import { BgEventKind } from './BgEventKind'
import { TilesetPicker } from './TilesetPicker'
import { COLLISION_COLORS, elevationColor, EVENT_COLORS, EVENT_LABELS } from './overlays'
import type { HoveredCell, MapViewMode } from './overlays'
import { describeWaysIn, elevationName, type LevelMap } from './elevation'
import { TERRAIN, type TerrainSummary } from './terrain'
import {
  followWarp,
  mapKey,
  mapLabel,
  type MapRef,
  type SelectedEvent,
  warpArrival
} from './map-identity'
import { eventAsDrafted, type EventDraft } from './event-draft'
import { MapChoice } from './MapChoice'
import { useSessionState } from '../shell/session-state'
import {
  EVENT_SECTION_LABELS,
  eventMatches,
  freeCellNear,
  insideView,
  placementFor,
  sectionOfField,
  type Cell,
  type CellRect,
  type EventSection
} from './event-workflow'
import { SongPlayer } from '@renderer/audio/SongPlayer'
import {
  MUS_NONE,
  MUS_SPLIT_BY_POSITION,
  MUS_SURF,
  MUS_VS_WILD,
  SPLIT_MUSIC_SONG_IDS
} from '@gen3/rom-maps'

/**
 * The panels that describe a map.
 *
 * Each was a tab in one permanent seven-tab strip. They are now addressed by
 * the mode that needs them, so only the ones relevant to the current task take
 * space. The components themselves are unchanged in behaviour.
 */

/**
 * What kind of thing an event is, as a tag on its row.
 *
 * Sits inside the subject cell rather than taking a sixth grid column, because
 * the events list is on a measured density budget — 45 px per row including
 * group headings — and a person's row previously had an empty subject anyway.
 *
 * Three things get their own treatment. A `likely` verdict is quieter than a
 * `certain` one, because the difference is real: `certain` means one command
 * decided it, `likely` means a shape was read. A pointer that goes nowhere is
 * shown as a fault, because it is one — the player interacting with that event
 * sends the interpreter into bytes that are not a script. And "No script" is
 * deliberately plain: 778 of a stock Emerald's people have none on purpose.
 */
function EventArchetype({
  archetype
}: {
  readonly archetype: MapEventSummary['archetype']
}): React.JSX.Element | null {
  if (!archetype) return null
  const tone =
    archetype.id === 'broken-script'
      ? 'event-archetype event-archetype--fault'
      : archetype.id === 'no-script'
        ? 'event-archetype event-archetype--none'
        : archetype.confidence === 'certain'
          ? 'event-archetype event-archetype--certain'
          : 'event-archetype'
  return (
    <span className={tone} title={archetype.detail || undefined}>
      {archetype.label}
    </span>
  )
}

export function Fact({
  label,
  value,
  note
}: {
  readonly label: string
  readonly value: string
  /** What the label means, for the ones that are terms of art rather than words. */
  readonly note?: string
}): React.JSX.Element {
  return (
    <div className="field-blueprint" title={note}>
      <span className="field-label">{label}</span>
      <span className="input-preview">{value}</span>
    </div>
  )
}

export function PropertiesPanel({
  map,
  render,
  sessionId,
  mapRef,
  onSaved
}: {
  readonly map: MapSummary
  readonly render: MapRender | null
  readonly sessionId: string
  readonly mapRef: MapRef
  readonly onSaved: () => void
}): React.JSX.Element {
  if (!render) return <p className="crud-command-note">Reading map properties…</p>

  return (
    <>
      <p className="crud-command-note">
        Shown name is {map.regionName || '(none)'}, chosen by the region section below.
      </p>
      {/* Music, weather and region section are each written by controls of
          their own — the song player, the Weather tab and the region locator.
          Leaving their raw fields here too made two controls for one byte, with
          no answer to which one was in charge when they disagreed. */}
      <RecordEditor
        fields={render.headerFields.filter(
          (field) =>
            field.key !== 'music' && field.key !== 'regionMapSectionId' && field.key !== 'weather'
        )}
        mapKeyValue={mapRef}
        onSaved={onSaved}
        sessionId={sessionId}
        target={{ record: 'header' }}
      />
    </>
  )
}

export function LayoutPanel({
  map,
  render,
  sessionId,
  mapRef,
  onSaved,
  onResize
}: {
  /** Opens the resize dialog. It lived in the status bar, which is a label. */
  readonly onResize?: () => void
  readonly map: MapSummary
  /** Carries the tileset addresses; the summary does not. */
  readonly render: MapRender | null
  readonly sessionId: string
  readonly mapRef: MapRef
  readonly onSaved: () => void
}): React.JSX.Element {
  return (
    <>
      <div className="field-grid">
        <Fact label="Dimensions" value={`${map.width} × ${map.height}`} />
        <Fact label="Cells" value={(map.width * map.height).toLocaleString()} />
        {/* A project's layout has a name, and that is what its files say. */}
        <Fact
          label={render?.layoutName ? 'Layout' : 'Layout ID'}
          value={render?.layoutName || String(map.layoutId)}
        />
        <Fact
          label="Shared by"
          value={
            map.layoutSharedBy > 1
              ? `${map.layoutSharedBy} maps — editing changes all of them`
              : 'This map only'
          }
        />
      </div>

      {onResize ? (
        <div className="layout-resize">
          <button className="button button--quiet" onClick={onResize} type="button">
            Resize this map…
          </button>
          <span className="crud-command-note">
            Anchored at the top-left, so growing adds rows and columns at the far edge.
          </span>
        </div>
      ) : null}

      {map.layoutSharedBy > 1 ? (
        <DetachLayout
          mapRef={mapRef}
          onSaved={onSaved}
          sessionId={sessionId}
          sharedBy={map.layoutSharedBy}
        />
      ) : null}

      {render?.primary && render.secondary ? (
        <TilesetPicker
          currentPrimary={render.primary.key}
          currentSecondary={render.secondary.key}
          key={`${map.group}.${map.number}:${render.primary.key}:${render.secondary.key}`}
          mapRef={mapRef}
          onSaved={onSaved}
          sessionId={sessionId}
          sharedBy={map.layoutSharedBy}
        />
      ) : null}

      {/* Withheld where the document cannot do it: on a project this box
          accepted a number and then threw "this session is a ROM". */}
      {render?.canReassignLayout === false ? null : (
        <LayoutAssignment
          current={map.layoutId}
          key={`${map.group}.${map.number}:${map.layoutId}`}
          mapRef={mapRef}
          onSaved={onSaved}
          sessionId={sessionId}
        />
      )}

      {/* Last, and folded. It sat above the tileset picker, so the first thing
          the Layout panel offered on every map was a way to delete it. Removal
          is the rarest thing anyone does here and the one that cannot be
          undone by painting over it. */}
      <details className="danger-zone">
        <summary>Remove this map…</summary>
        <RemoveMapPanel
          key={`${map.group}.${map.number}:remove`}
          mapRef={mapRef}
          onRemoved={onSaved}
          sessionId={sessionId}
        />
      </details>
    </>
  )
}

/**
 * Giving this map its own copy of a layout it shares.
 *
 * The fifth panel in this file to say "this changes other maps too" and, until
 * now, offer nothing to do about it. 143 of the game's 518 maps share a layout
 * and the largest group is 17, so "reskin this one house" was a dead end
 * wearing a warning label.
 *
 * What it costs is stated up front rather than discovered afterwards: a private
 * copy of the grid, and one more entry in the game's layout table. Neither is
 * reversible by pressing this again, so the sentence matters more than the
 * button.
 */
function DetachLayout({
  mapRef,
  sessionId,
  sharedBy,
  onSaved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly sharedBy: number
  readonly onSaved: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const detach = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewMapLayoutDetach({
        sessionId,
        group: mapRef.group,
        number: mapRef.number
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'That cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      // No success message: once the layout is this map's own, `layoutSharedBy`
      // drops to 1 and this whole control disappears. The panel above it
      // changing to "This map only" is the confirmation, and it is the more
      // trustworthy one because it is read back from the ROM.
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Detaching the layout failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="detach-layout">
      <span className="eyebrow">Shared layout</span>
      <p className="crud-command-note">
        Painting, resizing, or repermitting this map changes {sharedBy - 1} other{' '}
        {sharedBy === 2 ? 'map' : 'maps'}. Give it a private copy and they stop moving together.
      </p>
      <button
        className="button button--quiet"
        disabled={busy}
        onClick={() => void detach()}
        type="button"
      >
        {busy ? 'Detaching…' : 'Give this map its own layout'}
      </button>
      {error ? <span className="map-head-problem">{error}</span> : null}
      <p className="crud-command-note">
        Costs a private copy of the grid and one more entry in the game&rsquo;s layout table.
      </p>
    </div>
  )
}

/**
 * Points the map at a different layout.
 *
 * Not a field on the properties form, because the header stores its layout
 * twice — a one-based index and the resolved pointer — and the two must move
 * together. Offering the id as an editable number would let a user write one
 * without the other and leave a header that contradicts itself.
 */
function LayoutAssignment({
  current,
  sessionId,
  mapRef,
  onSaved
}: {
  readonly current: number
  readonly sessionId: string
  readonly mapRef: MapRef
  readonly onSaved: () => void
}): React.JSX.Element {
  const [layoutId, setLayoutId] = useState(current)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setStaged(
        await requireStudioApi().previewLayoutAssignment({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          layoutId
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the layout change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!staged) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the layout failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="event-editor">
      <span className="eyebrow">Use a different layout</span>

      <label className="event-field">
        <span className="field-label">Layout ID</span>
        <input
          min={1}
          onChange={(event) => {
            setStaged(null)
            setLayoutId(Number(event.target.value))
          }}
          type="number"
          value={layoutId}
        />
      </label>

      <p className="crud-command-note">
        Changing the layout updates its ID and pointer together. The map dimensions, grid, and
        tilesets will also change.
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged
            ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : ''}
        </span>
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || layoutId === current || layoutId < 1}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * A map's background music, rendered from the ROM on demand.
 *
 * The render is deliberate rather than automatic: a song costs a few megabytes
 * over the bridge and a second of work, so nothing happens until it is asked
 * for. `map.music` is the song id the header already carries.
 */
/**
 * A map's music, including the parts the header does not say.
 *
 * The header field is only the map's *default*. Two of its values are not song
 * ids at all, and the engine substitutes other music at runtime — surfing most
 * obviously — so presenting the header value alone would be a half-truth.
 */
export function MusicPanel({
  map,
  mapRef,
  onSaved,
  render,
  sessionId
}: {
  readonly map: MapSummary
  readonly mapRef: MapRef
  readonly onSaved: () => void
  readonly render: MapRender | null
  readonly sessionId: string
}): React.JSX.Element {
  const [draft, setDraft] = useState<Readonly<Record<string, number>>>({})
  const musicField = render?.headerFields.filter((field) => field.key === 'music') ?? []
  // The map list is intentionally cheap and is not reloaded after every field
  // edit; the render's field value is the current document authority here.
  const storedMusic = musicField[0]?.value ?? map.music
  const music = draft.music ?? storedMusic
  const isNone = music === MUS_NONE
  const isSplit = music === MUS_SPLIT_BY_POSITION

  return (
    <div className="music-tab">
      <div>
        <span className="eyebrow">Default map music</span>
        <p className="crud-command-note">
          Search by song name or enter a decimal or hexadecimal ID. This changes the map header’s
          default; surfing, weather, scripts, and story state can still override it at runtime.
        </p>
        {musicField.length > 0 ? (
          <RecordEditor
            fields={musicField}
            mapKeyValue={mapRef}
            onDraftChange={setDraft}
            onSaved={onSaved}
            sessionId={sessionId}
            target={{ record: 'header' }}
          />
        ) : (
          <p className="crud-command-note">Reading the map’s music field…</p>
        )}
      </div>

      {isNone ? (
        <p className="map-note">
          This map carries <code>MUS_NONE</code>. It has no music of its own — whatever was already
          playing keeps playing when the player enters.
        </p>
      ) : null}

      {isSplit ? (
        <>
          <p className="map-note">
            This map carries <code>MUS_ROUTE118</code>, which is a sentinel rather than a song. The
            engine picks between two themes from the player&apos;s position on the map.
          </p>
          <div className="music-alternatives">
            <div className="music-alternative">
              <span className="field-label">West side</span>
              <SongPlayer
                caption="west theme"
                sessionId={sessionId}
                songId={SPLIT_MUSIC_SONG_IDS[0]}
              />
            </div>
            <div className="music-alternative">
              <span className="field-label">East side</span>
              <SongPlayer
                caption="east theme"
                sessionId={sessionId}
                songId={SPLIT_MUSIC_SONG_IDS[1]}
              />
            </div>
          </div>
        </>
      ) : null}

      {!isNone && !isSplit ? (
        <div className="music-alternative">
          <span className="field-label">
            {draft.music === undefined ? 'This map’s music' : 'Draft selection'}
          </span>
          <SongPlayer
            caption={draft.music === undefined ? 'this map’s music' : 'draft selection'}
            key={music}
            sessionId={sessionId}
            songId={music}
          />
        </div>
      ) : null}

      <details className="music-runtime">
        <summary>
          Runtime overrides <span>read-only</span>
        </summary>
        <section className="music-alternatives">
          <div className="music-alternative">
            <span className="field-label">While surfing</span>
            <p className="song-player-detail">
              Replaces the map&apos;s music on any water, unless the map is underwater or under
              abnormal weather.
            </p>
            <SongPlayer caption="surf theme" sessionId={sessionId} songId={MUS_SURF} />
          </div>

          <div className="music-alternative">
            <span className="field-label">Wild battle</span>
            <p className="song-player-detail">
              Every ordinary wild encounter on this map, whatever the map&apos;s own music is.
            </p>
            <SongPlayer caption="wild battle" sessionId={sessionId} songId={MUS_VS_WILD} />
          </div>
        </section>

        <p className="map-note">
          Weather, scripts, and story state can override further — Route 111 switches to the desert
          theme during a sandstorm, and several maps change music as the story advances.
        </p>
      </details>
    </div>
  )
}

type WeatherPools = NonNullable<NonNullable<MapWeatherView['dynamic']>['pools']>

/**
 * A map's weather: what its header asks for, and what the engine makes of it.
 *
 * Shaped like the Music tab for the same reason — the header value is only a
 * request. The explanation comes from the project's own rules (read through
 * `readMapWeather` on either backend), and the dynamic pools are edited here
 * because a map is where somebody notices its weather is wrong: the default
 * pool, and this map's region section's own pool. Pools are project source and
 * reach the game on the next build.
 */
export function WeatherPanel({
  map,
  mapRef,
  onSaved,
  render,
  sessionId
}: {
  readonly map: MapSummary
  readonly mapRef: MapRef
  readonly onSaved: () => void
  readonly render: MapRender | null
  readonly sessionId: string
}): React.JSX.Element {
  const [draft, setDraft] = useState<Readonly<Record<string, number>>>({})
  const [model, setModel] = useState<MapWeatherView | null>(null)
  const [pools, setPools] = useState<WeatherPools | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Bumped after a save, so the pools are read back from the file just written.
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    let live = true
    requireStudioApi()
      .readMapWeather(sessionId)
      .then(
        (read) => {
          if (!live) return
          setModel(read)
          setPools(null)
        },
        (cause: unknown) => {
          if (live) {
            setProblem(cause instanceof Error ? cause.message : 'Reading the weather rules failed.')
          }
        }
      )
    return () => {
      live = false
    }
  }, [sessionId, revision])

  const header = (key: string): MapRender['headerFields'][number] | undefined =>
    render?.headerFields.find((field) => field.key === key)
  const weatherField = render?.headerFields.filter((field) => field.key === 'weather') ?? []
  const section = header('regionMapSectionId')
  const sectionId = section?.value
  const sectionLabel = (id: number | undefined): string =>
    section?.choices?.find((choice) => choice.value === id)?.label ?? `section ${id ?? '?'}`
  const labelOf = (value: number): string =>
    weatherField[0]?.choices?.find((choice) => choice.value === value)?.label ??
    `${value} · unknown/custom`
  const weather = draft.weather ?? weatherField[0]?.value ?? map.weather

  const dynamic = model?.dynamic ?? null
  const stored = dynamic?.pools ?? null
  const shown = pools ?? stored
  const explanation =
    model === null
      ? null
      : explainWeather(
          { ...model, dynamic: dynamic && { ...dynamic, pools: shown } },
          {
            weather,
            mapType: header('mapType')?.value,
            regionMapSectionId: sectionId,
            regionLabel: sectionLabel(sectionId),
            labelOf
          }
        )
  const regional = shown?.regionalPools.find((pool) => pool.regionMapSectionId === sectionId)
  const empty = shown
    ? [shown.defaultPool, ...shown.regionalPools.map((pool) => pool.weathers)].some(
        (list) => list.length === 0
      )
    : false

  const toggle = (list: readonly number[], value: number): number[] =>
    list.includes(value) ? list.filter((held) => held !== value) : [...list, value]
  const editDefault = (value: number): void => {
    if (shown) setPools({ ...shown, defaultPool: toggle(shown.defaultPool, value) })
  }
  const editRegional = (value: number): void => {
    if (!shown || !regional) return
    setPools({
      ...shown,
      regionalPools: shown.regionalPools.map((pool) =>
        pool === regional ? { ...pool, weathers: toggle(pool.weathers, value) } : pool
      )
    })
  }

  const save = async (): Promise<void> => {
    if (!pools) return
    setBusy(true)
    setProblem(null)
    try {
      const preview = await requireStudioApi().previewDynamicWeatherPoolsEdit({
        sessionId,
        ...pools
      })
      if (!preview.canApply) throw new Error(preview.blockedReason ?? 'Nothing to save.')
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setRevision((value) => value + 1)
      onSaved()
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Saving the pools failed.')
    } finally {
      setBusy(false)
    }
  }

  const checklist = (
    selected: readonly number[],
    onToggle: (value: number) => void,
    label: string
  ): React.JSX.Element => (
    <fieldset className="weather-pool" disabled={!dynamic?.editable || busy}>
      <legend>{label}</legend>
      {model?.effects.map((effect) => (
        <label key={effect.value}>
          <input
            checked={selected.includes(effect.value)}
            onChange={() => onToggle(effect.value)}
            type="checkbox"
          />{' '}
          {effect.label}
        </label>
      ))}
    </fieldset>
  )

  return (
    <div className="music-tab">
      <div>
        <span className="eyebrow">Header weather</span>
        <p className="crud-command-note">
          What this map asks for when the player arrives. Concrete weathers are drawn as themselves;
          selectors — Dynamic and the route cycles — are resolved to one of them when the map loads.
        </p>
        {weatherField.length > 0 ? (
          <RecordEditor
            fields={weatherField}
            mapKeyValue={mapRef}
            onDraftChange={setDraft}
            onSaved={onSaved}
            sessionId={sessionId}
            target={{ record: 'header' }}
          />
        ) : (
          <p className="crud-command-note">Reading the map’s weather field…</p>
        )}
      </div>

      {explanation ? (
        <div>
          <span className="eyebrow">
            {draft.weather === undefined ? 'Effective weather' : 'Effective weather, as drafted'}
          </span>
          <p className="map-note">{explanation.headline}</p>
          {explanation.pool ? (
            <p className="crud-command-note">
              {explanation.pool.weathers.map(labelOf).join(', ') || 'An empty pool rolls nothing.'}
            </p>
          ) : null}
          {explanation.details.map((line) => (
            <p className="crud-command-note" key={line}>
              {line}
            </p>
          ))}
        </div>
      ) : null}

      {shown ? (
        <details className="music-runtime" open={pools !== null}>
          <summary>
            Dynamic weather pools <span>{dynamic?.editable ? 'project source' : 'read-only'}</span>
          </summary>
          <p className="crud-command-note">{dynamic?.note}</p>
          {checklist(shown.defaultPool, editDefault, 'Default pool — every region without its own')}
          {regional ? (
            <>
              {checklist(regional.weathers, editRegional, `${sectionLabel(sectionId)}'s own pool`)}
              <button
                className="button"
                disabled={!dynamic?.editable || busy}
                onClick={() =>
                  setPools({
                    ...shown,
                    regionalPools: shown.regionalPools.filter((pool) => pool !== regional)
                  })
                }
                type="button"
              >
                Use the default pool for {sectionLabel(sectionId)}
              </button>
            </>
          ) : sectionId !== undefined ? (
            <button
              className="button"
              disabled={!dynamic?.editable || busy}
              onClick={() =>
                setPools({
                  ...shown,
                  regionalPools: [
                    ...shown.regionalPools,
                    { regionMapSectionId: sectionId, weathers: [...shown.defaultPool] }
                  ]
                })
              }
              type="button"
            >
              Give {sectionLabel(sectionId)} its own pool
            </button>
          ) : null}
          {shown.regionalPools
            .filter((pool) => pool !== regional)
            .map((pool) => (
              <p className="crud-command-note" key={pool.regionMapSectionId}>
                {sectionLabel(pool.regionMapSectionId)}: {pool.weathers.map(labelOf).join(', ')}
              </p>
            ))}
          {empty ? (
            <p className="map-note">
              Every pool needs at least one weather; remove a region’s pool to use the default.
            </p>
          ) : null}
          <div className="event-editor-actions">
            <button
              className="button button--primary"
              disabled={pools === null || empty || busy}
              onClick={() => void save()}
              type="button"
            >
              Save pools
            </button>
            <button
              className="button"
              disabled={pools === null || busy}
              onClick={() => setPools(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </details>
      ) : null}
      {problem ? <p className="map-note">{problem}</p> : null}
    </div>
  )
}

/**
 * A map's script hooks.
 *
 * Shows what runs and when, and opens any of them: each hook and each
 * conditional branch can be decoded in place.
 * The two table types are shown as their conditions, because a pointer to a
 * condition table tells a mapper nothing.
 */
/** Level scripts get their own chip colour, beside the four event kinds. */
const LEVEL_SCRIPT_COLOR = '#8f7fd6'

const AREA_LABELS: Readonly<Record<string, string>> = {
  land: 'Land',
  water: 'Surfing',
  rockSmash: 'Rock Smash',
  fishing: 'Fishing'
}

/**
 * A map's base wild encounter table.
 *
 * Deliberately named "base": Repel, abilities, outbreaks, roamers, and the
 * metatile the player stands on all affect what is actually encountered, and
 * none of that lives here.
 */
export function EncountersPanel({
  render,
  sessionId,
  mapRef,
  onSaved
}: {
  readonly render: MapRender | null
  readonly sessionId: string
  readonly mapRef: MapRef
  readonly onSaved: () => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<string | null>(null)

  // Fourth panel with this trap. An empty list is the common case — 122 of the
  // 124 maps with encounters are missing at least one area — and an early return
  // makes the common case the one you can do nothing about.
  if (!render) return <p className="crud-command-note">Reading encounters…</p>

  return (
    <div className="encounter-areas">
      {render.encounters.length === 0 ? (
        <p className="crud-command-note">This map has no wild Pokémon.</p>
      ) : null}

      {render.encounters.map((area) => (
        <div className="encounter-area" key={area.kind}>
          <div className="encounter-area-head">
            <strong>{AREA_LABELS[area.kind] ?? area.kind}</strong>
            <span className="overview-datum">Encounter rate {area.encounterRate}</span>
            <button
              className="button button--quiet"
              onClick={() => setEditing(editing === area.kind ? null : area.kind)}
              type="button"
            >
              {editing === area.kind ? 'Close' : 'Edit'}
            </button>
            {/* One pointer set back to null. The map keeps its row, which is
                what 122 of the 124 maps with encounters already look like. */}
            <RemoveButton
              label={`${(AREA_LABELS[area.kind] ?? area.kind).toLowerCase()} encounters`}
              onRemove={async () => {
                const preview = await requireStudioApi().previewEncounterAreaRemove({
                  sessionId,
                  group: mapRef.group,
                  number: mapRef.number,
                  kind: area.kind as 'land' | 'water' | 'rockSmash' | 'fishing'
                })
                await requireStudioApi().applyChangeSet(sessionId, preview.id)
                if (editing?.startsWith(area.kind)) setEditing(null)
                onSaved()
              }}
            />
          </div>

          {editing === area.kind ? (
            <RecordEditor
              fields={area.fields}
              mapKeyValue={mapRef}
              onSaved={onSaved}
              sessionId={sessionId}
              target={{ record: 'encounter-area', area: area.kind }}
            />
          ) : null}

          <div className="encounter-rows">
            {area.slots.map((slot) => (
              <React.Fragment key={slot.slot}>
                <div className="encounter-row">
                  <span className="overview-datum">
                    {slot.group ? (
                      <span className="encounter-group">
                        <EncounterSprite
                          className="encounter-rod-sprite"
                          name={slot.group}
                          source={slot.groupSprite}
                        />
                        {slot.group}
                      </span>
                    ) : (
                      `Slot ${slot.slot}`
                    )}
                  </span>
                  <span className="encounter-species">
                    <EncounterSprite name={slot.speciesName} source={slot.speciesSprite} />
                    {slot.speciesName}
                  </span>
                  <span className="overview-datum">
                    Lv {slot.minLevel}
                    {slot.maxLevel === slot.minLevel ? '' : `–${slot.maxLevel}`}
                  </span>
                  <span className="encounter-weight">
                    <i style={{ width: `${slot.weight * 2}px` }} />
                    {slot.weight}%
                  </span>
                  <button
                    className="button button--quiet"
                    onClick={() =>
                      setEditing(
                        editing === `${area.kind}:${slot.slot}` ? null : `${area.kind}:${slot.slot}`
                      )
                    }
                    type="button"
                  >
                    {editing === `${area.kind}:${slot.slot}` ? 'Close' : 'Edit'}
                  </button>
                </div>
                {editing === `${area.kind}:${slot.slot}` ? (
                  <RecordEditor
                    fields={slot.fields}
                    mapKeyValue={mapRef}
                    onSaved={onSaved}
                    sessionId={sessionId}
                    target={{ record: 'encounter-slot', area: area.kind, slot: slot.slot }}
                  />
                ) : null}
              </React.Fragment>
            ))}
          </div>
        </div>
      ))}

      <AddEncounterArea
        existing={render.encounters.map((area) => area.kind)}
        mapRef={mapRef}
        onSaved={onSaved}
        sessionId={sessionId}
      />

      <p className="crud-command-note">
        Slot percentages are fixed by the game. Encounter rate controls how often an encounter
        occurs.
      </p>
    </div>
  )
}

/**
 * A ROM-rendered encounter graphic beside its label.
 *
 * A blank box rather than nothing when the ROM cannot supply one: the rows stay
 * aligned, and a hack whose graphic table has moved somewhere unreadable still
 * reads as a list.
 */
/**
 * A species or rod picture, or a reserved blank where there is none.
 *
 * Exported because the project's Wild Encounters panel shows the same rows and
 * had been drawing none: two components for one picture is how the same subject
 * ends up looking like two different applications.
 */
export function EncounterSprite({
  source,
  name,
  className = ''
}: {
  readonly source: string
  readonly name: string
  readonly className?: string
}): React.JSX.Element {
  const classes = `encounter-sprite ${className}`.trim()
  if (!source.startsWith('data:image/')) return <i className={classes} />
  return <img alt={name} className={classes} src={source} />
}

/**
 * What the Events panel needs to know about the canvas beside it: the cell
 * last pressed and the cells on screen, which decide where a new event lands,
 * and the range dragged out, which the filter's Selected scope shows.
 */
export interface EventsWhere {
  readonly pressed: Cell | null
  readonly view: CellRect | null
  readonly range: readonly { readonly kind: string; readonly index: number }[]
}

type EventScope = 'all' | 'view' | 'selected'

const EVENT_SCOPES: readonly {
  readonly id: EventScope
  readonly label: string
  readonly title: string
}[] = [
  { id: 'all', label: 'All', title: 'Every event on this map' },
  { id: 'view', label: 'In view', title: 'Only events in the part of the map on screen' },
  {
    id: 'selected',
    label: 'Selected',
    title: 'Only the events in the range dragged out on the map'
  }
]

/**
 * Whether this event fights for a trainer, which is what makes a copy of it
 * more than a copy. Either answer is enough: the script's shape, or a trainer
 * type, which is what gives a person eyes. The two backends name the shape
 * differently — `trainer-battle` from the ROM's script walker, `trainer` from
 * the project's poryscript summary — so both are asked for.
 */
const TRAINER_ARCHETYPES: ReadonlySet<string> = new Set(['trainer-battle', 'trainer'])
function isTrainer(event: MapEventSummary): boolean {
  return TRAINER_ARCHETYPES.has(event.archetype?.id ?? '') || valueOf(event, 'trainerType') !== 0
}

export function EventsPanel({
  where,
  onEventDraft,
  eventDraft = null,
  facingByMovementType = [],
  draftSprites,
  render,
  onNavigate,
  onSaved,
  sessionId,
  mapRef,
  maps,
  selectedEvent,
  onSelectEvent,
  onEditInCreator,
  onOpenScript,
  onOpenPory
}: {
  readonly render: MapRender | null
  readonly onNavigate: (key: string, arrival?: SelectedEvent) => void
  readonly onSaved: () => void
  readonly sessionId: string
  readonly mapRef: MapRef
  /** Every map in the ROM, so a warp can name its destination by name. */
  readonly maps: readonly MapSummary[]
  readonly selectedEvent: SelectedEvent
  readonly onSelectEvent: (event: SelectedEvent) => void
  /**
   * Reports what the open form holds but has not applied.
   *
   * The map draws it, so turning somebody or changing who they are shows up
   * before Apply rather than after it.
   */
  readonly onEventDraft?: (draft: EventDraft | null) => void
  /** The same draft coming back, so the rows show what the canvas shows. */
  readonly eventDraft?: EventDraft | null
  /** Which way each movement type looks, for resolving a drafted one. */
  readonly facingByMovementType?: readonly Facing[]
  /** Pictures for a sprite the draft chose that this map does not use. */
  readonly draftSprites?: readonly ObjectSpritePayload[]
  /** Hands a script to the Script Debugger. Absent outside the shell. */
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onOpenScript?: OpenScriptRequest
  /**
   * A project's events name scripts by label, not pointer — `script` is null
   * and the label rides in `secondary`. This opens that label in the Scripts
   * workspace, or offers a script to an event that has none. Absent on a ROM.
   */
  readonly onOpenPory?: OpenPoryRequest
  /** Absent outside the map workspace, where new events go to 0, 0 as they used to. */
  readonly where?: EventsWhere
}): React.JSX.Element {
  const editing = selectedEvent ? `${selectedEvent.kind}:${selectedEvent.index}` : null
  /**
   * Finding one event among sixty. Kept for the session, not per map: the
   * question "where are the trainers" is asked of one map after another.
   */
  const [filter, setFilter] = useSessionState('map.eventFilter', '')
  const [scope, setScope] = useSessionState<EventScope>('map.eventScope', 'all')
  /**
   * Bring the selected row into view.
   *
   * Selection already runs both ways — clicking a person on the map picks their
   * row — but with a town's events a screen tall, the row that lit up was
   * frequently somewhere you could not see. `block: 'nearest'` scrolls only when
   * it has to, so choosing a row you are already looking at does not jump the
   * list under your cursor.
   */
  const selectedRowRef = React.useRef<HTMLDivElement | null>(null)
  // `render` too: a selection restored on coming back to the map exists before
  // its rows do, and has to be revealed once they arrive.
  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedEvent, render])

  // A new filter is a new list: start it at the top, where what it found —
  // or the note saying it found nothing — is. Otherwise the list keeps the
  // scroll of the long one before it and shows blank space under a
  // selection the filter has just hidden.
  const listRef = React.useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [filter, scope])

  // The same pictures the canvas draws on the map, decoded once for the list.
  // `draftSprites` belongs in the dependencies: without it the fetched frames
  // for an off-map graphics id arrive but never reach this memo, so the canvas
  // showed the new person while the row beside it still showed a fallback
  // square.
  const sprites = useMemo(
    () =>
      render
        ? decodeObjectSprites([...render.objectSprites, ...(draftSprites ?? [])])
        : new Map<string, HTMLCanvasElement>(),
    [render, draftSprites]
  )
  const [openScript, setOpenScript] = React.useState<{
    readonly pointer: number
    readonly title: string
  } | null>(null)
  // A project's scripts are labels, not addresses, so what is expanded is a
  // place in the events list rather than a pointer.
  const [openHere, setOpenHere] = React.useState<string | null>(null)

  if (!render) return <p className="crud-command-note">Reading events…</p>

  const kinds = ['object', 'warp', 'coord', 'background'] as const
  // Following a warp selects the warp it names, which may not exist: a map with
  // three warps can be pointed at warp 5. The arrival would otherwise be a map
  // with nothing selected and no word as to why.
  const warpCount = render.events.filter((event) => event.kind === 'warp').length
  const missingWarp =
    selectedEvent?.kind === 'warp' && selectedEvent.index >= warpCount ? selectedEvent.index : null

  // The one the form is open on, read as drafted so its label follows the form.
  const editingEvent = selectedEvent
    ? render.events.find(
        (candidate) =>
          candidate.kind === selectedEvent.kind && candidate.index === selectedEvent.index
      )
    : undefined

  // The filter decides which rows are listed and nothing else. The form below
  // reads the selection, not the list, so an event picked on the canvas that
  // the filter hides still opens.
  const rangeKeys = new Set((where?.range ?? []).map((one) => `${one.kind}:${one.index}`))
  const shown = (event: MapEventSummary): boolean =>
    eventMatches(event, filter) &&
    (scope === 'all' ||
      (scope === 'view'
        ? insideView(event, where?.view ?? null)
        : rangeKeys.has(`${event.kind}:${event.index}`)))
  const filtering = filter.trim() !== '' || scope !== 'all'
  const drafted = render.events.map((stored) =>
    eventAsDrafted(stored, eventDraft, facingByMovementType)
  )
  const hidden = filtering ? drafted.filter((event) => !shown(event)).length : 0
  const clearFilter = (): void => {
    setFilter('')
    setScope('all')
  }

  // Where the group heads' "+" puts a new event: under the last click, or in
  // the middle of the view, and never on top of someone already there.
  const placeAt = freeCellNear(
    placementFor(where?.pressed ?? null, where?.view ?? null, render.width, render.height),
    render.events,
    render.width,
    render.height
  )

  return (
    <div className="events-split">
      <div className="event-groups events-split-list" ref={listRef}>
        <div className="event-find">
          <label className="entity-search">
            <span>⌕</span>
            <input
              aria-label="Filter events"
              onChange={(change) => setFilter(change.target.value)}
              placeholder="Filter by name, words, sprite, script or #id"
              value={filter}
            />
          </label>
          <div className="map-pane-toggles" role="group" aria-label="Which events to list">
            {EVENT_SCOPES.map((option) => (
              <button
                aria-pressed={scope === option.id}
                className={scope === option.id ? 'map-tool map-tool--active' : 'map-tool'}
                key={option.id}
                onClick={() => setScope(option.id)}
                title={option.title}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
          {hidden > 0 && hidden < render.events.length ? (
            <span className="overview-datum">{hidden} hidden</span>
          ) : null}
        </div>
        {/* The map list's lesson, learned the hard way: an empty list with no
          explanation reads as a map that lost its events. */}
        {filtering && render.events.length > 0 && hidden === render.events.length ? (
          <div className="entity-empty-state entity-empty-state--filtered">
            <p>
              {filter.trim() !== '' ? (
                <>
                  No event matches <strong>{filter.trim()}</strong>
                  {scope === 'view' ? ' in view' : scope === 'selected' ? ' in the selection' : ''}.
                </>
              ) : scope === 'view' ? (
                'Nothing stands in the part of the map on screen.'
              ) : (
                'Nothing is selected — drag a rectangle on the map to select a range.'
              )}
            </p>
            <p className="crud-command-note">
              {hidden} event{hidden === 1 ? ' is' : 's are'} still here — the filter is hiding{' '}
              {hidden === 1 ? 'it' : 'them'}.
            </p>
            <button className="button button--quiet" onClick={clearFilter} type="button">
              Clear the filter
            </button>
          </div>
        ) : null}
        {missingWarp !== null ? (
          <p className="crud-command-note">
            Warp {missingWarp} does not exist on this map — it has {warpCount} warp
            {warpCount === 1 ? '' : 's'}. A warp that leads here as warp {missingWarp} drops the
            player somewhere undefined.
          </p>
        ) : null}
        {kinds.map((kind) => {
          const events = drafted.filter((event) => event.kind === kind)
          const listed = filtering ? events.filter(shown) : events

          return (
            <div className="event-group" key={kind}>
              <div className="event-group-head">
                <i style={{ background: EVENT_COLORS[kind] }} />
                {EVENT_LABELS[kind]} ·{' '}
                {filtering ? `${listed.length} of ${events.length}` : events.length}
                {/* An empty group used to render as nothing at all, which left a
                  map with no signs no way to acquire one. */}
                <AddEventButton
                  at={placeAt}
                  existing={events.length}
                  kind={kind}
                  mapRef={mapRef}
                  onAdded={onSelectEvent}
                  onSaved={onSaved}
                  sessionId={sessionId}
                />
              </div>
              {listed.map((event) => {
                const id = `${event.kind}:${event.index}`
                return (
                  <React.Fragment key={id}>
                    <div
                      className={editing === id ? 'event-row event-row--selected' : 'event-row'}
                      ref={editing === id ? selectedRowRef : null}
                      title={`${event.label} — ${event.detail} · ${event.x}, ${event.y} · elevation ${event.elevation}`}
                      onClick={() =>
                        event.fields.length > 0 &&
                        onSelectEvent(
                          editing === id ? null : { kind: event.kind, index: event.index }
                        )
                      }
                      role="presentation"
                    >
                      <EventSprite
                        facing={event.facing}
                        graphicsId={event.graphicsId}
                        icon={event.icon}
                        kind={event.kind}
                        sprites={sprites}
                      />
                      <span className="event-row-label">{event.label}</span>
                      {/* What this one is *about* — where the warp goes, what the
                        sign says, which variable the trigger watches. Truncated
                        by the layout rather than by the string, so a wide panel
                        shows more of it. */}
                      <span className="event-row-subject">
                        <EventArchetype archetype={event.archetype} />
                        {/* A warp names the warp it lands on, and one that stays
                          on this map says so rather than repeating its name. */}
                        {event.destination
                          ? `${mapKey(event.destination) === mapKey(mapRef) ? '→ here' : event.secondary} · warp ${warpArrival(event).index}`
                          : event.secondary}
                      </span>
                      <span className="event-row-where">
                        {event.x}, {event.y}
                      </span>
                      <span
                        className="event-row-actions"
                        onClick={(click) => click.stopPropagation()}
                        role="presentation"
                      >
                        {event.destination ? (
                          <button
                            className="button button--quiet"
                            onClick={() => followWarp(event, mapRef, onSelectEvent, onNavigate)}
                            title="Go to the warp this leads to"
                            type="button"
                          >
                            Go
                          </button>
                        ) : null}
                        {event.script === null && event.canRunScript && event.scriptKey !== '' ? (
                          // It already has one: show it here. The Scripts
                          // workspace is a link inside, for when the answer is
                          // "rewrite this", not "what does it check?".
                          <button
                            className="button button--quiet"
                            onClick={() => setOpenHere(openHere === id ? null : id)}
                            type="button"
                          >
                            {openHere === id ? 'Hide script' : 'Script'}
                          </button>
                        ) : null}
                        {event.script === null &&
                        onOpenPory !== undefined &&
                        event.canRunScript &&
                        event.scriptKey === '' ? (
                          // It has none, so there is nothing to show and the
                          // workspace is where one gets written.
                          <button
                            className="button button--quiet"
                            onClick={() =>
                              onOpenPory({
                                group: mapRef.group,
                                number: mapRef.number,
                                kind: event.kind as 'object' | 'coord' | 'background',
                                index: event.index,
                                label: null,
                                title: `${EVENT_LABELS[event.kind]} ${event.label}`
                              })
                            }
                            type="button"
                          >
                            Give a script
                          </button>
                        ) : null}
                        {event.script ? (
                          <button
                            className="button button--quiet"
                            onClick={() =>
                              setOpenScript(
                                openScript?.pointer === event.script
                                  ? null
                                  : {
                                      pointer: event.script!,
                                      title: `${EVENT_LABELS[event.kind]} ${event.label}`
                                    }
                              )
                            }
                            type="button"
                          >
                            {openScript?.pointer === event.script ? 'Hide script' : 'Script'}
                          </button>
                        ) : null}
                        {/* A warp gets its own control: its index is its address
                          from every map that leads here, so the operation has to
                          sweep the ROM before it knows which write is safe. */}
                        {event.kind === 'warp' ? (
                          <RemoveWarpButton
                            index={event.index}
                            mapRef={mapRef}
                            onRemoved={() => {
                              if (editing === id) onSelectEvent(null)
                            }}
                            onSaved={onSaved}
                            sessionId={sessionId}
                          />
                        ) : (
                          <RemoveButton
                            label={EVENT_LABELS[event.kind].toLowerCase()}
                            onRemove={async () => {
                              await removeWithSharedRetry(
                                (acceptShared) =>
                                  requireStudioApi().previewMapEventRemove({
                                    sessionId,
                                    group: mapRef.group,
                                    number: mapRef.number,
                                    kind: event.kind as 'object' | 'coord' | 'background',
                                    index: event.index,
                                    acceptShared
                                  }),
                                sessionId
                              )
                              if (editing === id) onSelectEvent(null)
                              onSaved()
                            }}
                            orphans={
                              event.script !== null && event.script !== 0
                                ? [`its script at 0x${event.script.toString(16).toUpperCase()}`]
                                : []
                            }
                          />
                        )}
                      </span>
                    </div>
                    {openScript !== null && openScript.pointer === event.script ? (
                      <ScriptViewer
                        onClose={() => setOpenScript(null)}
                        onEditInCreator={onEditInCreator}
                        onOpenScript={onOpenScript}
                        origin={`${mapRef.group}.${mapRef.number}`}
                        pointer={openScript.pointer}
                        sessionId={sessionId}
                        title={openScript.title}
                      />
                    ) : null}
                    {openHere === id ? (
                      <ProjectScriptView
                        index={event.index}
                        kind={event.kind as 'object' | 'coord' | 'background'}
                        mapRef={mapRef}
                        onOpenFile={
                          onOpenPory === undefined
                            ? undefined
                            : (label) =>
                                onOpenPory({
                                  group: mapRef.group,
                                  number: mapRef.number,
                                  kind: event.kind as 'object' | 'coord' | 'background',
                                  index: event.index,
                                  label,
                                  title: `${EVENT_LABELS[event.kind]} ${event.label}`
                                })
                        }
                        sessionId={sessionId}
                      />
                    ) : null}
                  </React.Fragment>
                )
              })}
            </div>
          )
        })}

        {/* Level scripts, in the same list as the people they run alongside.
          A map's level scripts and its cast are the same subject — things
          that happen here — and they used to sit in different modes. Not while
          filtering: they stand nowhere, so "in view" means nothing for them,
          and a filter is a question about what stands on the map. */}
        {filtering ? null : (
          <LevelScriptGroup
            mapRef={mapRef}
            onEditInCreator={onEditInCreator}
            onOpenPory={onOpenPory}
            onOpenScript={onOpenScript}
            onSaved={onSaved}
            render={render}
            sessionId={sessionId}
          />
        )}
      </div>

      {/* The selected event's form, in a region of its own under the list.
        It used to open inline, between the rows, which pushed everyone below
        the chosen person down a screen and put the Says box — a page tall —
        in the middle of the list. The row stays lit; the form stays put. */}
      {editingEvent ? (
        <div className="event-detail">
          <div className="event-detail-head">
            <span>{editingEvent.label}</span>
            <span className="overview-datum">
              {editingEvent.x}, {editingEvent.y}
            </span>
            {/* Same kind, same fields, the next free cell along; the copy is
              selected so the form is already open on it. A warp copies too:
              it is appended, so no warp already pointed at is renumbered, and
              two doors to one place is how a wide entrance is built. */}
            <AddEventButton
              at={freeCellNear(
                { x: editingEvent.x + 1, y: editingEvent.y },
                render.events,
                render.width,
                render.height
              )}
              copyOf={editingEvent.index}
              existing={render.events.filter((one) => one.kind === editingEvent.kind).length}
              kind={editingEvent.kind}
              label="Duplicate"
              mapRef={mapRef}
              onAdded={onSelectEvent}
              onSaved={onSaved}
              sessionId={sessionId}
              shortcut="d"
              title={
                isTrainer(editingEvent)
                  ? 'Duplicate (D) — the copy is the same trainer, defeat flag and all'
                  : 'Duplicate (D) — same kind, same fields, one cell along'
              }
            />
            <button
              aria-label="Close the event form"
              className="map-tool"
              onClick={() => onSelectEvent(null)}
              title="Close (the row stays where it is)"
              type="button"
            >
              ✕
            </button>
          </div>
          {/* The wording EventRecipes uses for its trainer recipe, for the
            same reason: a copy runs the same script, and the script names
            one trainer. */}
          {isTrainer(editingEvent) ? (
            <p className="crud-command-note">
              A duplicate of this trainer is the same trainer: it runs the same script, so it shares
              their party and their defeat flag — beat one and both stand down. Give the copy a
              script of its own to make a second trainer.
            </p>
          ) : null}
          <EventEditor
            event={eventAsDrafted(editingEvent, eventDraft, facingByMovementType)}
            // What it *is* decides which fields it has, so becoming something
            // else starts the form again rather than carrying a half-typed
            // value into a record that has no such field.
            key={`${editingEvent.kind}:${editingEvent.index}:${editingEvent.bgKindKey}`}
            mapRef={mapRef}
            onEventDraft={onEventDraft}
            siblings={render.events}
            maps={maps}
            onSaved={() => {
              onSelectEvent(null)
              onSaved()
            }}
            // Changing a line of dialogue is not finishing with this person —
            // you read it back and very often type again — so the words redraw
            // the map without closing the form.
            onRefresh={onSaved}
            sessionId={sessionId}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * A map's level scripts, in the list with everything else that happens here.
 *
 * They ran in their own mode until 2026-08-20, three clicks from the people
 * they fire alongside, which is a filing decision rather than a distinction:
 * both answer "what happens on this map". The row shape is the events' own —
 * what it is, what it is about, actions where you are looking.
 *
 * What a level script is *about* is the moment it runs, which is already its
 * label, so the secondary text is the script it points at. Unlike a sign, that
 * script is logic rather than words, and its address is the useful handle.
 */
function LevelScriptGroup({
  render,
  mapRef,
  sessionId,
  onSaved,
  onEditInCreator,
  onOpenScript,
  onOpenPory
}: {
  readonly render: MapRender | null
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
  readonly onEditInCreator?: OpenCreatorDraftRequest
  readonly onOpenScript?: OpenScriptRequest
  /** A project's level script is a label; this opens it where it is written. */
  readonly onOpenPory?: OpenPoryRequest
}): React.JSX.Element | null {
  const [openScript, setOpenScript] = React.useState<number | null>(null)

  if (!render) return null
  const address = (value: number): string => `0x${value.toString(16).toUpperCase()}`

  return (
    <div className="event-group">
      <div className="event-group-head">
        <i style={{ background: LEVEL_SCRIPT_COLOR }} />
        Level scripts · {render.scripts.length}
        <AddLevelScript
          existing={render.scripts.map((entry) => entry.type)}
          mapRef={mapRef}
          onSaved={onSaved}
          render={render}
          sessionId={sessionId}
        />
      </div>

      {render.scripts.length === 0 ? (
        <p className="crud-command-note">
          Nothing here runs because the player <em>arrived</em> — only because they pressed A.
        </p>
      ) : null}

      {render.scripts.map((entry, index) => (
        <React.Fragment key={`${entry.type}:${index}`}>
          <div className="event-row">
            <span className="event-row-sprite">
              <i className="event-row-chip" style={{ background: LEVEL_SCRIPT_COLOR }} />
            </span>
            <span className="event-row-label">{entry.typeLabel}</span>
            <span className="event-row-subject">
              {/* The label where there is one, the address where that is all
                  there is, and the row count for a condition table — which
                  names no single script because it chooses between several. */}
              {entry.conditions.length > 0
                ? `${entry.conditions.length} condition${entry.conditions.length === 1 ? '' : 's'}`
                : entry.scriptLabel !== ''
                  ? entry.scriptLabel
                  : entry.script === null
                    ? 'written here'
                    : address(entry.script)}
            </span>
            <span className="event-row-where" />
            <span className="event-row-actions">
              {entry.scriptLabel !== '' && onOpenPory ? (
                <button
                  className="button button--quiet"
                  onClick={() =>
                    onOpenPory({
                      group: mapRef.group,
                      number: mapRef.number,
                      label: entry.scriptLabel,
                      title: `${entry.typeLabel} · ${entry.scriptLabel}`
                    })
                  }
                  type="button"
                >
                  Script
                </button>
              ) : entry.script === null ? null : (
                <button
                  className="button button--quiet"
                  onClick={() => setOpenScript(openScript === entry.script ? null : entry.script)}
                  type="button"
                >
                  {openScript === entry.script ? 'Hide' : 'Script'}
                </button>
              )}
              <RemoveButton
                label={`${entry.typeLabel} trigger`}
                onRemove={async () => {
                  await removeWithSharedRetry(
                    (acceptShared) =>
                      requireStudioApi().previewMapScriptRemove({
                        sessionId,
                        group: mapRef.group,
                        number: mapRef.number,
                        index,
                        acceptShared
                      }),
                    sessionId
                  )
                  onSaved()
                }}
                orphans={
                  entry.script === null || entry.script === 0
                    ? []
                    : [
                        `the script at ${address(entry.script)}, which may still be called elsewhere`
                      ]
                }
              />
            </span>
          </div>

          {/* A level script's conditions are part of the script, not siblings of
              it, so they stay nested rather than becoming rows of their own. */}
          {entry.conditions.length > 0 ? (
            <div className="script-conditions">
              {entry.conditions.map((condition, at) => (
                <div className="script-condition" key={at}>
                  <span className="script-condition-test">
                    VAR {address(condition.variable)} == {condition.value}
                  </span>
                  <span className="overview-datum">{address(condition.script)}</span>
                  <button
                    className="button button--quiet"
                    onClick={() =>
                      setOpenScript(openScript === condition.script ? null : condition.script)
                    }
                    type="button"
                  >
                    {openScript === condition.script ? 'Hide' : 'Open'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {openScript !== null &&
          (openScript === entry.script ||
            entry.conditions.some((condition) => condition.script === openScript)) ? (
            <ScriptViewer
              onClose={() => setOpenScript(null)}
              onEditInCreator={onEditInCreator}
              onOpenScript={onOpenScript}
              origin={`${mapRef.group}.${mapRef.number}`}
              pointer={openScript}
              sessionId={sessionId}
              title={entry.typeLabel}
            />
          ) : null}
        </React.Fragment>
      ))}
    </div>
  )
}

/**
 * One titled part of the event form, folded or open.
 *
 * The form was one column — Says, recipes, destination, kind, script, then a
 * dozen numbers — and the field you wanted was always below the one you were
 * looking at. Grouped by what a person is asking (where does it stand, what
 * does it look like, how does it move, what happens when you meet it) and
 * each folded on its own, remembered for the session rather than per event,
 * since what you fold away is what you do not edit, on every event.
 *
 * Renders nothing when given nothing. A child that renders nothing at run
 * time — the Says box on a ROM, a picker with nothing to offer — leaves an
 * empty body, and the stylesheet hides a section whose body is empty.
 */
function EventFormSection({
  section,
  children
}: {
  readonly section: EventSection
  readonly children: React.ReactNode
}): React.JSX.Element | null {
  const [open, setOpen] = useSessionState(`map.eventSection.${section}`, true)
  if (React.Children.toArray(children).length === 0) return null
  return (
    <details
      className="event-section"
      data-section={section}
      onToggle={(toggle) => setOpen(toggle.currentTarget.open)}
      open={open}
    >
      <summary>{EVENT_SECTION_LABELS[section]}</summary>
      <div className="event-section-body">{children}</div>
    </details>
  )
}

/**
 * A form over one event's fixed-width fields.
 *
 * Staged as a ChangeSet and applied through the same path as painting, so an
 * event edit is reviewable and refuses to apply if the bytes moved underneath.
 */
function EventEditor({
  onEventDraft,
  event,
  sessionId,
  mapRef,
  maps,
  siblings,
  onSaved,
  onRefresh
}: {
  readonly event: MapEventSummary
  readonly sessionId: string
  readonly mapRef: MapRef
  readonly maps: readonly MapSummary[]
  /** Every event on this map, so the script picker can offer ones that exist. */
  readonly siblings: readonly MapEventSummary[]
  /** Reports the unapplied form, so the map can draw it. */
  readonly onEventDraft?: (draft: EventDraft | null) => void
  /** Done with this event: redraw and close the form. */
  readonly onSaved: () => void
  /** Changed something about it and still editing: redraw and stay. */
  readonly onRefresh?: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, number>>({})
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Tell the map what is in the form. Reported on change rather than on a
  // timer, and withdrawn when this editor goes away, so a closed form never
  // leaves a phantom person standing on the canvas.
  useEffect(() => {
    onEventDraft?.({ kind: event.kind, index: event.index, values: draft })
    return () => onEventDraft?.(null)
  }, [draft, event.kind, event.index, onEventDraft])

  const changes = Object.entries(draft).filter(
    ([key, value]) => event.fields.find((field) => field.key === key)?.value !== value
  )

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setStaged(
        await requireStudioApi().previewEventEdit({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          kind: event.kind,
          index: event.index,
          changes: Object.fromEntries(changes)
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!staged) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the edit failed.')
    } finally {
      setBusy(false)
    }
  }

  const isWarp = event.kind === 'warp'

  // The same control the record editor uses, so a person's graphics and
  // movement are picked by name in both places.
  const fieldGrid = (section: EventSection): React.JSX.Element | null => {
    const fields = event.fields.filter((field) => sectionOfField(field.key) === section)
    if (fields.length === 0) return null
    return (
      <div className="event-editor-fields">
        {fields.map((field) => (
          <label className="event-field" key={field.key} title={field.note ?? undefined}>
            <span className="field-label">{field.label}</span>
            {field.choices && field.choices.length > 0 ? (
              <ChoiceField
                choices={field.choices}
                fieldKey={`${event.kind}-${event.index}-${field.key}`}
                maximum={field.maximum}
                minimum={field.minimum}
                onChange={(value) => {
                  setStaged(null)
                  setDraft((current) => ({ ...current, [field.key]: value }))
                }}
                value={draft[field.key] ?? field.value}
              />
            ) : (
              <input
                max={field.maximum}
                min={field.minimum}
                onChange={(input) => {
                  const value = Number(input.target.value)
                  setStaged(null)
                  setDraft((current) => ({ ...current, [field.key]: value }))
                }}
                type="number"
                value={draft[field.key] ?? field.value}
              />
            )}
          </label>
        ))}
        {/* Beside the label, not inside it: a <label> forwards every click in
            it to its first input, which would make each picture a click on the
            name box. */}
        {fields.map((field) =>
          field.key === 'graphicsId' ? (
            <SpriteBrowser
              choices={field.choices ?? []}
              key="sprite-browser"
              onPick={(value) => {
                setStaged(null)
                setDraft((current) => ({ ...current, [field.key]: value }))
              }}
              sessionId={sessionId}
              value={draft[field.key] ?? field.value}
            />
          ) : null
        )}
      </div>
    )
  }

  return (
    <div className="event-editor">
      {/* First of all, because it is the commonest edit there is: over half of
          everything on a map is one message, and the row above already quotes
          it. A ROM answers this with the script viewer's editable text; this is
          the project's half of the same question, and it renders nothing on a
          ROM session — so neither does its section. */}
      <EventFormSection section="says">
        {event.canRunScript ? (
          <EventMessages
            index={event.index}
            key={`${mapRef.group}.${mapRef.number}:${event.kind}:${event.index}`}
            kind={event.kind as 'object' | 'coord' | 'background'}
            mapRef={mapRef}
            onSaved={onRefresh ?? onSaved}
            sessionId={sessionId}
          />
        ) : null}
      </EventFormSection>

      <EventFormSection section="placement">{fieldGrid('placement')}</EventFormSection>
      <EventFormSection section="appearance">{fieldGrid('appearance')}</EventFormSection>
      <EventFormSection section="movement">{fieldGrid('movement')}</EventFormSection>

      <EventFormSection section="interaction">
        {/* Ahead of the script picker deliberately. Choosing a recipe is the
            common case — "this is a cut tree" — and picking a raw script
            pointer is the escape hatch underneath it. */}
        {event.canRunScript ? (
          <EventRecipes
            currentLabel={event.archetype?.label ?? ''}
            index={event.index}
            kind={event.kind as 'object' | 'coord' | 'background'}
            mapRef={mapRef}
            onSaved={onSaved}
            sessionId={sessionId}
          />
        ) : null}

        {isWarp ? (
          <WarpDestination
            maps={maps}
            onPick={(destination) => {
              setStaged(null)
              setDraft((current) => ({ ...current, ...destination }))
            }}
            sessionId={sessionId}
            value={{
              destinationGroup: draft.destinationGroup ?? valueOf(event, 'destinationGroup'),
              destinationNumber: draft.destinationNumber ?? valueOf(event, 'destinationNumber'),
              destinationWarpId: draft.destinationWarpId ?? valueOf(event, 'destinationWarpId')
            }}
          />
        ) : null}

        {/* Before the script picker: what this event *is* decides whether a
            script pointer is even the right question for it. */}
        {event.kind === 'background' ? (
          <BgEventKind
            currentKey={event.bgKindKey}
            index={event.index}
            mapRef={mapRef}
            // Turning a sign into a buried item is the beginning of the job,
            // not the end of it — the next thing anybody wants is to say which
            // item. So the form stays, and remounts on the new kind's fields.
            onChanged={onRefresh ?? onSaved}
            sessionId={sessionId}
          />
        ) : null}

        {/* Whether this event runs a script, not whether this document stores
            one as a number. A project's scripts are labels and `script` is
            always null there, so testing it hid the picker on every project
            map — the exact shape `project-backend-parity.md` calls a renderer
            leak. And it is not simply "which kind": a hidden item's four bytes
            are an item. */}
        {event.canRunScript ? (
          <ScriptPicker
            currentKey={event.scriptKey}
            index={event.index}
            kind={event.kind as 'object' | 'coord' | 'background'}
            mapRef={mapRef}
            onSaved={onSaved}
            sessionId={sessionId}
            siblings={siblings}
            weatherTrigger={event.fields.some((field) => field.key === 'coordWeather')}
          />
        ) : null}

        {fieldGrid('interaction')}
      </EventFormSection>

      <EventFormSection section="advanced">{fieldGrid('advanced')}</EventFormSection>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged
            ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : `${changes.length} ${changes.length === 1 ? 'field' : 'fields'} changed`}
        </span>
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || changes.length === 0}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
      </div>
    </div>
  )
}

export function ConnectionsPanel({
  render,
  onNavigate,
  sessionId,
  mapRef,
  maps,
  onSaved
}: {
  readonly render: MapRender | null
  readonly onNavigate: (key: string) => void
  readonly sessionId: string
  readonly mapRef: MapRef
  /** Every map in the ROM, so a join can name its other end. */
  readonly maps: readonly MapSummary[]
  readonly onSaved: () => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<number | null>(null)
  const [editNote, setEditNote] = useState<string | null>(null)

  // Most maps have no connections — 454 of 518 — so an early return here left
  // the common case as a sentence with nothing to do about it.
  if (!render) return <p className="crud-command-note">Reading connections…</p>

  return (
    <div className="map-connection-list">
      {editNote ? <span className="map-head-problem">{editNote}</span> : null}

      {render.connections.length === 0 ? (
        <p className="crud-command-note">This map joins no others.</p>
      ) : null}
      {render.connections.map((connection, index) => (
        <React.Fragment key={`${connection.direction}:${index}`}>
          <div className="map-connection">
            <span className="map-connection-direction">{connection.directionLabel}</span>
            {/* The name a player would recognise, not the constant the file
                stores: a project's connection holds `MAP_OLDALE_TOWN`, and a
                panel about where places are should say "Oldale Town". The key
                stays on the second line, because many maps share a region
                name and it is the only thing that tells them apart. */}
            <span className="map-connection-name" title={connection.destinationName}>
              {(() => {
                const target = maps.find(
                  (candidate) =>
                    candidate.group === connection.group && candidate.number === connection.number
                )
                return target?.name || target?.regionName
                  ? mapLabel(target)
                  : connection.destinationName || `Map ${mapKey(connection)}`
              })()}
            </span>
            <span className="overview-datum">
              {mapKey(connection)} · offset {connection.offset}
            </span>
            <span className="event-row-actions">
              <button
                className="button button--quiet"
                onClick={() => onNavigate(mapKey(connection))}
                type="button"
              >
                Go
              </button>
              <button
                className="button button--quiet"
                onClick={() => setEditing(editing === index ? null : index)}
                type="button"
              >
                {editing === index ? 'Close' : 'Edit'}
              </button>
              {/* Removing the last connection empties the list rather than
                  nulling the map header's pointer — see map-connection-remove.ts
                  for the null dereference that choice avoids. */}
              {/* A connection is one-directional in the data but two-directional
                  to a player, so both halves go together unless the author says
                  otherwise in the confirmation. Leaving one behind makes a room
                  you can walk into and not out of — which is a real intent, and
                  therefore a choice rather than a default. */}
              <RemoveButton
                choice={{
                  label: 'Also break the way back',
                  note: 'Off leaves a one-way join: walkable into, not out of.'
                }}
                label={`${connection.directionLabel.toLowerCase()} connection`}
                onRemove={async (mirror) => {
                  const preview = await requireStudioApi().previewMapConnectionRemove({
                    sessionId,
                    group: mapRef.group,
                    number: mapRef.number,
                    index,
                    acceptShared: false,
                    mirror
                  })
                  if (!preview.canApply) {
                    throw new Error(preview.blockedReason ?? 'That cannot be applied.')
                  }
                  await requireStudioApi().applyChangeSet(sessionId, preview.id)
                  if (editing === index) setEditing(null)
                  onSaved()

                  const said = [
                    preview.reciprocal
                      ? `Map ${preview.reciprocal.group}.${preview.reciprocal.number}'s half went with it.`
                      : preview.oneSided,
                    preview.emptiedList
                      ? 'That was the map’s last connection. Its list is now empty — the header pointer is kept on purpose.'
                      : ''
                  ]
                    .filter(Boolean)
                    .join(' ')
                  return said || undefined
                }}
              />
            </span>
          </div>
          {editing === index ? (
            <ConnectionEditor
              connection={connection}
              existingDirections={render.connections
                .filter((_, candidateIndex) => candidateIndex !== index)
                .map((candidate) => candidate.direction)}
              index={index}
              mapRef={mapRef}
              maps={maps}
              onClose={() => setEditing(null)}
              onSaved={(note) => {
                setEditing(null)
                setEditNote(note)
                onSaved()
              }}
              sessionId={sessionId}
            />
          ) : null}
        </React.Fragment>
      ))}

      <AddConnection
        existing={render.connections.map((connection) => connection.direction)}
        mapRef={mapRef}
        maps={maps}
        onSaved={onSaved}
        sessionId={sessionId}
      />
    </div>
  )
}

/** Emerald's six directions, and what each one's other half is. */
const CONNECTION_DIRECTIONS: readonly {
  readonly value: number
  readonly label: string
  readonly opposite: number
}[] = [
  { value: 2, label: 'North', opposite: 1 },
  { value: 1, label: 'South', opposite: 2 },
  { value: 3, label: 'West', opposite: 4 },
  { value: 4, label: 'East', opposite: 3 },
  { value: 5, label: 'Dive', opposite: 6 },
  { value: 6, label: 'Emerge', opposite: 5 }
]

/** Dive and emerge name only a destination; the rest slide along a shared edge. */
function hasOffset(direction: number): boolean {
  return direction < 5
}

/**
 * Edits a connection in the vocabulary it represents: a direction, one map,
 * and (for edges) an offset. Group and map number are deliberately never
 * exposed as independent controls.
 *
 * A return connection is updated only when it can be identified exactly from
 * the old direction and offset. Ambiguity blocks the paired edit rather than
 * guessing which record on the far map the user meant.
 */
function ConnectionEditor({
  connection,
  existingDirections,
  index,
  mapRef,
  maps,
  sessionId,
  onClose,
  onSaved
}: {
  readonly connection: MapConnectionSummary
  readonly existingDirections: readonly number[]
  readonly index: number
  readonly mapRef: MapRef
  readonly maps: readonly MapSummary[]
  readonly sessionId: string
  readonly onClose: () => void
  readonly onSaved: (note: string | null) => void
}): React.JSX.Element {
  const originalDestination = maps.find(
    (candidate) => candidate.group === connection.group && candidate.number === connection.number
  )
  const [direction, setDirection] = useState(connection.direction)
  const [offset, setOffset] = useState(connection.offset)
  const [destination, setDestination] = useState<MapSummary | null>(originalDestination ?? null)
  const [mirror, setMirror] = useState(true)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const effectiveOffset = hasOffset(direction) ? offset : 0
  const destinationChanged =
    destination !== null &&
    (destination.group !== connection.group || destination.number !== connection.number)
  const canMirror = destination !== null && !destinationChanged
  const changes = destination
    ? Object.fromEntries(
        Object.entries({
          direction,
          offset: effectiveOffset,
          group: destination.group,
          number: destination.number
        }).filter(([key, value]) => {
          if (key === 'direction') return value !== connection.direction
          if (key === 'offset') return value !== connection.offset
          if (key === 'group') return value !== connection.group
          return value !== connection.number
        })
      )
    : {}

  const change = (action: () => void): void => {
    setStaged(null)
    setError(null)
    action()
  }

  const stage = async (): Promise<void> => {
    if (!destination) return
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewMapRecordEdit({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        target: { record: 'connection', index },
        changes
      })
      if (!preview.canApply) throw new Error(preview.blockedReason ?? 'That cannot be applied.')
      setStaged(preview)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the connection failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!staged || !destination) return
    setBusy(true)
    setError(null)
    try {
      let reciprocalIndex: number | null = null
      if (mirror && canMirror) {
        const farMap = await requireStudioApi().readMapRender(
          sessionId,
          destination.group,
          destination.number
        )
        const oldOpposite =
          CONNECTION_DIRECTIONS.find((entry) => entry.value === connection.direction)?.opposite ??
          -1
        const exact = farMap.connections
          .map((candidate, candidateIndex) => ({ candidate, candidateIndex }))
          .filter(
            ({ candidate }) =>
              candidate.group === mapRef.group &&
              candidate.number === mapRef.number &&
              candidate.direction === oldOpposite &&
              candidate.offset === (hasOffset(connection.direction) ? -connection.offset : 0)
          )
        if (exact.length !== 1) {
          throw new Error(
            exact.length === 0
              ? 'No exact return connection was found. Uncheck “also update the way back” to edit only this side.'
              : 'More than one return connection matches. Uncheck “also update the way back” rather than choosing one by guesswork.'
          )
        }
        reciprocalIndex = exact[0].candidateIndex
      }

      await requireStudioApi().applyChangeSet(sessionId, staged.id)

      let note: string | null = null
      if (reciprocalIndex !== null) {
        const opposite =
          CONNECTION_DIRECTIONS.find((entry) => entry.value === direction)?.opposite ?? direction
        try {
          const back = await requireStudioApi().previewMapRecordEdit({
            sessionId,
            group: destination.group,
            number: destination.number,
            target: { record: 'connection', index: reciprocalIndex },
            changes: {
              direction: opposite,
              offset: hasOffset(direction) ? -effectiveOffset : 0,
              group: mapRef.group,
              number: mapRef.number
            }
          })
          await requireStudioApi().applyChangeSet(sessionId, back.id)
        } catch (cause) {
          note = `This side changed, but the matching way back did not: ${
            cause instanceof Error ? cause.message : 'unknown reason'
          }`
        }
      }
      onSaved(note)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the connection failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="add-connection connection-editor">
      <span className="eyebrow">Direction</span>
      <div className="script-picker-options">
        {CONNECTION_DIRECTIONS.map((entry) => (
          <button
            aria-pressed={direction === entry.value}
            className={
              direction === entry.value ? 'button button--primary' : 'button button--quiet'
            }
            key={entry.value}
            onClick={() => change(() => setDirection(entry.value))}
            title={
              existingDirections.includes(entry.value)
                ? 'Another connection already uses this direction. That is allowed — the two ' +
                  'must simply not overlap along the shared edge.'
                : undefined
            }
            type="button"
          >
            {entry.label}
          </button>
        ))}
      </div>

      <MapChoice
        label="Destination map"
        maps={maps}
        onPick={(map) => change(() => setDestination(map))}
        value={destination ?? { group: connection.group, number: connection.number }}
      />

      {hasOffset(direction) ? (
        <label className="event-field" title="How far this map slides along the shared edge">
          <span className="field-label">Offset</span>
          <input
            onChange={(event) => change(() => setOffset(Number(event.target.value)))}
            type="number"
            value={offset}
          />
        </label>
      ) : (
        <p className="crud-command-note">Dive and emerge have only a destination — no offset.</p>
      )}

      <label className="map-toggle" title={canMirror ? undefined : 'The destination changed.'}>
        <input
          checked={mirror && canMirror}
          disabled={!canMirror}
          onChange={(event) => setMirror(event.target.checked)}
          type="checkbox"
        />
        Also update the exact matching way back
      </label>
      {destinationChanged ? (
        <p className="crud-command-note">
          Moving a connection to another map changes this side only; add or remove the return side
          deliberately on the other map.
        </p>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {staged
            ? `${staged.changedByteCount} ${staged.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : `${Object.keys(changes).length} fields changed`}
        </span>
        {staged ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Apply
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || !destination || Object.keys(changes).length === 0}
            onClick={() => void stage()}
            type="button"
          >
            Prepare
          </button>
        )}
        <button className="button button--quiet" disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * Joining this map to another.
 *
 * **Both halves by default.** A join written on one side only is a door the
 * player can walk through and not back out of, and it is the commonest way to
 * leave a world half-built — so the reciprocal is written unless it is
 * deliberately turned off. Porymap calls the same idea "Mirror to Connecting
 * Maps"; the difference here is that the two writes are separate undo entries,
 * because they are separate structures on separate maps.
 *
 * The mirrored offset is negated: if this map sits three tiles right of its
 * northern neighbour, that neighbour sits three tiles left of this one.
 */
function AddConnection({
  existing,
  maps,
  mapRef,
  sessionId,
  onSaved
}: {
  readonly existing: readonly number[]
  readonly maps: readonly MapSummary[]
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [direction, setDirection] = useState(2)
  const [offset, setOffset] = useState(0)
  const [destination, setDestination] = useState<MapSummary | null>(null)
  const [mirror, setMirror] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const join = async (): Promise<void> => {
    if (!destination) return
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      // One call, both halves. This used to apply the near side and then try
      // the far one, which could leave the ROM half-joined with nothing to do
      // about it but apologise — and made undo take back one half of a pair.
      const preview = await requireStudioApi().previewMapConnectionAdd({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        direction,
        offset: hasOffset(direction) ? offset : 0,
        destinationGroup: destination.group,
        destinationNumber: destination.number,
        acceptShared: false,
        mirror
      })
      if (!preview.canApply) throw new Error(preview.blockedReason ?? 'That cannot be applied.')
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      if (preview.oneSided) setNote(preview.oneSided)

      setOpen(false)
      setDestination(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Joining the maps failed.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <>
        {note ? <span className="map-head-problem">{note}</span> : null}
        <button className="button button--quiet" onClick={() => setOpen(true)} type="button">
          + Connection
        </button>
      </>
    )
  }

  return (
    <div className="add-connection">
      <span className="eyebrow">Which way out</span>
      <div className="script-picker-options">
        {CONNECTION_DIRECTIONS.map((entry) => (
          <button
            aria-pressed={direction === entry.value}
            className={
              direction === entry.value ? 'button button--primary' : 'button button--quiet'
            }
            key={entry.value}
            onClick={() => setDirection(entry.value)}
            title={
              existing.includes(entry.value)
                ? 'This map already joins something that way. That is allowed — the two must ' +
                  'simply not overlap along the shared edge.'
                : undefined
            }
            type="button"
          >
            {entry.label}
          </button>
        ))}
      </div>

      <MapChoice label="To which map" maps={maps} onPick={setDestination} value={destination} />

      {hasOffset(direction) ? (
        <label className="event-field" title="How far this map slides along the shared edge">
          <span className="field-label">Offset</span>
          <input
            onChange={(event) => setOffset(Number(event.target.value))}
            type="number"
            value={offset}
          />
        </label>
      ) : (
        <p className="crud-command-note">Dive and emerge have only a destination — no offset.</p>
      )}

      {existing.includes(direction) ? (
        <p className="crud-command-note">
          This map already joins something to the{' '}
          {(
            CONNECTION_DIRECTIONS.find((entry) => entry.value === direction)?.label ?? ''
          ).toLowerCase()}
          . Two neighbours along one edge is allowed — the game walks every connection and takes the
          first whose span contains the player, and vanilla itself does this twice. Give them
          offsets that do not overlap.
        </p>
      ) : null}

      <label className="map-toggle">
        <input
          checked={mirror}
          onChange={(event) => setMirror(event.target.checked)}
          type="checkbox"
        />
        Also write the way back
      </label>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <button
          className="button button--primary"
          disabled={busy || !destination}
          onClick={() => void join()}
          type="button"
        >
          Join
        </button>
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => setOpen(false)}
          type="button"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

/**
 * What the collision, elevation and level colours mean.
 *
 * Only shown in Permissions mode, where the colours are the point; every other
 * mode draws the art and has no use for it.
 */
export function ViewLegend({
  view,
  levels,
  terrain,
  hover,
  width
}: {
  readonly view: MapViewMode
  readonly levels?: LevelMap | null
  readonly terrain?: TerrainSummary | null
  readonly hover?: HoveredCell | null
  readonly width?: number
}): React.JSX.Element | null {
  if (view === 'collision') {
    return (
      <div className="map-legend">
        <span className="map-legend-title">Collision</span>
        {COLLISION_COLORS.map((color, value) => (
          <span className="map-legend-item" key={value}>
            <i
              style={{
                background:
                  color === 'transparent'
                    ? 'repeating-linear-gradient(45deg, #2c313f 0 4px, #383e4e 4px 8px)'
                    : color
              }}
            />
            {value}
            {value === 0 ? ' passable' : ''}
          </span>
        ))}
        <span className="map-legend-note">Raw two-bit value; only 0 is documented.</span>
      </div>
    )
  }

  if (view === 'elevation') {
    return (
      <div className="map-legend">
        <span className="map-legend-title">Elevation</span>
        {[0, 1, 3, 15].map((value) => (
          <span className="map-legend-item" key={value}>
            <i style={{ background: elevationColor(value) }} />
            {value} {elevationName(value)}
          </span>
        ))}
        <span className="map-legend-note">
          One hue per value, 0–15. Three of them are rules rather than levels; the picker says
          which.
        </span>
      </div>
    )
  }

  if (view === 'terrain') {
    return (
      <div className="map-legend">
        <span className="map-legend-title">Terrain</span>
        {(Object.keys(TERRAIN) as (keyof typeof TERRAIN)[])
          // Only what this map actually contains. A legend listing eight kinds
          // for a map made of three is a legend nobody reads.
          .filter((kind) => !terrain || (terrain.counts.get(kind) ?? 0) > 0)
          .map((kind) => (
            <span className="map-legend-item" key={kind} title={TERRAIN[kind].hint}>
              <i style={{ background: TERRAIN[kind].color }} />
              {TERRAIN[kind].label}
              {terrain ? ` ${terrain.counts.get(kind) ?? 0}` : ''}
            </span>
          ))}
        {terrain && terrain.mismatched.length > 0 ? (
          <span className="map-legend-item workbench-error">
            <i className="map-legend-mismatch" />
            {terrain.mismatched.length} disagree
          </span>
        ) : null}
        <span className="map-legend-note">
          What each square <em>is</em>, from its block, its collision and its elevation read
          together — the three that decide it, and that the other views show one at a time.
          {terrain && terrain.mismatched.length > 0
            ? ' Outlined squares have a block and a permission that contradict each other — water painted onto grass, or a water block left at a walking level.'
            : ''}
        </span>
      </div>
    )
  }

  if (view === 'levels') return <LevelsLegend hover={hover} levels={levels} width={width} />

  return null
}

/**
 * What the Levels colours mean, and what is under the pointer.
 *
 * Elevation's hue ramp answers "what number is this square", which is the
 * question you have already answered by the time you are stuck. The question
 * that gets people is "is this the same ground as that" — two areas can both be
 * level 3 and have nothing to do with each other. So the colour here is per
 * *area*, and the readout says how you get onto the one you are pointing at.
 */
function LevelsLegend({
  levels,
  hover,
  width
}: {
  readonly levels?: LevelMap | null
  readonly hover?: HoveredCell | null
  readonly width?: number
}): React.JSX.Element {
  const index = levels && hover && width ? (levels.regionAt[hover.y * width + hover.x] ?? -1) : -1
  const region = index >= 0 ? levels?.regions[index] : undefined

  return (
    <div className="map-legend">
      <span className="map-legend-title">Levels</span>
      <span className="map-legend-item">{levels ? levels.regions.length : 0} areas</span>
      <span className="map-legend-item">
        {levels && levels.levels.length > 0 ? levels.levels.join(', ') : '—'}
      </span>
      {levels && levels.sealedCount > 0 ? (
        <span className="map-legend-item">
          <i className="map-legend-sealed" />
          {levels.sealedCount} with no way in
        </span>
      ) : null}
      {region ? (
        <span className="map-legend-note">
          <strong>
            {elevationName(region.elevation)} · {region.cells.length} squares
          </strong>{' '}
          {describeWaysIn(region)}
        </span>
      ) : (
        <span className="map-legend-note">
          One colour per patch of ground you can cross without changing level, so two areas at the
          same elevation read as two areas. Hover one to see what leads onto it. A struck-through
          area is one nothing on this map reaches — a clean Emerald has 1,047 of those, two thirds
          of them one or two squares behind scenery, so read it as a fact and not a fault.
        </span>
      )}
    </div>
  )
}

/** The current value of one of an event's fields. */
function valueOf(event: MapEventSummary, key: string): number {
  return event.fields.find((field) => field.key === key)?.value ?? 0
}

/**
 * Where a warp leads, chosen rather than typed.
 *
 * A destination is a map group, a map number, and an index into *that map's*
 * warp list — three numbers with no meaning on their own. Picking the map by
 * name and the warp from its actual list is the difference between editing a
 * warp and guessing at one.
 *
 * The destination map's warps are read on demand, because until a map is chosen
 * there is nothing to list.
 */
function WarpDestination({
  value,
  maps,
  sessionId,
  onPick
}: {
  readonly value: {
    readonly destinationGroup: number
    readonly destinationNumber: number
    readonly destinationWarpId: number
  }
  readonly maps: readonly MapSummary[]
  readonly sessionId: string
  readonly onPick: (destination: Record<string, number>) => void
}): React.JSX.Element {
  // Keyed by the map it describes, so changing the destination shows nothing
  // rather than the previous map's warps while the new ones load.
  const [fetched, setFetched] = useState<{
    readonly key: string
    readonly warps: readonly MapEventSummary[]
  } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const dynamic = value.destinationGroup === 0x7f && value.destinationNumber === 0x7f
  const target = maps.find(
    (map) => map.group === value.destinationGroup && map.number === value.destinationNumber
  )
  const targetKey = target ? mapKey(target) : null

  useEffect(() => {
    if (dynamic || targetKey === null) return () => undefined

    let canceled = false
    const [group, number] = targetKey.split('.').map(Number)

    void requireStudioApi()
      .readMapRender(sessionId, group, number)
      .then((render) => {
        if (canceled) return
        setFetched({
          key: targetKey,
          warps: render.events.filter((event) => event.kind === 'warp')
        })
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the destination failed.')
        }
      })

    return () => {
      canceled = true
    }
  }, [sessionId, targetKey, dynamic])

  const warps = fetched && fetched.key === targetKey ? fetched.warps : null

  if (dynamic) {
    return (
      <p className="crud-command-note">
        This warp has no fixed destination — the game chooses one at runtime, which is how escape
        rope returns work. Setting a map below would make it an ordinary warp.
      </p>
    )
  }

  return (
    <div className="warp-destination">
      {/* Was a native select holding all 518 maps in header order: findable
          only by scrolling, and only if you already knew the name. */}
      <MapChoice
        label="Leads to"
        maps={maps}
        onPick={(map) =>
          onPick({
            destinationGroup: map.group,
            destinationNumber: map.number,
            destinationWarpId: 0
          })
        }
        value={{ group: value.destinationGroup, number: value.destinationNumber }}
      />

      <label className="event-field">
        <span className="field-label">
          Arriving at{' '}
          {warps ? <span className="overview-datum">{warps.length} warps there</span> : null}
        </span>
        <select
          onChange={(event) => onPick({ destinationWarpId: Number(event.target.value) })}
          value={value.destinationWarpId}
        >
          {warps === null ? (
            <option value={value.destinationWarpId}>Warp {value.destinationWarpId}</option>
          ) : (
            warps.map((warp) => (
              <option key={warp.index} value={warp.index}>
                Warp {warp.index} · {warp.x}, {warp.y}
                {warp.detail ? ` · ${warp.detail}` : ''}
              </option>
            ))
          )}
        </select>
      </label>

      {warps && value.destinationWarpId >= warps.length ? (
        <p className="map-note">
          That map has {warps.length} warp{warps.length === 1 ? '' : 's'}, so warp{' '}
          {value.destinationWarpId} does not exist there. The player would arrive at an undefined
          position.
        </p>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}
    </div>
  )
}

/** The four kinds, in the words a mapper uses rather than the ROM's. */
const ADD_LABELS: Readonly<Record<string, string>> = {
  object: 'person',
  warp: 'warp',
  coord: 'trigger',
  background: 'sign'
}

/**
 * Adding one event to a map, or a copy of one.
 *
 * Placed where the caller says — the cell last clicked, or the middle of the
 * view — with everything else zeroed, which is a valid record for every kind,
 * and then selected so the ordinary field editor is already open on it. It
 * used to land at (0, 0), the top-left corner, which on a town is off screen:
 * the new person had to be found before they could be dragged anywhere.
 * Deliberately still not a placement gesture: a new event has a dozen fields
 * that matter and only two of them are coordinates, and the map already knows
 * how to drag one where it belongs.
 *
 * The position travels in `values`, which both backends' writers already
 * accept by the field editor's keys, so placing it is the same write as
 * adding it rather than an add followed by a move.
 *
 * The shared-bundle case is driven by the refusal rather than by asking up
 * front. Only 12 of 518 maps share an event bundle, so a permanent checkbox
 * would be a question almost nobody needs answered — but the answer has to be
 * available the moment it is.
 */
/**
 * A two-press remove.
 *
 * Every removal here is undoable — the change set is staged and applied like
 * any other edit — but "undoable" is not the same as "harmless to click by
 * accident", and these buttons sit inches from Edit and Go. The first press
 * arms it and says what will be left behind; the second does it.
 *
 * `orphans` is deliberately informational. Abandoning a script or leaving a
 * flag set costs space and state, not correctness, so it is stated and then
 * proceeded past — a tool that refused over it would be refusing the ordinary
 * case of changing your mind about an NPC.
 */
/**
 * Removing a warp, which is the one removal that has to explain itself.
 *
 * A warp's index in its array is its address from every map that leads there,
 * so the operation picks between closing the gap and blanking the record where
 * it stands. Which one it picks depends on a sweep of all 518 maps, and that
 * answer does not exist until the preview has been staged.
 *
 * So this arms, stages, and then **stops** whenever the answer is interesting —
 * a warp that was blanked rather than shrunk, or doors that led here and now
 * lead nowhere. The change is staged and waiting; nothing is applied until the
 * person has read what it does. When there is nothing to say, it just applies.
 */
/**
 * The picture beside an event row.
 *
 * A person gets their actual overworld sprite — the same decoded pixels the
 * canvas draws them with — because that is how anybody identifies an NPC. The
 * other three kinds have no sprite in the ROM, so they get their marker colour
 * instead, which is what they look like on the map.
 *
 * Fixed width either way, so the names beside them line up into a column that
 * can be read down rather than hunted through.
 */
function EventSprite({
  graphicsId,
  facing,
  icon,
  kind,
  sprites
}: {
  readonly graphicsId: number | null
  /** Which way this person looks, so the row shows the same frame as the map. */
  readonly facing: MapEventSummary['facing']
  /** A ready-made image, for events whose subject has its own — an item icon. */
  readonly icon: string
  readonly kind: MapEventSummary['kind']
  readonly sprites: ReadonlyMap<string, HTMLCanvasElement>
}): React.JSX.Element {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const source = graphicsId === null ? undefined : sprites.get(spriteKey(graphicsId, facing))

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !source) return
    canvas.width = source.width
    canvas.height = source.height
    const context = canvas.getContext('2d')
    context?.clearRect(0, 0, canvas.width, canvas.height)
    context?.drawImage(source, 0, 0)
  }, [source])

  // An item comes with its own picture rather than an overworld graphic, so it
  // is drawn as an image and never reaches the shared sprite map.
  if (!source && icon) {
    return (
      <span className="event-row-sprite">
        <img alt="" className="event-row-sprite-canvas" src={icon} />
      </span>
    )
  }

  if (!source) {
    return (
      <span className="event-row-sprite">
        <i className="event-row-chip" style={{ background: EVENT_COLORS[kind] }} />
      </span>
    )
  }

  return (
    <span className="event-row-sprite">
      <canvas className="event-row-sprite-canvas" ref={canvasRef} />
    </span>
  )
}

function RemoveWarpButton({
  index,
  mapRef,
  sessionId,
  onSaved,
  onRemoved
}: {
  readonly index: number
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
  readonly onRemoved: () => void
}): React.JSX.Element {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [staged, setStaged] = React.useState<WarpRemovePreview | null>(null)

  const apply = async (preview: WarpRemovePreview): Promise<void> => {
    await requireStudioApi().applyChangeSet(sessionId, preview.id)
    setStaged(null)
    onRemoved()
    onSaved()
  }

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewMapWarpRemove({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        index,
        acceptShared: false
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'That cannot be applied.')
        return
      }
      // Nothing arrives here and nothing arrives past it: the removal is
      // ordinary and saying so at length would be noise.
      if (preview.strategy === 'shrunk' && preview.broken.length === 0) {
        await apply(preview)
        return
      }
      setStaged(preview)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Removing the warp failed.')
    } finally {
      setBusy(false)
    }
  }

  if (staged) {
    return (
      <span className="remove-control remove-control--armed">
        <span className="remove-confirm">
          {staged.strategy === 'blanked' ? (
            <>
              {staged.renumbered.length} warp{staged.renumbered.length === 1 ? '' : 's'} elsewhere
              arrive{staged.renumbered.length === 1 ? 's' : ''} at a later door on this map, so this
              one will be <strong>moved off the map</strong> rather than deleted — every later warp
              keeps its number and no door is redirected.
            </>
          ) : (
            <>This warp will be deleted and the ones after it renumbered.</>
          )}
          {staged.broken.length > 0 ? (
            <em className="remove-orphans">
              {' '}
              {staged.broken.length} door{staged.broken.length === 1 ? '' : 's'} led here and will
              lead nowhere:{' '}
              {staged.broken
                .slice(0, 4)
                .map((warp) => `${warp.group}.${warp.number}`)
                .join(', ')}
              {staged.broken.length > 4 ? `, and ${staged.broken.length - 4} more` : ''}.
            </em>
          ) : null}
        </span>
        <button
          className="button button--quiet button--danger"
          disabled={busy}
          onClick={() => void apply(staged)}
          type="button"
        >
          Go ahead
        </button>
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => setStaged(null)}
          type="button"
        >
          Cancel
        </button>
      </span>
    )
  }

  return (
    <span className="remove-control">
      <button
        className="button button--quiet button--danger"
        disabled={busy}
        onClick={() => void stage()}
        title="Remove this warp, checking first what else leads here"
        type="button"
      >
        {busy ? 'Checking…' : 'Remove'}
      </button>
      {error ? <span className="map-head-problem">{error}</span> : null}
    </span>
  )
}

function RemoveButton({
  label,
  orphans,
  choice,
  onRemove
}: {
  /** What is being removed, for the confirmation sentence. */
  readonly label: string
  /** What the removal leaves behind, if anything. Never blocks. */
  readonly orphans?: readonly string[]
  /**
   * One decision that belongs with the confirmation rather than beside the
   * row. Breaking a map join is the case: both halves is the right default,
   * and leaving one behind on purpose is rare enough that a permanent control
   * would be a question nobody asked — but real enough that it must be asked
   * at the moment it applies. Defaults to on.
   */
  readonly choice?: { readonly label: string; readonly note?: string }
  /** May return a sentence the caller only learns by doing the removal. */
  readonly onRemove: (choice: boolean) => Promise<string | void>
}): React.JSX.Element {
  const [armed, setArmed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [note, setNote] = React.useState<string | null>(null)
  const [chosen, setChosen] = React.useState(true)

  const run = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const said = await onRemove(chosen)
      setNote(typeof said === 'string' ? said : null)
      setArmed(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Removing the ${label} failed.`)
    } finally {
      setBusy(false)
    }
  }

  if (!armed) {
    return (
      <span className="remove-control">
        <button
          className="button button--quiet button--danger"
          onClick={() => {
            setArmed(true)
            setError(null)
          }}
          title={`Remove this ${label}`}
          type="button"
        >
          Remove
        </button>
        {error ? <span className="map-head-problem">{error}</span> : null}
        {note ? <span className="remove-note">{note}</span> : null}
      </span>
    )
  }

  return (
    <span className="remove-control remove-control--armed">
      <span className="remove-confirm">
        Remove this {label}?
        {orphans && orphans.length > 0 ? (
          <em className="remove-orphans"> Leaves behind: {orphans.join('; ')}.</em>
        ) : null}
      </span>
      {choice ? (
        <label className="remove-choice" title={choice.note}>
          <input
            checked={chosen}
            onChange={(change) => setChosen(change.target.checked)}
            type="checkbox"
          />{' '}
          {choice.label}
        </label>
      ) : null}
      <button
        className="button button--quiet button--danger"
        disabled={busy}
        onClick={() => void run()}
        type="button"
      >
        {busy ? 'Removing…' : 'Yes, remove'}
      </button>
      <button
        className="button button--quiet"
        disabled={busy}
        onClick={() => setArmed(false)}
        type="button"
      >
        Cancel
      </button>
      {error ? <span className="map-head-problem">{error}</span> : null}
    </span>
  )
}

/**
 * The removal calls themselves.
 *
 * Each mirrors its add: stage a preview, apply it, tell the panel to re-read.
 * The shared-bundle retry is the same pattern the adds use — driven by the
 * refusal rather than by a checkbox nobody needs 506 times out of 518.
 */
async function removeWithSharedRetry(
  attempt: (acceptShared: boolean) => Promise<{
    readonly id: string
    readonly canApply: boolean
    readonly blockedReason: string | null
  }>,
  sessionId: string
): Promise<void> {
  let preview = await attempt(false).catch(async (cause: unknown) => {
    const message = cause instanceof Error ? cause.message : ''
    if (!/shared|consumer/iu.test(message)) throw cause
    return attempt(true)
  })
  if (!preview.canApply) {
    preview = await attempt(true)
  }
  if (!preview.canApply) {
    throw new Error(preview.blockedReason ?? 'That cannot be applied.')
  }
  await requireStudioApi().applyChangeSet(sessionId, preview.id)
}

function AddEventButton({
  kind,
  existing,
  at,
  copyOf,
  label,
  title,
  shortcut,
  mapRef,
  sessionId,
  onSaved,
  onAdded
}: {
  readonly kind: 'object' | 'warp' | 'coord' | 'background'
  readonly existing: number
  /** The cell the new event stands on. */
  readonly at: Cell
  /** Duplicate this event of the same kind rather than starting from zeroes. */
  readonly copyOf?: number
  readonly label?: string
  readonly title?: string
  /** A bare key that presses this button, while nothing is being typed into. */
  readonly shortcut?: string
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
  readonly onAdded: (event: SelectedEvent) => void
}): React.JSX.Element {
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [shared, setShared] = React.useState(false)

  const add = async (acceptShared: boolean): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewMapEventAdd({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        kind,
        // No local id: the domain chooses it against what the ROM holds. This
        // used to send `existing + 1`, which is a count rather than an
        // identity — delete person 2 of [1, 2, 3] and the next one was offered
        // 3, already taken, and every script naming 3 then addressed two people.
        // A copy gets a fresh one the same way.
        values: { x: at.x, y: at.y },
        copyOf,
        acceptShared
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'That cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      onSaved()
      onAdded({ kind, index: existing })
      setShared(false)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Adding the event failed.'
      setError(message)
      // `owned-payload` names the other consumers in its refusal, so this is
      // the moment to offer the only answer that gets past it.
      if (/shared|consumer/iu.test(message)) setShared(true)
    } finally {
      setBusy(false)
    }
  }

  // The key reads the latest `add` through a ref, so the listener is set up
  // once rather than on every render of a panel that re-renders on hover.
  const addRef = React.useRef(add)
  useEffect(() => {
    addRef.current = add
  })
  useEffect(() => {
    if (!shortcut) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== shortcut || event.repeat) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true
      ) {
        return
      }
      event.preventDefault()
      void addRef.current(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shortcut])

  return (
    <span className="event-group-add">
      <button
        className="button button--quiet"
        disabled={busy}
        onClick={() => void add(false)}
        title={
          title ??
          `Add a ${ADD_LABELS[kind]} at ${at.x}, ${at.y} — the last square clicked, or the middle of the view`
        }
        type="button"
      >
        {label ?? `+ ${ADD_LABELS[kind]}`}
      </button>
      {error ? <span className="map-head-problem">{error}</span> : null}
      {shared ? (
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => void add(true)}
          type="button"
        >
          {copyOf === undefined ? 'Add' : 'Duplicate'} on every map sharing these events
        </button>
      ) : null}
    </span>
  )
}

/**
 * Choosing what an event does.
 *
 * A person with no script stands in the world and says nothing, so this is the
 * difference between adding an NPC and adding a decoration.
 *
 * The offered list is **scripts this map already points at**, which is a set
 * that is correct by construction — every one of them is reachable and decodes,
 * because the game itself uses it. Typing an address is available because a hack
 * has scripts this map has never referenced, but it is the escape hatch rather
 * than the way in: the address check behind it accepts 99.5% of real scripts and
 * also about a quarter of arbitrary addresses, so it catches an absurd paste and
 * cannot promise more than that.
 */
function ScriptPicker({
  currentKey,
  kind,
  index,
  siblings,
  mapRef,
  sessionId,
  onSaved,
  weatherTrigger = false
}: {
  /** The handle the event runs now — an address on a ROM, a label in a project. */
  readonly currentKey: string
  /** A coord event with no script sets the weather; it is not inert. */
  readonly weatherTrigger?: boolean
  readonly kind: 'object' | 'coord' | 'background'
  readonly index: number
  readonly siblings: readonly MapEventSummary[]
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * Distinct scripts on this map, each named by an event that uses it.
   *
   * Keyed on the handle rather than the address: a project's events name their
   * scripts, so keying on the number offered nothing to reuse on a map where
   * every person already had one.
   */
  const known = new Map<string, string>()
  for (const sibling of siblings) {
    if (sibling.scriptKey === '') continue
    if (!known.has(sibling.scriptKey)) known.set(sibling.scriptKey, sibling.label)
  }

  const apply = async (key: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const numeric = /^\d+$/u.test(key)
      const preview = await requireStudioApi().previewEventScriptEdit({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        kind,
        index,
        ...(numeric ? { script: Number(key) } : { label: key })
      })
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setOpen(false)
      setTyped('')
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Setting the script failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="script-picker">
      <div className="script-picker-head">
        <span className="field-label">Script</span>
        <span className="overview-datum">
          {currentKey === ''
            ? weatherTrigger
              ? 'none — stepping here sets the weather below'
              : 'none — this event does nothing'
            : /^\d+$/u.test(currentKey)
              ? `0x${Number(currentKey).toString(16).toUpperCase()}`
              : currentKey}
        </span>
        <button className="button button--quiet" onClick={() => setOpen(!open)} type="button">
          {open ? 'Cancel' : 'Change'}
        </button>
      </div>

      {open ? (
        <div className="script-picker-body">
          <span className="eyebrow">Scripts this map already uses</span>
          <div className="script-picker-options">
            {[...known].map(([key, label]) => (
              <button
                className="button button--quiet"
                disabled={busy || key === currentKey}
                key={key}
                onClick={() => void apply(key)}
                title={`${/^\d+$/u.test(key) ? `0x${Number(key).toString(16).toUpperCase()}` : key} — used by ${label}`}
                type="button"
              >
                {label}
              </button>
            ))}
            {known.size === 0 ? (
              <span className="crud-command-note">
                No event on this map points at a script yet.
              </span>
            ) : null}
          </div>

          <label className="event-field">
            <span className="field-label">Or a name or address</span>
            <input
              onChange={(input) => setTyped(input.target.value)}
              placeholder="Route101_EventScript_Boy or 0x1A2B3C"
              type="text"
              value={typed}
            />
          </label>

          <div className="event-editor-actions">
            <button
              className="button button--quiet"
              disabled={busy || currentKey === ''}
              onClick={() => void apply('')}
              title="Leave the event in the world with nothing to say"
              type="button"
            >
              No script
            </button>
            <button
              className="button button--primary"
              disabled={busy || typed.trim() === ''}
              onClick={() => {
                const text = typed.trim()
                // A name or an address, because the two backends identify a
                // script differently and typing one is the escape hatch for
                // both. A name that nothing declares is refused by the backend
                // with the name in it, rather than guessed at here.
                if (/^[A-Za-z_]\w*$/u.test(text)) {
                  void apply(text)
                  return
                }
                const parsed = Number(text.startsWith('0x') ? text : `0x${text}`)
                if (!Number.isInteger(parsed) || parsed < 0) {
                  setError(`"${typed}" is neither a script name nor an address.`)
                  return
                }
                void apply(String(parsed))
              }}
              type="button"
            >
              Use this one
            </button>
          </div>

          {error ? <span className="map-head-problem">{error}</span> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Which moments a level script can run at.
 *
 * Only the unconditional types. The two table types — on-frame and
 * on-warp-into-map — point at a list of variable conditions rather than at a
 * script, and building one of those is a separate operation, so offering them
 * here would be offering something that gets refused.
 */
const LEVEL_SCRIPT_TYPES: readonly { readonly type: number; readonly label: string }[] = [
  { type: 1, label: 'On load — as the map is set up' },
  { type: 3, label: 'On transition — before the map appears' },
  { type: 5, label: 'On resume — returning from a menu or battle' },
  { type: 6, label: 'On dive warp' },
  { type: 7, label: 'On return to field' }
]

/**
 * Adding a level script.
 *
 * Two choices and nothing else: **when** it runs and **what** it runs. The
 * scripts offered are ones this map already reaches, from its events and its
 * existing level scripts — a set correct by construction, and the shortest path
 * from "I want something to happen on entry" to it happening.
 *
 * Types the map already uses are disabled rather than hidden, with the reason
 * shown: the game runs only the first entry of each type it finds, so a second
 * would be dead bytes that look like a working trigger. Hiding it would leave a
 * person wondering where the option went.
 */
function AddLevelScript({
  render,
  existing,
  mapRef,
  sessionId,
  onSaved
}: {
  readonly render: MapRender
  readonly existing: readonly number[]
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<number | null>(null)
  /** The chosen script's neutral handle, or `''` for "write a new one". */
  const [choice, setChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /**
   * Every script this map already reaches, named by what uses it.
   *
   * Keyed on `scriptKey` rather than on the address, because a project's
   * scripts have no address: keying on the number listed nothing at all on a
   * project while its own map-scripts block named three.
   */
  const candidates = new Map<string, string>()
  for (const entry of render.scripts) {
    if (entry.scriptKey !== '') candidates.set(entry.scriptKey, entry.typeLabel)
  }
  for (const event of render.events) {
    if (event.scriptKey !== '') candidates.set(event.scriptKey, event.label)
  }

  /** A handle is an address on a ROM and a label in a project; send whichever it is. */
  const asRequest = (key: string): { pointer?: number; label?: string } => {
    if (key === '') return {}
    return /^\d+$/u.test(key) ? { pointer: Number(key) } : { label: key }
  }

  const add = async (): Promise<void> => {
    if (type === null || choice === null) return
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewMapScriptAdd({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        type,
        ...asRequest(choice),
        acceptShared: false
      })
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setOpen(false)
      setType(null)
      setChoice(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Adding the level script failed.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button className="button button--quiet" onClick={() => setOpen(true)} type="button">
        + Level script
      </button>
    )
  }

  return (
    <div className="add-level-script">
      <span className="eyebrow">When it runs</span>
      <div className="script-picker-options">
        {LEVEL_SCRIPT_TYPES.map((candidate) => {
          const taken = existing.includes(candidate.type)
          return (
            <button
              aria-pressed={type === candidate.type}
              className={
                type === candidate.type ? 'button button--primary' : 'button button--quiet'
              }
              disabled={taken}
              key={candidate.type}
              onClick={() => setType(candidate.type)}
              title={
                taken
                  ? 'This map already has one, and the game runs only the first of each type — a second would never run.'
                  : candidate.label
              }
              type="button"
            >
              {candidate.label.split(' — ')[0]}
            </button>
          )
        })}
      </div>

      <span className="eyebrow">What it runs</span>
      <div className="script-picker-options">
        {/* A story beat has nothing to reuse, because it does not exist yet —
            so where the document can write one, that is the first offer. */}
        {render.canAuthorScripts ? (
          <button
            aria-pressed={choice === ''}
            className={choice === '' ? 'button button--primary' : 'button button--quiet'}
            onClick={() => setChoice('')}
            title="Writes an empty script in this map's scripts.pory and points the trigger at it"
            type="button"
          >
            Write a new one
          </button>
        ) : null}
        {[...candidates].map(([key, label]) => (
          <button
            aria-pressed={choice === key}
            className={choice === key ? 'button button--primary' : 'button button--quiet'}
            key={key}
            onClick={() => setChoice(key)}
            title={`${/^\d+$/u.test(key) ? `0x${Number(key).toString(16).toUpperCase()}` : key} — used by ${label}`}
            type="button"
          >
            {label}
          </button>
        ))}
        {candidates.size === 0 && !render.canAuthorScripts ? (
          <span className="crud-command-note">
            Nothing on this map points at a script yet, so there is none to reuse.
          </span>
        ) : null}
      </div>

      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="event-editor-actions">
        <button
          className="button button--primary"
          disabled={busy || type === null || choice === null}
          onClick={() => void add()}
          type="button"
        >
          Add
        </button>
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => setOpen(false)}
          type="button"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

/** The four places wild Pokémon live, and how often each is met by default. */
const ENCOUNTER_AREAS: readonly {
  readonly kind: 'land' | 'water' | 'rockSmash' | 'fishing'
  readonly label: string
  readonly rate: number
}[] = [
  { kind: 'land', label: 'Tall grass', rate: 20 },
  { kind: 'water', label: 'Surfing', rate: 4 },
  { kind: 'rockSmash', label: 'Rock Smash', rate: 20 },
  { kind: 'fishing', label: 'Fishing', rate: 30 }
]

/**
 * Giving a map wild Pokémon somewhere it has none.
 *
 * Of the 124 maps with any encounters at all, 122 are missing at least one area
 * — 118 have no Rock Smash — so this is closer to the normal state than to an
 * edge case.
 *
 * The new slots are filled with level 1 of species 1 deliberately: obviously
 * unfinished rather than plausibly wrong, so they get noticed and edited rather
 * than shipped. The default rates are the ones vanilla uses for each area.
 */
function AddEncounterArea({
  existing,
  mapRef,
  sessionId,
  onSaved
}: {
  readonly existing: readonly string[]
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element | null {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const missing = ENCOUNTER_AREAS.filter((area) => !existing.includes(area.kind))
  if (missing.length === 0) return null

  const addArea = async (kind: string, rate: number): Promise<void> => {
    const preview = await requireStudioApi().previewEncounterAreaAdd({
      sessionId,
      group: mapRef.group,
      number: mapRef.number,
      kind: kind as 'land' | 'water' | 'rockSmash' | 'fishing',
      encounterRate: rate
    })
    await requireStudioApi().applyChangeSet(sessionId, preview.id)
  }

  /**
   * Add the area, creating the map's row in the encounter table if it has none.
   *
   * 394 of 518 maps have no row, and the difference between "no row" and "a row
   * with no areas" is not visible from here — both look like an empty list. It
   * is also not a distinction anybody means: "give this route grass" is one
   * intent, so the row is created on demand rather than asked about.
   *
   * Driven by the refusal rather than checked first, so the common path stays
   * one call and the rare one costs a second.
   */
  const add = async (kind: string, rate: number): Promise<void> => {
    setBusy(kind)
    setError(null)
    try {
      try {
        await addArea(kind, rate)
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : ''
        if (!/no wild-encounter entry/u.test(message)) throw cause

        // Moves the table every map reads and rewrites thirteen references in
        // the game's code, so it is worth saying out loud afterwards.
        const row = await requireStudioApi().previewEncounterEntryAdd({
          sessionId,
          group: mapRef.group,
          number: mapRef.number
        })
        await requireStudioApi().applyChangeSet(sessionId, row.id)
        await addArea(kind, rate)
        setNote(
          'This map had no encounters at all, so it was given a row in the game\u2019s encounter table first.'
        )
      }
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Adding the encounters failed.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="add-encounter-area">
      <span className="eyebrow">Add wild Pokémon</span>
      <div className="script-picker-options">
        {missing.map((area) => (
          <button
            className="button button--quiet"
            disabled={busy !== null}
            key={area.kind}
            onClick={() => void add(area.kind, area.rate)}
            title={`Create ${area.label.toLowerCase()} encounters at the rate vanilla uses, with placeholder slots to fill in`}
            type="button"
          >
            + {area.label}
          </button>
        ))}
      </div>
      {error ? <span className="map-head-problem">{error}</span> : null}
      {note ? <p className="map-note">{note}</p> : null}
      <p className="crud-command-note">
        New slots start as level 1 of species 1 — obviously unfinished, so they get filled in rather
        than shipped.
      </p>
    </div>
  )
}
