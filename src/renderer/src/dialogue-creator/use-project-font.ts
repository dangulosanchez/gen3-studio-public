import { useEffect, useState } from 'react'
import { requireStudioApi } from '@renderer/studio-api'

/**
 * The project's message-box glyphs as a canvas to draw from, one per session.
 *
 * The sheet arrives as palette indices; nothing (0) and the paper behind each
 * glyph (3) are left transparent, so a glyph drawn past the edge of the box
 * shows against whatever is there, and the ink and shadow keep the sheet's
 * own colours — the message box's.
 */
export interface ProjectFont {
  readonly atlas: HTMLCanvasElement
  readonly cell: number
  readonly columns: number
}

const held = new Map<string, Promise<ProjectFont | null>>()

function load(sessionId: string): Promise<ProjectFont | null> {
  const api = requireStudioApi()
  if (typeof api.readProjectFont !== 'function') return Promise.resolve(null)
  return api.readProjectFont(sessionId).then((view) => {
    if (view === null) return null
    const indices = Uint8Array.from(atob(view.indices), (character) => character.charCodeAt(0))
    const atlas = document.createElement('canvas')
    atlas.width = view.width
    atlas.height = view.height
    const context = atlas.getContext('2d')
    if (context === null) return null
    const image = context.createImageData(view.width, view.height)
    for (let pixel = 0; pixel < indices.length; pixel += 1) {
      const index = indices[pixel]
      if (index === 0 || index === 3) continue
      const [red, green, blue] = view.palette[index] ?? [0, 0, 0]
      image.data.set([red, green, blue, 255], pixel * 4)
    }
    context.putImageData(image, 0, 0)
    return { atlas, cell: view.cell, columns: Math.floor(view.width / view.cell) }
  })
}

export function useProjectFont(sessionId: string | null): ProjectFont | null {
  const [font, setFont] = useState<ProjectFont | null>(null)
  useEffect(() => {
    if (sessionId === null) return
    let live = true
    if (!held.has(sessionId))
      held.set(
        sessionId,
        load(sessionId).catch(() => null)
      )
    void held.get(sessionId)?.then((loaded) => {
      if (live) setFont(loaded)
    })
    return () => {
      live = false
    }
  }, [sessionId])
  return font
}
