import type { RegionMapPayload } from '@gen3/contracts'
import { composeTilemap8bppRgba } from '@gen3/gba-graphics/tiles'
import { ChoiceField } from './ChoiceField'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { fromBase64 } from './payload'
import { requireStudioApi } from '../studio-api'
import { readRegionMapCached } from './region-cache'

const TILE = 8
/** The GBA screen is 30×20 tiles; the artwork lives inside that window. */
const SCREEN_TILES_WIDE = 30
const SCREEN_TILES_TALL = 20

/**
 * Where the open map sits on the region map.
 *
 * A map header names a MAPSEC, and the region grid says which cells that MAPSEC
 * owns. Between them they answer the question the map tree cannot: *where in
 * Hoenn is this?* Interiors and dungeons frequently name a MAPSEC that the grid
 * never places, and saying so is more useful than drawing nothing.
 */
export function RegionLocator({
  sessionId,
  sectionId,
  sectionName,
  sections,
  onPickSection,
  onEditPlacement,
  onSaved
}: {
  readonly sessionId: string
  readonly sectionId: number
  readonly sectionName: string
  /** Every section this ROM has, named and numbered. */
  readonly sections: readonly { readonly value: number; readonly label: string }[]
  /** Repoints this map at another section. Absent where that is not offered. */
  readonly onPickSection?: (sectionId: number) => void
  /**
   * Jumps to the Region Map workspace with this section armed for painting.
   * Absent where there is no other editor to switch to.
   */
  readonly onEditPlacement?: (sectionId: number) => void
  /** Re-read the map, because renaming a place changes its summary. */
  readonly onSaved: () => void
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

  /** The cells the grid assigns to this map's section. */
  const cells = useMemo(() => {
    const layout = payload?.layout
    if (!layout) return []

    const grid = fromBase64(layout.gridBase64)
    const found: { x: number; y: number }[] = []
    for (let y = 0; y < layout.height; y += 1) {
      for (let x = 0; x < layout.width; x += 1) {
        if (grid[y * layout.width + x] === sectionId) found.push({ x, y })
      }
    }
    return found
  }, [payload, sectionId])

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

    if (artwork) {
      // Dimmed, because the point of this panel is the marker rather than the
      // artwork; the region map workspace is where the artwork is the subject.
      context.globalAlpha = 0.55
      context.drawImage(artwork, 0, 0, width, height, 0, 0, width, height)
      context.globalAlpha = 1
    }

    if (!layout || cells.length === 0) return

    const originX = layout.cursorOffsetX * TILE
    const originY = layout.cursorOffsetY * TILE

    context.fillStyle = 'rgba(74, 184, 224, 0.55)'
    for (const { x, y } of cells) {
      context.fillRect(originX + x * TILE, originY + y * TILE, TILE, TILE)
    }

    // A ring around the whole section reads at this size where individual cell
    // borders would just be noise.
    const left = Math.min(...cells.map((cell) => cell.x))
    const right = Math.max(...cells.map((cell) => cell.x))
    const top = Math.min(...cells.map((cell) => cell.y))
    const bottom = Math.max(...cells.map((cell) => cell.y))

    context.strokeStyle = '#ffffff'
    context.lineWidth = 1
    context.strokeRect(
      originX + left * TILE - 0.5,
      originY + top * TILE - 0.5,
      (right - left + 1) * TILE + 1,
      (bottom - top + 1) * TILE + 1
    )
  }, [artwork, payload, cells])

  if (error) return <p className="map-note map-note--error">{error}</p>
  if (!payload) return <p className="crud-command-note">Reading the region map…</p>
  if (payload.status !== 'ready') {
    return <p className="crud-command-note">{payload.reason}</p>
  }

  return (
    <div className="region-locator">
      <canvas className="region-locator-canvas" ref={canvasRef} />
      <div className="region-locator-caption">
        <strong>{sectionName || `Section ${sectionId}`}</strong>
        <span className="overview-datum">
          MAPSEC {sectionId} · 0x{sectionId.toString(16).toUpperCase()}
        </span>
      </div>

      {/* Two different acts, deliberately side by side: point this map at a
          different place, or change what this place is called. Only rename was
          offered before, so the way to fix "this room says Littleroot Town" was
          to rename Littleroot Town — in every map that shares it. */}
      {/* The one control that says which place this map is in. The Properties
          grid used to carry a second copy of the same field, so two controls
          wrote the same byte and neither was the authority — and being a plain
          select, this one could not show a section id no catalogue names.
          ChoiceField can: it searches 213 sections by name and keeps the raw
          number editable underneath, which is the escape hatch a hack needs. */}
      {onPickSection ? (
        <label className="event-field">
          <span className="field-label">This map is in</span>
          <ChoiceField
            choices={sections}
            // This control writes as soon as it has an answer, so a typed
            // number is an answer when it settles, not at every keystroke.
            commit="settled"
            fieldKey="region section"
            maximum={0xff}
            minimum={0}
            onChange={onPickSection}
            value={sectionId}
          />
        </label>
      ) : null}

      {/* Keyed on the section and its current name, so opening another map —
          or finishing a rename — starts the box from what is actually there
          rather than syncing a draft in an effect. */}
      <RenamePlace
        key={`${sectionId}:${sectionName}`}
        onSaved={onSaved}
        sectionId={sectionId}
        sectionName={sectionName}
        sessionId={sessionId}
      />

      {cells.length === 0 ? (
        <p className="crud-command-note">
          This section is not placed on the region map. This is normal for many interiors and
          dungeons.
        </p>
      ) : (
        <p className="crud-command-note">
          {cells.length} grid cell{cells.length === 1 ? '' : 's'} on the region map.
        </p>
      )}

      {/* The cells above are a preview; moving them means painting the region
          grid, and that editor is a workspace of its own. Arriving with the
          section already armed is the whole value of the shortcut. */}
      {onEditPlacement ? (
        <button
          className="button button--quiet"
          onClick={() => onEditPlacement(sectionId)}
          title="Open the Region Map workspace with this section armed for painting"
          type="button"
        >
          {cells.length === 0 ? 'Place on the region map' : 'Edit placement on the region map'}
        </button>
      ) : null}
    </div>
  )
}

