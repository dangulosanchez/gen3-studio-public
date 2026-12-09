import type { ProjectFontView } from '@gen3/contracts'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The glyphs a message box is drawn with, from the project's own sheet.
 *
 * `src/fonts.c` builds `gFontNormalLatinGlyphs` from
 * `graphics/fonts/latin_normal.png`: 16 glyphs a row, 16×16 each, glyph *n*
 * for byte *n* (and the extra symbols after 0xFF), in four colours — nothing,
 * ink, shadow, paper — which are the message box's own. So a preview drawn
 * from this sheet is the game's lettering, including any glyph a hack
 * redrew, and a line that runs past the box can be *seen* running past it.
 *
 * The indices travel as they are and the renderer colours them, so the sheet
 * crosses the bridge once per session and a palette change is its concern.
 */

export const PROJECT_FONT_PATH = 'graphics/fonts/latin_normal.png'

let cache: {
  readonly path: string
  readonly mtimeMs: number
  readonly view: ProjectFontView
} | null = null

export function readProjectFont(session: ExpansionDocumentSession): ProjectFontView | null {
  const path = join(session.rootPath, PROJECT_FONT_PATH)
  if (!existsSync(path)) return null
  const mtimeMs = statSync(path).mtimeMs
  if (cache !== null && cache.path === path && cache.mtimeMs === mtimeMs) return cache.view
  const png = decodeIndexedPng(new Uint8Array(readFileSync(path)))
  const palette: [number, number, number][] = []
  for (let entry = 0; entry < png.paletteSize; entry += 1) {
    palette.push([png.palette[entry * 4], png.palette[entry * 4 + 1], png.palette[entry * 4 + 2]])
  }
  const view: ProjectFontView = {
    path: PROJECT_FONT_PATH,
    width: png.width,
    height: png.height,
    cell: 16,
    indices: Buffer.from(png.indices).toString('base64'),
    palette
  }
  cache = { path, mtimeMs, view }
  return view
}
