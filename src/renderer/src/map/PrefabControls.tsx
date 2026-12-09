import type { BuildingTemplatePayload, MapPrefab, MapRender } from '@gen3/contracts'
import { composeMetatileRgba, decodeMapCell, METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { capacitiesOf, createMetatileReader, tilesetPairOf } from './payload'
import type { PaintPattern } from './tools'

/**
 * Prefabs: a painted rectangle, kept and stamped again by name.
 *
 * Entirely a project-side feature — no ROM bytes are involved. A prefab is
 * exactly the `PaintPattern` the brush already stamps, stored beside the ROM in
 * the same sidecar that holds flag and variable names, so it survives closing
 * the app and a `Save As`.
 *
 * **Metatile ids are only meaningful under the tileset pair they were lifted
 * from.** A prefab stamped onto a map loading different tilesets produces
 * furniture made of cave wall. The pair is recorded and a mismatch is reported;
 * it is not refused, because sharing one half of a pair is common and somebody
 * who knows their hack may well mean it.
 */

/** Saves whatever the map clipboard is holding, under a name. */
export function SavePrefabButton({
  clipboard,
  primaryTileset,
  secondaryTileset,
  sessionId,
  onSaved
}: {
  readonly clipboard: PaintPattern
  readonly primaryTileset: number
  readonly secondaryTileset: number
  readonly sessionId: string
  /** Tells the strip beside it to re-read, so the new prefab appears at once. */
  readonly onSaved: () => void
}): React.JSX.Element {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setError(null)
    try {
      await requireStudioApi().savePrefab({
        sessionId,
        name: name.trim(),
        prefab: {
          name: name.trim(),
          width: clipboard.width,
          height: clipboard.height,
          cells: clipboard.cells.map((cell) => ({ ...cell })),
          primaryTileset,
          secondaryTileset
        }
      })
      setSaved(name.trim())
      setNaming(false)
      setName('')
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Saving the prefab failed.')
    }
  }

  if (!naming) {
    return (
      <span className="prefab-save">
        <button
          className="button button--quiet"
          onClick={() => {
            setNaming(true)
            setSaved(null)
          }}
          title="Keep this region as a prefab you can stamp on any map"
          type="button"
        >
          Save as prefab
        </button>
        {saved ? <span className="overview-datum">Saved “{saved}”</span> : null}
      </span>
    )
  }

  return (
    <span className="prefab-save">
      <input
        autoFocus
        maxLength={60}
        onChange={(input) => setName(input.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && name.trim()) void save()
          if (event.key === 'Escape') setNaming(false)
        }}
        placeholder="Name this prefab"
        value={name}
      />
      <button
        className="button button--quiet"
        disabled={!name.trim()}
        onClick={() => void save()}
        type="button"
      >
        Save
      </button>
      <button className="button button--quiet" onClick={() => setNaming(false)} type="button">
        Cancel
      </button>
      {error ? <span className="map-head-problem">{error}</span> : null}
    </span>
  )
}

/**
 * The saved prefabs, ready to stamp.
 *
 * Lives beside the recents strip in the palette, because "the thing I built
 * earlier" and "the block I just used" are the same kind of reach.
 */
