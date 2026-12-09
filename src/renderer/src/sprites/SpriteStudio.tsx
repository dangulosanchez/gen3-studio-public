import type {
  SpriteAssetDetail,
  SpriteAssetEditResult,
  SpriteAssetKind,
  SpriteAssetList,
  SpriteAssetSummary,
  SpriteGraphicPart,
  SpritePaletteVariant
} from '@gen3/contracts'
import { importTiledGraphics } from '@gen3/gba-graphics/import'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { PixelGrid } from '../graphics/PixelGrid'
import { requireStudioApi } from '../studio-api'
import {
  base64FromBytes,
  bytesFromBase64,
  compareSheets,
  expandImportedSheet,
  extractFrame,
  floodFill,
  indicesFromTiles,
  keyOutTopLeftColor,
  remapToPalette,
  replaceFrame,
  tilesFromIndices
} from './sprite-model'
import {
  compileTrainerPortrait,
  normalizeTrainerBackground,
  opaquePixelBounds,
  type TrainerEffectTheme,
  type TrainerSkinProfile
} from './trainer-image-import'
import { TrainerAnatomyWorkshop } from './TrainerAnatomyWorkshop'
import { TrainerBuilder } from './TrainerBuilder'
import { EMERALD_TRAINER_PORTRAIT_NAMES, TRAINER_ANATOMY_STUDY_SET } from './trainer-anatomy-model'
import './project-trainer-portraits.css'

/**
 * A standalone editor for the LZ77-compressed battle sprites: trainer
 * portraits and species front/back pics with normal and shiny palettes.
 *
 * The same draft-preview-apply shape as every other workspace: pixels are
 * palette indices painted locally, `previewSpriteAssetEdit` plans and stages
 * one atomic ChangeSet (relocating any stream that compressed larger), and
 * Apply commits it through the ordinary document lifecycle. Sharing is shown
 * before it can refuse: a sprite whose stream other ids also draw carries a
 * visible acknowledgement checkbox, not a surprise error.
 */

type Tool = 'paint' | 'fill' | 'pick'
type TrainerWorkspaceMode = 'pixels' | 'anatomy' | 'builder'

interface Draft {
  readonly graphics: Partial<Record<SpriteGraphicPart, number[]>>
  readonly palettes: Partial<Record<SpritePaletteVariant, number[]>>
}

const EMPTY_DRAFT: Draft = { graphics: {}, palettes: {} }
const HISTORY_LIMIT = 64
const TRAINER_NATIVE_SIZE = 64
const TRAINER_CONTENT_SIZE = 60

const KIND_LABELS: Record<SpriteAssetKind, string> = {
  species: 'Pokémon',
  'species-icon': 'Icons',
  'trainer-portrait': 'Trainer portraits'
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback
}

function spriteDisplayLabel(
  kind: SpriteAssetKind,
  asset: SpriteAssetSummary,
  isProject: boolean
): string {
  if (kind !== 'trainer-portrait') return asset.label
  if (isProject) return `${asset.label} · portrait #${asset.id}`
  const name = EMERALD_TRAINER_PORTRAIT_NAMES[asset.id]
  return name ? `${name} · portrait #${asset.id}` : asset.label
}

function fitTrainerPortrait(
  rgba: Uint8Array,
  width: number,
  height: number,
  horizontalPercent: number,
  preservePixelEdges: boolean
): { rgba: Uint8Array; width: number; height: number } {
  const bounds = opaquePixelBounds(rgba, width, height)
  if (!bounds) throw new Error('That image has no opaque trainer pixels after background removal.')

  const horizontalScale = horizontalPercent / 100
  const scale = Math.min(
    TRAINER_CONTENT_SIZE / bounds.height,
    TRAINER_CONTENT_SIZE / (bounds.width * horizontalScale)
  )
  const fittedWidth = Math.max(1, Math.round(bounds.width * scale * horizontalScale))
  const fittedHeight = Math.max(1, Math.round(bounds.height * scale))
  const destinationX = Math.floor((TRAINER_NATIVE_SIZE - fittedWidth) / 2)
  // Two bottom pixels match the breathing room used by the stock portraits.
  const destinationY = TRAINER_NATIVE_SIZE - 2 - fittedHeight

  const source = document.createElement('canvas')
  source.width = width
  source.height = height
  const sourceContext = source.getContext('2d')
  if (!sourceContext) throw new Error('Could not prepare the trainer source image.')
  const sourceImage = sourceContext.createImageData(width, height)
  sourceImage.data.set(rgba)
  sourceContext.putImageData(sourceImage, 0, 0)

  const target = document.createElement('canvas')
  target.width = TRAINER_NATIVE_SIZE
  target.height = TRAINER_NATIVE_SIZE
  const targetContext = target.getContext('2d')
  if (!targetContext) throw new Error('Could not resize the trainer source image.')
  targetContext.imageSmoothingEnabled = !preservePixelEdges
  if (!preservePixelEdges) targetContext.imageSmoothingQuality = 'high'
  targetContext.drawImage(
    source,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    destinationX,
    destinationY,
    fittedWidth,
    fittedHeight
  )

  return {
    rgba: new Uint8Array(
      targetContext.getImageData(0, 0, TRAINER_NATIVE_SIZE, TRAINER_NATIVE_SIZE).data
    ),
    width: fittedWidth,
    height: fittedHeight
  }
}

