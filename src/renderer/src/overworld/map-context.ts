import type { MapEventSummary, MapRender, OverworldGraphicPayload } from '@gen3/contracts'
import { composeMetatileRgba, decodeMapCell, METATILE_PIXELS } from '@gen3/rom-maps'
import { capacitiesOf, cellsOf, createMetatileReader, tilesetPairOf } from '../map/payload'

export interface MapViewport {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export function viewportAround(
  mapWidth: number,
  mapHeight: number,
  x: number,
  y: number,
  preferredWidth = 9,
  preferredHeight = 7
): MapViewport {
  const width = Math.min(Math.max(1, preferredWidth), Math.max(1, mapWidth))
  const height = Math.min(Math.max(1, preferredHeight), Math.max(1, mapHeight))
  return {
    x: Math.max(0, Math.min(mapWidth - width, x - Math.floor(width / 2))),
    y: Math.max(0, Math.min(mapHeight - height, y - Math.floor(height / 2))),
    width,
    height
  }
}

export function localIdOf(event: MapEventSummary): number | null {
  return event.fields.find((field) => field.key === 'localId')?.value ?? null
}

export function placementEvent(
  render: MapRender,
  usage: OverworldGraphicPayload['usages'][number]
): MapEventSummary | null {
  return (
    render.events.find((event) => event.kind === 'object' && localIdOf(event) === usage.localId) ??
    null
  )
}

/** Composes only the real map cells visible around the selected placement. */
export function composeMapViewport(render: MapRender, viewport: MapViewport): Uint8ClampedArray {
  const pair = tilesetPairOf(render)
  const capacities = capacitiesOf(render)
  const metatileFor = createMetatileReader(render)
  const cells = cellsOf(render)
  const pixelWidth = viewport.width * METATILE_PIXELS
  const rgba = new Uint8ClampedArray(pixelWidth * viewport.height * METATILE_PIXELS * 4)
  const target = new Uint8Array(rgba.buffer)

  for (let localY = 0; localY < viewport.height; localY += 1) {
    for (let localX = 0; localX < viewport.width; localX += 1) {
      const mapX = viewport.x + localX
      const mapY = viewport.y + localY
      const cell = cells[mapY * render.width + mapX]
      if (cell === undefined) continue
      const metatile = metatileFor(decodeMapCell(cell).metatileId)
      if (!metatile) continue
      composeMetatileRgba(
        metatile,
        pair,
        capacities,
        target,
        localX * METATILE_PIXELS,
        localY * METATILE_PIXELS,
        pixelWidth
      )
    }
  }

  return rgba
}
