import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCORE_EDITOR_PREFERENCES,
  STUDIO_LAYOUT_DEFAULTS,
  parseScoreEditorPreferences
} from './score-editor-preferences'

describe('score editor preferences', () => {
  it('starts from musician-friendly defaults when storage is absent or corrupt', () => {
    expect(parseScoreEditorPreferences(null)).toEqual(DEFAULT_SCORE_EDITOR_PREFERENCES)
    expect(parseScoreEditorPreferences('broken')).toEqual(DEFAULT_SCORE_EDITOR_PREFERENCES)
  })

  it('keeps valid choices and clamps unsafe viewport values', () => {
    expect(
      parseScoreEditorPreferences({
        zoom: 99,
        rowZoom: 0.1,
        gridTicks: 8,
        beatsPerBar: 3,
        drawBeats: 1.5,
        mode: 'tracks',
        followPlayhead: false,
        panelTab: 'mixer',
        panelOpen: false
      })
    ).toEqual({
      zoom: 1.5,
      rowZoom: 0.6,
      gridTicks: 8,
      beatsPerBar: 3,
      drawBeats: 1.5,
      mode: 'tracks',
      followPlayhead: false,
      panelTab: 'mixer',
      panelOpen: false,
      ...STUDIO_LAYOUT_DEFAULTS,
      outputMono: false,
      outputHardware: false
    })
  })

  it('keeps dragged layout sizes within reach and drops ones for unknown tabs', () => {
    const parsed = parseScoreEditorPreferences({
      panelHeights: { keyboard: 520, selection: 20, sequencer: 300, mixer: 'tall' },
      partsWidth: 2000,
      partsCollapsed: true,
      velocityHeight: 1,
      automationHeight: 80
    })
    expect(parsed.panelHeights).toEqual({ keyboard: 520, selection: 100 })
    expect(parsed.partsWidth).toBe(420)
    expect(parsed.partsCollapsed).toBe(true)
    expect(parsed.velocityHeight).toBe(24)
    expect(parsed.automationHeight).toBe(80)
  })

  it('opens the studio panel hidden, on Selection, when the stored values are not its own', () => {
    const parsed = parseScoreEditorPreferences({ panelTab: 'sequencer', panelOpen: 'yes' })
    expect(parsed.panelTab).toBe('selection')
    expect(parsed.panelOpen).toBe(false)
  })
})
