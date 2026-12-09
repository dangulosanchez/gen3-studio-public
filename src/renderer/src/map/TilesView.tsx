import type {
  MapRender,
  TilesetDiagnosticPayload,
  TilesetEditResult,
  TilesetPayload
} from '@gen3/contracts'
import { decodeTiled4bppRgba } from '@gen3/gba-graphics/tiles'
import {
  BYTES_PER_TILE,
  composeMetatileRgba,
  METATILE_PIXELS,
  MetatileLayerType,
  metatileBehaviorName,
  METATILE_BEHAVIOR_NAMES,
  PALETTE_COLORS,
  type MetatileAttributes,
  type TilemapEntry
} from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { ImportPanel } from './ImportPanel'
import { TilePixelEditor } from './TilePixelEditor'
import { MetatileGrid } from './MetatileGrid'
import { Fact } from './MapPanels'
import {
  copyBlockLayer,
  pasteBlockLayer,
  type BlockLayerKind,
  type CopiedBlockLayer
} from './block-layers'
import {
  capacitiesOf,
  createMetatileReader,
  fromBase64,
  metatileCountOf,
  pairWithPalettes,
  tilesetPairOf
} from './payload'
import { freeTotal, isMetatileSpare, isTileSpare, useTilesetCapacity } from './tileset-capacity'

const TILE_PIXELS = 8
/** Wide enough to read a 512-tile bank without endless scrolling. */
const SHEET_COLUMNS = 16

/**
 * The tileset viewer.
 *
 * A map is painted from metatiles, but a metatile is itself eight references
 * into a tile sheet, each with its own palette and flips, split across two
 * layers. Nothing in the editor showed that, and nothing showed the attribute
 * word that decides whether a tile is grass, water, or a door.
 *
 * Read-only. Every field here is fixed-width and could be written through the
 * same staged path as painting; the sharing counts are the reason to look
 * before doing so.
 */

/** Which of the map's two tilesets a metatile id belongs to. */
function bankOf(render: MapRender, metatileId: number): TilesetPayload | null {
  return metatileId < render.metatilesInPrimary ? render.primary : render.secondary
}