/**
 * Renaming a place.
 *
 * The name lives behind a pointer several sections can share — eleven of them
 * share the word UNDERWATER in an untouched Emerald — so the interesting part
 * of this control is not the text box. It is what happens when the operation
 * comes back and says the name was shared: only then is there a choice to make,
 * and only then is one offered.
 */
function RenamePlace({
  sectionId,
  sectionName,
  sessionId,
  onSaved
}: {
  readonly sectionId: number
  readonly sectionName: string
  readonly sessionId: string
  readonly onSaved: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(sectionName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  /** Set after a rename that turned out to share its name with other places. */
  const [shared, setShared] = useState<{ count: number; name: string } | null>(null)

  const rename = async (scope: 'this-one' | 'all-sharing', text: string = draft): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const preview = await requireStudioApi().previewRegionSectionRename({
        sessionId,
        sectionId,
        name: text,
        scope
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'That cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      const others = preview.sharedWith.length - 1
      setShared(scope === 'this-one' && others > 0 ? { count: others, name: text } : null)
      setNote(
        [
          scope === 'all-sharing' && others > 0
            ? `Renamed here and in ${others} other place${others === 1 ? '' : 's'}.`
            : others > 0
              ? `Renamed here only; ${others} other place${others === 1 ? '' : 's'} kept the old name.`
              : 'Renamed.',
          preview.longerThanVanilla
            ? 'Longer than any name the game ships, so it may be clipped on the region map.'
            : ''
        ]
          .filter(Boolean)
          .join(' ')
      )
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Renaming the place failed.')
    } finally {
      setBusy(false)
    }
  }

  const changed = draft.trim().length > 0 && draft !== sectionName

  return (
    <div className="rename-place">
      <label className="event-field">
        <span className="field-label">Name</span>
        <input
          maxLength={64}
          onChange={(input) => {
            setDraft(input.target.value)
            setNote(null)
          }}
          value={draft}
        />
      </label>

      <div className="rename-place-actions">
        <button
          className="button button--quiet"
          disabled={!changed || busy}
          onClick={() => void rename('this-one')}
          title="Rename this place. Any other place sharing the name keeps it."
          type="button"
        >
          {busy ? 'Renaming…' : 'Rename'}
        </button>
        {/* Offered after the fact, not before: 197 of Emerald's 213 names
            belong to one place each, so asking everybody to choose serves the
            few and puzzles the many. The rename happens, and only if the name
            turned out to be shared is the second question worth asking. */}
        {shared ? (
          <button
            className="button button--quiet"
            disabled={busy}
            onClick={() => void rename('all-sharing', shared.name)}
            type="button"
          >
            Rename the other {shared.count === 1 ? 'one' : shared.count} too
          </button>
        ) : null}
      </div>

      {error ? <span className="map-head-problem">{error}</span> : null}
      {note ? <p className="map-note">{note}</p> : null}
    </div>
  )
}
