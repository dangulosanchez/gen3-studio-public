import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { readProjectTextMetrics } from './expansion-text-metrics'

/** Only `rootPath` is read; a scratch directory stands in for a project. */
const scratch: string[] = []
function project(fontConfig?: string): ExpansionDocumentSession {
  const root = mkdtempSync(join(tmpdir(), 'text-metrics-'))
  scratch.push(root)
  if (fontConfig !== undefined) {
    mkdirSync(join(root, 'tools/poryscript'), { recursive: true })
    writeFileSync(join(root, 'tools/poryscript/font_config.json'), fontConfig)
  }
  return { rootPath: root } as ExpansionDocumentSession
}

afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true })
})

const config = (maxLineLength: number): string =>
  JSON.stringify({
    defaultFontId: 'f',
    fonts: { f: { widths: { a: 5 }, maxLineLength, numLines: 2, cursorOverlapWidth: 0 } }
  })

describe('readProjectTextMetrics', () => {
  it('reads the project’s own font config', () => {
    const view = readProjectTextMetrics(project(config(190)))
    expect(view.source).toBe('project')
    expect(view.config.fonts.f.maxLineLength).toBe(190)
  })

  it('falls back to the vanilla table and says so', () => {
    const view = readProjectTextMetrics(project())
    expect(view).toMatchObject({ source: 'vanilla', path: null, problem: null })
  })

  it('says why a file that exists was not used', () => {
    const view = readProjectTextMetrics(project('{ not json'))
    expect(view.source).toBe('vanilla')
    expect(view.problem).toMatch(/could not be read/u)
  })

  it('sees a change to the file without a restart', () => {
    const session = project(config(190))
    expect(readProjectTextMetrics(session).config.fonts.f.maxLineLength).toBe(190)
    const file = join(session.rootPath, 'tools/poryscript/font_config.json')
    writeFileSync(file, config(150))
    const later = new Date(Date.now() + 5000)
    utimesSync(file, later, later)
    expect(readProjectTextMetrics(session).config.fonts.f.maxLineLength).toBe(150)
  })
})
