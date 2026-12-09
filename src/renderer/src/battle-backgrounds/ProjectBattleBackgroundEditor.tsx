import type { BattleBackgroundEntryPayload, ChangeSetPreview } from '@gen3/contracts'
import { unpackBgr555 } from '@gen3/gba-graphics/color'
import { decodeTiled4bppIndices, scaleFiveBit } from '@gen3/gba-graphics/tiles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { requireStudioApi } from '../studio-api'
import { fromBase64 } from './battle-backgrounds-model'

export function ProjectBattleBackgroundEditor({
  entry,
  sessionId
}: {
  readonly entry: BattleBackgroundEntryPayload
  readonly sessionId: string
}): React.JSX.Element {
  const sheetCanvas = useRef<HTMLCanvasElement | null>(null)
  const originalColors = useMemo(() => paletteColors(entry.paletteBase64), [entry.paletteBase64])
  const [colors, setColors] = useState(originalColors)
  const [selected, setSelected] = useState<PaletteSlot | null>({ bank: 0, index: 1 })
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const width = entry.sheetWidth ?? 0
  const height = entry.sheetHeight ?? 0
  const indices = useMemo(
    () =>
      width && height ? decodeTiled4bppIndices(fromBase64(entry.tilesBase64), width, height) : null,
    [entry.tilesBase64, height, width]
  )
  const shared = [
    ...new Set(entry.sourceFiles?.flatMap((file) => file.sharedWithIds ?? []) ?? [])
  ].filter((id) => id !== entry.id)
  const [acceptShared, setAcceptShared] = useState(false)

  useEffect(() => {
    if (!indices || !sheetCanvas.current) return
    drawIndexed(sheetCanvas.current, indices, width, height, colors)
  }, [colors, height, indices, width])

  const stagePalette = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await requireStudioApi().previewBattleBackgroundEdit({
          sessionId,
          id: entry.id,
          edit: { kind: 'palette', paletteBase64: paletteBase64(colors) },
          acceptShared
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the palette failed.')
    } finally {
      setBusy(false)
    }
  }

  const importSheet = async (file: File): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const bitmap = await createImageBitmap(file)
      if (bitmap.width !== width || bitmap.height !== height) {
        throw new Error(
          `${entry.label}'s source sheet is ${width}×${height}; that image is ${bitmap.width}×${bitmap.height}.`
        )
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) throw new Error('Could not read the replacement image.')
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      const rgba = context.getImageData(0, 0, width, height).data
      const mapped = nearestPaletteIndices(rgba, colors)
      setPreview(
        await requireStudioApi().previewBattleBackgroundEdit({
          sessionId,
          id: entry.id,
          edit: {
            kind: 'sheet',
            width,
            height,
            indicesBase64: bytesToBase64(mapped)
          },
          acceptShared
        })
      )
      setNotice(
        'Replacement mapped to the current sixteen hardware colours. Review the diff, then Apply.'
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Importing the source sheet failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!preview?.canApply) return
    setBusy(true)
    setError(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
      setNotice('Applied to the authoritative project source.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the background edit failed.')
    } finally {
      setBusy(false)
    }
  }

  const selectedIndex = selected?.index ?? 0
  const changedColors = colors.filter((color, index) => color !== originalColors[index]).length

  return (
    <section className="battle-bg-project-editor">
      <header>
        <div>
          <span className="battle-bg-breadcrumb">Source editor</span>
          <h2>{entry.label}</h2>
          <p>Replace its exact indexed sheet or tune the palette at native five-bit precision.</p>
        </div>
        <span className="battle-bg-project-badge">Project source</span>
      </header>
      <div className="battle-bg-project-layout">
        <div className="battle-bg-sheet-stage">
          <canvas
            aria-label="Battle background source sheet"
            ref={sheetCanvas}
            width={width}
            height={height}
          />
          <strong>
            {width} × {height} authoritative sheet
          </strong>
          <label className="battle-bg-import-button">
            Replace sheet PNG
            <input
              accept="image/png"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void importSheet(file)
                event.target.value = ''
              }}
              type="file"
            />
          </label>
        </div>
        <div className="battle-bg-palette-editor">
          <h3>Hardware palette</h3>
          <PaletteEditor
            colors={colors}
            onChange={(slot, color) => {
              setColors((held) =>
                held.map((value, index) => (index === slot.index ? color : value))
              )
              setPreview(null)
            }}
            onSelect={setSelected}
            selected={selected}
          />
          <ColorPicker
            color={colors[selectedIndex] ?? 0}
            disabled={selected === null}
            onChange={(color) => {
              setColors((held) =>
                held.map((value, index) => (index === selectedIndex ? color : value))
              )
              setPreview(null)
            }}
          />
          <button
            disabled={changedColors === 0 || busy}
            onClick={() => void stagePalette()}
            type="button"
          >
            Preview {changedColors} palette {changedColors === 1 ? 'change' : 'changes'}
          </button>
        </div>
        <div className="battle-bg-source-files">
          <h3>Authoritative ownership</h3>
          {entry.sourceFiles?.map((file) => (
            <div key={file.path}>
              <strong>{file.role}</strong>
              <code>{file.path}</code>
              <span>{file.declaredBy}</span>
              {(file.sharedWithIds?.length ?? 0) > 1 && (
                <em>Shared by background ids {file.sharedWithIds?.join(', ')}</em>
              )}
            </div>
          ))}
          {shared.length > 0 && (
            <label className="battle-bg-shared-check">
              <input
                checked={acceptShared}
                onChange={(event) => setAcceptShared(event.target.checked)}
                type="checkbox"
              />
              I understand this source also changes background ids {shared.join(', ')}
            </label>
          )}
          {preview && (
            <p>
              {preview.changedByteCount} source bytes differ · {preview.files?.[0]?.summary}
            </p>
          )}
          <button disabled={!preview?.canApply || busy} onClick={() => void apply()} type="button">
            Apply source edit
          </button>
          {notice && <p>{notice}</p>}
          {error && <p className="battle-bg-editor-error">{error}</p>}
        </div>
      </div>
    </section>
  )
}

