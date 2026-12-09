import { readFileSync, writeFileSync } from 'node:fs'
import {
  composeTitleScreen,
  DEFAULT_TITLE_SCREEN_PREVIEW_FRAME,
  draftFromTitleScreen,
  EMERALD_US_TITLE_SCREEN_PROFILE,
  readTitleScreen,
  titleScreenTimelineStateAt
} from '@gen3/rom-title'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { importTitleScene } from '../../renderer/src/title/title-scene-import'
import { materializeTitleScreen } from '../../renderer/src/title/title-screen-model'
import { createDocumentSession, releaseDocumentSession } from '../rom/document-sessions'
import { previewTitleScreenEdit, readTitleScreenForSession } from './register-studio-handlers'

vi.mock('electron', () => ({
  app: {},
  dialog: {},
  ipcMain: {}
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

const romPath = process.env.GEN3_EMERALD_ROM
const rgbaPath = process.env.GEN3_TITLE_SCENE_RGBA
const previewPath = process.env.GEN3_TITLE_SCENE_PREVIEW
const sessions: string[] = []

const LOGO_ONLY_LAYERS = {
  rayquaza: false,
  clouds: false,
  pokemonLogo: true,
  shine: false,
  emeraldVersion: false,
  prompt: false,
  copyright: false
} as const

function writePpm(path: string, rgba: Uint8Array): void {
  const rgb = Buffer.alloc(240 * 160 * 3)
  for (let pixel = 0; pixel < 240 * 160; pixel += 1) {
    rgb[pixel * 3] = rgba[pixel * 4]
    rgb[pixel * 3 + 1] = rgba[pixel * 4 + 1]
    rgb[pixel * 3 + 2] = rgba[pixel * 4 + 2]
  }
  writeFileSync(path, Buffer.concat([Buffer.from('P6\n240 160\n255\n'), rgb]))
}

afterEach(() => {
  for (const sessionId of sessions.splice(0)) releaseDocumentSession(sessionId)
})

describe.skipIf(!romPath || !rgbaPath)('full-scene import against an authored Emerald ROM', () => {
  it('converts, stages, reopens, and undoes a 240x160 composition without changing the logo', () => {
    const session = createDocumentSession(romPath!, readFileSync(romPath!))
    sessions.push(session.id)

    const before = readTitleScreenForSession(session)
    expect(before.status).toBe('ready')
    const screen = materializeTitleScreen(before, [])
    const scene = screen.assets.get('rayquaza')
    const overlay = screen.assets.get('clouds')
    const palette = screen.palettes.get('backgrounds')
    if (!scene || !overlay || !palette) throw new Error('The title scene assets are incomplete')

    const converted = importTitleScene(
      scene,
      overlay,
      palette,
      readFileSync(rgbaPath!),
      null,
      240,
      160
    )
    expect(converted.problems).toEqual([])
    expect(converted.report.sceneTiles).toMatchObject({ used: 512, available: 512 })
    expect(converted.report.finalPeakSignalToNoiseRatio).toBeGreaterThan(20)
    const luminanceRatio =
      converted.report.renderedMeanLuminance / converted.report.sourceMeanLuminance
    expect(luminanceRatio).toBeGreaterThan(0.8)
    expect(luminanceRatio).toBeLessThan(1.2)

    const originalRead = readTitleScreen(session.image, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!originalRead.model) throw new Error('The original title scene did not read back')
    const logoFrameBefore = composeTitleScreen(draftFromTitleScreen(originalRead.model), {
      state: titleScreenTimelineStateAt(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME),
      layers: LOGO_ONLY_LAYERS
    })

    const logoBefore = before.assets.find((asset) => asset.id === 'pokemon-logo')?.tilesBase64
    const prepared = previewTitleScreenEdit({
      sessionId: session.id,
      edits: [...converted.replacements]
    })
    expect(prepared).toMatchObject({ status: 'ready', preview: { canApply: true } })
    expect(prepared.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'background-uses-logo-palette'
    )
    expect(prepared.streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ assetId: 'rayquaza', part: 'tiles', changed: true }),
        expect.objectContaining({ assetId: 'clouds', part: 'tiles', changed: true })
      ])
    )

    session.applyChangeSet(prepared.preview!.id)
    const after = readTitleScreenForSession(session)
    expect(after.assets.find((asset) => asset.id === 'rayquaza')).toMatchObject({
      tileCount: 512,
      maxTiles: 512
    })
    expect(after.assets.find((asset) => asset.id === 'clouds')).toMatchObject({
      tileCount: 128,
      maxTiles: 128
    })
    expect(after.assets.find((asset) => asset.id === 'pokemon-logo')?.tilesBase64).toBe(logoBefore)

    const importedRead = readTitleScreen(session.image, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!importedRead.model) throw new Error('The imported title scene did not read back')
    const logoFrameAfter = composeTitleScreen(draftFromTitleScreen(importedRead.model), {
      state: titleScreenTimelineStateAt(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME),
      layers: LOGO_ONLY_LAYERS
    })
    expect(logoFrameAfter.rgba).toEqual(logoFrameBefore.rgba)

    if (previewPath) {
      writeFileSync(
        previewPath.replace(/(\.[^.]+)?$/, '-report.json'),
        `${JSON.stringify(converted.report, null, 2)}\n`
      )
      const frame = composeTitleScreen(draftFromTitleScreen(importedRead.model), {
        state: titleScreenTimelineStateAt(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME)
      })
      writePpm(previewPath, frame.rgba)

      const sceneOnly = composeTitleScreen(draftFromTitleScreen(importedRead.model), {
        state: titleScreenTimelineStateAt(DEFAULT_TITLE_SCREEN_PREVIEW_FRAME),
        layers: {
          clouds: false,
          pokemonLogo: false,
          shine: false,
          emeraldVersion: false,
          prompt: false,
          copyright: false
        }
      })
      writePpm(previewPath.replace(/(\.[^.]+)?$/, '-scene$1'), sceneOnly.rgba)
    }

    session.undo()
    expect(
      readTitleScreenForSession(session).assets.find((asset) => asset.id === 'rayquaza')
    ).toMatchObject({ tileCount: 256, maxTiles: 512 })
  })
})
