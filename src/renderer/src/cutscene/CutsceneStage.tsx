import type { MapRender, OverworldAtlas } from '@gen3/contracts'
import { unpackBgr555 } from '@gen3/gba-graphics/color'
import { decodeTiled4bppIndices, scaleFiveBit } from '@gen3/gba-graphics/tiles'
import { METATILE_PIXELS } from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef } from 'react'
import { fromBase64 } from '../map/payload'
import { composeMapViewport, viewportAround } from '../overworld/map-context'
import { playbackAt, spoken, type CutsceneDocument, type CutsceneDirection } from './model'

export function CutsceneStage({
  document,
  render,
  atlas,
  time,
  selectedActorId,
  onSelectActor,
  onPlace
}: {
  readonly document: CutsceneDocument
  readonly render: MapRender
  readonly atlas: OverworldAtlas
  readonly time: number
  readonly selectedActorId: string | null
  readonly onSelectActor: (id: string) => void
  readonly onPlace: (x: number, y: number) => void
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const state = useMemo(() => playbackAt(document, time), [document, time])
  const focus = state.actors.find((actor) => actor.id === selectedActorId) ?? state.actors[0]
  const viewport = useMemo(
    () => viewportAround(render.width, render.height, focus?.x ?? 0, focus?.y ?? 0, 15, 10),
    [focus?.x, focus?.y, render.height, render.width]
  )
  const background = useMemo(() => composeMapViewport(render, viewport), [render, viewport])
  const sprites = useMemo(() => buildSpriteLibrary(atlas), [atlas])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const width = viewport.width * METATILE_PIXELS
    const height = viewport.height * METATILE_PIXELS
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return
    context.imageSmoothingEnabled = false
    context.putImageData(new ImageData(new Uint8ClampedArray(background), width, height), 0, 0)

    for (const actor of [...state.actors]
      .filter((candidate) => candidate.visible)
      .sort((a, b) => a.y - b.y)) {
      const frame = spriteFrame(actor.direction, actor.moving, time)
      const sprite = sprites.get(actor.graphicsId)?.[frame] ?? sprites.get(actor.graphicsId)?.[0]
      if (!sprite) continue
      const x = (actor.x - viewport.x) * METATILE_PIXELS + (METATILE_PIXELS - sprite.width) / 2
      const y = (actor.y - viewport.y + 1) * METATILE_PIXELS - sprite.height
      context.save()
      if (actor.direction === 'east') {
        context.translate(x + sprite.width, y)
        context.scale(-1, 1)
        context.drawImage(sprite, 0, 0)
      } else context.drawImage(sprite, x, y)
      if (actor.id === selectedActorId) {
        context.strokeStyle = '#70ffda'
        context.lineWidth = 1
        context.strokeRect(
          (actor.x - viewport.x) * METATILE_PIXELS + 0.5,
          (actor.y - viewport.y) * METATILE_PIXELS + 0.5,
          METATILE_PIXELS - 1,
          METATILE_PIXELS - 1
        )
      }
      context.restore()
    }
  }, [background, selectedActorId, sprites, state.actors, time, viewport])

  return (
    <div className="cutscene-stage">
      <canvas
        aria-label="Cutscene map stage"
        onClick={(event) => {
          const canvas = canvasRef.current
          if (!canvas) return
          const bounds = canvas.getBoundingClientRect()
          const x = viewport.x + ((event.clientX - bounds.left) / bounds.width) * viewport.width
          const y = viewport.y + ((event.clientY - bounds.top) / bounds.height) * viewport.height
          const chosen = [...state.actors]
            .reverse()
            .find((actor) => Math.abs(actor.x + 0.5 - x) < 0.7 && Math.abs(actor.y + 0.5 - y) < 0.9)
          if (chosen) onSelectActor(chosen.id)
          else onPlace(Math.floor(x), Math.floor(y))
        }}
        ref={canvasRef}
      />
      {state.dialogue ? (
        <div className="cutscene-dialogue-preview">
          {state.dialogue.actorId ? (
            <strong>
              {document.actors.find((actor) => actor.id === state.dialogue?.actorId)?.label ??
                'Speaker'}
            </strong>
          ) : null}
          <span>{spoken(state.dialogue.text)}</span>
        </div>
      ) : null}
      <div className="cutscene-stage-readout">
        <span>
          viewport {viewport.x},{viewport.y} · {viewport.width}×{viewport.height}
        </span>
        {state.songId !== null ? (
          <span>♫ song 0x{state.songId.toString(16).toUpperCase()}</span>
        ) : null}
      </div>
    </div>
  )
}

function buildSpriteLibrary(atlas: OverworldAtlas): Map<number, HTMLCanvasElement[]> {
  const palettes = new Map(atlas.palettes.map((palette) => [palette.tag, palette.colors]))
  const result = new Map<number, HTMLCanvasElement[]>()
  for (const graphic of atlas.graphics) {
    const palette = palettes.get(graphic.paletteTag)
    if (!palette) continue
    result.set(
      graphic.graphicsId,
      graphic.frames.map((frame) => {
        const pixels = decodeTiled4bppIndices(
          fromBase64(frame.tilesBase64),
          graphic.width,
          graphic.height
        )
        const rgba = new Uint8ClampedArray(graphic.width * graphic.height * 4)
        for (let offset = 0; offset < pixels.length; offset += 1) {
          const index = pixels[offset] ?? 0
          if (index === 0) continue
          const color = unpackBgr555(palette[index] ?? 0)
          rgba[offset * 4] = scaleFiveBit(color.red)
          rgba[offset * 4 + 1] = scaleFiveBit(color.green)
          rgba[offset * 4 + 2] = scaleFiveBit(color.blue)
          rgba[offset * 4 + 3] = 255
        }
        const surface = window.document.createElement('canvas')
        surface.width = graphic.width
        surface.height = graphic.height
        surface
          .getContext('2d')
          ?.putImageData(new ImageData(rgba, graphic.width, graphic.height), 0, 0)
        return surface
      })
    )
  }
  return result
}

function spriteFrame(direction: CutsceneDirection, moving: boolean, time: number): number {
  if (!moving) return { south: 0, north: 1, west: 2, east: 2 }[direction]
  const alternate = Math.floor(time * 6) % 2
  return {
    south: alternate ? 4 : 3,
    north: alternate ? 6 : 5,
    west: alternate ? 8 : 7,
    east: alternate ? 8 : 7
  }[direction]
}