export function PrefabStrip({
  sessionId,
  primaryTileset,
  secondaryTileset,
  onStamp
}: {
  readonly sessionId: string
  readonly primaryTileset: number
  readonly secondaryTileset: number
  readonly onStamp: (prefab: MapPrefab) => void
}): React.JSX.Element | null {
  const [prefabs, setPrefabs] = useState<readonly MapPrefab[]>([])

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readPrefabs(sessionId)
      .then((found) => {
        if (!canceled) setPrefabs(found)
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [sessionId])

  if (prefabs.length === 0) return null

  const remove = async (name: string): Promise<void> => {
    const left = await requireStudioApi().savePrefab({ sessionId, name, prefab: null })
    setPrefabs(left)
  }

  return (
    <div className="prefab-strip">
      <span
        className="eyebrow"
        title="Rectangles you saved earlier. Click one to load it into the brush."
      >
        Prefabs
      </span>
      <div className="prefab-chips">
        {prefabs.map((prefab) => {
          // Same ids, different tilesets, different picture. Said rather than
          // prevented: half-shared pairs are normal and sometimes intended.
          const elsewhere =
            prefab.primaryTileset !== primaryTileset || prefab.secondaryTileset !== secondaryTileset

          return (
            <span className="prefab-chip" key={prefab.name}>
              <button
                className={elsewhere ? 'button button--quiet is-elsewhere' : 'button button--quiet'}
                onClick={() => onStamp(prefab)}
                title={
                  elsewhere
                    ? `${prefab.width}×${prefab.height}, saved under different tilesets — the blocks will not look the same here`
                    : `${prefab.width}×${prefab.height}, load into the brush`
                }
                type="button"
              >
                {prefab.name}
                <em className="prefab-size">
                  {prefab.width}×{prefab.height}
                </em>
              </button>
              <button
                aria-label={`Forget ${prefab.name}`}
                className="button button--quiet prefab-forget"
                onClick={() => void remove(prefab.name)}
                title={`Forget "${prefab.name}"`}
                type="button"
              >
                ✕
              </button>
            </span>
          )
        })}
      </div>
    </div>
  )
}

/**
 * The buildings this map's tilesets can draw, learned from the document's own
 * doors (`readBuildingCatalogue`). Holding one is holding a stamp; placing it
 * clears the ground, lays a path to the door and wires the warp — and, with
 * "Make interior", a private copy of the inside whose way out leads back.
 */
export function BuildingStrip({
  sessionId,
  group,
  number,
  render,
  held,
  onHold
}: {
  readonly sessionId: string
  readonly group: number
  readonly number: number
  readonly render: MapRender
  readonly held: PaintPattern | null
  readonly onHold: (pattern: PaintPattern | null) => void
}): React.JSX.Element | null {
  const [buildings, setBuildings] = useState<readonly BuildingTemplatePayload[]>([])
  const [makeInterior, setMakeInterior] = useState(true)
  // A renderer built ahead of its main process shows nothing rather than failing.
  const available = typeof requireStudioApi().readBuildingCatalogue === 'function'

  // Re-read with the render, which is re-read after every applied change and
  // every undo: a placement adds a door, an undo takes one away, and the ×N
  // counts are counts of doors.
  useEffect(() => {
    if (!available) return
    let canceled = false
    void requireStudioApi()
      .readBuildingCatalogue(sessionId, group, number)
      .then((found) => {
        if (!canceled) setBuildings(found.buildings)
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [sessionId, group, number, available, render])

  if (buildings.length === 0) return null

  const hold = (building: BuildingTemplatePayload, interior: boolean): void =>
    onHold({
      width: building.width,
      height: building.height,
      cells: building.cells.map((raw) => (raw < 0 ? {} : decodeMapCell(raw))),
      building: { key: building.key, name: building.name, makeInterior: interior }
    })

  return (
    <div className="prefab-strip building-strip">
      <span
        className="eyebrow"
        title="Buildings this document already draws with these tilesets, found from their doors. Click one, then click the map: the ground is cleared, a path runs to the door, and the warp is wired. One undo takes it all back."
      >
        Buildings
      </span>
      <label className="building-interior">
        <input
          checked={makeInterior}
          onChange={(event) => {
            setMakeInterior(event.target.checked)
            const holding = held?.building
            const building = buildings.find((b) => b.key === holding?.key)
            if (building) hold(building, event.target.checked)
          }}
          type="checkbox"
        />
        Make interior
      </label>
      <div className="prefab-chips">
        {buildings.map((building) => (
          <span className="prefab-chip" key={building.key}>
            <button
              className={
                held?.building?.key === building.key
                  ? 'button button--quiet building-chip is-held'
                  : 'button button--quiet building-chip'
              }
              data-building={building.key}
              onClick={() => hold(building, makeInterior)}
              title={
                `${building.width}×${building.height}, drawn ${building.count}× (${building.examples.join(', ')}); ` +
                `the door leads into ${building.interior.name || `map ${building.interior.group}.${building.interior.number}`}` +
                (building.doorAnimates === false
                  ? '. Its door has no animation row for this tileset, so it warps without opening.'
                  : '')
              }
              type="button"
            >
              <BuildingThumbnail building={building} render={render} />
              {building.name}
              <em className="prefab-size">×{building.count}</em>
              {building.doorAnimates === false ? (
                <em className="prefab-size">no door anim</em>
              ) : null}
            </button>
          </span>
        ))}
      </div>
    </div>
  )
}

/** The building as it draws, at one pixel per pixel, so a ROM's unnamed ones can be told apart. */
function BuildingThumbnail({
  building,
  render
}: {
  readonly building: BuildingTemplatePayload
  readonly render: MapRender
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    const width = building.width * METATILE_PIXELS
    const height = building.height * METATILE_PIXELS
    canvas.width = width
    canvas.height = height
    const rgba = new Uint8ClampedArray(width * height * 4)
    const metatileFor = createMetatileReader(render)
    const pair = tilesetPairOf(render)
    const capacities = capacitiesOf(render)
    building.cells.forEach((raw, i) => {
      const metatile = raw < 0 ? null : metatileFor(raw & 0x3ff)
      if (!metatile) return
      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        new Uint8Array(rgba.buffer),
        (i % building.width) * METATILE_PIXELS,
        Math.floor(i / building.width) * METATILE_PIXELS,
        width
      )
    })
    context.putImageData(new ImageData(rgba, width, height), 0, 0)
  }, [building, render])
  return <canvas aria-hidden="true" className="building-thumb" ref={ref} />
}

/**
 * Both halves of prefabs, under the palette.
 *
 * Saving appears only when there is something lifted to save, so the control
 * shows up at the moment somebody has just built the thing they might want
 * again — and is absent the rest of the time.
 */
export function PrefabPanel({
  clipboard,
  onStamp,
  primaryTileset,
  secondaryTileset,
  sessionId,
  group,
  number,
  render
}: {
  readonly clipboard: PaintPattern | null
  readonly onStamp: (pattern: PaintPattern | null) => void
  readonly primaryTileset: number
  readonly secondaryTileset: number
  readonly sessionId: string
  readonly group: number
  readonly number: number
  readonly render: MapRender
}): React.JSX.Element | null {
  const [version, setVersion] = useState(0)

  return (
    <div className="prefab-panel">
      <BuildingStrip
        group={group}
        held={clipboard}
        number={number}
        onHold={onStamp}
        render={render}
        sessionId={sessionId}
      />
      <PrefabStrip
        key={version}
        onStamp={(prefab) =>
          onStamp({
            width: prefab.width,
            height: prefab.height,
            cells: prefab.cells.map((cell) => ({ ...cell }))
          })
        }
        primaryTileset={primaryTileset}
        secondaryTileset={secondaryTileset}
        sessionId={sessionId}
      />
      {clipboard ? (
        <SavePrefabButton
          clipboard={clipboard}
          onSaved={() => setVersion((current) => current + 1)}
          primaryTileset={primaryTileset}
          secondaryTileset={secondaryTileset}
          sessionId={sessionId}
        />
      ) : null}
    </div>
  )
}