export function SpriteStudio({
  documentVersion,
  isProject,
  onDraftStateChange,
  sessionId
}: {
  readonly documentVersion: number
  readonly isProject: boolean
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly sessionId: string | null
}): React.JSX.Element {
  const [kind, setKind] = useState<SpriteAssetKind>(isProject ? 'trainer-portrait' : 'species')
  const [list, setList] = useState<SpriteAssetList | null>(null)
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [detail, setDetail] = useState<SpriteAssetDetail | null>(null)
  const [original, setOriginal] = useState<Draft>(EMPTY_DRAFT)
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [history, setHistory] = useState<{ past: Draft[]; future: Draft[] }>({
    past: [],
    future: []
  })
  const [activePart, setActivePart] = useState<SpriteGraphicPart>('front')
  const [activeVariant, setActiveVariant] = useState<SpritePaletteVariant>('normal')
  const [paletteSlot, setPaletteSlot] = useState<PaletteSlot | null>({ bank: 0, index: 1 })
  const [tool, setTool] = useState<Tool>('paint')
  const [trainerWorkspaceMode, setTrainerWorkspaceMode] = useState<TrainerWorkspaceMode>('pixels')
  const [zoom, setZoom] = useState(6)
  const [showComparison, setShowComparison] = useState(false)
  const [selectedFrame, setSelectedFrame] = useState(0)
  const [onionSkin, setOnionSkin] = useState(false)
  const [animationTick, setAnimationTick] = useState(0)
  /** Which shared icon palette the draft assigns; outside pixel history. */
  const [iconPaletteDraft, setIconPaletteDraft] = useState<number | null>(null)
  const [keyOutBackground, setKeyOutBackground] = useState(true)
  const [prepareTrainerConcept, setPrepareTrainerConcept] = useState(true)
  const [trainerSkinProfile, setTrainerSkinProfile] = useState<TrainerSkinProfile>('classic')
  const [trainerEffectTheme, setTrainerEffectTheme] = useState<TrainerEffectTheme>('none')
  const [trainerHorizontalPercent, setTrainerHorizontalPercent] = useState(112)
  const [trainerPreservePixelEdges, setTrainerPreservePixelEdges] = useState(true)
  const [addElectricArcs, setAddElectricArcs] = useState(true)
  const [acceptShared, setAcceptShared] = useState(false)
  const [preview, setPreview] = useState<SpriteAssetEditResult | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const strokeSnapshotRef = useRef<Draft | null>(null)

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    requireStudioApi()
      .listSpriteAssets(sessionId, kind)
      .then((assets) => {
        if (!cancelled) setList(assets)
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause, 'The sprite catalog could not be read.'))
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, kind, documentVersion])

  useEffect(() => {
    if (!sessionId || selectedId === null) return
    let cancelled = false
    requireStudioApi()
      .readSpriteAsset(sessionId, kind, selectedId)
      .then((asset) => {
        if (cancelled) return
        if (asset.status !== 'ready') {
          setDetail(null)
          setError(asset.reason)
          return
        }
        setError(null)
        const graphics: Draft['graphics'] = {}
        for (const graphic of asset.graphics) {
          graphics[graphic.part] = indicesFromTiles(
            bytesFromBase64(graphic.tiles),
            graphic.width,
            graphic.height
          )
        }
        const palettes: Draft['palettes'] = {}
        for (const palette of asset.palettes) palettes[palette.variant] = [...palette.colors]
        const loaded: Draft = { graphics, palettes }
        setDetail(asset)
        setOriginal(loaded)
        setDraft(loaded)
        setHistory({ past: [], future: [] })
        setPreview(null)
        setAcceptShared(false)
        setActivePart(asset.graphics[0]?.part ?? 'front')
        setSelectedFrame(0)
        setActiveVariant('normal')
        setIconPaletteDraft(asset.iconPaletteIndex ?? null)
        // An icon opens showing the palette it actually uses in game.
        setPaletteSlot({ bank: asset.iconPaletteIndex ?? 0, index: 1 })
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause, 'The sprite could not be read.'))
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, kind, selectedId, documentVersion])

  const activeGraphic = detail?.graphics.find((graphic) => graphic.part === activePart) ?? null
  const activePixels = draft.graphics[activePart] ?? null
  const activeColors = draft.palettes[activeVariant] ?? null
  const bank = paletteSlot?.bank ?? 0
  const bankColors = useMemo(
    () => (activeColors ? activeColors.slice(bank * 16, bank * 16 + 16) : []),
    [activeColors, bank]
  )

  // Battle sheets stack square frames vertically; the frame is the editing
  // unit. A sheet whose height is not a clean multiple stays one tall frame.
  const frameH =
    activeGraphic === null
      ? 0
      : activeGraphic.height % activeGraphic.width === 0
        ? activeGraphic.width
        : activeGraphic.height
  const frameCount = activeGraphic && frameH > 0 ? activeGraphic.height / frameH : 1
  const frame = Math.min(selectedFrame, Math.max(0, frameCount - 1))
  const frameLength = (activeGraphic?.width ?? 0) * frameH
  const frameCountRef = useRef(1)
  useEffect(() => {
    frameCountRef.current = frameCount
  }, [frameCount])

  const framePixels = useMemo(
    () =>
      activePixels && activeGraphic
        ? extractFrame(activePixels, activeGraphic.width, frameH, frame)
        : null,
    [activePixels, activeGraphic, frameH, frame]
  )

  // The onion skin is the frame you are drawing against: the previous one,
  // or the second while the first is selected.
  const ghostPixels = useMemo(() => {
    if (!onionSkin || frameCount <= 1 || !activePixels || !activeGraphic) return undefined
    const reference = frame === 0 ? 1 : frame - 1
    return extractFrame(activePixels, activeGraphic.width, frameH, reference)
  }, [onionSkin, frameCount, activePixels, activeGraphic, frameH, frame])

  const comparison = useMemo(() => {
    if (!showComparison || !activePixels) return null
    const stored = original.graphics[activePart]
    if (!stored || stored.length !== activePixels.length) return null
    return compareSheets(activePixels, stored)
  }, [showComparison, activePixels, original, activePart])

  /** The changed-pixel count stays sheet-wide; the tint shows this frame's. */
  const frameComparisonKinds = useMemo(
    () => comparison?.kinds.subarray(frame * frameLength, (frame + 1) * frameLength),
    [comparison, frame, frameLength]
  )

  const changedParts = useMemo(() => {
    const parts: string[] = []
    for (const graphic of detail?.graphics ?? []) {
      const before = original.graphics[graphic.part]
      const after = draft.graphics[graphic.part]
      if (before && after && after.some((pixel, at) => pixel !== before[at])) {
        parts.push(graphic.part)
      }
    }
    for (const palette of detail?.palettes ?? []) {
      const before = original.palettes[palette.variant]
      const after = draft.palettes[palette.variant]
      if (before && after && after.some((color, at) => color !== before[at])) {
        parts.push(`${palette.variant} palette`)
      }
    }
    if (
      detail?.iconPaletteIndex !== undefined &&
      iconPaletteDraft !== null &&
      iconPaletteDraft !== detail.iconPaletteIndex
    ) {
      parts.push('palette assignment')
    }
    return parts
  }, [detail, original, draft, iconPaletteDraft])

  const dirty = changedParts.length > 0
  useEffect(() => {
    onDraftStateChange(dirty, detail ? detail.label : 'sprite')
  }, [dirty, detail, onDraftStateChange])

  const sharedWithOthers = useMemo(() => {
    if (!detail) return []
    const others = new Set<number>()
    for (const graphic of detail.graphics) {
      for (const id of graphic.sharedWithIds) if (id !== detail.id) others.add(id)
    }
    for (const palette of detail.palettes) {
      for (const id of palette.sharedWithIds) if (id !== detail.id) others.add(id)
    }
    return [...others].sort((left, right) => left - right)
  }, [detail])

  const pushHistory = (from: Draft): void => {
    setHistory((state) => ({
      past: [...state.past.slice(-(HISTORY_LIMIT - 1)), from],
      future: []
    }))
  }

  const applyDraft = (next: Draft, snapshotFrom?: Draft): void => {
    if (snapshotFrom) pushHistory(snapshotFrom)
    setDraft(next)
    setPreview(null)
  }

  const undo = useCallback((): void => {
    const previous = history.past[history.past.length - 1]
    if (!previous) return
    setHistory({ past: history.past.slice(0, -1), future: [draft, ...history.future] })
    setDraft(previous)
    setPreview(null)
  }, [history, draft])

  const redo = useCallback((): void => {
    const next = history.future[0]
    if (!next) return
    setHistory({ past: [...history.past, draft], future: history.future.slice(1) })
    setDraft(next)
    setPreview(null)
  }, [history, draft])

  /**
   * Unsaved pixels ask before they die, exactly as an unapplied map draft
   * does. `dirty` rather than history depth: an undone-back-to-original draft
   * has history but nothing to lose.
   */
  const confirmDiscard = (action: string): boolean =>
    !dirty ||
    window.confirm(
      `Discard the unapplied edits to ${detail?.label ?? 'this sprite'} and ${action}?`
    )

  const selectAsset = (id: number): void => {
    if (id === selectedId) return
    if (!confirmDiscard('open another sprite')) return
    setSelectedId(id)
  }

  const selectKind = (candidate: SpriteAssetKind): void => {
    if (candidate === kind) return
    if (!confirmDiscard(`switch to ${KIND_LABELS[candidate].toLowerCase()}`)) return
    setKind(candidate)
    setSelectedId(null)
    setDetail(null)
    setDraft(EMPTY_DRAFT)
    setOriginal(EMPTY_DRAFT)
    setPreview(null)
    setError(null)
    setNotice(null)
    setTrainerWorkspaceMode('pixels')
  }

  /**
   * The map editor's keyboard contract: single letters cost nothing unless
   * you are typing in a field, and modifiers are left alone — except ⌘Z/⌘⇧Z,
   * which drive the local pixel history first and fall through to the app's
   * ROM-level undo only when the draft has nothing to give back.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true
      if (typing) return

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !event.altKey) {
        const wantsRedo = event.shiftKey
        if (wantsRedo ? history.future.length > 0 : history.past.length > 0) {
          event.preventDefault()
          if (wantsRedo) redo()
          else undo()
        }
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (!detail) return

      const key = event.key.toLowerCase()
      if (key === 'b') setTool('paint')
      else if (key === 'g') setTool('fill')
      else if (key === 'i') setTool('pick')
      else if (key === 'c') setShowComparison((shown) => !shown)
      else if (key === 'o') setOnionSkin((shown) => !shown)
      else if (event.key === '[' || event.key === ']') {
        const step = event.key === '[' ? -1 : 1
        setSelectedFrame((at) =>
          Math.min(Math.max(0, at + step), Math.max(0, frameCountRef.current - 1))
        )
      } else if (event.key === '=' || event.key === '+') setZoom((scale) => Math.min(12, scale + 1))
      else if (event.key === '-') setZoom((scale) => Math.max(3, scale - 1))
      else if (/^[0-9]$/.test(event.key)) {
        const index = Number(event.key)
        setPaletteSlot((slot) => ({ bank: slot?.bank ?? 0, index }))
      } else return
      event.preventDefault()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [detail, history, undo, redo])

  /** The canvas hands back a pixel inside the visible frame. */
  const paintPixel = (pixelInFrame: number): void => {
    if (!activePixels || !activeGraphic || !framePixels) return
    const pixel = frame * frameLength + pixelInFrame
    if (tool === 'pick') {
      setPaletteSlot({ bank, index: activePixels[pixel] ?? 0 })
      return
    }
    const replacement = paletteSlot?.index ?? 1
    if (tool === 'fill') {
      // The flood runs frame-local, so it can never bleed across the frame
      // boundary the way it could when the whole sheet was one canvas.
      const filled = floodFill(framePixels, activeGraphic.width, frameH, pixelInFrame, replacement)
      applyDraft(
        {
          ...draft,
          graphics: {
            ...draft.graphics,
            [activePart]: replaceFrame(activePixels, activeGraphic.width, frameH, frame, filled)
          }
        },
        strokeSnapshotRef.current ?? draft
      )
      strokeSnapshotRef.current = null
      return
    }
    // Painting reads through the functional update: a drag delivers many
    // pixels between renders, and each must see the previous one's result.
    setDraft((current) => {
      const pixels = current.graphics[activePart]
      if (!pixels || pixels[pixel] === replacement) return current
      const next = [...pixels]
      next[pixel] = replacement
      return { ...current, graphics: { ...current.graphics, [activePart]: next } }
    })
    setPreview(null)
  }

  const copyFrameToRest = (): void => {
    if (!activePixels || !activeGraphic || frameCount <= 1 || !framePixels) return
    let sheet = activePixels
    for (let other = 0; other < frameCount; other += 1) {
      if (other === frame) continue
      sheet = replaceFrame(sheet, activeGraphic.width, frameH, other, framePixels)
    }
    if (sheet === activePixels) return
    applyDraft({ ...draft, graphics: { ...draft.graphics, [activePart]: sheet } }, draft)
    setNotice(
      `Frame ${frame + 1} copied to the other ${frameCount - 1 === 1 ? 'frame' : 'frames'}.`
    )
  }

  // The little preview loops on its own clock and never touches the editing
  // frame; painting mid-animation stays on the frame you chose.
  useEffect(() => {
    if (frameCount <= 1) return
    const timer = window.setInterval(() => setAnimationTick((tick) => tick + 1), 280)
    return () => window.clearInterval(timer)
  }, [frameCount])
  const animationPixels = useMemo(
    () =>
      frameCount > 1 && activePixels && activeGraphic
        ? extractFrame(activePixels, activeGraphic.width, frameH, animationTick % frameCount)
        : null,
    [frameCount, activePixels, activeGraphic, frameH, animationTick]
  )

  const startStroke = (): void => {
    if (tool === 'pick') return
    strokeSnapshotRef.current = draft
    if (tool === 'paint') pushHistory(draft)
  }

  const setColor = (color: number): void => {
    if (!activeColors || !paletteSlot) return
    const at = paletteSlot.bank * 16 + paletteSlot.index
    if (activeColors[at] === color) return
    const next = [...activeColors]
    next[at] = color
    applyDraft({ ...draft, palettes: { ...draft.palettes, [activeVariant]: next } }, draft)
  }

  const importImage = async (file: File): Promise<void> => {
    if (!activeGraphic) return
    setError(null)
    setNotice(null)
    try {
      const bitmap = await createImageBitmap(file)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not read the image')
      context.drawImage(bitmap, 0, 0)
      let rgba: Uint8Array = new Uint8Array(
        context.getImageData(0, 0, bitmap.width, bitmap.height).data
      )

      if (kind === 'trainer-portrait' && prepareTrainerConcept) {
        if (
          activeGraphic.width !== TRAINER_NATIVE_SIZE ||
          activeGraphic.height !== TRAINER_NATIVE_SIZE
        ) {
          throw new Error(
            `Emerald-standard concept import needs a 64×64 trainer target; this portrait is ` +
              `${activeGraphic.width}×${activeGraphic.height}.`
          )
        }
        const normalized = normalizeTrainerBackground(
          rgba,
          bitmap.width,
          bitmap.height,
          keyOutBackground
        )
        const fitted = fitTrainerPortrait(
          normalized.rgba,
          bitmap.width,
          bitmap.height,
          trainerHorizontalPercent,
          trainerPreservePixelEdges
        )
        const imported = compileTrainerPortrait(fitted.rgba, {
          skinProfile: trainerSkinProfile,
          effectTheme: trainerEffectTheme,
          addElectricArcs
        })
        const colors = draft.palettes[activeVariant]
          ? [...draft.palettes[activeVariant]!]
          : [...imported.colors]
        colors.splice(0, 16, ...imported.colors)
        applyDraft(
          {
            graphics: { ...draft.graphics, [activePart]: imported.indices },
            palettes: { ...draft.palettes, [activeVariant]: colors }
          },
          draft
        )
        const report = imported.report
        setNotice(
          `${file.name}: ${bitmap.width}×${bitmap.height} source → ` +
            `${fitted.width}×${fitted.height} subject in 64×64 · ` +
            `${trainerHorizontalPercent}% horizontal fit · ${trainerSkinProfile} ROM skin ramp · ` +
            `${trainerPreservePixelEdges ? 'crisp pixel reduction' : 'smooth reduction'} · ` +
            `${trainerEffectTheme} accents · ${report.paletteIndicesUsed}/16 indices used · ` +
            `mean/worst channel shift ${report.meanChannelShift.toFixed(1)}/` +
            `${report.worstChannelShift}/255 · background: ${normalized.method}`
        )
        return
      }

      if (keyOutBackground) rgba = keyOutTopLeftColor(rgba, bitmap.width, bitmap.height)

      const frameHeight = activeGraphic.width
      const wholeSheet =
        bitmap.width === activeGraphic.width && bitmap.height === activeGraphic.height
      const singleFrame =
        bitmap.width === activeGraphic.width &&
        bitmap.height === frameHeight &&
        activeGraphic.height % frameHeight === 0
      if (!wholeSheet && !singleFrame) {
        throw new Error(
          `${detail?.label ?? 'This sprite'}'s ${activePart} sheet is ` +
            `${activeGraphic.width}×${activeGraphic.height}; the image is ` +
            `${bitmap.width}×${bitmap.height}. Import the whole sheet or one ` +
            `${activeGraphic.width}×${frameHeight} frame.`
        )
      }

      const imported = importTiledGraphics(rgba, {
        width: bitmap.width,
        height: bitmap.height,
        maxBanks: 1,
        maxTiles: (bitmap.width / 8) * (bitmap.height / 8),
        reserveTransparent: true
      })
      const sheet = expandImportedSheet(imported, bitmap.width, bitmap.height)
      // A single-frame image lands in the frame being edited; the other
      // frames keep their art. Copy-to-rest is one click away when the same
      // picture should serve every frame.
      const indices = wholeSheet
        ? sheet.indices
        : replaceFrame(
            activePixels ?? new Array<number>(activeGraphic.width * activeGraphic.height).fill(0),
            activeGraphic.width,
            frameHeight,
            frame,
            sheet.indices
          )

      // Icons cannot bring a palette of their own: the imported colours are
      // re-expressed in the shared palette this icon is assigned to.
      const iconBank = kind === 'species-icon' ? (iconPaletteDraft ?? 0) : null
      const iconTarget =
        iconBank !== null && activeColors
          ? activeColors.slice(iconBank * 16, iconBank * 16 + 16)
          : null
      const finalIndices = iconTarget
        ? remapToPalette(indices, [...sheet.colors], iconTarget)
        : indices

      const colors = draft.palettes[activeVariant]
        ? [...draft.palettes[activeVariant]!]
        : sheet.colors
      colors.splice(0, 16, ...sheet.colors)

      applyDraft(
        {
          graphics: { ...draft.graphics, [activePart]: finalIndices },
          palettes: iconTarget ? draft.palettes : { ...draft.palettes, [activeVariant]: colors }
        },
        draft
      )

      const { quantize, fit } = imported.report
      const cost: string[] = [
        `${file.name}: ${quantize.colorsBefore} colours → ${quantize.colorsAfter}`
      ]
      if (iconTarget) cost.push(`fitted to shared icon palette ${iconBank}`)
      if (quantize.worstShift > 0) cost.push(`worst channel shift ${quantize.worstShift}/255`)
      if (fit.tilesLosingColour > 0) {
        cost.push(`${fit.tilesLosingColour} tiles lost colours fitting one 16-colour bank`)
      }
      if (!wholeSheet) cost.push(`imported into frame ${frame + 1} of ${frameCount}`)
      cost.push(...imported.problems)
      setNotice(cost.join(' · '))
    } catch (cause) {
      setError(messageOf(cause, 'That image could not be imported.'))
    }
  }

  const revert = (): void => {
    applyDraft(original, draft)
    setIconPaletteDraft(detail?.iconPaletteIndex ?? null)
    setNotice(null)
  }

  const exportPng = async (): Promise<void> => {
    if (!sessionId || !detail || !activeGraphic || !activePixels || bankColors.length !== 16) return
    setBusy(true)
    setError(null)
    try {
      const slug =
        detail.label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-+|-+$)/g, '') || `sprite-${detail.id}`
      const part = detail.graphics.length > 1 ? `-${activePart}` : ''
      const variant = activeVariant !== 'normal' ? `-${activeVariant}` : ''
      const saved = await requireStudioApi().exportSpriteAssetPng({
        sessionId,
        fileName: `${slug}${part}${variant}.png`,
        width: activeGraphic.width,
        height: activeGraphic.height,
        tiles: base64FromBytes(
          tilesFromIndices(activePixels, activeGraphic.width, activeGraphic.height)
        ),
        colors: bankColors
      })
      if (saved.status === 'saved') setNotice(`Exported to ${saved.filePath}.`)
      else if (saved.status === 'unavailable') setError(saved.reason)
    } catch (cause) {
      setError(messageOf(cause, 'The sprite could not be exported.'))
    } finally {
      setBusy(false)
    }
  }

  const prepare = async (): Promise<void> => {
    if (!sessionId || !detail || !dirty) return
    setBusy(true)
    setError(null)
    try {
      const graphics = detail.graphics
        .filter((graphic) => {
          const before = original.graphics[graphic.part]
          const after = draft.graphics[graphic.part]
          return before && after && after.some((pixel, at) => pixel !== before[at])
        })
        .map((graphic) => ({
          part: graphic.part,
          tiles: base64FromBytes(
            tilesFromIndices(draft.graphics[graphic.part]!, graphic.width, graphic.height)
          )
        }))
      const palettes = detail.palettes
        .filter((palette) => {
          const before = original.palettes[palette.variant]
          const after = draft.palettes[palette.variant]
          return before && after && after.some((color, at) => color !== before[at])
        })
        .map((palette) => ({
          variant: palette.variant,
          colors: draft.palettes[palette.variant]!
        }))
      setPreview(
        await requireStudioApi().previewSpriteAssetEdit({
          sessionId,
          kind,
          id: detail.id,
          graphics,
          palettes,
          iconPaletteIndex:
            detail.iconPaletteIndex !== undefined &&
            iconPaletteDraft !== null &&
            iconPaletteDraft !== detail.iconPaletteIndex
              ? iconPaletteDraft
              : undefined,
          acceptShared
        })
      )
    } catch (cause) {
      setError(messageOf(cause, 'The sprite replacement could not be prepared.'))
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !preview?.preview.canApply) return
    setBusy(true)
    setError(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.preview.id)
      const moved = preview.streams.filter((stream) => stream.strategy === 'relocated')
      setNotice(
        isProject
          ? 'Applied to the authoritative project source.'
          : moved.length === 0
            ? 'Applied in place.'
            : `Applied. Relocated: ${moved
                .map(
                  (stream) =>
                    `${stream.part} → 0x${stream.destinationOffset.toString(16).toUpperCase()}`
                )
                .join(', ')}.`
      )
      setPreview(null)
    } catch (cause) {
      setError(messageOf(cause, 'The sprite replacement could not be applied.'))
    } finally {
      setBusy(false)
    }
  }

  if (!sessionId) {
    return (
      <div className="sprite-studio sprite-studio--empty">
        <div>
          <h1>Open a ROM or project</h1>
          <p>Sprite Studio edits binary sprite streams or authoritative project artwork.</p>
        </div>
      </div>
    )
  }

  const query = search.trim().toLowerCase()
  const visible = (list?.assets ?? []).filter((asset: SpriteAssetSummary) => {
    const label = spriteDisplayLabel(kind, asset, isProject)
    return query === '' || label.toLowerCase().includes(query) || String(asset.id) === query
  })
  const studyThumbnails = (list?.assets ?? [])
    .filter((asset) => TRAINER_ANATOMY_STUDY_SET.some((source) => source.id === asset.id))
    .map((asset) => ({ id: asset.id, image: asset.image }))

  const useTrainerAssembly = (indices: readonly number[], colors: readonly number[]): void => {
    if (!activeGraphic || !activePixels || !activeColors || indices.length !== frameLength) return
    const nextColors = [...activeColors]
    nextColors.splice(0, 16, ...colors.slice(0, 16))
    applyDraft(
      {
        graphics: {
          ...draft.graphics,
          [activePart]: replaceFrame(activePixels, activeGraphic.width, frameH, frame, indices)
        },
        palettes: { ...draft.palettes, [activeVariant]: nextColors }
      },
      draft
    )
    setTrainerWorkspaceMode('pixels')
    setNotice('Trainer Builder output placed in the current portrait draft. Review, then Prepare.')
  }

  return (
    <div className="sprite-studio">
      <header className="sprite-studio-head">
        <div>
          <h1>Sprite Studio</h1>
          <p>
            {isProject
              ? 'Import, repaint, and recolour trainer portraits in their authoritative indexed PNG and palette sources.'
              : 'Import, repaint, and recolour trainer portraits and Pokémon battle sprites. Edits are staged as ordinary changes; a sprite that compresses larger is relocated to measured free space and every table slot that names it is repointed.'}
          </p>
        </div>
        <div className="sprite-studio-kinds" role="tablist">
          {(isProject
            ? (['trainer-portrait'] as SpriteAssetKind[])
            : (Object.keys(KIND_LABELS) as SpriteAssetKind[])
          ).map((candidate) => (
            <button
              aria-selected={kind === candidate}
              className={kind === candidate ? 'is-active' : ''}
              key={candidate}
              onClick={() => selectKind(candidate)}
              role="tab"
              type="button"
            >
              {KIND_LABELS[candidate]}
            </button>
          ))}
        </div>
      </header>

      <div className="sprite-studio-layout">
        <aside className="sprite-studio-catalog">
          <input
            aria-label="Search sprites"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${KIND_LABELS[kind].toLowerCase()}…`}
            type="search"
            value={search}
          />
          {list && list.status === 'unavailable' ? (
            <p className="sprite-studio-note">{list.reason}</p>
          ) : (
            <div className="sprite-studio-card-list">
              {visible.map((asset) => (
                <button
                  className={selectedId === asset.id ? 'sprite-card is-active' : 'sprite-card'}
                  key={asset.id}
                  onClick={() => selectAsset(asset.id)}
                  type="button"
                >
                  {asset.image ? (
                    <img alt="" src={asset.image} />
                  ) : (
                    <span className="sprite-card-blank">?</span>
                  )}
                  <span>{spriteDisplayLabel(kind, asset, isProject)}</span>
                </button>
              ))}
            </div>
          )}
        </aside>

        <main className="sprite-studio-workbench">
          {!detail ? (
            <div className="sprite-studio--empty">
              <p>{error ?? 'Choose a sprite from the list to edit it.'}</p>
            </div>
          ) : (
            <>
              <section
                className={
                  kind === 'trainer-portrait' && trainerWorkspaceMode !== 'pixels'
                    ? 'sprite-studio-toolbar sprite-studio-toolbar--anatomy'
                    : 'sprite-studio-toolbar'
                }
              >
                <strong>
                  {kind === 'trainer-portrait'
                    ? isProject
                      ? detail.label
                      : (EMERALD_TRAINER_PORTRAIT_NAMES[detail.id] ?? detail.label)
                    : detail.label}
                </strong>
                {kind === 'trainer-portrait' && (
                  <span className="sprite-studio-group" role="tablist">
                    <button
                      aria-selected={trainerWorkspaceMode === 'pixels'}
                      className={trainerWorkspaceMode === 'pixels' ? 'is-active' : ''}
                      onClick={() => setTrainerWorkspaceMode('pixels')}
                      role="tab"
                      type="button"
                    >
                      Sprite pixels
                    </button>
                    <button
                      aria-selected={trainerWorkspaceMode === 'anatomy'}
                      className={trainerWorkspaceMode === 'anatomy' ? 'is-active' : ''}
                      onClick={() => setTrainerWorkspaceMode('anatomy')}
                      role="tab"
                      type="button"
                    >
                      Anatomy workshop
                    </button>
                    <button
                      aria-selected={trainerWorkspaceMode === 'builder'}
                      className={trainerWorkspaceMode === 'builder' ? 'is-active' : ''}
                      onClick={() => setTrainerWorkspaceMode('builder')}
                      role="tab"
                      type="button"
                    >
                      Trainer builder
                    </button>
                  </span>
                )}
                {detail.graphics.length > 1 && (
                  <span className="sprite-studio-group" role="tablist">
                    {detail.graphics.map((graphic) => (
                      <button
                        aria-selected={activePart === graphic.part}
                        className={activePart === graphic.part ? 'is-active' : ''}
                        key={graphic.part}
                        onClick={() => {
                          setActivePart(graphic.part)
                          setSelectedFrame(0)
                        }}
                        type="button"
                      >
                        {graphic.part}
                      </button>
                    ))}
                  </span>
                )}
                {detail.palettes.length > 1 && (
                  <span className="sprite-studio-group" role="tablist">
                    {detail.palettes.map((palette) => (
                      <button
                        aria-selected={activeVariant === palette.variant}
                        className={activeVariant === palette.variant ? 'is-active' : ''}
                        key={palette.variant}
                        onClick={() => setActiveVariant(palette.variant)}
                        type="button"
                      >
                        {palette.variant}
                      </button>
                    ))}
                  </span>
                )}
                {frameCount > 1 && (
                  <span className="sprite-studio-group" role="tablist">
                    {Array.from({ length: frameCount }, (_, at) => (
                      <button
                        aria-selected={frame === at}
                        className={frame === at ? 'is-active' : ''}
                        key={at}
                        onClick={() => setSelectedFrame(at)}
                        title={`Frame ${at + 1} of ${frameCount} ([ and ] step)`}
                        type="button"
                      >
                        frame {at + 1}
                      </button>
                    ))}
                    <button
                      onClick={copyFrameToRest}
                      title="Copy this frame's pixels into every other frame"
                      type="button"
                    >
                      copy to rest
                    </button>
                  </span>
                )}
                <span className="sprite-studio-group">
                  {(
                    [
                      ['paint', 'Paint (B) — drag to draw with the selected colour'],
                      ['fill', 'Fill (G) — flood a connected region'],
                      ['pick', 'Pick (I) — read a pixel back into the palette selection']
                    ] as const
                  ).map(([candidate, hint]) => (
                    <button
                      aria-pressed={tool === candidate}
                      className={tool === candidate ? 'is-active' : ''}
                      key={candidate}
                      onClick={() => setTool(candidate)}
                      title={hint}
                      type="button"
                    >
                      {candidate}
                    </button>
                  ))}
                </span>
                <label title="Zoom (= and -)">
                  Zoom
                  <input
                    max={12}
                    min={3}
                    onChange={(event) => setZoom(Number(event.target.value))}
                    type="range"
                    value={zoom}
                  />
                </label>
                <label
                  className="sprite-studio-check"
                  title={`Tint pixels that differ from the ${isProject ? 'project source' : 'ROM'} (C): red erased, green added, amber recoloured`}
                >
                  <input
                    checked={showComparison}
                    onChange={(event) => setShowComparison(event.target.checked)}
                    type="checkbox"
                  />
                  Compare{comparison ? ` (${comparison.changed} changed)` : ''}
                </label>
                <span className="sprite-studio-group">
                  <button
                    disabled={history.past.length === 0}
                    onClick={undo}
                    title="Undo (⌘Z)"
                    type="button"
                  >
                    Undo
                  </button>
                  <button
                    disabled={history.future.length === 0}
                    onClick={redo}
                    title="Redo (⌘⇧Z)"
                    type="button"
                  >
                    Redo
                  </button>
                  <button disabled={!dirty} onClick={revert} type="button">
                    Revert
                  </button>
                  <button
                    disabled={!activePixels || busy}
                    onClick={() => void exportPng()}
                    type="button"
                  >
                    Export PNG
                  </button>
                </span>
              </section>

              {kind === 'trainer-portrait' &&
                trainerWorkspaceMode === 'anatomy' &&
                framePixels &&
                bankColors.length === 16 && (
                  <TrainerAnatomyWorkshop
                    assetId={detail.id}
                    key={`${detail.id}-${documentVersion}`}
                    label={detail.label}
                    onSelectSource={selectAsset}
                    palette={bankColors}
                    pixels={framePixels}
                    studyThumbnails={studyThumbnails}
                  />
                )}

              {kind === 'trainer-portrait' && trainerWorkspaceMode === 'builder' && (
                <TrainerBuilder
                  assets={list?.assets ?? []}
                  key={`${detail.id}-${documentVersion}`}
                  onUseAssembly={useTrainerAssembly}
                  sessionId={sessionId}
                  targetId={detail.id}
                />
              )}

              <div
                className={
                  kind === 'trainer-portrait' && trainerWorkspaceMode !== 'pixels'
                    ? 'sprite-studio-editor sprite-studio-editor--hidden'
                    : 'sprite-studio-editor'
                }
              >
                <div className="sprite-studio-canvas">
                  {framePixels && activeGraphic && bankColors.length === 16 && (
                    <PixelGrid
                      comparison={frameComparisonKinds}
                      ghost={ghostPixels}
                      height={frameH}
                      onPaint={paintPixel}
                      onPaintStart={startStroke}
                      paintOnDrag={tool === 'paint'}
                      palette={bankColors}
                      pixels={framePixels}
                      scale={zoom}
                      showGrid={zoom >= 6}
                      width={activeGraphic.width}
                    />
                  )}
                </div>

                <aside className="sprite-studio-side">
                  {frameCount > 1 && animationPixels && activeGraphic && (
                    <section>
                      <h2>Animation</h2>
                      <div className="sprite-studio-animation">
                        <PixelGrid
                          height={frameH}
                          palette={bankColors}
                          pixels={animationPixels}
                          scale={2}
                          showGrid={false}
                          width={activeGraphic.width}
                        />
                      </div>
                      <label className="sprite-studio-check" title="Onion skin (O)">
                        <input
                          checked={onionSkin}
                          onChange={(event) => setOnionSkin(event.target.checked)}
                          type="checkbox"
                        />
                        Ghost the neighbouring frame under the canvas
                      </label>
                    </section>
                  )}
                  <section>
                    <h2>
                      {detail.iconPaletteCount !== undefined
                        ? 'Shared icon palettes'
                        : `Palette · ${activeVariant}`}
                    </h2>
                    {activeColors && (
                      <PaletteEditor
                        bankLabel={
                          detail.iconPaletteCount !== undefined
                            ? (bankAt) => `Shared icon palette ${bankAt}`
                            : undefined
                        }
                        colors={activeColors}
                        isBankEditable={detail.paletteEditable === false ? () => false : undefined}
                        onSelect={setPaletteSlot}
                        selected={paletteSlot}
                      />
                    )}
                    {detail.iconPaletteCount !== undefined && (
                      <div className="sprite-studio-group" role="tablist">
                        {Array.from({ length: detail.iconPaletteCount }, (_, at) => (
                          <button
                            aria-selected={iconPaletteDraft === at}
                            className={iconPaletteDraft === at ? 'is-active' : ''}
                            key={at}
                            onClick={() => {
                              setIconPaletteDraft(at)
                              setPaletteSlot({ bank: at, index: paletteSlot?.index ?? 1 })
                              setPreview(null)
                            }}
                            title={`Draw this icon with shared palette ${at}`}
                            type="button"
                          >
                            use {at}
                          </button>
                        ))}
                      </div>
                    )}
                    {paletteSlot && activeColors && detail.paletteEditable !== false && (
                      <ColorPicker
                        color={activeColors[paletteSlot.bank * 16 + paletteSlot.index] ?? 0}
                        onChange={setColor}
                      />
                    )}
                    <p className="sprite-studio-note">
                      {detail.paletteEditable === false
                        ? 'Icon palettes are shared by a third of the dex each, so their ' +
                          'colours are read-only here — choose which one this icon uses instead. '
                        : 'Index 0 is the transparent colour in battle; it shows as a checker. '}
                      Keys 0–9 select an index; B, G, and I switch tools.
                    </p>
                  </section>

                  <section>
                    <h2>Import image</h2>
                    {kind === 'trainer-portrait' && (
                      <>
                        <label className="sprite-studio-check">
                          <input
                            checked={prepareTrainerConcept}
                            disabled={busy}
                            onChange={(event) => setPrepareTrainerConcept(event.target.checked)}
                            type="checkbox"
                          />
                          Prepare arbitrary-size concept art for Emerald
                        </label>
                        {prepareTrainerConcept && (
                          <div className="sprite-studio-import-options">
                            <label>
                              Skin ramp
                              <select
                                disabled={busy}
                                onChange={(event) =>
                                  setTrainerSkinProfile(event.target.value as TrainerSkinProfile)
                                }
                                value={trainerSkinProfile}
                              >
                                <option value="emerald-three-tone">
                                  Emerald three-tone (Lucy)
                                </option>
                                <option value="classic">Classic light</option>
                                <option value="pale">Pale warm</option>
                                <option value="warm">Warm</option>
                                <option value="medium">Medium</option>
                              </select>
                            </label>
                            <label>
                              Elemental accent
                              <select
                                disabled={busy}
                                onChange={(event) =>
                                  setTrainerEffectTheme(event.target.value as TrainerEffectTheme)
                                }
                                value={trainerEffectTheme}
                              >
                                <option value="none">None</option>
                                <option value="ghost">Ghost wisps</option>
                                <option value="electric">Electricity</option>
                                <option value="ice">Ice</option>
                                <option value="fire">Fire</option>
                              </select>
                            </label>
                            <label>
                              Horizontal fit · {trainerHorizontalPercent}%
                              <input
                                disabled={busy}
                                max={125}
                                min={90}
                                onChange={(event) =>
                                  setTrainerHorizontalPercent(Number(event.target.value))
                                }
                                type="range"
                                value={trainerHorizontalPercent}
                              />
                            </label>
                            <label className="sprite-studio-check">
                              <input
                                checked={trainerPreservePixelEdges}
                                disabled={busy}
                                onChange={(event) =>
                                  setTrainerPreservePixelEdges(event.target.checked)
                                }
                                type="checkbox"
                              />
                              Preserve source pixel blocks instead of smoothing
                            </label>
                            {trainerEffectTheme === 'electric' && (
                              <label className="sprite-studio-check">
                                <input
                                  checked={addElectricArcs}
                                  disabled={busy}
                                  onChange={(event) => setAddElectricArcs(event.target.checked)}
                                  type="checkbox"
                                />
                                Add palette-native lightning arcs around the silhouette
                              </label>
                            )}
                          </div>
                        )}
                      </>
                    )}
                    <input
                      accept="image/*"
                      disabled={busy}
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file) void importImage(file)
                        event.target.value = ''
                      }}
                      ref={fileInputRef}
                      type="file"
                    />
                    <label className="sprite-studio-check">
                      <input
                        checked={keyOutBackground}
                        disabled={busy}
                        onChange={(event) => setKeyOutBackground(event.target.checked)}
                        type="checkbox"
                      />
                      {kind === 'trainer-portrait' && prepareTrainerConcept
                        ? 'Remove an edge-connected background when the image has no alpha'
                        : 'Treat the top-left colour as transparent'}
                    </label>
                    <p className="sprite-studio-note">
                      {kind === 'trainer-portrait' && prepareTrainerConcept
                        ? 'Crops and fits the subject, reserves the selected audited Emerald skin ramp, ' +
                          'protects the selected battle-animation accent ramp, and fits clothing ' +
                          'into the remaining palette slots. Each portrait keeps its own palette.'
                        : `Replaces the ${activePart} sheet and the first bank of the ` +
                          `${activeVariant} palette, quantized to sixteen GBA colours.`}
                    </p>
                  </section>

                  <section>
                    <h2>{isProject ? 'Write project source' : 'Save to ROM'}</h2>
                    {isProject && detail.sourceFiles && (
                      <div className="sprite-studio-source-files">
                        {detail.sourceFiles.map((file) => (
                          <div key={file.path}>
                            <strong>{file.role}</strong>
                            <code>{file.path}</code>
                            <span>Declared by {file.declaredBy}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {sharedWithOthers.length > 0 && (
                      <label className="sprite-studio-check sprite-studio-check--warn">
                        <input
                          checked={acceptShared}
                          onChange={(event) => setAcceptShared(event.target.checked)}
                          type="checkbox"
                        />
                        Also changes {kind === 'species' ? 'species' : 'portraits'}{' '}
                        {sharedWithOthers.join(', ')}, which share this data
                      </label>
                    )}
                    {dirty ? (
                      <p className="sprite-studio-note">Changed: {changedParts.join(', ')}</p>
                    ) : (
                      <p className="sprite-studio-note">
                        The draft matches the {isProject ? 'project source' : 'ROM'}.
                      </p>
                    )}
                    <div className="sprite-studio-actions">
                      <button
                        disabled={!dirty || busy}
                        onClick={() => void prepare()}
                        type="button"
                      >
                        Prepare
                      </button>
                      <button
                        disabled={!preview?.preview.canApply || busy}
                        onClick={() => void apply()}
                        type="button"
                      >
                        Apply
                      </button>
                    </div>
                    {preview && (
                      <ul className="sprite-studio-streams">
                        {preview.streams.map((stream) => (
                          <li key={stream.part}>
                            {stream.part}: {stream.originalSpan} B → {stream.encoded} B,{' '}
                            {stream.strategy === 'source-file'
                              ? `source file · ${stream.sourcePath}`
                              : stream.strategy === 'in-place'
                                ? 'in place'
                                : `relocated to 0x${stream.destinationOffset
                                    .toString(16)
                                    .toUpperCase()}`}
                          </li>
                        ))}
                        <li>{preview.preview.changedByteCount} bytes change in total.</li>
                      </ul>
                    )}
                    {error && <p className="sprite-studio-error">{error}</p>}
                    {notice && !error && <p className="sprite-studio-note">{notice}</p>}
                  </section>
                </aside>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  )
}
