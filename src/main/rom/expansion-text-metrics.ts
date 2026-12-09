import type { ProjectTextMetricsView } from '@gen3/contracts'
import { PORYSCRIPT_FONT_CONFIG } from '@gen3/expansion'
import { parsePoryFontConfig, VANILLA_PORY_FONT_CONFIG } from '@gen3/rom-text'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The numbers this project's build wraps text with, for the renderer to
 * measure by while someone types.
 *
 * The project's own `tools/poryscript/font_config.json` when it has one —
 * that is what `format()` reads, so a preview measured by anything else could
 * disagree with the build. Otherwise the vanilla table, and the view says
 * which, so no screen claims more certainty than it has.
 *
 * Cached against the file's modification time rather than for the session:
 * somebody tuning a width for a custom font should see it on the next read,
 * not after a restart. (The script vocabulary's per-root cache is exactly the
 * mistake this avoids.)
 */

let cache: {
  readonly path: string
  readonly mtimeMs: number
  readonly view: ProjectTextMetricsView
} | null = null

const vanilla = (problem: string | null): ProjectTextMetricsView => ({
  source: 'vanilla',
  path: null,
  config: {
    defaultFontId: VANILLA_PORY_FONT_CONFIG.defaultFontId,
    fonts: VANILLA_PORY_FONT_CONFIG.fonts,
    textReplacements: [...(VANILLA_PORY_FONT_CONFIG.textReplacements ?? [])]
  },
  problem
})

export function readProjectTextMetrics(session: ExpansionDocumentSession): ProjectTextMetricsView {
  const path = join(session.rootPath, PORYSCRIPT_FONT_CONFIG)
  if (!existsSync(path)) return vanilla(null)
  const mtimeMs = statSync(path).mtimeMs
  if (cache !== null && cache.path === path && cache.mtimeMs === mtimeMs) return cache.view

  let view: ProjectTextMetricsView
  try {
    const config = parsePoryFontConfig(JSON.parse(readFileSync(path, 'utf8')) as unknown)
    if (config.fonts[config.defaultFontId] === undefined) {
      view = vanilla(
        `${PORYSCRIPT_FONT_CONFIG} names "${config.defaultFontId}" as its default font and has no such font.`
      )
    } else {
      view = {
        source: 'project',
        path: PORYSCRIPT_FONT_CONFIG,
        config: {
          defaultFontId: config.defaultFontId,
          fonts: config.fonts,
          textReplacements: [...(config.textReplacements ?? [])]
        },
        problem: null
      }
    }
  } catch (cause) {
    view = vanilla(
      `${PORYSCRIPT_FONT_CONFIG} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`
    )
  }
  cache = { path, mtimeMs, view }
  return view
}
