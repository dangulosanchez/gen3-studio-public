import { readProjectRegionMap } from '@gen3/expansion'
import type { RegionMapPayload, RegionMapSectionSummary } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project's region map, in the shape the workspace already draws.
 *
 * The reader has had everything this needs since the domain lanes landed; what
 * was missing was the channel. `readRegionMap` resolved a ROM session and threw
 * for a project, so the workspace was ROM-only — and `previewRegionSectionEdit`,
 * which is built and tested and branches correctly, had nowhere to be called
 * from. A writer nothing can reach is a writer that does not exist.
 *
 * **Unplaced sections are sent, and say so.** My first version left them out,
 * reasoning that a section with no rectangle has no marker to draw. That was
 * wrong about the workspace: it already has a "Defined but not placed" list and
 * partitions on whether a section appears in the *grid*, not on whether it
 * declares a rectangle. Omitting them put this hack's thirty-six imported towns
 * in neither list — visible nowhere, and so unplaceable.
 *
 * They come with `declaresRectangle: false`, because their four numbers are
 * zeroes that mean nothing and something has to say so. A ROM's sections are
 * always `true`: its table has four bytes each and no way to express an
 * absence.
 */
export const REGION_MAP_UNAVAILABLE: RegionMapPayload = {
  status: 'unavailable',
  reason: 'This session is a ROM',
  graphics: null,
  layout: null,
  sections: [],
  issues: []
}

export function readRegionMapForProject(session: ExpansionDocumentSession): RegionMapPayload {
  let project: ReturnType<typeof readProjectRegionMap>
  try {
    project = readProjectRegionMap(session.rootPath)
  } catch (cause) {
    return {
      status: 'unavailable',
      reason:
        cause instanceof Error ? cause.message : "This project's region map could not be read",
      graphics: null,
      layout: null,
      sections: [],
      issues: []
    }
  }

  const sections: RegionMapSectionSummary[] = project.sections.sections.map((section) => ({
    id: section.id,
    name: section.name,
    x: section.x,
    y: section.y,
    width: section.width,
    height: section.height,
    declaresRectangle: section.declaresRectangle
  }))

  const graphics = project.graphics
  return {
    status: 'ready',
    reason: '',
    graphics: {
      tilesBase64: base64(graphics.tiles),
      // What the build ships, not what the sheet holds. Hoenn's sheet has 240
      // tiles and `region_map.c` takes 233; drawing the extra seven would show
      // pixels the game never reads.
      tileCount: graphics.declaredTileCount ?? graphics.tileCount,
      tilemapBase64: base64(graphics.tilemap),
      tilemapWidth: graphics.tilemapWidth,
      tilemapHeight: graphics.tilemapHeight,
      paletteBase64: base64(graphics.palette),
      paletteBaseIndex: graphics.paletteBaseIndex
    },
    layout: {
      gridBase64: base64(project.layout.grid),
      width: project.layout.width,
      height: project.layout.height,
      cursorOffsetX: project.layout.cursorOffsetX,
      cursorOffsetY: project.layout.cursorOffsetY
    },
    sections,
    issues: []
  }
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}
