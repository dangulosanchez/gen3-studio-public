import type { PoryLineLayout, PoryScreenLayout } from '@gen3/rom-text'
import { encodeGen3Text, GEN3_FONT_NORMAL_WIDTHS } from '@gen3/rom-text'
import React, { useEffect, useRef, useState } from 'react'
import { requireStudioApi } from '@renderer/studio-api'
import type { ProjectFont } from './use-project-font'

/**
 * One screen of dialogue drawn the way the game draws it: the project's own
 * glyphs, at the game's advances, two rows of sixteen pixels in a box
 * 216 pixels wide.
 *
 * The box's width limit is a line across it, and the box is drawn as wide as
 * its widest line: text that runs past the limit is *drawn* past it, over a
 * tint, so where a line is cut is something you see rather than a number.
 * A row that prints below the box is drawn below it, over the same tint. A
 * line a scroll carried up is drawn faded. Scaled by two, pixelated, so the
 * lettering is the lettering.
 *
 * Characters become bytes through the project's own `charmap.txt`, on main,
 * for all of a screen's lines at once; placeholders are drawn as the name
 * they stand for, and control codes (colour, pause) are skipped.
 */

const BOX_WIDTH = 216
const ROW_HEIGHT = 16
/** Frame and margin around the box's text area, as the window's border tiles give it. */
const PAD = 6
const SCALE = 2

/** `EXT_CTRL_CODE_*` operand lengths, as `text-layout.ts` skips them. */
const CONTROL_OPERANDS: Readonly<Record<number, number>> = {
  0x01: 1,
  0x02: 1,
  0x03: 1,
  0x04: 3,
  0x06: 1,
  0x08: 1,
  0x09: 0,
  0x0d: 1,
  0x0e: 1,
  0x11: 1
}

const PLACEHOLDER_NAMES: Readonly<Record<number, string>> = {
  0x01: 'PLAYER',
  0x02: 'STR1',
  0x03: 'STR2',
  0x04: 'STR3',
  0x06: 'RIVAL'
}

/** What a line's bytes draw as: glyph indices and their advances. */
function glyphsOf(bytes: readonly number[]): { glyph: number; advance: number }[] {
  const glyphs: { glyph: number; advance: number }[] = []
  const push = (glyph: number): void => {
    glyphs.push({ glyph, advance: GEN3_FONT_NORMAL_WIDTHS[glyph] ?? 0 })
  }
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index]
    if (byte === 0xff) break
    if (byte === 0xfd) {
      const name = PLACEHOLDER_NAMES[bytes[index + 1] ?? 0] ?? '???'
      for (const glyph of encodeGen3Text(name, { terminate: false })) push(glyph)
      index += 1
      continue
    }
    if (byte === 0xfc) {
      index += 1 + (CONTROL_OPERANDS[bytes[index + 1] ?? 0] ?? 0)
      continue
    }
    if (byte === 0xf9) {
      push(0x100 + (bytes[index + 1] ?? 0))
      index += 1
      continue
    }
    if (byte >= 0xf7) continue
    push(byte)
  }
  return glyphs
}

