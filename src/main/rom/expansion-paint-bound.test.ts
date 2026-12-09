import { describe, expect, it, vi } from 'vitest'
import { previewProjectPaint } from './expansion-edits'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

const projectPath = process.env['GEN3_EXPANSION_PROJECT']

describe('painting a project refuses blocks its tilesets do not have', () => {
  it('as a ROM does, and stages an in-range block as before', async () => {
    // A scratch copy only. Nothing is applied: previews stage, they do not write.
    if (!projectPath) return
    const { ExpansionDocumentSession } = await import('./expansion-sessions')
    const project = ExpansionDocumentSession.open(projectPath)
    const [group, number] = [0, 0]
    const layout = project.layouts.byId.get(
      project.map(project.groups.groups[group][number]).layout
    )!
    const secondary = project.tileset(layout.secondaryTileset)!
    const past = 512 + secondary.metatileCount
    const paint = (metatileId: number): ReturnType<typeof previewProjectPaint> =>
      previewProjectPaint(project, {
        sessionId: '00000000-0000-4000-8000-000000000000',
        group,
        number,
        target: 'map',
        edits: [{ x: 0, y: 0, metatileId }],
        acceptSharedLayout: true
      })
    expect(() => paint(past)).toThrow(/not supplied by this map's tilesets/)
    expect(paint(past - 1).files).toHaveLength(1)
  })
})