export function TilesStage({
  render,
  selected,
  onSelect,
  scale
}: {
  readonly render: MapRender
  readonly selected: number
  readonly onSelect: (metatileId: number) => void
  readonly scale: number
}): React.JSX.Element {
  const [behavior, setBehavior] = useState<number | null>(null)

  /** Which behaviors this map's tilesets actually use, and how many blocks each. */
  const present = useMemo(() => {
    const metatileFor = createMetatileReader(render)
    const counts = new Map<number, number>()
    const total = metatileCountOf(render)

    for (let id = 0; id < total; id += 1) {
      const metatile = metatileFor(id)
      if (!metatile) continue
      const value = metatile.attributes.behavior
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return [...counts.entries()].sort(([left], [right]) => left - right)
  }, [render])

  const matching = useMemo(() => {
    if (behavior === null) return undefined
    const metatileFor = createMetatileReader(render)
    const found = new Set<number>()
    const total = metatileCountOf(render)

    for (let id = 0; id < total; id += 1) {
      if (metatileFor(id)?.attributes.behavior === behavior) found.add(id)
    }
    return found
  }, [render, behavior])

  return (
    <div className="tiles-stage">
      <label
        className="map-toggle tiles-filter"
        title="What a block does in game — tall grass starts encounters, water can be surfed, a door warps. Picking one dims every block that does something else."
      >
        Behavior
        <select
          onChange={(event) =>
            setBehavior(event.target.value === '' ? null : Number(event.target.value))
          }
          value={behavior ?? ''}
        >
          <option value="">All blocks</option>
          {present.map(([value, count]) => (
            <option key={value} value={value}>
              0x{value.toString(16).toUpperCase().padStart(2, '0')} ·{' '}
              {metatileBehaviorName(value) || 'undefined'} · {count}
            </option>
          ))}
        </select>
        {matching ? <span>{matching.size} shown</span> : null}
      </label>

      <div className="metatile-picker-scroll">
        <MetatileGrid
          columns={SHEET_COLUMNS}
          highlight={matching}
          onSelect={onSelect}
          render={render}
          scale={Math.max(1, scale)}
          selected={selected}
        />
      </div>
    </div>
  )
}

const TILE_PANELS = ['Block', 'Tiles', 'Palettes', 'Usage', 'Import'] as const
type TilePanel = (typeof TILE_PANELS)[number]

interface BlockLayerClipboard {
  readonly pairKey: string
  readonly bottom?: CopiedBlockLayer
  readonly top?: CopiedBlockLayer
}

/**
 * Whether the selected block is painted anywhere at all.
 *
 * The question a mapper is actually asking when they look at an unfamiliar
 * block is not what it is made of but whether anything would notice if they
 * changed it — and that is a question about all 518 maps, not this one.
 */
function BlockUsage({
  render,
  sessionId,
  mapRef,
  which,
  metatileId
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly which: 'primary' | 'secondary'
  readonly metatileId: number
}): React.JSX.Element | null {
  const { capacity } = useTilesetCapacity(sessionId, mapRef, which, render)
  if (!capacity) return null

  const spare = isMetatileSpare(capacity, metatileId)
  if (spare === null) return null

  return (
    <p className={spare ? 'map-note' : 'crud-command-note'}>
      {spare
        ? `No map paints this block. Nothing in the game would change if it were repurposed — though ${capacity.mapsUsing} ${capacity.mapsUsing === 1 ? 'map loads' : 'maps load'} the tileset, so a future edit could start using it.`
        : `Painted somewhere across the ${capacity.mapsUsing} ${capacity.mapsUsing === 1 ? 'map' : 'maps'} that load this tileset. Changing it changes them.`}
    </p>
  )
}

/** How much room is left in each half of the pair, and where. */
function UsagePanel({
  render,
  sessionId,
  mapRef
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
}): React.JSX.Element {
  return (
    <div className="inspector-body">
      <p className="crud-command-note">
        Free means no metatile in any map that shares the tileset paints the block, and no metatile
        in it references the tile. Measured across the whole game, not this map.
      </p>
      <TilesetUsage mapRef={mapRef} render={render} sessionId={sessionId} which="primary" />
      {render.secondary ? (
        <TilesetUsage mapRef={mapRef} render={render} sessionId={sessionId} which="secondary" />
      ) : null}
    </div>
  )
}

function TilesetUsage({
  render,
  sessionId,
  mapRef,
  which
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly which: 'primary' | 'secondary'
}): React.JSX.Element {
  const { capacity, error } = useTilesetCapacity(sessionId, mapRef, which, render)

  if (error) return <div className="error-card error-card--compact">{error}</div>
  if (!capacity) return <p className="crud-command-note">Measuring {which}…</p>

  const freeMetatiles = freeTotal(capacity.freeMetatileRuns)
  const freeTiles = freeTotal(capacity.freeTileRuns)
  // The largest run is what an import can actually use: a hundred scattered
  // single slots hold nothing that needs a contiguous range.
  const longestMetatiles = capacity.freeMetatileRuns[0]?.length ?? 0
  const longestTiles = capacity.freeTileRuns[0]?.length ?? 0

  return (
    <section className="usage-block">
      <div className="metatile-picker-head">
        <span>{which === 'primary' ? 'Primary' : 'Secondary'}</span>
        <span className="overview-datum">
          0x{capacity.tilesetAddress.toString(16).toUpperCase()}
          {capacity.isCompressed ? ' · LZ77' : ' · raw'}
        </span>
      </div>

      <div className="field-grid">
        <Fact
          label="Loaded by"
          note="Maps that draw from this tileset. Every one of them shows any change made here."
          value={`${capacity.mapsUsing} ${capacity.mapsUsing === 1 ? 'map' : 'maps'}`}
        />
        <Fact
          label="Blocks spare"
          note="Blocks no map in the game paints, so changing them breaks nothing. The longest run is what matters for an import: a hundred scattered single slots hold nothing that needs a range."
          value={`${freeMetatiles} of ${capacity.metatileCount} · longest run ${longestMetatiles}`}
        />
        <Fact
          label="Tiles spare"
          note="An 8×8 piece of art. Blocks are built from eight of these, so running out of tiles stops you before running out of blocks does."
          value={`${freeTiles} of ${capacity.tileCount} · longest run ${longestTiles}`}
        />
        <Fact
          label="Palette banks spare"
          note="A block can only use one 16-colour bank per quadrant. A spare bank is room for a set of colours nothing else is using."
          value={
            capacity.freePaletteBanks.length === 0 ? 'none' : capacity.freePaletteBanks.join(', ')
          }
        />
      </div>
    </section>
  )
}

export function TilesInspector({
  render,
  selected,
  sessionId,
  mapRef,
  onSaved,
  embedded = false
}: {
  readonly render: MapRender
  readonly selected: number
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly onSaved: () => void
  /** The map inspector already supplies the outer scrolling shell. */
  readonly embedded?: boolean
}): React.JSX.Element {
  const [panel, setPanel] = useState<TilePanel>('Block')
  const [layerClipboard, setLayerClipboard] = useState<BlockLayerClipboard | null>(null)
  const pairKey = `${render.primary?.address ?? 0}:${render.secondary?.address ?? 0}`
  const activeLayerClipboard = layerClipboard?.pairKey === pairKey ? layerClipboard : null

  const copyLayer = (kind: BlockLayerKind, copied: CopiedBlockLayer): void => {
    setLayerClipboard((current) => ({
      ...(current?.pairKey === pairKey ? current : { pairKey }),
      [kind]: copied
    }))
  }

  return (
    <div className={embedded ? 'tiles-inspector' : 'inspector-body'}>
      <div className="map-view-tabs" role="tablist">
        {TILE_PANELS.map((candidate) => (
          <button
            aria-selected={panel === candidate}
            className={panel === candidate ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
            key={candidate}
            onClick={() => setPanel(candidate)}
            role="tab"
            type="button"
          >
            {candidate}
          </button>
        ))}
      </div>

      {panel === 'Block' ? (
        <BlockPanel
          key={selected}
          layerClipboard={activeLayerClipboard}
          mapRef={mapRef}
          onCopyLayer={copyLayer}
          onSaved={onSaved}
          render={render}
          selected={selected}
          sessionId={sessionId}
        />
      ) : null}
      {panel === 'Tiles' ? (
        <TileSheetPanel
          mapRef={mapRef}
          onSaved={onSaved}
          preferredWhich={selected < render.metatilesInPrimary ? 'primary' : 'secondary'}
          render={render}
          sessionId={sessionId}
        />
      ) : null}
      {panel === 'Import' ? (
        <ImportPanel
          mapRef={mapRef}
          onSaved={onSaved}
          render={render}
          sessionId={sessionId}
          which={selected < render.metatilesInPrimary ? 'primary' : 'secondary'}
        />
      ) : null}
      {panel === 'Palettes' ? (
        <PalettePanel mapRef={mapRef} onSaved={onSaved} render={render} sessionId={sessionId} />
      ) : null}
      {panel === 'Usage' ? (
        <UsagePanel mapRef={mapRef} render={render} sessionId={sessionId} />
      ) : null}
    </div>
  )
}

/** The selected metatile: what it looks like, what it is made of, what it does. */
function BlockPanel({
  render,
  selected,
  sessionId,
  mapRef,
  layerClipboard,
  onCopyLayer,
  onSaved
}: {
  readonly render: MapRender
  readonly selected: number
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly layerClipboard: BlockLayerClipboard | null
  readonly onCopyLayer: (kind: BlockLayerKind, copied: CopiedBlockLayer) => void
  readonly onSaved: () => void
}): React.JSX.Element {
  const metatile = useMemo(() => createMetatileReader(render)(selected), [render, selected])
  const bank = bankOf(render, selected)
  // The editor owns the unapplied entries so the preview above it can draw
  // them; re-keyed on `selected`, so choosing another block starts fresh.
  const [preview, setPreview] = useState<readonly TilemapEntry[] | null>(null)

  if (!metatile) return <p className="crud-command-note">Metatile {selected} could not be read.</p>

  const behavior = metatile.attributes.behavior
  const name = metatileBehaviorName(behavior)
  const layerType = metatile.attributes.layerType

  return (
    <>
      <div className="block-preview">
        <ComposedMetatile
          entries={preview ?? undefined}
          metatileId={selected}
          render={render}
          scale={4}
        />
        <div className="block-identity">
          <strong>0x{selected.toString(16).toUpperCase().padStart(3, '0')}</strong>
          <span className="overview-datum">
            {selected < render.metatilesInPrimary ? 'Primary' : 'Secondary'} · local{' '}
            {metatile.index}
          </span>
        </div>
      </div>

      <div className="field-grid">
        <Fact
          label="Behavior"
          value={`0x${behavior.toString(16).toUpperCase().padStart(2, '0')}${name ? ` · ${name}` : ''}`}
        />
        <Fact label="Layer type" value={`${layerType} · ${layerTypeLabel(layerType)}`} />
      </div>

      <BlockUsage
        mapRef={mapRef}
        metatileId={selected}
        render={render}
        sessionId={sessionId}
        which={selected < render.metatilesInPrimary ? 'primary' : 'secondary'}
      />

      {name ? null : (
        <p className="map-note">
          Emerald defines no behavior 0x{behavior.toString(16).toUpperCase()}; this ROM has added
          one.
        </p>
      )}

      <BlockEditor
        attributes={metatile.attributes}
        entries={metatile.entries}
        layerClipboard={layerClipboard}
        local={metatile.index}
        mapRef={mapRef}
        metatileId={selected}
        onCopyLayer={onCopyLayer}
        onDraft={setPreview}
        onSaved={onSaved}
        render={render}
        sessionId={sessionId}
        sharedByMapCount={bank?.sharedByMapCount ?? 0}
        tileset={selected < render.metatilesInPrimary ? 'primary' : 'secondary'}
      />

      {bank ? (
        <p className="crud-command-note">
          {bank.sharedByMapCount > 0
            ? `This tileset is loaded by ${bank.sharedByMapCount} maps. Changing a metatile changes it in all of them.`
            : 'This tileset is loaded by this map.'}
          {bank.animationCallback > 0
            ? ' It also animates: some tiles are replaced at runtime by code, so what you see here is their resting frame.'
            : ''}
        </p>
      ) : null}
    </>
  )
}

/**
 * The form that changes a metatile.
 *
 * Everything here is fixed-width — eight 16-bit entries and one attribute word
 * — so it goes through the same staged path as painting, and nothing is written
 * until the main process has validated the whole tileset, re-read its own
 * output, and recomposed the block to check it matches this preview.
 */
function BlockEditor({
  entries,
  attributes,
  render,
  metatileId,
  local,
  tileset,
  sessionId,
  mapRef,
  sharedByMapCount,
  layerClipboard,
  onCopyLayer,
  onSaved,
  onDraft
}: {
  readonly entries: readonly TilemapEntry[]
  readonly attributes: MetatileAttributes
  readonly render: MapRender
  readonly metatileId: number
  readonly local: number
  readonly tileset: 'primary' | 'secondary'
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly sharedByMapCount: number
  readonly layerClipboard: BlockLayerClipboard | null
  readonly onCopyLayer: (kind: BlockLayerKind, copied: CopiedBlockLayer) => void
  readonly onSaved: () => void
  /** Reports the unapplied entries so the preview above can draw them. */
  readonly onDraft: (entries: readonly TilemapEntry[] | null) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => entries.map((entry) => ({ ...entry })))
  const [behavior, setBehavior] = useState(attributes.behavior)
  const [layerType, setLayerType] = useState(attributes.layerType)
  const [result, setResult] = useState<TilesetEditResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptShared, setAcceptShared] = useState(false)
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null)
  const [cellPickerOpen, setCellPickerOpen] = useState(false)
  const [cellPickerWhich, setCellPickerWhich] = useState<'primary' | 'secondary'>('primary')
  const cellEditorRef = useRef<HTMLElement | null>(null)

  const changedEntries = draft
    .map((entry, slot) => ({ entry, slot }))
    .filter(
      ({ entry, slot }) =>
        entry.tileId !== entries[slot].tileId ||
        entry.palette !== entries[slot].palette ||
        entry.flipHorizontal !== entries[slot].flipHorizontal ||
        entry.flipVertical !== entries[slot].flipVertical
    )
  const attributesChanged = behavior !== attributes.behavior || layerType !== attributes.layerType
  const changeCount = changedEntries.length + (attributesChanged ? 1 : 0)
  const shared = sharedByMapCount > 1
  const selectedEntry = selectedSlot === null ? null : draft[selectedSlot]

  const edit = (slot: number, patch: Partial<TilemapEntry>): void => {
    setResult(null)
    setDraft((current) => {
      const next = current.map((entry, at) => (at === slot ? { ...entry, ...patch } : entry))
      onDraft(next)
      return next
    })
  }

  const copyLayer = (kind: BlockLayerKind): void => {
    onCopyLayer(kind, copyBlockLayer(draft, kind, metatileId))
  }

  const pasteLayer = (kind: BlockLayerKind): void => {
    const copied = layerClipboard?.[kind]
    if (!copied) return
    setResult(null)
    setDraft((current) => {
      const next = pasteBlockLayer(current, kind, copied)
      onDraft(next)
      return next
    })
    setCellPickerOpen(false)
  }

  const selectSlot = (slot: number): void => {
    setSelectedSlot(slot)
    setCellPickerWhich(draft[slot].tileId < render.tilesInPrimary ? 'primary' : 'secondary')
    setCellPickerOpen(false)
  }

  const reset = (): void => {
    setDraft(entries.map((entry) => ({ ...entry })))
    setBehavior(attributes.behavior)
    setLayerType(attributes.layerType)
    setResult(null)
    setError(null)
    onDraft(null)
  }

  useEffect(() => {
    if (selectedSlot === null) return
    cellEditorRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedSlot])

  const stage = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewTilesetEdit({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          tileset,
          acceptShared,
          edit: {
            target: 'metatile',
            index: local,
            entries: changedEntries.map(({ entry, slot }) => ({
              slot,
              tileId: entry.tileId,
              palette: entry.palette,
              flipHorizontal: entry.flipHorizontal,
              flipVertical: entry.flipVertical
            })),
            ...(attributesChanged ? { behavior, layerType } : {})
          }
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the changes failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!result?.preview) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, result.preview.id)
      setResult(null)
      onDraft(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the edit failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="block-editor">
      <div className="layer-builder-head">
        <div>
          <span className="eyebrow">Build from layers</span>
          <p className="crud-command-note">
            Copy a four-tile layer, choose another block, then paste it. Tile ids, palettes, and
            flips travel together. Click any of the eight cells below to refine it afterward.
          </p>
        </div>
        <div className="layer-clipboard-summary" aria-label="Copied block layers">
          <span>
            Bottom{' '}
            {layerClipboard?.bottom
              ? `0x${layerClipboard.bottom.sourceMetatileId.toString(16).toUpperCase().padStart(3, '0')}`
              : 'empty'}
          </span>
          <span>
            Top{' '}
            {layerClipboard?.top
              ? `0x${layerClipboard.top.sourceMetatileId.toString(16).toUpperCase().padStart(3, '0')}`
              : 'empty'}
          </span>
        </div>
      </div>

      <div className="block-save-bar">
        {shared && !result ? (
          <label className="map-toggle">
            <input
              checked={acceptShared}
              onChange={(event) => setAcceptShared(event.target.checked)}
              type="checkbox"
            />
            Confirm shared tileset · {sharedByMapCount} maps
          </label>
        ) : (
          <span className="overview-datum">
            {result?.preview
              ? `${result.preview.changedByteCount} ${result.preview.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
              : `${changeCount} ${changeCount === 1 ? 'change' : 'changes'}`}
          </span>
        )}
        <div className="block-save-actions">
          {!result?.preview && changeCount > 0 ? (
            <button className="button button--quiet" disabled={busy} onClick={reset} type="button">
              Reset
            </button>
          ) : null}
          {result?.preview ? (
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
              disabled={busy || changeCount === 0 || (shared && !acceptShared)}
              onClick={() => void stage()}
              title={
                changeCount === 0
                  ? 'Change this block before preparing it'
                  : shared && !acceptShared
                    ? 'Confirm the shared tileset in this bar first'
                    : 'Validate and stage this block'
              }
              type="button"
            >
              Prepare
            </button>
          )}
        </div>
      </div>

      {result ? <DiagnosticList diagnostics={result.diagnostics} /> : null}
      {error ? <span className="map-head-problem">{error}</span> : null}

      <div className="tile-slots tile-slots--builder">
        {(['bottom', 'top'] as const).map((kind) => {
          const copied = layerClipboard?.[kind]
          const label = kind === 'bottom' ? 'Bottom layer' : 'Top layer'
          return (
            <TileSlotLayer
              actions={
                <>
                  <button
                    className="button button--quiet"
                    onClick={() => copyLayer(kind)}
                    title={`Copy this block's ${kind} four tiles`}
                    type="button"
                  >
                    Copy
                  </button>
                  <button
                    className="button button--quiet"
                    disabled={!copied}
                    onClick={() => pasteLayer(kind)}
                    title={
                      copied
                        ? `Paste ${kind} layer from block 0x${copied.sourceMetatileId.toString(16).toUpperCase().padStart(3, '0')}`
                        : `Copy a ${kind} layer from another block first`
                    }
                    type="button"
                  >
                    {copied
                      ? `Paste 0x${copied.sourceMetatileId.toString(16).toUpperCase().padStart(3, '0')}`
                      : 'Paste'}
                  </button>
                </>
              }
              entries={draft}
              key={kind}
              label={label}
              onSelect={selectSlot}
              render={render}
              selectedSlot={selectedSlot}
              start={kind === 'bottom' ? 0 : 4}
            />
          )
        })}
      </div>

      {selectedEntry && selectedSlot !== null ? (
        <section className="block-cell-editor" ref={cellEditorRef}>
          <div className="block-cell-editor-head">
            <div>
              <span className="eyebrow">Edit one cell</span>
              <strong>
                {selectedSlot < 4 ? 'Bottom' : 'Top'} · cell {selectedSlot % 4}
              </strong>
            </div>
            <button
              className="button button--quiet"
              onClick={() => setSelectedSlot(null)}
              type="button"
            >
              Done
            </button>
          </div>

          <div className="block-cell-controls">
            <div className="block-cell-preview">
              <SingleTile entry={selectedEntry} render={render} />
            </div>
            <label className="event-field">
              <span className="field-label">Tile</span>
              <input
                max={0x3ff}
                min={0}
                onChange={(event) => edit(selectedSlot, { tileId: Number(event.target.value) })}
                type="number"
                value={selectedEntry.tileId}
              />
            </label>
            <label className="event-field">
              <span className="field-label">Palette</span>
              <select
                onChange={(event) => edit(selectedSlot, { palette: Number(event.target.value) })}
                value={selectedEntry.palette}
              >
                {Array.from({ length: 16 }, (_, palette) => (
                  <option key={palette} value={palette}>
                    Bank {palette}
                  </option>
                ))}
              </select>
            </label>
            <div className="block-cell-flips">
              <button
                aria-pressed={selectedEntry.flipHorizontal}
                className={selectedEntry.flipHorizontal ? 'map-tool map-tool--active' : 'map-tool'}
                onClick={() =>
                  edit(selectedSlot, { flipHorizontal: !selectedEntry.flipHorizontal })
                }
                type="button"
              >
                Flip H
              </button>
              <button
                aria-pressed={selectedEntry.flipVertical}
                className={selectedEntry.flipVertical ? 'map-tool map-tool--active' : 'map-tool'}
                onClick={() => edit(selectedSlot, { flipVertical: !selectedEntry.flipVertical })}
                type="button"
              >
                Flip V
              </button>
            </div>
          </div>

          <button
            className="button button--quiet"
            onClick={() => setCellPickerOpen((current) => !current)}
            type="button"
          >
            {cellPickerOpen ? 'Close tile chooser' : 'Choose tile visually…'}
          </button>

          {cellPickerOpen ? (
            <div className="block-cell-picker">
              <div aria-label="Tile source" className="map-view-tabs" role="tablist">
                {(['primary', 'secondary'] as const).map((candidate) => (
                  <button
                    aria-selected={cellPickerWhich === candidate}
                    className={
                      cellPickerWhich === candidate
                        ? 'map-view-tab map-view-tab--active'
                        : 'map-view-tab'
                    }
                    disabled={candidate === 'secondary' && !render.secondary}
                    key={candidate}
                    onClick={() => setCellPickerWhich(candidate)}
                    role="tab"
                    type="button"
                  >
                    {candidate === 'primary' ? 'Primary tiles' : 'Secondary tiles'}
                  </button>
                ))}
              </div>
              <div className="block-cell-picker-scroll">
                <TileSheet
                  bank={cellPickerWhich === 'primary' ? render.primary : render.secondary}
                  firstTileId={cellPickerWhich === 'primary' ? 0 : render.tilesInPrimary}
                  freeRuns={[]}
                  label={cellPickerWhich === 'primary' ? 'Primary' : 'Secondary'}
                  onSelect={(tileId) => {
                    edit(selectedSlot, { tileId })
                    setCellPickerOpen(false)
                  }}
                  palette={selectedEntry.palette}
                  render={render}
                  selected={selectedEntry.tileId}
                />
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <details className="block-advanced">
        <summary>Advanced · individual tile references</summary>
        <div className="block-entry-rows">
          {draft.map((entry, slot) => (
            <div className="block-entry" key={slot}>
              <span className="overview-datum">{slot < 4 ? `B${slot}` : `T${slot - 4}`}</span>
              <label title="Tile id">
                <input
                  max={0x3ff}
                  min={0}
                  onChange={(event) => edit(slot, { tileId: Number(event.target.value) })}
                  type="number"
                  value={entry.tileId}
                />
              </label>
              <label title="Palette bank">
                <input
                  max={15}
                  min={0}
                  onChange={(event) => edit(slot, { palette: Number(event.target.value) })}
                  type="number"
                  value={entry.palette}
                />
              </label>
              <button
                aria-pressed={entry.flipHorizontal}
                className={entry.flipHorizontal ? 'map-tool map-tool--active' : 'map-tool'}
                onClick={() => edit(slot, { flipHorizontal: !entry.flipHorizontal })}
                title="Flip horizontally"
                type="button"
              >
                H
              </button>
              <button
                aria-pressed={entry.flipVertical}
                className={entry.flipVertical ? 'map-tool map-tool--active' : 'map-tool'}
                onClick={() => edit(slot, { flipVertical: !entry.flipVertical })}
                title="Flip vertically"
                type="button"
              >
                V
              </button>
            </div>
          ))}
        </div>
      </details>

      <label className="event-field">
        <span className="field-label">Behavior</span>
        <select
          onChange={(event) => {
            setResult(null)
            setBehavior(Number(event.target.value))
          }}
          value={behavior}
        >
          {METATILE_BEHAVIOR_NAMES.map((behaviorName, value) => (
            <option key={value} value={value}>
              0x{value.toString(16).toUpperCase().padStart(2, '0')} · {behaviorName}
            </option>
          ))}
        </select>
      </label>

      <label className="event-field">
        <span className="field-label">Layer type</span>
        <select
          onChange={(event) => {
            setResult(null)
            setLayerType(Number(event.target.value))
          }}
          value={layerType}
        >
          {[0, 1, 2].map((value) => (
            <option key={value} value={value}>
              {value} · {layerTypeLabel(value)}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

/**
 * What the validator found.
 *
 * Hardware and format findings block the write; the rest are shown because a
 * legal-but-unusual choice is worth knowing about and not worth refusing.
 */
function DiagnosticList({
  diagnostics
}: {
  readonly diagnostics: readonly TilesetDiagnosticPayload[]
}): React.JSX.Element | null {
  if (diagnostics.length === 0) return null

  return (
    <div className="diagnostic-list">
      {diagnostics.map((diagnostic, index) => (
        <div className={`diagnostic diagnostic--${diagnostic.severity}`} key={index}>
          <div className="diagnostic-head">
            <span className="diagnostic-severity">{diagnostic.severity}</span>
            <span>{diagnostic.message}</span>
          </div>
          <p className="diagnostic-reason">{diagnostic.reason}</p>
          <span className="overview-datum">{diagnostic.where}</span>
        </div>
      ))}
    </div>
  )
}

function layerTypeLabel(layerType: number): string {
  if (layerType === MetatileLayerType.Normal) return 'Normal — middle and top'
  if (layerType === MetatileLayerType.Covered) return 'Covered — player over the top half'
  if (layerType === MetatileLayerType.Split) return 'Split — bottom and top'
  return 'Undocumented'
}

/** One layer's four tile references, in the 2x2 the game arranges them in. */
function TileSlotLayer({
  entries,
  render,
  start,
  label,
  actions,
  selectedSlot,
  onSelect
}: {
  readonly entries: readonly TilemapEntry[]
  readonly render: MapRender
  readonly start: number
  readonly label: string
  readonly actions?: React.ReactNode
  readonly selectedSlot?: number | null
  readonly onSelect?: (slot: number) => void
}): React.JSX.Element {
  return (
    <div className="tile-slot-layer">
      <div className="tile-slot-layer-head">
        <span className="eyebrow">{label}</span>
        {actions ? <div className="tile-slot-layer-actions">{actions}</div> : null}
      </div>
      <div className="tile-slot-rows">
        {entries.slice(start, start + 4).map((entry, offset) => (
          <button
            aria-pressed={selectedSlot === start + offset}
            className={
              selectedSlot === start + offset ? 'tile-slot tile-slot--selected' : 'tile-slot'
            }
            disabled={!onSelect}
            key={start + offset}
            onClick={() => onSelect?.(start + offset)}
            title={onSelect ? `Edit ${label.toLowerCase()} cell ${offset}` : undefined}
            type="button"
          >
            <SingleTile entry={entry} render={render} />
            <span className="tile-slot-detail">
              <span>0x{entry.tileId.toString(16).toUpperCase().padStart(3, '0')}</span>
              <span className="overview-datum">
                pal {entry.palette}
                {entry.flipHorizontal || entry.flipVertical
                  ? ` · ${entry.flipHorizontal ? 'H' : ''}${entry.flipVertical ? 'V' : ''}`
                  : ''}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * One 8x8 tile, drawn with the palette and flips its metatile entry names.
 *
 * Tile ids index the combined sheet: below `tilesInPrimary` they come from the
 * primary tileset, above it from the secondary, re-based to its own blob.
 * Palettes are absolute in both.
 */
function SingleTile({
  entry,
  render
}: {
  readonly entry: {
    tileId: number
    palette: number
    flipHorizontal: boolean
    flipVertical: boolean
  }
  readonly render: MapRender
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    const rgba = renderTile(render, entry.tileId, entry.palette)
    context.clearRect(0, 0, TILE_PIXELS, TILE_PIXELS)
    if (!rgba) return

    context.save()
    // Flips are applied on the canvas rather than in the decode, so the tile
    // bytes stay the tile bytes and only the presentation mirrors.
    context.translate(entry.flipHorizontal ? TILE_PIXELS : 0, entry.flipVertical ? TILE_PIXELS : 0)
    context.scale(entry.flipHorizontal ? -1 : 1, entry.flipVertical ? -1 : 1)

    const scratch = document.createElement('canvas')
    scratch.width = TILE_PIXELS
    scratch.height = TILE_PIXELS
    scratch
      .getContext('2d')
      ?.putImageData(new ImageData(new Uint8ClampedArray(rgba), TILE_PIXELS, TILE_PIXELS), 0, 0)
    context.drawImage(scratch, 0, 0)
    context.restore()
  }, [render, entry.tileId, entry.palette, entry.flipHorizontal, entry.flipVertical])

  return <canvas className="single-tile" height={TILE_PIXELS} ref={canvasRef} width={TILE_PIXELS} />
}

/** Decodes one tile out of whichever bank owns its id. */
function renderTile(render: MapRender, tileId: number, palette: number): Uint8Array | null {
  const isPrimary = tileId < render.tilesInPrimary
  const bank = isPrimary ? render.primary : render.secondary
  if (!bank) return null

  const local = isPrimary ? tileId : tileId - render.tilesInPrimary
  const tiles = fromBase64(bank.tilesBase64)
  const start = local * BYTES_PER_TILE
  if (start + BYTES_PER_TILE > tiles.length) return null

  // Palettes are absolute across both tilesets, so the bank that owns the
  // palette is not necessarily the bank that owns the tile.
  const paletteBank = palette < render.palettesInPrimary ? render.primary : render.secondary
  const palettes = fromBase64((paletteBank ?? bank).palettesBase64)
  const paletteStart = palette * PALETTE_COLORS * 2
  if (paletteStart + PALETTE_COLORS * 2 > palettes.length) return null

  try {
    return decodeTiled4bppRgba(
      tiles.subarray(start, start + BYTES_PER_TILE),
      palettes.subarray(paletteStart, paletteStart + PALETTE_COLORS * 2),
      TILE_PIXELS,
      TILE_PIXELS
    )
  } catch {
    return null
  }
}

/**
 * A metatile composed exactly as the map composes it.
 *
 * `entries` and `palettes` override what the ROM holds, which is what makes the
 * preview live: an unapplied edit is drawn through the same compositor the map
 * canvas uses, so what you see before staging is what the verifier will compare
 * the written bytes against.
 */
function ComposedMetatile({
  render,
  metatileId,
  scale,
  entries,
  palettes
}: {
  readonly render: MapRender
  readonly metatileId: number
  readonly scale: number
  readonly entries?: readonly TilemapEntry[]
  readonly palettes?: Uint16Array
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    const stored = createMetatileReader(render)(metatileId)
    context.clearRect(0, 0, METATILE_PIXELS, METATILE_PIXELS)
    if (!stored) return

    const which = metatileId < render.metatilesInPrimary ? 'primary' : 'secondary'
    const pair = palettes ? pairWithPalettes(render, which, palettes) : tilesetPairOf(render)

    const buffer = new Uint8Array(METATILE_PIXELS * METATILE_PIXELS * 4)
    composeMetatileRgba(
      entries ? { ...stored, entries } : stored,
      pair,
      capacitiesOf(render),
      buffer
    )
    context.putImageData(
      new ImageData(new Uint8ClampedArray(buffer), METATILE_PIXELS, METATILE_PIXELS),
      0,
      0
    )
  }, [render, metatileId, entries, palettes])

  return (
    <canvas
      className="composed-metatile"
      height={METATILE_PIXELS}
      ref={canvasRef}
      style={{ width: METATILE_PIXELS * scale, height: METATILE_PIXELS * scale }}
      width={METATILE_PIXELS}
    />
  )
}

/** The raw 8x8 tiles, both banks, in a palette you choose — and the tile editor. */
function TileSheetPanel({
  render,
  sessionId,
  mapRef,
  onSaved,
  preferredWhich
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly onSaved: () => void
  readonly preferredWhich: 'primary' | 'secondary'
}): React.JSX.Element {
  const [palette, setPalette] = useState(0)
  const [selected, setSelected] = useState<number | null>(null)
  const [which, setWhich] = useState<'primary' | 'secondary'>(
    preferredWhich === 'secondary' && render.secondary ? 'secondary' : 'primary'
  )
  const { capacity, error: capacityError } = useTilesetCapacity(sessionId, mapRef, which, render)
  const bank = which === 'primary' ? render.primary : render.secondary
  const firstTileId = which === 'primary' ? 0 : render.tilesInPrimary
  const firstFree = capacity
    ? [...capacity.freeTileRuns].sort((left, right) => left.start - right.start)[0]?.start
    : undefined
  const freeTileIds = capacity
    ? [...capacity.freeTileRuns]
        .sort((left, right) => left.start - right.start)
        .flatMap((run) => Array.from({ length: run.length }, (_, offset) => run.start + offset))
    : []
  const freePosition = selected === null ? -1 : freeTileIds.indexOf(selected)

  return (
    <>
      <div className="tile-sheet-toolbar">
        <div aria-label="Tileset half" className="map-view-tabs" role="tablist">
          {(['primary', 'secondary'] as const).map((candidate) => (
            <button
              aria-selected={which === candidate}
              className={which === candidate ? 'map-view-tab map-view-tab--active' : 'map-view-tab'}
              disabled={candidate === 'secondary' && !render.secondary}
              key={candidate}
              onClick={() => {
                setWhich(candidate)
                setSelected(null)
              }}
              role="tab"
              type="button"
            >
              {candidate === 'primary' ? 'Primary' : 'Secondary'}
            </button>
          ))}
        </div>
        <button
          className="button button--quiet"
          disabled={firstFree === undefined}
          onClick={() => firstFree !== undefined && setSelected(firstFree)}
          type="button"
        >
          Select first free tile
        </button>
      </div>

      <label className="map-toggle">
        Palette
        <input
          max={render.palettesInPrimary + (render.secondary ? 7 : 0) - 1}
          min={0}
          onChange={(event) => setPalette(Number(event.target.value))}
          step={1}
          type="range"
          value={palette}
        />
        <span>{palette}</span>
      </label>

      {selected === null ? (
        <>
          <TileSheet
            bank={bank}
            firstTileId={firstTileId}
            freeRuns={capacity?.freeTileRuns ?? []}
            label={which === 'primary' ? 'Primary' : 'Secondary'}
            onSelect={setSelected}
            palette={palette}
            render={render}
            selected={selected}
          />

          {capacity ? (
            <p className="tile-free-legend">
              <i /> Green slots are proven unused by every metatile in this tileset. Click one, or
              use “Select first free tile.”
            </p>
          ) : capacityError ? (
            <span className="map-head-problem">{capacityError}</span>
          ) : (
            <p className="crud-command-note">Checking which tiles are unused…</p>
          )}

          <p className="crud-command-note">
            Click a tile to replace or draw on it. Tile ids are absolute across the pair; the
            secondary starts at {render.tilesInPrimary}.
          </p>
        </>
      ) : (
        <>
          <div className="tile-detail-nav">
            <button
              className="button button--quiet"
              onClick={() => setSelected(null)}
              type="button"
            >
              ← Tile sheet
            </button>
            <span className="overview-datum">
              {freePosition >= 0
                ? `Free tile ${freePosition + 1} of ${freeTileIds.length}`
                : 'Referenced tile'}
            </span>
            <div>
              <button
                className="button button--quiet"
                disabled={freePosition <= 0}
                onClick={() => setSelected(freeTileIds[freePosition - 1])}
                title="Previous proven-unused tile"
                type="button"
              >
                ← Free
              </button>
              <button
                className="button button--quiet"
                disabled={freePosition < 0 || freePosition + 1 >= freeTileIds.length}
                onClick={() => setSelected(freeTileIds[freePosition + 1])}
                title="Next proven-unused tile"
                type="button"
              >
                Free →
              </button>
            </div>
          </div>
          <TilePixelEditor
            key={selected}
            mapRef={mapRef}
            onSaved={onSaved}
            paletteBank={palette}
            render={render}
            sessionId={sessionId}
            tileId={selected}
            tileIsSpare={capacity ? isTileSpare(capacity, selected) : null}
          />
        </>
      )}
    </>
  )
}

function TileSheet({
  bank,
  render,
  palette,
  label,
  firstTileId,
  selected,
  freeRuns,
  onSelect
}: {
  readonly bank: TilesetPayload | null
  readonly render: MapRender
  readonly palette: number
  readonly label: string
  /** The absolute id of this bank's tile 0. */
  readonly firstTileId: number
  readonly selected: number | null
  readonly freeRuns: readonly { readonly start: number; readonly length: number }[]
  readonly onSelect: (tileId: number) => void
}): React.JSX.Element | null {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const tileCount = bank ? Math.floor(fromBase64(bank.tilesBase64).length / BYTES_PER_TILE) : 0
  const rows = Math.ceil(tileCount / SHEET_COLUMNS)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !bank || tileCount === 0) return
    const context = canvas.getContext('2d')
    if (!context) return

    const tiles = fromBase64(bank.tilesBase64)
    const paletteBank = palette < render.palettesInPrimary ? render.primary : render.secondary
    const palettes = fromBase64((paletteBank ?? bank).palettesBase64)
    const paletteStart = palette * PALETTE_COLORS * 2

    const width = SHEET_COLUMNS * TILE_PIXELS
    const height = rows * TILE_PIXELS

    // The decoder lays tiles row-major, so a full sheet decodes in one call.
    // The blob is padded to a whole row because it demands an exact size.
    const padded = new Uint8Array((width * height) / 2)
    padded.set(tiles.subarray(0, Math.min(tiles.length, padded.length)))

    let rgba: Uint8Array
    try {
      rgba = decodeTiled4bppRgba(
        padded,
        palettes.subarray(paletteStart, paletteStart + PALETTE_COLORS * 2),
        width,
        height
      )
    } catch {
      return
    }

    canvas.width = width
    canvas.height = height
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)

    context.fillStyle = 'rgba(76, 220, 184, 0.2)'
    context.strokeStyle = 'rgba(112, 255, 218, 0.88)'
    context.lineWidth = 1
    for (const run of freeRuns) {
      const from = Math.max(run.start, firstTileId)
      const to = Math.min(run.start + run.length, firstTileId + tileCount)
      for (let tileId = from; tileId < to; tileId += 1) {
        const local = tileId - firstTileId
        const x = (local % SHEET_COLUMNS) * TILE_PIXELS
        const y = Math.floor(local / SHEET_COLUMNS) * TILE_PIXELS
        context.fillRect(x, y, TILE_PIXELS, TILE_PIXELS)
        context.strokeRect(x + 0.5, y + 0.5, TILE_PIXELS - 1, TILE_PIXELS - 1)
      }
    }

    if (selected === null) return
    const local = selected - firstTileId
    if (local < 0 || local >= tileCount) return

    context.strokeStyle = '#ffffff'
    context.lineWidth = 1
    context.strokeRect(
      (local % SHEET_COLUMNS) * TILE_PIXELS + 0.5,
      Math.floor(local / SHEET_COLUMNS) * TILE_PIXELS + 0.5,
      TILE_PIXELS - 1,
      TILE_PIXELS - 1
    )
  }, [bank, palette, rows, tileCount, render, selected, firstTileId, freeRuns])

  if (!bank || tileCount === 0) return null

  return (
    <div className="tile-sheet">
      <div className="tile-sheet-head">
        <span className="eyebrow">{label}</span>
        <span className="overview-datum">
          {tileCount} tiles · 0x{bank.address.toString(16).toUpperCase()}
          {bank.isCompressed ? ' · LZ77' : ''}
        </span>
      </div>
      <canvas
        className="tile-sheet-canvas"
        onClick={(event) => {
          const canvas = canvasRef.current
          if (!canvas) return
          const bounds = canvas.getBoundingClientRect()
          const column = Math.floor(((event.clientX - bounds.left) / bounds.width) * SHEET_COLUMNS)
          const row = Math.floor(((event.clientY - bounds.top) / bounds.height) * rows)
          const local = row * SHEET_COLUMNS + column
          if (local >= 0 && local < tileCount) onSelect(firstTileId + local)
        }}
        ref={canvasRef}
        style={{ width: SHEET_COLUMNS * TILE_PIXELS * 3, height: rows * TILE_PIXELS * 3 }}
      />
    </div>
  )
}

/**
 * Both tilesets' palettes, and the editor for one colour of them.
 *
 * Palette memory is indexed absolutely across the pair, so the banks below the
 * split come from the primary and the rest from the secondary — which also
 * decides which tileset a colour edit is written to.
 */
function PalettePanel({
  render,
  sessionId,
  mapRef,
  onSaved
}: {
  readonly render: MapRender
  readonly sessionId: string
  readonly mapRef: { readonly group: number; readonly number: number }
  readonly onSaved: () => void
}): React.JSX.Element {
  const stored = useMemo(() => {
    const banks = new Uint16Array(16 * PALETTE_COLORS)
    const primary = render.primary ? fromBase64(render.primary.palettesBase64) : null
    const secondary = render.secondary ? fromBase64(render.secondary.palettesBase64) : null

    for (let bank = 0; bank < 16; bank += 1) {
      const source = bank < render.palettesInPrimary ? primary : secondary
      for (let index = 0; index < PALETTE_COLORS; index += 1) {
        const at = (bank * PALETTE_COLORS + index) * 2
        if (!source || at + 1 >= source.length) continue
        banks[bank * PALETTE_COLORS + index] = source[at] | (source[at + 1] << 8)
      }
    }
    return banks
  }, [render])

  const [selected, setSelected] = useState<PaletteSlot | null>(null)
  const [draft, setDraft] = useState<Uint16Array | null>(null)
  const [result, setResult] = useState<TilesetEditResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptShared, setAcceptShared] = useState(false)

  // A fresh render means the ROM moved underneath; the draft is stale.
  const [seen, setSeen] = useState(render)
  if (seen !== render) {
    setSeen(render)
    setDraft(null)
    setResult(null)
  }

  const colors = draft ?? stored
  const which: 'primary' | 'secondary' =
    selected && selected.bank >= render.palettesInPrimary ? 'secondary' : 'primary'
  const bank = which === 'primary' ? render.primary : render.secondary
  const shared = (bank?.sharedByMapCount ?? 0) > 1
  const changed = draft !== null && stored.some((color, index) => color !== draft[index])

  const setColor = (slot: PaletteSlot, color: number): void => {
    setResult(null)
    const next = Uint16Array.from(colors)
    next[slot.bank * PALETTE_COLORS + slot.index] = color
    setDraft(next)
  }

  const stage = async (): Promise<void> => {
    if (!selected || !draft) return
    setBusy(true)
    setError(null)
    try {
      setResult(
        await requireStudioApi().previewTilesetEdit({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          tileset: which,
          acceptShared,
          edit: {
            target: 'colour',
            paletteBank: selected.bank,
            index: selected.index,
            color: draft[selected.bank * PALETTE_COLORS + selected.index]
          }
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the colour change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!result?.preview) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, result.preview.id)
      setResult(null)
      setDraft(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the colour failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PaletteEditor
        bankLabel={(value) =>
          value < render.palettesInPrimary ? 'Primary tileset' : 'Secondary tileset'
        }
        colors={colors}
        colorsPerBank={PALETTE_COLORS}
        onChange={setColor}
        onSelect={setSelected}
        selected={selected}
      />

      {selected ? (
        <>
          <span className="eyebrow">
            Bank {selected.bank} colour {selected.index} · {which} tileset
          </span>
          <ColorPicker
            color={colors[selected.bank * PALETTE_COLORS + selected.index]}
            onChange={(color) => setColor(selected, color)}
          />

          {shared && !result ? (
            <label className="map-toggle">
              <input
                checked={acceptShared}
                onChange={(event) => setAcceptShared(event.target.checked)}
                type="checkbox"
              />
              {bank?.sharedByMapCount} maps load this tileset — change all of them
            </label>
          ) : null}

          {result ? <DiagnosticList diagnostics={result.diagnostics} /> : null}
          {error ? <span className="map-head-problem">{error}</span> : null}

          <div className="event-editor-actions">
            <span className="overview-datum">
              {result?.preview
                ? `${result.preview.changedByteCount} ${result.preview.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
                : ''}
            </span>
            {result?.preview ? (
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
                disabled={busy || !changed || (shared && !acceptShared)}
                onClick={() => void stage()}
                type="button"
              >
                Prepare
              </button>
            )}
            {draft ? (
              <button
                className="button button--quiet"
                disabled={busy}
                onClick={() => {
                  setDraft(null)
                  setResult(null)
                }}
                type="button"
              >
                Discard
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <p className="crud-command-note">Pick a colour to edit it.</p>
      )}

      <p className="crud-command-note">
        Banks 0–{render.palettesInPrimary - 1} come from the primary tileset and the rest from the
        secondary, indexed absolutely in both. Colour index 0 of every bank is drawn as transparent
        on a metatile’s top layer, and as a real colour on its bottom layer.
      </p>
    </>
  )
}