export function GameScreen({
  screen,
  font,
  sessionId,
  numLines,
  prepare,
  showLimit = true
}: {
  readonly screen: PoryScreenLayout
  readonly font: ProjectFont
  readonly sessionId: string
  readonly numLines: number
  /** Source text to what the charmap encodes: the font config's shorthands applied. */
  readonly prepare: (text: string) => string
  /** The dashed line where a line must stop: an aid for writing, not for playing. */
  readonly showLimit?: boolean
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rows: { line: PoryLineLayout; row: number; carried: boolean }[] = [
    ...(screen.carried === null ? [] : [{ line: screen.carried, row: 0, carried: true }]),
    // A line's row is where it prints: after a scroll, the bottom one.
    ...screen.lines.map((line) => ({ line, row: line.row, carried: false }))
  ]
  const texts = rows.map((entry) => prepare(entry.line.text))
  const key = texts.join('\u0000')
  const [bytes, setBytes] = useState<{ key: string; lines: readonly (readonly number[])[] } | null>(
    null
  )

  useEffect(() => {
    let live = true
    requireStudioApi()
      .encodeProjectText({ sessionId, texts: key.split('\u0000').slice(0, 64) })
      .then((encoded) => {
        if (live) setBytes({ key, lines: encoded.map((entry) => entry.bytes) })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [key, sessionId])

  const widest = Math.max(BOX_WIDTH, ...rows.map((entry) => entry.line.pixelWidth))
  const limit = Math.min(
    ...rows.filter((entry) => !entry.carried).map((entry) => entry.line.limit),
    BOX_WIDTH
  )
  const rowCount = Math.max(numLines, ...rows.map((entry) => entry.row + 1))
  const width = widest + PAD * 2
  const height = rowCount * ROW_HEIGHT + PAD * 2

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    context.clearRect(0, 0, width, height)
    const boxHeight = numLines * ROW_HEIGHT
    // Only where text actually goes past the box is tinted — right of it, or
    // below it — so an empty rim never reads as an error.
    context.fillStyle = 'rgba(227, 120, 90, 0.3)'
    if (widest > BOX_WIDTH)
      context.fillRect(PAD + BOX_WIDTH, PAD - 2, widest - BOX_WIDTH + 2, boxHeight + 4)
    if (rowCount > numLines)
      context.fillRect(
        PAD - 2,
        PAD + boxHeight + 2,
        width - PAD,
        (rowCount - numLines) * ROW_HEIGHT
      )
    // The window: paper, and a border a couple of pixels outside the text area.
    context.fillStyle = '#ffffff'
    context.fillRect(PAD - 2, PAD - 2, BOX_WIDTH + 4, boxHeight + 4)
    context.strokeStyle = '#6a7090'
    context.lineWidth = 2
    context.strokeRect(PAD - 3, PAD - 3, BOX_WIDTH + 6, boxHeight + 6)
    // The limit a line has to fit, where it is less than the box (the arrow's room).
    if (showLimit && limit < BOX_WIDTH) {
      context.strokeStyle = 'rgba(200, 80, 60, 0.55)'
      context.lineWidth = 1
      context.setLineDash([2, 2])
      context.beginPath()
      context.moveTo(PAD + limit + 0.5, PAD)
      context.lineTo(PAD + limit + 0.5, PAD + boxHeight)
      context.stroke()
      context.setLineDash([])
    }
    if (bytes === null || bytes.key !== key) return
    rows.forEach((entry, index) => {
      let x = PAD
      const y = PAD + entry.row * ROW_HEIGHT
      context.globalAlpha = entry.carried ? 0.4 : 1
      for (const { glyph, advance } of glyphsOf(bytes.lines[index] ?? [])) {
        const cell = font.cell
        const sx = (glyph % font.columns) * cell
        const sy = Math.floor(glyph / font.columns) * cell
        context.drawImage(font.atlas, sx, sy, cell, cell, x, y, cell, cell)
        x += advance
      }
      context.globalAlpha = 1
    })
    // The arrow that waits for A, after the last line of a screen that waits.
    const last = screen.lines[screen.lines.length - 1]
    if (last !== undefined && (last.boundary === 'scroll' || last.boundary === 'clear')) {
      const row = rows[rows.length - 1]
      const x = PAD + Math.min(row.line.pixelWidth, BOX_WIDTH - 8) + 1
      const y = PAD + row.row * ROW_HEIGHT + 6
      context.fillStyle = '#e05048'
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x + 6, y)
      context.lineTo(x + 3, y + 4)
      context.closePath()
      context.fill()
    }
  })

  return (
    <canvas
      aria-label={rows.map((entry) => entry.line.text).join(' / ')}
      className="game-screen"
      height={height}
      ref={canvasRef}
      role="img"
      style={{ width: width * SCALE }}
      width={width}
    />
  )
}
