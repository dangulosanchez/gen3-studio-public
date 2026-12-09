import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { paintCatalogSchema, type PaintSolverMaps } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/** Learn from layouts sharing the active map's primary tileset. */
export function readProjectPaintSolverMaps(
  project: ExpansionDocumentSession,
  group: number,
  number: number
): PaintSolverMaps | null {
  const name = project.groups.groups[group]?.[number]
  if (!name) throw new Error(`Map ${group}.${number} is not in this project`)
  const layout = project.layouts.byId.get(project.map(name).layout)
  if (!layout) return null

  let source: string
  try {
    source = readFileSync(join(project.rootPath, 'gen3-studio.paint-catalogs.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const catalogs: unknown = JSON.parse(source)
  if (typeof catalogs !== 'object' || catalogs === null || Array.isArray(catalogs)) {
    throw new Error('Paint catalogs must be an object keyed by primary tileset symbol')
  }
  if (!Object.hasOwn(catalogs, layout.primaryTileset)) return null
  const catalog = paintCatalogSchema.parse(
    (catalogs as Record<string, unknown>)[layout.primaryTileset]
  )
  const maps: PaintSolverMaps['maps'] = []
  for (const l of project.layouts.layouts) {
    if (l.primaryTileset !== layout.primaryTileset) continue
    let cells: Uint16Array
    try {
      cells = project.layoutGrid(l).cells
    } catch {
      continue
    }
    if (cells.length !== l.width * l.height) continue
    const blocks = Uint16Array.from(cells, (c) => c & 0x3ff)
    maps.push({
      name: l.id,
      width: l.width,
      height: l.height,
      blocksBase64: Buffer.from(blocks.buffer).toString('base64')
    })
  }
  return { catalog, skip: layout.id, maps }
}