function paletteColors(base64: string): number[] {
  const bytes = fromBase64(base64)
  return Array.from({ length: 16 }, (_, slot) => bytes[slot * 2] | (bytes[slot * 2 + 1] << 8))
}

function paletteBase64(colors: readonly number[]): string {
  const bytes = new Uint8Array(32)
  colors.forEach((color, slot) => {
    bytes[slot * 2] = color & 0xff
    bytes[slot * 2 + 1] = color >> 8
  })
  return bytesToBase64(bytes)
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function nearestPaletteIndices(rgba: Uint8ClampedArray, colors: readonly number[]): Uint8Array {
  const result = new Uint8Array(rgba.length / 4)
  const hardware = colors.map((color) => unpackBgr555(color))
  for (let pixel = 0; pixel < result.length; pixel += 1) {
    const at = pixel * 4
    const red = rgba[at] >> 3
    const green = rgba[at + 1] >> 3
    const blue = rgba[at + 2] >> 3
    let best = 0
    let distance = Number.POSITIVE_INFINITY
    hardware.forEach((color, index) => {
      const next = (red - color.red) ** 2 + (green - color.green) ** 2 + (blue - color.blue) ** 2
      if (next < distance) {
        best = index
        distance = next
      }
    })
    result[pixel] = best
  }
  return result
}

function drawIndexed(
  canvas: HTMLCanvasElement,
  indices: Uint8Array,
  width: number,
  height: number,
  colors: readonly number[]
): void {
  const context = canvas.getContext('2d')
  if (!context) return
  const image = context.createImageData(width, height)
  indices.forEach((index, pixel) => {
    const color = unpackBgr555(colors[index] ?? 0)
    const at = pixel * 4
    image.data[at] = scaleFiveBit(color.red)
    image.data[at + 1] = scaleFiveBit(color.green)
    image.data[at + 2] = scaleFiveBit(color.blue)
    image.data[at + 3] = 255
  })
  context.putImageData(image, 0, 0)
}
