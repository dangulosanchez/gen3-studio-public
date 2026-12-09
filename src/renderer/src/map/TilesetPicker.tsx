import type { MapTilesetChangePreview, TilesetCatalogEntry } from '@gen3/contracts'
import React, { useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * Changing which tilesets a map draws with.
 *
 * The two hard parts are naming and consequence, and neither is about the write
 * — the write is eight bytes over a layout record that does not move.
 *
 * **Naming.** A Gen 3 ROM holds no tileset names, so the only truthful label is
 * a map that already uses it: *Petalburg City's*. Emerald has 3 primaries and
 * 68 secondaries, which is why the secondary list is searchable and the primary
 * list is three radio-shaped rows.
 *
 * **Consequence.** Metatile ids do not move when a tileset changes; only the
 * art behind them does. So the entire map is redrawn — that is the intent —
 * and the single thing that can *break* is an id the new tileset is too short
 * to reach, which renders as nothing at all. That count is shown before the
 * change is applied, with somewhere to go and look, because "48 cells would
 * have no art" is a decision and "are you sure?" is not.
 */
export function TilesetPicker({
  mapRef,
  sessionId,
  currentPrimary,
  currentSecondary,
  sharedBy,
  onSaved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  /** Catalog keys, not addresses — a project's tilesets have none. */
  readonly currentPrimary: string
  readonly currentSecondary: string
  /** Maps on this layout. Tilesets belong to the layout, so all of them move. */
  readonly sharedBy: number
  readonly onSaved: () => void
}): React.JSX.Element {
  const api = requireStudioApi()
  const [catalog, setCatalog] = useState<{
    primary: TilesetCatalogEntry[]
    secondary: TilesetCatalogEntry[]
  } | null>(null)
  const [primary, setPrimary] = useState(currentPrimary)
  const [secondary, setSecondary] = useState(currentSecondary)
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState<MapTilesetChangePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void api
      .listTilesets({ sessionId })
      .then((result) => {
        if (live) setCatalog({ primary: [...result.primary], secondary: [...result.secondary] })
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
    }
  }, [api, sessionId])

  // Opening another map does not reset this state — the component is keyed on
  // the map and its two tilesets in `LayoutPanel`, so React remounts it and
  // the initial state above is the reset. Doing it in an effect instead would
  // render one frame of the previous map's choices.

  const changed = primary !== currentPrimary || secondary !== currentSecondary

  const secondaries = useMemo(() => {
    const all = catalog?.secondary ?? []
    const needle = search.trim().toLocaleLowerCase()
    if (!needle) return all
    return all.filter(
      (entry) =>
        entry.usedByName.toLocaleLowerCase().includes(needle) ||
        entry.usedByLabel.includes(needle) ||
        entry.symbol.toLocaleLowerCase().includes(needle) ||
        entry.key.toLocaleLowerCase().includes(needle.replace(/^0x/u, ''))
    )
  }, [catalog, search])

  async function describe(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await api.previewMapTilesetChange({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          primary: primary === currentPrimary ? undefined : primary,
          secondary: secondary === currentSecondary ? undefined : secondary,
          acceptShared: sharedBy > 1
        })
      )
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function apply(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await api.applyChangeSet(sessionId, preview!.id)
      setPreview(null)
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  if (error && !catalog) return <p className="map-note map-note--error">{error}</p>
  if (!catalog) return <p className="crud-command-note">Reading the tilesets in this ROM…</p>

  return (
    <div className="tileset-picker">
      <span className="eyebrow">Draw this map with different tilesets</span>

      <p className="crud-command-note">
        Every cell keeps the metatile it has; only the art behind it changes. Tilesets belong to the{' '}
        <strong>layout</strong>, so{' '}
        {sharedBy > 1
          ? `all ${sharedBy} maps sharing this layout are re-tiled together — detach first to change only this one.`
          : 'this map is the only one affected.'}
      </p>

      <span className="field-label">Primary</span>
      <div className="tileset-options">
        {catalog.primary.map((entry) => (
          <TilesetOption
            entry={entry}
            key={entry.key}
            onPick={() => {
              setPrimary(entry.key)
              setPreview(null)
            }}
            selected={entry.key === primary}
            wasCurrent={entry.key === currentPrimary}
          />
        ))}
      </div>

      <span className="field-label">Secondary</span>
      <label className="entity-search">
        <span>⌕</span>
        <input
          onChange={(event) => setSearch(event.target.value)}
          placeholder={`Search ${catalog.secondary.length} tilesets by the map that uses them`}
          value={search}
        />
      </label>
      <div className="tileset-options tileset-options--tall">
        {secondaries.map((entry) => (
          <TilesetOption
            entry={entry}
            key={entry.key}
            onPick={() => {
              setSecondary(entry.key)
              setPreview(null)
            }}
            selected={entry.key === secondary}
            wasCurrent={entry.key === currentSecondary}
          />
        ))}
        {secondaries.length === 0 ? (
          <p className="crud-command-note">
            No tileset matches <strong>{search.trim()}</strong>.
          </p>
        ) : null}
      </div>

      {error ? <span className="map-head-problem">{error}</span> : null}
      {preview ? <SwapImpact preview={preview} /> : null}

      <div className="event-editor-actions">
        <span className="overview-datum">
          {preview
            ? `${preview.changedByteCount} ${preview.changedByteCount === 1 ? 'byte' : 'bytes'} ready`
            : ''}
        </span>
        {preview ? (
          <button
            className="button button--primary"
            disabled={busy}
            onClick={() => void apply()}
            type="button"
          >
            Re-tile
          </button>
        ) : (
          <button
            className="button button--primary"
            disabled={busy || !changed}
            onClick={() => void describe()}
            type="button"
          >
            Preview
          </button>
        )}
      </div>
    </div>
  )
}

/** One tileset, named by a map rather than by an address nobody remembers. */
function TilesetOption({
  entry,
  selected,
  wasCurrent,
  onPick
}: {
  readonly entry: TilesetCatalogEntry
  readonly selected: boolean
  readonly wasCurrent: boolean
  readonly onPick: () => void
}): React.JSX.Element {
  return (
    <button
      aria-pressed={selected}
      className={selected ? 'tileset-option tileset-option--selected' : 'tileset-option'}
      onClick={onPick}
      type="button"
    >
      <span className="tileset-option-name">
        {entry.usedByName || `Tileset ${entry.usedByLabel}`}
        {wasCurrent ? <span className="tileset-option-current">in use</span> : null}
      </span>
      <span className="overview-datum">
        {entry.usedByLabel} · {entry.metatileCount} blocks ·{' '}
        {entry.mapCount === 1 ? '1 map' : `${entry.mapCount} maps`} ·{' '}
        {/* A project names its tilesets; a ROM only has the address. Show
            whichever the document actually has rather than a placeholder. */}
        {entry.symbol || `0x${(entry.address ?? 0).toString(16).toUpperCase()}`}
      </span>
    </button>
  )
}

/**
 * What the change would actually do to this map.
 *
 * Leads with the count that can go wrong, and stays silent about it when it is
 * zero rather than printing a reassuring nothing.
 */
function SwapImpact({ preview }: { readonly preview: MapTilesetChangePreview }): React.JSX.Element {
  const { analysis, borderAnalysis } = preview
  const borderLost = borderAnalysis?.unavailableCells ?? 0

  return (
    <div className="tileset-impact">
      <div className="field-grid">
        <div className="field-blueprint">
          <span className="field-label">Cells redrawn</span>
          <span className="input-preview">{analysis.cells.toLocaleString()}</span>
        </div>
        <div className="field-blueprint">
          <span className="field-label">From the secondary</span>
          <span className="input-preview">
            {analysis.secondaryCells.toLocaleString()} (
            {analysis.cells === 0
              ? 0
              : Math.round((analysis.secondaryCells / analysis.cells) * 100)}
            %)
          </span>
        </div>
        <div className="field-blueprint">
          <span className="field-label">Maps affected</span>
          <span className="input-preview">{preview.affectedMaps.length}</span>
        </div>
      </div>

      {preview.affectedMaps.length > 1 ? (
        <p className="crud-command-note">
          {preview.affectedMaps.map((map) => map.name || `${map.group}.${map.number}`).join(', ')}
        </p>
      ) : null}

      {analysis.unavailableCells > 0 || borderLost > 0 ? (
        <div className="tileset-impact-loss">
          <strong>
            {(analysis.unavailableCells + borderLost).toLocaleString()} cells would have no art.
          </strong>
          <p className="crud-command-note">
            These cells use blocks the new tileset is too short to reach. They render as nothing —
            not as different scenery. Repaint them, or pick a tileset with more blocks.
          </p>
          <ul className="tileset-missing">
            {analysis.unavailable.slice(0, 6).map((entry) => (
              <li key={entry.metatileId}>
                Block {entry.metatileId} — {entry.cells.toLocaleString()}{' '}
                {entry.cells === 1 ? 'cell' : 'cells'}, first at ({entry.firstX}, {entry.firstY})
              </li>
            ))}
            {analysis.unavailable.length > 6 ? (
              <li className="crud-command-note">
                and {analysis.unavailable.length - 6} more blocks
              </li>
            ) : null}
            {borderLost > 0 ? <li>The border block loses {borderLost} of its cells</li> : null}
          </ul>
        </div>
      ) : (
        <p className="crud-command-note">
          Every block this map paints exists in the new tilesets. Nothing will render as a hole.
        </p>
      )}
    </div>
  )
}
