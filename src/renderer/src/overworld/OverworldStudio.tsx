import type {
  ChangeSetPreview,
  MapRender,
  OverworldAtlas,
  OverworldCharacterRecipe,
  OverworldGraphicPayload
} from '@gen3/contracts'
import { bgr555ToCss, unpackBgr555 } from '@gen3/gba-graphics/color'
import { decodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ColorPicker } from '../graphics/ColorPicker'
import { PaletteEditor, type PaletteSlot } from '../graphics/PaletteEditor'
import { PixelGrid } from '../graphics/PixelGrid'
import { AnimationLab } from './AnimationLab'
import { fromBase64 } from '../map/payload'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { FilterSelect } from './FilterSelect'
import { OverworldContextPreview } from './OverworldContextPreview'
import {
  CREATOR_ZONES,
  addCustomComponent,
  componentOwnedPixelCount,
  componentPreviewPixels,
  composeCreatorFrames,
  createCreatorDocument,
  creatorFromRecipeState,
  creatorToExportState,
  editCreatorPixel,
  projectCreatorLinkedFrames,
  remapCreatorIndices,
  removeCreatorComponent,
  replaceZoneDonor,
  toggleCreatorComponent,
  zoneComponentId,
  type CreatorDocument,
  type CreatorEditMode,
  type CreatorZoneId
} from './creator-model'
import {
  applyCreatorRectangle,
  beginCreatorHistoryTransaction,
  commitCreatorHistoryTransaction,
  compareCreatorFrames,
  copyCreatorPose,
  createCreatorHistory,
  creatorHistoryCanRedo,
  creatorHistoryCanUndo,
  creatorHistoryIsDirty,
  deriveCreatorMaskOverlay,
  diagnoseCreatorDocument,
  fillCreatorLayer,
  markCreatorHistorySaved,
  mirrorCreatorLayer,
  recordCreatorHistory,
  redoCreatorHistory,
  undoCreatorHistory,
  type CreatorAuthoringSnapshot,
  type CreatorHistory
} from './creator-history'
import {
  OVERWORLD_PALETTE_ROLES,
  applyPaletteRemapPlan,
  buildPaletteRemapPlan,
  createSemanticPaletteMetadata,
  createRawPaletteMetadata,
  createStockSemanticPaletteMetadata,
  formatPaletteRemapReport,
  type OverworldPaletteRole
} from './palette-grammar'
import { analyzePaletteIndexUsage } from './palette-usage'
import {
  WARDROBE_CATEGORIES,
  createWardrobeCatalog,
  currentWardrobeEntry,
  filterWardrobe,
  wardrobeCompatibility,
  wardrobeComponentLayers,
  wardrobeMatchReason,
  wardrobePreviewPixels,
  type WardrobeBodyClass,
  type WardrobeCategory
} from './wardrobe'
import { forgetSpriteGallery } from '../map/sprite-gallery-cache'
import { importOverworldSheet } from './sheet-import'
import './overworld-studio.css'

const EMPTY_ATLAS: OverworldAtlas = {
  status: 'unavailable',
  reason: '',
  graphics: [],
  palettes: [],
  runtimeGraphicsIdBase: 240,
  issues: []
}

const ROLE_LABELS = [
  'Face south',
  'Face north',
  'Face west',
  'Walk south A',
  'Walk south B',
  'Walk north A',
  'Walk north B',
  'Walk west A',
  'Walk west B'
] as const

const INDEX_ROLES = [
  'Transparent',
  'Shared 1',
  'Shared 2',
  'Shared 3',
  'Shared 4',
  'Colour A · light',
  'Colour A · mid',
  'Colour A · dark',
  'Colour B · light',
  'Colour B · mid',
  'Colour B · dark',
  'Colour C · light',
  'Colour C · mid',
  'Colour C · dark',
  'White / highlight',
  'Outline'
] as const

const STOCK_NPC_PALETTE_TAGS = new Set([0x1103, 0x1104, 0x1105, 0x1106])

type Direction = 'south' | 'north' | 'west' | 'east'
type CreatorWorkspaceMode = 'creator' | 'part-lab'
type StudioTab = 'build' | 'paint' | 'layers' | 'colours' | 'animate' | 'map'

/**
 * The studio, one job per tab.
 *
 * It was one page six screens tall: parts, layers, a canvas, a palette, the
 * animation lab, a map and the publish panel stacked in that order, so moving
 * between "pick a jacket" and "fix one pixel" was a scroll past everything
 * else. The walk preview and the poses stay above the tabs, because every tab
 * is about how those look.
 */
const STUDIO_TABS: readonly {
  readonly id: StudioTab
  readonly label: string
  readonly hint: string
  /** Only for the standard nine-pose person the creator can rebuild. */
  readonly needsRig: boolean
}[] = [
  {
    id: 'build',
    label: 'Build',
    hint: 'Mix head, top and bottom from other people',
    needsRig: true
  },
  { id: 'paint', label: 'Paint', hint: 'Paint pixels on one pose', needsRig: true },
  {
    id: 'layers',
    label: 'Layers',
    hint: 'Hats, accessories and fix-ups as layers',
    needsRig: true
  },
  { id: 'colours', label: 'Colours', hint: 'The 16 colours this character wears', needsRig: false },
  { id: 'animate', label: 'Animate', hint: 'Play the animations, add frames', needsRig: false },
  {
    id: 'map',
    label: 'On the map',
    hint: 'See it standing where it appears in the game',
    needsRig: false
  }
]

const DIRECTION_ARROWS: Record<Direction, string> = {
  south: '↓',
  north: '↑',
  west: '←',
  east: '→'
}
type CharacterArtifactKind = 'recipe' | 'png' | 'decomp-bundle' | 'character-bundle'
type CreatorShapeTool = 'pencil' | 'fill' | 'rectangle'
interface CreatorRectangleAnchor {
  readonly offset: number
  readonly frameIndex: number
  readonly componentId: string
}
type WardrobePaletteMode = 'raw' | 'semantic'
type WardrobeRampRoute = 'stock' | 'swap-a-b' | 'swap-a-c' | 'swap-b-c'

interface OverworldStudioProps {
  readonly documentVersion: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
  readonly sessionId: string | null
}

export function OverworldStudio({
  documentVersion,
  onDraftStateChange,
  sessionId
}: OverworldStudioProps): React.JSX.Element {
  const [atlas, setAtlas] = useState<OverworldAtlas>(EMPTY_ATLAS)
  const [loading, setLoading] = useState(Boolean(sessionId))
  const [error, setError] = useState<string | null>(null)
  // Kept across a tab switch: the search, the filter and (per document) the
  // character being edited; the atlas load keeps it while it still exists.
  const [search, setSearch] = useSessionState('overworld.search', '')
  const [standardOnly, setStandardOnly] = useSessionState('overworld.standardOnly', true)
  const [selectedId, setSelectedId] = useSessionState<number | null>(
    `overworld.selected:${sessionId ?? ''}`,
    null
  )
  const [draftGraphic, setDraftGraphic] = useState<OverworldGraphicPayload | null>(null)
  const [draftFrames, setDraftFrames] = useState<number[][]>([])
  const [selectedFrame, setSelectedFrame] = useState(0)
  const [selectedIndex, setSelectedIndex] = useState(1)
  const [paletteTag, setPaletteTag] = useState<number | null>(null)
  const [draftPalette, setDraftPalette] = useState<number[]>([])
  const [paletteSlot, setPaletteSlot] = useState<PaletteSlot | null>({ bank: 0, index: 1 })
  const [direction, setDirection] = useState<Direction>('south')
  const [animationStep, setAnimationStep] = useState(0)
  const [acceptSharedGraphics, setAcceptSharedGraphics] = useState(false)
  const [acceptSharedPalette, setAcceptSharedPalette] = useState(false)
  const [newCharacterName, setNewCharacterName] = useState('')
  // Sharing is the default: a new townsperson in the source's colours costs no
  // palette, and a draft whose colours moved cannot share anyway (see below).
  const [newCharacterOwnPalette, setNewCharacterOwnPalette] = useState(false)
  const [newCharacterOpen, setNewCharacterOpen] = useState(false)
  // A new character is a new id, and the id is only known once the project has
  // been re-read. These carry "select whatever just appeared" across that read:
  // the staged plan that will create it, then the ids that existed before.
  const createPreviewId = useRef<string | null>(null)
  const sheetInput = useRef<HTMLInputElement>(null)
  const moreMenu = useRef<HTMLDetailsElement>(null)
  // The shell bumps `documentVersion` when a ROM changes but not when a
  // project does, so on a project Apply wrote the files and the studio went on
  // showing what they held before — the draft still "unsaved", a new
  // character nowhere. The studio re-reads after its own Apply instead.
  const [reloads, setReloads] = useState(0)
  const selectNewAfterReload = useRef<ReadonlySet<number> | null>(null)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [creator, setCreator] = useState<CreatorDocument | null>(null)
  const [tab, setTab] = useState<StudioTab>('build')
  // Part Lab is the Layers tab now, so which mode the canvas paints in follows
  // the tab rather than being a second switch to keep in step with it.
  const creatorMode: CreatorWorkspaceMode = tab === 'layers' ? 'part-lab' : 'creator'
  const setCreatorMode = (mode: CreatorWorkspaceMode): void =>
    setTab((current) => (mode === 'part-lab' ? 'layers' : current === 'layers' ? 'paint' : current))
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null)
  const [labEditMode, setLabEditMode] = useState<CreatorEditMode>('paint')
  const [newPartName, setNewPartName] = useState('New accessory')
  const [newPartSlot, setNewPartSlot] = useState('accessory')
  const [artifactNotice, setArtifactNotice] = useState<string | null>(null)
  const [creatorHistory, setCreatorHistory] = useState<CreatorHistory | null>(null)
  const [labShapeTool, setLabShapeTool] = useState<CreatorShapeTool>('pencil')
  const [rectangleAnchor, setRectangleAnchor] = useState<CreatorRectangleAnchor | null>(null)
  const [showMaskOverlay, setShowMaskOverlay] = useState(true)
  const [showFrameComparison, setShowFrameComparison] = useState(false)
  const [copyPoseTarget, setCopyPoseTarget] = useState(0)
  const [copyPoseMirrored, setCopyPoseMirrored] = useState(false)
  const [wardrobeCategory, setWardrobeCategory] = useState<WardrobeCategory>('head')
  const [wardrobeSearch, setWardrobeSearch] = useState('')
  const [wardrobeBodyClass, setWardrobeBodyClass] = useState<WardrobeBodyClass | 'all'>('all')
  const [selectedWardrobeId, setSelectedWardrobeId] = useState<string | null>(null)
  const [wardrobePaletteMode, setWardrobePaletteMode] = useState<WardrobePaletteMode>('raw')
  const [wardrobeRampRoute, setWardrobeRampRoute] = useState<WardrobeRampRoute>('stock')
  const [makerIndexRoute, setMakerIndexRoute] = useState<number[]>(identityIndexRoute)
  const [showIndexUsage, setShowIndexUsage] = useState(false)
  const [selectedUsageIndex, setSelectedUsageIndex] = useState(0)
  const [contextResult, setContextResult] = useState<{
    readonly key: string
    readonly render: MapRender | null
    readonly error: string | null
  }>({ key: '', render: null, error: null })

  useEffect(() => {
    let canceled = false
    if (!sessionId) {
      return () => undefined
    }

    void requireStudioApi()
      .readOverworldAtlas(sessionId)
      .then((result) => {
        if (canceled) return
        setError(null)
        setAtlas(result)
        const before = selectNewAfterReload.current
        const created = before
          ? result.graphics.find((candidate) => !before.has(candidate.graphicsId))
          : undefined
        if (created) {
          selectNewAfterReload.current = null
          setSelectedId(created.graphicsId)
          return
        }
        setSelectedId((current) => {
          if (
            current !== null &&
            result.graphics.some((graphic) => graphic.graphicsId === current)
          ) {
            return current
          }
          return (
            result.graphics.find((graphic) => graphic.rig === 'standard-human-16x32')?.graphicsId ??
            result.graphics[0]?.graphicsId ??
            null
          )
        })
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(messageOf(cause, 'The overworld catalogue could not be read.'))
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })

    return () => {
      canceled = true
    }
  }, [documentVersion, reloads, sessionId])

  const graphic = useMemo(
    () => atlas.graphics.find((candidate) => candidate.graphicsId === selectedId) ?? null,
    [atlas.graphics, selectedId]
  )
  const palettesByTag = useMemo(() => {
    const result = new Map<number, OverworldAtlas['palettes'][number]>()
    for (const palette of atlas.palettes) {
      // Runtime tag lookup resolves the first table entry. The main process
      // already sends that canonical entry; preserve the same rule here.
      if (!result.has(palette.tag)) result.set(palette.tag, palette)
    }
    return result
  }, [atlas.palettes])

  // A different catalogue object is an authoritative draft reset boundary.
  // Adjusting local state during render makes that transition atomic: children
  // never commit one graphic with another graphic's frames or palette.
  if (graphic !== draftGraphic) {
    setDraftGraphic(graphic)
    if (graphic) {
      const palette = palettesByTag.get(graphic.paletteTag)
      const sourceFrames = pixelsOf(graphic)
      setDraftFrames(sourceFrames)
      const nextCreator =
        graphic.rig === 'standard-human-16x32'
          ? createCreatorDocument(graphic.graphicsId, sourceFrames)
          : null
      setCreator(nextCreator)
      setCreatorHistory(
        nextCreator
          ? createCreatorHistory({
              document: nextCreator,
              paletteTag: graphic.paletteTag,
              paletteColors: palette ? [...palette.colors] : new Array(16).fill(0)
            })
          : null
      )
      setSelectedComponentId(nextCreator?.components[0]?.id ?? null)
      setSelectedFrame(0)
      setPaletteTag(graphic.paletteTag)
      setDraftPalette(palette ? [...palette.colors] : new Array(16).fill(0))
      setPaletteSlot({ bank: 0, index: 1 })
      setSelectedIndex(1)
    } else {
      setDraftFrames([])
      setCreator(null)
      setCreatorHistory(null)
      setSelectedComponentId(null)
      setPaletteTag(null)
      setDraftPalette([])
    }
    setAcceptSharedGraphics(false)
    setAcceptSharedPalette(false)
    setPreview(null)
    setError(null)
    setCreatorMode('creator')
    setLabEditMode('paint')
    setArtifactNotice(null)
    setSelectedWardrobeId(null)
    setLabShapeTool('pencil')
    setRectangleAnchor(null)
    setShowMaskOverlay(true)
    setShowFrameComparison(false)
    setWardrobePaletteMode('raw')
    setWardrobeRampRoute('stock')
    setMakerIndexRoute(identityIndexRoute())
    setSelectedUsageIndex(0)
  }

  const selectedPalette = paletteTag === null ? null : (palettesByTag.get(paletteTag) ?? null)
  const storedFrames = useMemo(() => pixelsOf(graphic), [graphic])
  const standardDonors = useMemo(
    () => atlas.graphics.filter((candidate) => candidate.rig === 'standard-human-16x32'),
    [atlas.graphics]
  )
  const paletteOptions = useMemo(
    () =>
      atlas.palettes.map((palette) => ({
        value: palette.tag,
        label: paletteOptionLabel(palette),
        keywords: `tag ${palette.tag} slot ${palette.paletteSlots.join(' ')} ${palette.assignableToStandardHuman ? 'assignable standard human' : 'inspect edit only'}`,
        disabled:
          palette.tag !== graphic?.paletteTag &&
          (!graphic?.paletteAssignmentSupported || !palette.assignableToStandardHuman)
      })),
    [atlas.palettes, graphic]
  )
  const wardrobeCatalog = useMemo(
    () =>
      createWardrobeCatalog(
        standardDonors.map((donor) => ({
          graphicsId: donor.graphicsId,
          label: donor.label,
          paletteTag: donor.paletteTag,
          frames: pixelsOf(donor)
        }))
      ),
    [standardDonors]
  )
  const visibleWardrobe = useMemo(
    () =>
      filterWardrobe(wardrobeCatalog, {
        category: wardrobeCategory,
        search: wardrobeSearch,
        featuredOnly: false,
        bodyClass: wardrobeBodyClass
      }),
    [wardrobeBodyClass, wardrobeCatalog, wardrobeCategory, wardrobeSearch]
  )
  const wardrobeSearchActive = wardrobeSearch.trim().length > 0
  const selectedWardrobeEntry = useMemo(
    () => wardrobeCatalog.find((entry) => entry.id === selectedWardrobeId) ?? null,
    [selectedWardrobeId, wardrobeCatalog]
  )
  const targetWardrobeEntry = useMemo(() => {
    if (!graphic) return null
    const zoneId = WARDROBE_CATEGORIES.find((category) => category.id === wardrobeCategory)?.zoneId
    const equippedId = creator?.components.find(
      (component) => component.id === (zoneId ? zoneComponentId(zoneId) : '')
    )?.provenance.sourceGraphicsId
    return currentWardrobeEntry(wardrobeCatalog, wardrobeCategory, equippedId ?? graphic.graphicsId)
  }, [creator, graphic, wardrobeCatalog, wardrobeCategory])
  const wardrobeNotes = useMemo(
    () =>
      selectedWardrobeEntry && targetWardrobeEntry && paletteTag !== null
        ? wardrobeCompatibility(selectedWardrobeEntry, targetWardrobeEntry, paletteTag)
        : [],
    [paletteTag, selectedWardrobeEntry, targetWardrobeEntry]
  )
  const wardrobePalettePlan = useMemo(() => {
    if (
      wardrobePaletteMode !== 'semantic' ||
      !selectedWardrobeEntry ||
      !selectedPalette ||
      paletteTag === null
    ) {
      return null
    }
    const donorPalette = palettesByTag.get(selectedWardrobeEntry.paletteTag)
    if (!donorPalette) return null
    if (!STOCK_NPC_PALETTE_TAGS.has(donorPalette.tag) || !STOCK_NPC_PALETTE_TAGS.has(paletteTag)) {
      return null
    }
    const routedRoles = paletteRolesForRoute(wardrobeRampRoute)
    const source =
      wardrobeRampRoute === 'stock'
        ? createStockSemanticPaletteMetadata({
            sourcePaletteTag: donorPalette.tag,
            sourcePaletteColors: donorPalette.colors
          })
        : createSemanticPaletteMetadata({
            paletteRoles: routedRoles,
            sourcePaletteTag: donorPalette.tag,
            sourcePaletteColors: donorPalette.colors,
            grammarId: `emerald-stock-overworld-v1:${wardrobeRampRoute}`,
            mappingSource: 'explicit'
          })
    return buildPaletteRemapPlan({
      layers: wardrobeComponentLayers(selectedWardrobeEntry),
      source,
      target: createStockSemanticPaletteMetadata({
        sourcePaletteTag: paletteTag,
        sourcePaletteColors: draftPalette
      })
    })
  }, [
    draftPalette,
    paletteTag,
    palettesByTag,
    selectedPalette,
    selectedWardrobeEntry,
    wardrobePaletteMode,
    wardrobeRampRoute
  ])
  const selectedWardrobePreview = useMemo(() => {
    if (!selectedWardrobeEntry) return null
    const raw = wardrobeComponentLayers(selectedWardrobeEntry)
    const layers =
      wardrobePaletteMode === 'semantic' && wardrobePalettePlan?.canApply
        ? applyPaletteRemapPlan(raw, wardrobePalettePlan)
        : raw
    return layers[selectedFrame].map((value) => (value === -1 ? 0 : value))
  }, [selectedFrame, selectedWardrobeEntry, wardrobePaletteMode, wardrobePalettePlan])
  const linkedFrameGroups = useMemo(() => linkedGroupsOf(graphic), [graphic])
  const selectedComponent = useMemo(
    () => creator?.components.find((component) => component.id === selectedComponentId) ?? null,
    [creator, selectedComponentId]
  )
  const selectedMaskOverlay = useMemo(
    () =>
      selectedComponent && selectedComponent.layers[selectedFrame]
        ? deriveCreatorMaskOverlay(selectedComponent.layers[selectedFrame])
        : null,
    [selectedComponent, selectedFrame]
  )
  const frameComparison = useMemo(
    () =>
      draftFrames[selectedFrame]?.length === 16 * 32 &&
      storedFrames[selectedFrame]?.length === 16 * 32
        ? compareCreatorFrames(draftFrames[selectedFrame], storedFrames[selectedFrame])
        : null,
    [draftFrames, selectedFrame, storedFrames]
  )
  const creatorDiagnostics = useMemo(
    () => (creator ? diagnoseCreatorDocument(creator, linkedFrameGroups) : []),
    [creator, linkedFrameGroups]
  )
  const sharedGraphicsIds = useMemo(
    () =>
      graphic
        ? [...new Set([...graphic.descriptorSharedByIds, ...graphic.imageSharedByIds])].sort(
            (left, right) => left - right
          )
        : [],
    [graphic]
  )

  const framesDirty = useMemo(
    () => !framesEqual(storedFrames, draftFrames),
    [draftFrames, storedFrames]
  )
  const makerIndexUsage = useMemo(() => {
    const counts = new Array<number>(16).fill(0)
    for (const frame of draftFrames) {
      for (const index of frame) counts[index] += 1
    }
    return counts
  }, [draftFrames])
  const selectedIndexUsage = useMemo(
    () => (creator ? analyzePaletteIndexUsage(creator, draftFrames, selectedIndex) : null),
    [creator, draftFrames, selectedIndex]
  )
  const selectedUsage = graphic?.usages[selectedUsageIndex] ?? null
  const contextKey = selectedUsage
    ? `${sessionId ?? ''}:${documentVersion}:${selectedUsage.group}.${selectedUsage.number}`
    : ''
  const contextRender = contextResult.key === contextKey ? contextResult.render : null
  const contextError = contextResult.key === contextKey ? contextResult.error : null
  const contextLoading = contextKey.length > 0 && contextResult.key !== contextKey
  const usageOptions = useMemo(
    () =>
      (graphic?.usages ?? []).map((usage, index) => ({
        value: index,
        label: `${usage.mapName} · object #${usage.localId}`,
        keywords: `map ${usage.group}.${usage.number} local id ${usage.localId}`
      })),
    [graphic]
  )
  const makerIndexRouteChanges = useMemo(
    () =>
      makerIndexRoute.reduce(
        (total, target, source) => total + (target === source ? 0 : makerIndexUsage[source]),
        0
      ),
    [makerIndexRoute, makerIndexUsage]
  )
  const makerIndexOptions = useMemo(
    () =>
      draftPalette.map((color, index) => ({
        value: index,
        label: `${index} · ${INDEX_ROLES[index]} · 0x${color.toString(16).toUpperCase().padStart(4, '0')}`,
        keywords: `${INDEX_ROLES[index]} ${decodeBgr555SearchTerms(color)}`
      })),
    [draftPalette]
  )
  const paletteDirty = useMemo(
    () =>
      selectedPalette !== null &&
      (selectedPalette.colors.length !== draftPalette.length ||
        selectedPalette.colors.some((color, index) => color !== draftPalette[index])),
    [draftPalette, selectedPalette]
  )
  const paletteAssignmentDirty = graphic !== null && paletteTag !== graphic.paletteTag
  // The identifier the project's enum will carry, so the button refuses a
  // name the header could not spell before the channel has to.
  const newCharacterNamed = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u.test(newCharacterName)
  const graphicsImpactIds = useMemo(
    () =>
      graphic
        ? [
            ...new Set([
              ...(framesDirty ? graphic.imageSharedByIds : []),
              ...(paletteAssignmentDirty ? graphic.descriptorSharedByIds : [])
            ])
          ].sort((left, right) => left - right)
        : [],
    [framesDirty, graphic, paletteAssignmentDirty]
  )
  const paletteImpactIds = useMemo(
    () =>
      selectedPalette
        ? [
            ...new Set([
              ...selectedPalette.graphicsIds,
              ...(paletteAssignmentDirty && graphic ? graphic.descriptorSharedByIds : [])
            ])
          ].sort((left, right) => left - right)
        : [],
    [graphic, paletteAssignmentDirty, selectedPalette]
  )
  const romDirty = framesDirty || paletteDirty || paletteAssignmentDirty
  const creatorDirty = creatorHistory ? creatorHistoryIsDirty(creatorHistory) : false
  const dirty = romDirty || creatorDirty

  useEffect(() => {
    onDraftStateChange(dirty, graphic ? `overworld graphic #${graphic.graphicsId}` : 'overworld')
  }, [dirty, graphic, onDraftStateChange])

  useEffect(() => () => onDraftStateChange(false, 'overworld'), [onDraftStateChange])

  useEffect(() => {
    const timer = window.setInterval(() => setAnimationStep((step) => (step + 1) % 4), 135)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let canceled = false
    if (!sessionId || !selectedUsage) return () => undefined
    void requireStudioApi()
      .readMapRender(sessionId, selectedUsage.group, selectedUsage.number)
      .then((result) => {
        if (canceled) return
        if (result.status !== 'ready') {
          setContextResult({
            key: contextKey,
            render: null,
            error: result.reason || 'That map cannot be rendered.'
          })
          return
        }
        setContextResult({ key: contextKey, render: result, error: null })
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setContextResult({
            key: contextKey,
            render: null,
            error: messageOf(cause, 'That placement could not be rendered.')
          })
        }
      })
    return () => {
      canceled = true
    }
  }, [contextKey, selectedUsage, sessionId])

  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    return atlas.graphics.filter((candidate) => {
      if (standardOnly && candidate.rig !== 'standard-human-16x32') return false
      return (
        needle.length === 0 ||
        candidate.label.toLocaleLowerCase().includes(needle) ||
        String(candidate.graphicsId).includes(needle) ||
        `0x${candidate.graphicsId.toString(16)}`.includes(needle)
      )
    })
  }, [atlas.graphics, search, standardOnly])

  const chooseGraphic = (next: OverworldGraphicPayload): void => {
    if (next.graphicsId === selectedId) return
    if (
      dirty &&
      !window.confirm('Discard this unapplied overworld draft and open another graphic?')
    ) {
      return
    }
    setSelectedId(next.graphicsId)
  }

  const restoreAuthoringSnapshot = (snapshot: CreatorAuthoringSnapshot): void => {
    setRectangleAnchor(null)
    setMakerIndexRoute(identityIndexRoute())
    const projected = projectCreatorLinkedFrames(snapshot.document, linkedFrameGroups)
    setCreator(projected)
    setDraftFrames(composeCreatorFrames(projected))
    setPaletteTag(snapshot.paletteTag)
    setDraftPalette([...snapshot.paletteColors])
    setPreview(null)
    setArtifactNotice(null)
    setError(null)
  }

  const moveCreatorHistory = (direction: 'undo' | 'redo'): void => {
    if (!creatorHistory) return
    const next =
      direction === 'undo' ? undoCreatorHistory(creatorHistory) : redoCreatorHistory(creatorHistory)
    setCreatorHistory(next)
    restoreAuthoringSnapshot(next.present.snapshot)
  }

  const commitPalette = (nextTag: number, nextColors: readonly number[]): void => {
    setPaletteTag(nextTag)
    setDraftPalette([...nextColors])
    if (creator) {
      setCreatorHistory((current) => {
        const snapshot = { document: creator, paletteTag: nextTag, paletteColors: nextColors }
        const nextHistory = current
          ? recordCreatorHistory(current, snapshot)
          : createCreatorHistory(snapshot)
        return nextHistory
      })
    }
    setPreview(null)
  }

  const choosePalette = (tag: number): void => {
    const palette = palettesByTag.get(tag)
    if (!palette) return
    if (
      paletteDirty &&
      !window.confirm('Discard the edited palette colours and choose another palette?')
    ) {
      return
    }
    commitPalette(tag, palette.colors)
    setMakerIndexRoute(identityIndexRoute())
    setPaletteSlot({ bank: 0, index: Math.max(1, paletteSlot?.index ?? selectedIndex) })
    setPreview(null)
    setAcceptSharedPalette(false)
  }

  const commitCreator = (next: CreatorDocument): void => {
    const projected = projectCreatorLinkedFrames(next, linkedFrameGroups)
    setCreator(projected)
    setDraftFrames(composeCreatorFrames(projected))
    if (paletteTag !== null) {
      setCreatorHistory((current) => {
        const snapshot = {
          document: projected,
          paletteTag,
          paletteColors: draftPalette
        }
        const nextHistory = current
          ? recordCreatorHistory(current, snapshot)
          : createCreatorHistory(snapshot)
        return nextHistory
      })
    }
    setPreview(null)
    setArtifactNotice(null)
    setError(null)
  }

  const chooseZoneDonor = (zoneId: CreatorZoneId, graphicsId: number): void => {
    if (!creator) return
    const donor = standardDonors.find((candidate) => candidate.graphicsId === graphicsId)
    if (!donor) return
    const donorPalette = palettesByTag.get(donor.paletteTag)
    try {
      const componentId = zoneComponentId(zoneId)
      const replaced = replaceZoneDonor(
        creator,
        zoneId,
        donor.graphicsId,
        donor.label,
        pixelsOf(donor),
        linkedFrameGroups
      )
      commitCreator({
        ...replaced,
        components: replaced.components.map((component) =>
          component.id === componentId && donorPalette
            ? {
                ...component,
                palette: createRawPaletteMetadata({
                  sourcePaletteTag: donorPalette.tag,
                  sourcePaletteColors: donorPalette.colors
                })
              }
            : component
        )
      })
      setSelectedComponentId(zoneComponentId(zoneId))
    } catch (cause) {
      setError(messageOf(cause, 'That donor could not be composed on this rig.'))
    }
  }

  const equipSelectedWardrobe = (): void => {
    if (!creator || !selectedWardrobeEntry) return
    const donor = standardDonors.find(
      (candidate) => candidate.graphicsId === selectedWardrobeEntry.donorGraphicsId
    )
    if (!donor) return
    const donorPalette = palettesByTag.get(donor.paletteTag)
    try {
      let next = replaceZoneDonor(
        creator,
        selectedWardrobeEntry.zoneId,
        donor.graphicsId,
        donor.label,
        pixelsOf(donor),
        linkedFrameGroups
      )
      if (wardrobePaletteMode === 'semantic') {
        if (!wardrobePalettePlan?.canApply) {
          throw new Error('The semantic palette plan has blocking diagnostics.')
        }
        const componentId = zoneComponentId(selectedWardrobeEntry.zoneId)
        next = {
          ...next,
          components: next.components.map((component) =>
            component.id === componentId
              ? {
                  ...component,
                  provenance: {
                    ...component.provenance,
                    note: `Semantic palette route ${wardrobeRampRoute}; ${wardrobePalettePlan.changedPixelCount} indexed writes remapped.`
                  },
                  palette: {
                    ...wardrobePalettePlan.target,
                    paletteRoles: [...wardrobePalettePlan.target.paletteRoles],
                    sourcePaletteColors: wardrobePalettePlan.target.sourcePaletteColors
                      ? [...wardrobePalettePlan.target.sourcePaletteColors]
                      : null
                  },
                  layers: applyPaletteRemapPlan(component.layers, wardrobePalettePlan)
                }
              : component
          )
        }
      } else if (donorPalette) {
        const componentId = zoneComponentId(selectedWardrobeEntry.zoneId)
        const rawMetadata = createRawPaletteMetadata({
          sourcePaletteTag: donorPalette.tag,
          sourcePaletteColors: donorPalette.colors
        })
        next = {
          ...next,
          components: next.components.map((component) =>
            component.id === componentId ? { ...component, palette: rawMetadata } : component
          )
        }
      }
      commitCreator(next)
      setSelectedComponentId(zoneComponentId(selectedWardrobeEntry.zoneId))
      setArtifactNotice(
        `${selectedWardrobeEntry.donorLabel} ${selectedWardrobeEntry.category} equipped across all nine poses using ${wardrobePaletteMode === 'semantic' ? 'reviewed semantic roles' : 'exact raw 4bpp indices'}.`
      )
    } catch (cause) {
      setError(messageOf(cause, 'That wardrobe part could not be equipped.'))
    }
  }

  const applyMakerIndexRoute = (): void => {
    if (!creator || paletteTag === null || makerIndexRouteChanges === 0) return
    try {
      const paletteMetadata = createRawPaletteMetadata({
        sourcePaletteTag: paletteTag,
        sourcePaletteColors: draftPalette
      })
      const remapped = remapCreatorIndices(creator, makerIndexRoute)
      commitCreator({
        ...remapped,
        components: remapped.components.map((component) => ({
          ...component,
          provenance: {
            ...component.provenance,
            note: [component.provenance.note, 'Manually rerouted palette indices.']
              .filter(Boolean)
              .join(' ')
          },
          palette: paletteMetadata
        }))
      })
      setMakerIndexRoute(identityIndexRoute())
      setArtifactNotice(
        `${makerIndexRouteChanges} visible pixel${makerIndexRouteChanges === 1 ? '' : 's'} rerouted without changing palette colors.`
      )
    } catch (cause) {
      setError(messageOf(cause, 'The palette-index routing could not be applied.'))
    }
  }

  const createPart = (): void => {
    if (!creator) return
    if (creator.components.length >= 16) {
      setError('Character recipes support at most 16 components; remove one before adding another.')
      return
    }
    try {
      const next = addCustomComponent(creator, newPartName, newPartSlot)
      commitCreator(next)
      setSelectedComponentId(next.components.at(-1)?.id ?? null)
      setCreatorMode('part-lab')
    } catch (cause) {
      setError(messageOf(cause, 'The custom part could not be created.'))
    }
  }

  const paint = (pixel: number): void => {
    if (!graphic || graphic.rig !== 'standard-human-16x32') return
    const linked = graphic.frames[selectedFrame]?.linkedFrameIndices ?? [selectedFrame]
    if (!creator) return
    try {
      let working = creator
      let componentId = selectedComponentId
      let editMode = creatorMode === 'part-lab' ? labEditMode : 'paint'
      if (creatorMode !== 'part-lab') {
        componentId =
          working.components.find((component) => component.id === 'custom.pixel-corrections')?.id ??
          null
      }
      if (!componentId || !working.components.some((component) => component.id === componentId)) {
        working = addCustomComponent(working, 'Pixel corrections', 'correction')
        componentId = working.components.at(-1)?.id ?? null
        setSelectedComponentId(componentId)
      }
      if (!componentId) return

      if (creatorMode === 'part-lab' && editMode !== 'capture' && labShapeTool !== 'pencil') {
        const activeRectangleAnchor =
          rectangleAnchor?.frameIndex === selectedFrame &&
          rectangleAnchor.componentId === componentId
            ? rectangleAnchor
            : null
        const replacement = editMode === 'release' ? -1 : editMode === 'clear' ? 0 : selectedIndex
        if (labShapeTool === 'rectangle' && activeRectangleAnchor === null) {
          setRectangleAnchor({ offset: pixel, frameIndex: selectedFrame, componentId })
          setArtifactNotice('Rectangle start set; click the opposite corner to apply it.')
          return
        }
        const transformed = editCreatorComponentLayers(working, componentId, linked, (layer) =>
          labShapeTool === 'fill'
            ? fillCreatorLayer(layer, pixel, replacement)
            : applyCreatorRectangle(
                layer,
                rectangleFromOffsets(activeRectangleAnchor?.offset ?? pixel, pixel),
                replacement
              )
        )
        setRectangleAnchor(null)
        commitCreator(transformed)
        return
      }

      // "Lift" gives the new part real ownership: the geometric starter cut
      // underneath is explicitly cleared before the visible index is captured.
      if (editMode === 'capture' && componentId.startsWith('custom.')) {
        const zone = CREATOR_ZONES.find(
          (candidate) =>
            Math.floor(pixel / 16) >= candidate.fromY && Math.floor(pixel / 16) < candidate.toY
        )
        if (zone) {
          working = editCreatorPixel(
            working,
            zoneComponentId(zone.id),
            linked,
            pixel,
            'clear',
            0,
            draftFrames
          )
        }
      }
      if (creatorMode !== 'part-lab') editMode = 'paint'
      commitCreator(
        editCreatorPixel(working, componentId, linked, pixel, editMode, selectedIndex, draftFrames)
      )
    } catch (cause) {
      setError(messageOf(cause, 'The component pixel could not be edited.'))
    }
  }

  const mirrorSelectedPose = (): void => {
    if (!creator || !selectedComponent) return
    const linked = graphic?.frames[selectedFrame]?.linkedFrameIndices ?? [selectedFrame]
    try {
      setRectangleAnchor(null)
      commitCreator(
        editCreatorComponentLayers(creator, selectedComponent.id, linked, (layer) =>
          mirrorCreatorLayer(layer)
        )
      )
    } catch (cause) {
      setError(messageOf(cause, 'The selected component pose could not be mirrored.'))
    }
  }

  const copySelectedPose = (): void => {
    if (!creator) return
    try {
      setRectangleAnchor(null)
      const targets = graphic?.frames[copyPoseTarget]?.linkedFrameIndices ?? [copyPoseTarget]
      commitCreator(copyCreatorPose(creator, selectedFrame, targets, copyPoseMirrored))
      setSelectedFrame(copyPoseTarget)
    } catch (cause) {
      setError(messageOf(cause, 'The selected pose could not be copied.'))
    }
  }

  const exportCharacter = async (kind: CharacterArtifactKind): Promise<void> => {
    if (!sessionId || !graphic || !selectedPalette || !creator || paletteTag === null) return
    const runtimeSlot = runtimePaletteSlot(graphic, selectedPalette, paletteTag)
    if (runtimeSlot === null) {
      setError('That palette has no validated runtime slot for a character recipe.')
      return
    }
    setBusy(true)
    setError(null)
    setArtifactNotice(null)
    try {
      const creatorState = creatorToExportState(creator, linkedFrameGroups)
      const request = {
        sessionId,
        graphicsId: graphic.graphicsId,
        paletteTag,
        paletteSlot: runtimeSlot,
        frames: draftFrames,
        paletteColors: draftPalette,
        residualFrames: creatorState.residualFrames,
        components: creatorState.components
      }
      const result =
        kind === 'recipe'
          ? await requireStudioApi().exportOverworldCharacterRecipe(request)
          : kind === 'png'
            ? await requireStudioApi().exportOverworldCharacterPng(request)
            : kind === 'character-bundle'
              ? await requireStudioApi().exportOverworldCharacterBundle(request)
              : await requireStudioApi().exportOverworldDecompBundle(request)
      if (result.status === 'unavailable') setError(result.reason)
      else if (result.status === 'saved') {
        setArtifactNotice(
          kind === 'recipe'
            ? 'Editable character recipe saved.'
            : kind === 'png'
              ? '48×96 nine-pose PNG sheet saved.'
              : kind === 'character-bundle'
                ? 'Character bundle ZIP saved: nine per-pose indexed PNGs, the full sheet, palette.pal, and the importable recipe.'
                : 'Replacement-only pokeemerald ZIP saved with an indexed 144×32 sheet, optional shared palette, recipe and audit manifest.'
        )
        if (kind === 'recipe') {
          setCreatorHistory((current) => (current ? markCreatorHistorySaved(current) : current))
        }
      }
    } catch (cause) {
      setError(messageOf(cause, `The character ${kind} could not be exported.`))
    } finally {
      setBusy(false)
    }
  }

  const openCharacterRecipe = async (): Promise<void> => {
    if (!graphic) return
    if (dirty && !window.confirm('Discard this draft and open the selected character recipe?')) {
      return
    }
    setBusy(true)
    setError(null)
    setArtifactNotice(null)
    try {
      const result = await requireStudioApi().openOverworldCharacterRecipe()
      if (result.status === 'cancelled') return
      if (result.status === 'unavailable') {
        setError(result.reason)
        return
      }
      loadRecipe(result.recipe)
    } catch (cause) {
      setError(messageOf(cause, 'The character recipe could not be opened.'))
    } finally {
      setBusy(false)
    }
  }

  const loadRecipe = (recipe: OverworldCharacterRecipe): void => {
    setRectangleAnchor(null)
    setMakerIndexRoute(identityIndexRoute())
    const target =
      atlas.graphics.find(
        (candidate) =>
          candidate.graphicsId === recipe.source.graphicsId &&
          candidate.rig === 'standard-human-16x32'
      ) ?? (graphic?.rig === 'standard-human-16x32' ? graphic : null)
    if (!target) throw new Error('This ROM has no compatible standard-human target for the recipe.')
    const nextPalette = palettesByTag.get(recipe.palette.tag)
    if (!nextPalette) {
      throw new Error(
        `Recipe palette 0x${recipe.palette.tag.toString(16).toUpperCase()} does not exist in this ROM.`
      )
    }
    const assignmentAllowed =
      recipe.palette.tag === target.paletteTag ||
      (target.paletteAssignmentSupported && nextPalette.assignableToStandardHuman)
    if (!assignmentAllowed || !nextPalette.paletteSlots.includes(recipe.palette.slot)) {
      throw new Error(
        'The recipe palette tag/slot cannot be assigned safely to its target graphic.'
      )
    }

    const frames = recipe.frames.map((frame) => [...frame.pixels])
    const groups = linkedGroupsOf(target)
    const imported = creatorFromRecipeState(
      frames,
      recipe.residualFrames,
      recipe.components,
      target.graphicsId,
      groups
    )
    const projectedFrames = composeCreatorFrames(imported.document)
    setSelectedId(target.graphicsId)
    setDraftGraphic(target)
    setDraftFrames(projectedFrames)
    setCreator(imported.document)
    setCreatorHistory(
      createCreatorHistory({
        document: imported.document,
        paletteTag: recipe.palette.tag,
        paletteColors: recipe.palette.colors
      })
    )
    setSelectedComponentId(imported.document.components[0]?.id ?? null)
    setSelectedFrame(0)
    setPaletteTag(recipe.palette.tag)
    setDraftPalette([...recipe.palette.colors])
    setPaletteSlot({ bank: 0, index: 1 })
    setSelectedIndex(1)
    setCreatorMode('creator')
    setAcceptSharedGraphics(false)
    setAcceptSharedPalette(false)
    setPreview(null)
    setArtifactNotice(
      imported.warning ||
        `Recipe loaded on ${target.label}; its flattened indexed frames remain authoritative.`
    )
  }

  const prepare = async (): Promise<void> => {
    if (!sessionId || !graphic || paletteTag === null || draftFrames.length !== 9) return
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await requireStudioApi().previewOverworldSpriteEdit({
          sessionId,
          graphicsId: graphic.graphicsId,
          paletteTag,
          frames: draftFrames,
          paletteColors: draftPalette,
          acceptSharedGraphics,
          acceptSharedPalette
        })
      )
    } catch (cause) {
      setError(messageOf(cause, 'The overworld replacement could not be prepared.'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * The other half of the publish panel on a project: the draft becomes a
   * character of its own rather than replacing the one it was built from.
   *
   * It stages into the same `preview` the in-place replacement uses, so the
   * Apply button, the file list and the error line below are the ones already
   * there — the only new thing on screen is the name and the choice about the
   * palette.
   */
  const saveAsNewCharacter = async (): Promise<void> => {
    if (!sessionId || !graphic || draftFrames.length !== 9) return
    setBusy(true)
    setError(null)
    try {
      const staged = await requireStudioApi().previewOverworldCharacterCreate({
        sessionId,
        sourceGraphicsId: graphic.graphicsId,
        name: newCharacterName,
        frames: draftFrames,
        paletteColors: draftPalette,
        // Moved colours cannot be shared without repainting every sprite
        // that names the palette, so they always get a palette of their own.
        ownPalette: newCharacterOwnPalette || paletteDirty
      })
      createPreviewId.current = staged.canApply ? staged.id : null
      setPreview(staged)
      if (staged.canApply) setNewCharacterOpen(false)
    } catch (cause) {
      setError(messageOf(cause, 'The new character could not be prepared.'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * A PNG drawn somewhere else, as this draft's nine poses.
   *
   * It lands in the draft exactly as painting would, so everything downstream
   * — Save onto this character, or New character — is the path that already
   * exists. The draft is rebuilt as if the picture were what the document
   * holds, the way opening a recipe does, so the layers start from it.
   */
  const loadSheet = async (file: File): Promise<void> => {
    if (!graphic || graphic.rig !== 'standard-human-16x32') return
    if (dirty && !window.confirm('Discard this draft and load the picture instead?')) return
    setError(null)
    setArtifactNotice(null)
    try {
      const bitmap = await createImageBitmap(file, {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none'
      })
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) throw new Error('The picture could not be decoded.')
      context.drawImage(bitmap, 0, 0)
      bitmap.close()
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      const result = importOverworldSheet(
        { width: pixels.width, height: pixels.height, rgba: pixels.data },
        draftPalette
      )
      if (!result.ok) {
        setError(result.reason)
        return
      }
      setRectangleAnchor(null)
      setMakerIndexRoute(identityIndexRoute())
      const nextCreator = createCreatorDocument(graphic.graphicsId, result.frames)
      setDraftFrames(result.frames)
      setCreator(nextCreator)
      setCreatorHistory(
        createCreatorHistory({
          document: nextCreator,
          paletteTag: paletteTag ?? graphic.paletteTag,
          paletteColors: result.palette
        })
      )
      setSelectedComponentId(nextCreator.components[0]?.id ?? null)
      setSelectedFrame(0)
      setDraftPalette(result.palette)
      setPreview(null)
      if (result.recoloured) setNewCharacterOwnPalette(true)
      setArtifactNotice(
        result.recoloured
          ? `${file.name} loaded. Its colours are not ${graphic.label}'s, so it brings its own ` +
              `palette — as a new character it gets a palette file of its own.`
          : `${file.name} loaded in ${graphic.label}'s colours.`
      )
    } catch (cause) {
      setError(messageOf(cause, `${file.name} could not be read as a picture.`))
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !preview?.canApply) return
    setBusy(true)
    setError(null)
    try {
      if (preview.id === createPreviewId.current) {
        selectNewAfterReload.current = new Set(atlas.graphics.map((entry) => entry.graphicsId))
        createPreviewId.current = null
        setNewCharacterName('')
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      forgetSpriteGallery(sessionId)
      setPreview(null)
      // A ROM's Apply already bumps documentVersion; reading twice is waste.
      if (graphic?.project) setReloads((count) => count + 1)
    } catch (cause) {
      selectNewAfterReload.current = null
      setError(messageOf(cause, 'The overworld replacement could not be applied.'))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Back to what the document holds: frames, layers, palette and history.
   *
   * A named function rather than the button's inline handler because the top
   * bar is now the one place it lives, and forty lines inside a JSX attribute
   * were the reason nobody could find where Discard actually went.
   */
  const discardDraft = (): void => {
    if (!graphic) return
    setRectangleAnchor(null)
    setMakerIndexRoute(identityIndexRoute())
    const resetFrames = storedFrames.map((frame) => [...frame])
    setDraftFrames(resetFrames)
    const resetCreator =
      graphic.rig === 'standard-human-16x32'
        ? createCreatorDocument(graphic.graphicsId, resetFrames)
        : null
    setCreator(resetCreator)
    setSelectedComponentId(resetCreator?.components[0]?.id ?? null)
    const palette = palettesByTag.get(graphic.paletteTag)
    setPaletteTag(graphic.paletteTag)
    setDraftPalette(palette ? [...palette.colors] : new Array(16).fill(0))
    setCreatorHistory(
      resetCreator
        ? createCreatorHistory({
            document: resetCreator,
            paletteTag: graphic.paletteTag,
            paletteColors: palette ? [...palette.colors] : new Array(16).fill(0)
          })
        : null
    )
    setArtifactNotice(null)
    setPreview(null)
  }

  if (!sessionId) {
    return (
      <EmptyOverworld
        title="Open a ROM"
        detail="The Overworld Studio reads graphics directly from the open ROM."
      />
    )
  }
  if (loading && atlas.graphics.length === 0) {
    return (
      <EmptyOverworld
        title="Reading the cast…"
        detail="Resolving descriptors, frames, palettes, aliases and map usages."
      />
    )
  }
  if (atlas.status === 'unavailable') {
    return <EmptyOverworld title="Overworld unavailable" detail={error ?? atlas.reason} />
  }

  const editable = graphic?.rig === 'standard-human-16x32'
  // A character the creator cannot rebuild still has colours, animations and
  // places on the map; the tabs that need the nine-pose rig step aside.
  const shownTab: StudioTab =
    !editable && (tab === 'build' || tab === 'paint' || tab === 'layers') ? 'animate' : tab
  const saveBlocked =
    busy ||
    !romDirty ||
    !editable ||
    (graphicsImpactIds.length > 1 && !acceptSharedGraphics) ||
    (paletteDirty && paletteImpactIds.length > 1 && !acceptSharedPalette)
  const activeCategory = WARDROBE_CATEGORIES.find((category) => category.id === wardrobeCategory)

  // The canvas the Paint and Layers tabs share. It is one editor in two
  // modes — painting the picture, or painting what one layer owns — and two
  // copies of it would drift the way the old page's two donor pickers did.
  const pixelEditor =
    graphic && editable ? (
      <section className="overworld-pixel-panel">
        <div className="overworld-section-title">
          <strong>{ROLE_LABELS[selectedFrame] ?? `Frame ${selectedFrame}`}</strong>
          <span className="overview-datum">
            {creatorMode === 'part-lab'
              ? `${labModeLabel(labEditMode)} · ${selectedComponent?.label ?? 'no layer'}`
              : `Colour ${selectedIndex} · ${INDEX_ROLES[selectedIndex]}`}
          </span>
        </div>
        <PixelGrid
          comparison={showFrameComparison ? frameComparison?.kinds : undefined}
          height={graphic.height}
          onPaint={paint}
          onPaintEnd={() =>
            setCreatorHistory((current) =>
              current ? commitCreatorHistoryTransaction(current) : current
            )
          }
          onPaintStart={() =>
            setCreatorHistory((current) =>
              current
                ? beginCreatorHistoryTransaction(
                    current,
                    `paint:${selectedComponentId ?? 'correction'}`
                  )
                : current
            )
          }
          overlay={
            creatorMode === 'part-lab' && showMaskOverlay && selectedMaskOverlay
              ? selectedMaskOverlay
              : undefined
          }
          paintOnDrag={creatorMode !== 'part-lab' || labShapeTool === 'pencil'}
          highlightIndex={showIndexUsage ? selectedIndex : null}
          palette={draftPalette}
          pixels={draftFrames[selectedFrame] ?? []}
          scale={12}
          width={graphic.width}
        />
        <label className="map-toggle">
          <input
            checked={showFrameComparison}
            onChange={(event) => setShowFrameComparison(event.target.checked)}
            type="checkbox"
          />
          Show what changed ({frameComparison?.changedOffsets.length ?? 0})
        </label>
      </section>
    ) : null

  // Sixteen swatches to paint with. The same choice the Colours tab makes,
  // here because a painter should not have to leave the canvas to change pen.
  const paintColours = (
    <div className="overworld-paint-colours" role="group" aria-label="Paint colour">
      {draftPalette.map((color, index) => (
        <button
          aria-label={`Colour ${index} · ${INDEX_ROLES[index]}`}
          aria-pressed={selectedIndex === index}
          className={
            selectedIndex === index
              ? 'overworld-paint-colour overworld-paint-colour--selected'
              : 'overworld-paint-colour'
          }
          key={index}
          onClick={() => {
            setSelectedIndex(index)
            setPaletteSlot({ bank: 0, index })
          }}
          title={`${index} · ${INDEX_ROLES[index]}`}
          type="button"
        >
          <i style={{ background: index === 0 ? checker() : bgr555ToCss(color) }} />
        </button>
      ))}
    </div>
  )

  return (
    <div className="overworld-studio">
      <div className="overworld-layout">
        <aside className="overworld-catalog">
          <div className="overworld-catalog-tools">
            <input
              aria-label="Search overworld graphics"
              onChange={(event) => setSearch(event.target.value)}
              placeholder={`Search ${atlas.graphics.length} characters…`}
              type="search"
              value={search}
            />
            <label className="map-toggle">
              <input
                checked={standardOnly}
                onChange={(event) => setStandardOnly(event.target.checked)}
                type="checkbox"
              />
              Only people I can rebuild
            </label>
          </div>
          {/* Pictures, not rows. Seven tall cards at a time was a list you
              read; a grid of faces is a cast you look at, and the name is a
              hover away. */}
          <div className="overworld-card-list">
            {filtered.map((candidate) => {
              const palette = palettesByTag.get(candidate.paletteTag)
              const pixels = pixelsOf(candidate)[0] ?? []
              return (
                <button
                  aria-label={candidate.label}
                  className={
                    candidate.graphicsId === selectedId
                      ? 'overworld-card overworld-card--selected'
                      : 'overworld-card'
                  }
                  key={candidate.graphicsId}
                  onClick={() => chooseGraphic(candidate)}
                  title={`${candidate.label} · #${candidate.graphicsId} · ${candidate.usages.length} on maps`}
                  type="button"
                >
                  <SpritePreview
                    height={candidate.height}
                    palette={palette?.colors ?? []}
                    pixels={pixels}
                    scale={candidate.width > 16 || candidate.height > 32 ? 1 : 2}
                    width={candidate.width}
                  />
                  <strong>{candidate.label}</strong>
                </button>
              )
            })}
          </div>
          <footer className="overworld-catalog-foot">
            {filtered.length} of {atlas.graphics.length} characters
            {atlas.issues.length > 0 ? (
              <details className="overworld-issues">
                <summary>{atlas.issues.length} could not be read</summary>
                <ul>
                  {atlas.issues.map((issue, index) => (
                    <li key={`${index}:${issue}`}>{issue}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </footer>
        </aside>

        <main className="overworld-workbench">
          {!graphic || !selectedPalette ? (
            <EmptyOverworld
              title="Choose a character"
              detail="Pick someone from the cast on the left."
            />
          ) : (
            <>
              {/* Everything that acts on the whole character, in one bar that
                  stays put: who this is, undo, and save. It used to be spread
                  between a toolbar near the top and a publish panel six
                  screens further down. */}
              <header className="overworld-character-head">
                <div>
                  <h2>{graphic.label}</h2>
                  <p>
                    #{graphic.graphicsId} · on {graphic.usages.length} map spot
                    {graphic.usages.length === 1 ? '' : 's'}
                    {sharedGraphicsIds.length > 1
                      ? ` · same art as #${sharedGraphicsIds.filter((id) => id !== graphic.graphicsId).join(', #')}`
                      : ''}
                    {editable ? '' : ' · view only: not a standard walking person'}
                  </p>
                </div>
                <div className="overworld-head-actions">
                  <button
                    aria-label="Undo creator edit"
                    className="button button--quiet"
                    disabled={!creatorHistory || !creatorHistoryCanUndo(creatorHistory)}
                    onClick={() => moveCreatorHistory('undo')}
                    type="button"
                  >
                    Undo
                  </button>
                  <button
                    aria-label="Redo creator edit"
                    className="button button--quiet"
                    disabled={!creatorHistory || !creatorHistoryCanRedo(creatorHistory)}
                    onClick={() => moveCreatorHistory('redo')}
                    type="button"
                  >
                    Redo
                  </button>
                  <span className="overview-datum overworld-save-state">
                    {preview
                      ? `${preview.changedByteCount} bytes ready`
                      : romDirty
                        ? 'Unsaved changes'
                        : creatorDirty
                          ? 'Layers changed · save a recipe to keep them'
                          : 'No changes'}
                  </span>
                  <button
                    className="button button--quiet"
                    disabled={busy || !dirty}
                    onClick={discardDraft}
                    type="button"
                  >
                    Discard
                  </button>
                  {preview ? (
                    <button
                      className="button button--primary"
                      disabled={busy || !preview.canApply}
                      onClick={() => void apply()}
                      type="button"
                    >
                      Apply
                    </button>
                  ) : (
                    <button
                      className="button button--primary"
                      disabled={saveBlocked}
                      onClick={() => void prepare()}
                      type="button"
                    >
                      Save
                    </button>
                  )}
                  <input
                    ref={sheetInput}
                    accept="image/png,image/*"
                    hidden
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      event.currentTarget.value = ''
                      if (file) void loadSheet(file)
                    }}
                    type="file"
                  />
                  {graphic.project && editable ? (
                    <details
                      className="overworld-more overworld-new"
                      onToggle={(event) => {
                        const open = event.currentTarget.open
                        setNewCharacterOpen(open)
                        // Both pop-overs hang from the same corner.
                        if (open && moreMenu.current) moreMenu.current.open = false
                      }}
                      open={newCharacterOpen}
                    >
                      <summary className="button button--quiet">New character</summary>
                      <div className="overworld-more-menu overworld-new-character">
                        <strong>New character</strong>
                        <p className="crud-command-note">
                          Adds a new sprite to the project that walks like {graphic.label}, in the
                          picture above. {graphic.label} stays as it is.
                        </p>
                        <label>
                          Name
                          <input
                            aria-label="New character name"
                            onChange={(event) =>
                              setNewCharacterName(
                                event.target.value.toUpperCase().replace(/[^A-Z0-9_]/gu, '_')
                              )
                            }
                            placeholder="ALEXA"
                            value={newCharacterName}
                          />
                        </label>
                        <button
                          className="button button--quiet"
                          disabled={busy}
                          onClick={() => sheetInput.current?.click()}
                          type="button"
                        >
                          Use a PNG…
                        </button>
                        <span className="crud-command-note">
                          or paint it here first · 144×32 strip or 48×96 grid
                        </span>
                        <label className="map-toggle">
                          <input
                            checked={!newCharacterOwnPalette && !paletteDirty}
                            disabled={paletteDirty}
                            name="new-character-palette"
                            onChange={() => setNewCharacterOwnPalette(false)}
                            type="radio"
                          />
                          {paletteDirty
                            ? `Share ${graphic.project.paletteTagName} — not possible, the colours changed`
                            : `Share ${graphic.project.paletteTagName}'s colours (${graphic.project.paletteSharedBy} sprites)`}
                        </label>
                        <label className="map-toggle">
                          <input
                            checked={newCharacterOwnPalette || paletteDirty}
                            name="new-character-palette"
                            onChange={() => setNewCharacterOwnPalette(true)}
                            type="radio"
                          />
                          Its own colours (a new palette file)
                        </label>
                        <button
                          className="button button--primary"
                          disabled={busy || !newCharacterNamed}
                          onClick={() => void saveAsNewCharacter()}
                          type="button"
                        >
                          Create {newCharacterNamed ? `OBJ_EVENT_GFX_${newCharacterName}` : ''}
                        </button>
                      </div>
                    </details>
                  ) : null}
                  <details
                    className="overworld-more"
                    onToggle={(event) => {
                      if (event.currentTarget.open) setNewCharacterOpen(false)
                    }}
                    ref={moreMenu}
                  >
                    <summary className="button button--quiet">More ▾</summary>
                    <div className="overworld-more-menu">
                      {editable ? (
                        <>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => sheetInput.current?.click()}
                            type="button"
                          >
                            Load a PNG…
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => void openCharacterRecipe()}
                            type="button"
                          >
                            Open recipe
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => void exportCharacter('recipe')}
                            type="button"
                          >
                            Save recipe
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => void exportCharacter('png')}
                            type="button"
                          >
                            Export PNG
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => void exportCharacter('character-bundle')}
                            type="button"
                          >
                            Export bundle
                          </button>
                          <button
                            className="button button--quiet"
                            disabled={busy}
                            onClick={() => void exportCharacter('decomp-bundle')}
                            type="button"
                          >
                            Export decomp bundle
                          </button>
                        </>
                      ) : (
                        <p className="crud-command-note">
                          Recipes and exports need a standard walking person.
                        </p>
                      )}
                    </div>
                  </details>
                </div>
              </header>

              {/* Only when there is something to say. These gate Save, so
                  they sit right under it rather than at the bottom of a page. */}
              {(graphicsImpactIds.length > 1 && romDirty) ||
              (paletteDirty && paletteImpactIds.length > 1) ||
              error ||
              artifactNotice ? (
                <div className="overworld-publish-panel">
                  {graphicsImpactIds.length > 1 && romDirty ? (
                    <label className="map-toggle map-toggle--warning">
                      <input
                        checked={acceptSharedGraphics}
                        onChange={(event) => setAcceptSharedGraphics(event.target.checked)}
                        type="checkbox"
                      />
                      This art is shared — also change #{graphicsImpactIds.join(', #')}
                    </label>
                  ) : null}
                  {paletteDirty && paletteImpactIds.length > 1 ? (
                    <label className="map-toggle map-toggle--warning">
                      <input
                        checked={acceptSharedPalette}
                        onChange={(event) => setAcceptSharedPalette(event.target.checked)}
                        type="checkbox"
                      />
                      These colours are shared — recolour all {paletteImpactIds.length} characters
                      that use them
                    </label>
                  ) : null}
                  {error ? <span className="map-head-problem">{error}</span> : null}
                  {artifactNotice ? (
                    <div className="overworld-artifact-notice">{artifactNotice}</div>
                  ) : null}
                </div>
              ) : null}

              {/* What the character looks like now, on every tab. */}
              <section className="overworld-preview-panel">
                <div className="overworld-live-preview">
                  <SpritePreview
                    flip={direction === 'east'}
                    height={graphic.height}
                    palette={draftPalette}
                    pixels={
                      draftFrames[animationFrame(direction, animationStep)] ?? draftFrames[0] ?? []
                    }
                    scale={graphic.width > 16 || graphic.height > 32 ? 2 : 4}
                    width={graphic.width}
                  />
                  <div className="direction-picker" role="group" aria-label="Preview direction">
                    {(['south', 'north', 'west', 'east'] as const).map((value) => (
                      <button
                        aria-pressed={direction === value}
                        className={
                          direction === value ? 'button button--primary' : 'button button--quiet'
                        }
                        key={value}
                        onClick={() => setDirection(value)}
                        title={value[0].toUpperCase() + value.slice(1)}
                        type="button"
                      >
                        {DIRECTION_ARROWS[value]}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="overworld-pose-board">
                  <div className="overworld-poses">
                    {draftFrames.map((frame, index) => (
                      <button
                        aria-pressed={selectedFrame === index}
                        className={
                          selectedFrame === index
                            ? 'overworld-pose overworld-pose--selected'
                            : 'overworld-pose'
                        }
                        key={index}
                        onClick={() => setSelectedFrame(index)}
                        title={
                          (graphic.frames[index]?.linkedFrameIndices.length ?? 0) > 1
                            ? `Shares pixels with frames ${graphic.frames[index]?.linkedFrameIndices.join(', ')}`
                            : undefined
                        }
                        type="button"
                      >
                        <SpritePreview
                          height={graphic.height}
                          highlightIndex={showIndexUsage ? selectedIndex : null}
                          palette={draftPalette}
                          pixels={frame}
                          scale={2}
                          width={graphic.width}
                        />
                        <span>{ROLE_LABELS[index] ?? `Frame ${index}`}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              <nav className="map-view-tabs overworld-tabs" role="tablist" aria-label="Studio">
                {STUDIO_TABS.filter((entry) => editable || !entry.needsRig).map((entry) => (
                  <button
                    aria-selected={shownTab === entry.id}
                    className={
                      shownTab === entry.id ? 'map-view-tab map-view-tab--active' : 'map-view-tab'
                    }
                    key={entry.id}
                    onClick={() => setTab(entry.id)}
                    role="tab"
                    title={entry.hint}
                    type="button"
                  >
                    {entry.label}
                  </button>
                ))}
              </nav>

              {shownTab === 'build' && creator ? (
                <section className="overworld-creator-panel">
                  {/* One way to swap a part: pick the slot, click a person.
                      The slot dropdowns and the wardrobe shelf used to be two
                      controls for the same swap. */}
                  <div className="overworld-part-slots" role="tablist" aria-label="Part">
                    {WARDROBE_CATEGORIES.map((category) => {
                      const component = creator.components.find(
                        (candidate) => candidate.id === zoneComponentId(category.zoneId)
                      )
                      const donorId = component?.provenance.sourceGraphicsId ?? graphic.graphicsId
                      const donorName =
                        standardDonors.find((donor) => donor.graphicsId === donorId)?.label ??
                        `#${donorId}`
                      return (
                        <button
                          aria-selected={wardrobeCategory === category.id}
                          className={
                            wardrobeCategory === category.id
                              ? 'overworld-part-slot overworld-part-slot--selected'
                              : 'overworld-part-slot'
                          }
                          key={category.id}
                          onClick={() => {
                            setWardrobeCategory(category.id)
                            setSelectedWardrobeId(null)
                          }}
                          role="tab"
                          type="button"
                        >
                          <SpritePreview
                            height={graphic.height}
                            palette={draftPalette}
                            pixels={
                              component
                                ? componentPreviewPixels(component, selectedFrame)
                                : new Array(16 * 32).fill(0)
                            }
                            scale={2}
                            width={graphic.width}
                          />
                          <span>
                            <strong>{category.shortLabel}</strong>
                            <small>from {donorName}</small>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="overworld-wardrobe-tools">
                    <input
                      aria-label="Search all compatible wardrobe donors"
                      onChange={(event) => setWardrobeSearch(event.target.value)}
                      placeholder={`Whose ${activeCategory?.shortLabel.toLowerCase() ?? 'part'}? Search ${standardDonors.length} people…`}
                      type="search"
                      value={wardrobeSearch}
                    />
                    <select
                      aria-label="Wardrobe band silhouette width"
                      disabled={wardrobeSearchActive}
                      onChange={(event) =>
                        setWardrobeBodyClass(event.target.value as WardrobeBodyClass | 'all')
                      }
                      value={wardrobeBodyClass}
                    >
                      <option value="all">Any build</option>
                      <option value="compact">Slim</option>
                      <option value="standard">Medium</option>
                      <option value="broad">Wide</option>
                    </select>
                  </div>
                  <div className="overworld-wardrobe-shelf">
                    {visibleWardrobe.map((entry) => {
                      const donorPalette = palettesByTag.get(entry.paletteTag)
                      const worn =
                        creator.components.find(
                          (component) => component.id === zoneComponentId(entry.zoneId)
                        )?.provenance.sourceGraphicsId === entry.donorGraphicsId
                      return (
                        <button
                          aria-label={entry.donorLabel}
                          aria-pressed={worn}
                          className={
                            worn
                              ? 'overworld-wardrobe-card overworld-wardrobe-card--selected'
                              : 'overworld-wardrobe-card'
                          }
                          key={entry.id}
                          onClick={() => {
                            setSelectedWardrobeId(entry.id)
                            chooseZoneDonor(entry.zoneId, entry.donorGraphicsId)
                          }}
                          title={`${entry.donorLabel} · #${entry.donorGraphicsId}${
                            wardrobeMatchReason(entry, wardrobeSearch)
                              ? ` · ${wardrobeMatchReason(entry, wardrobeSearch)}`
                              : ''
                          }`}
                          type="button"
                        >
                          <SpritePreview
                            height={graphic.height}
                            palette={donorPalette?.colors ?? draftPalette}
                            pixels={wardrobePreviewPixels(entry, selectedFrame)}
                            scale={2}
                            width={graphic.width}
                          />
                          <strong>{entry.donorLabel}</strong>
                        </button>
                      )
                    })}
                    {visibleWardrobe.length === 0 ? (
                      <p className="crud-command-note">Nobody matches.</p>
                    ) : null}
                  </div>
                  {selectedWardrobeEntry ? (
                    <details className="overworld-wardrobe-inspector">
                      <summary>
                        Colours look wrong? Match {selectedWardrobeEntry.donorLabel}’s{' '}
                        {activeCategory?.shortLabel.toLowerCase() ?? 'part'} to this character
                      </summary>
                      <SpritePreview
                        height={graphic.height}
                        palette={
                          wardrobePaletteMode === 'semantic'
                            ? draftPalette
                            : (palettesByTag.get(selectedWardrobeEntry.paletteTag)?.colors ??
                              draftPalette)
                        }
                        pixels={selectedWardrobePreview ?? []}
                        scale={3}
                        width={graphic.width}
                      />
                      {wardrobeNotes.map((note) => (
                        <p
                          className={`overworld-wardrobe-note overworld-wardrobe-note--${note.severity}`}
                          key={note.message}
                        >
                          {note.message}
                        </p>
                      ))}
                      <div
                        className="map-view-tabs"
                        role="group"
                        aria-label="Wardrobe palette mapping"
                      >
                        <button
                          aria-pressed={wardrobePaletteMode === 'raw'}
                          className={
                            wardrobePaletteMode === 'raw'
                              ? 'map-view-tab map-view-tab--active'
                              : 'map-view-tab'
                          }
                          onClick={() => setWardrobePaletteMode('raw')}
                          type="button"
                        >
                          Keep its colours
                        </button>
                        <button
                          aria-pressed={wardrobePaletteMode === 'semantic'}
                          className={
                            wardrobePaletteMode === 'semantic'
                              ? 'map-view-tab map-view-tab--active'
                              : 'map-view-tab'
                          }
                          disabled={
                            !STOCK_NPC_PALETTE_TAGS.has(selectedWardrobeEntry.paletteTag) ||
                            paletteTag === null ||
                            !STOCK_NPC_PALETTE_TAGS.has(paletteTag)
                          }
                          onClick={() => setWardrobePaletteMode('semantic')}
                          title="Only works between the four ordinary townsfolk palettes."
                          type="button"
                        >
                          Use this character’s colours
                        </button>
                      </div>
                      {wardrobePaletteMode === 'semantic' ? (
                        <label className="overworld-wardrobe-route">
                          <span>Which colour goes where</span>
                          <select
                            aria-label="Wardrobe material ramp route"
                            onChange={(event) =>
                              setWardrobeRampRoute(event.target.value as WardrobeRampRoute)
                            }
                            value={wardrobeRampRoute}
                          >
                            <option value="stock">As they are</option>
                            <option value="swap-a-b">Swap colours A and B</option>
                            <option value="swap-a-c">Swap colours A and C</option>
                            <option value="swap-b-c">Swap colours B and C</option>
                          </select>
                        </label>
                      ) : null}
                      {wardrobePalettePlan ? (
                        <details className="overworld-remap-report">
                          <summary>
                            Check ·{' '}
                            {wardrobePalettePlan.canApply
                              ? wardrobePalettePlan.noOp
                                ? 'nothing to change'
                                : `${wardrobePalettePlan.changedPixelCount} pixels change`
                              : 'blocked'}
                          </summary>
                          <pre>{formatPaletteRemapReport(wardrobePalettePlan)}</pre>
                        </details>
                      ) : null}
                      <button
                        className="button button--primary"
                        disabled={
                          wardrobePaletteMode === 'semantic' && !wardrobePalettePlan?.canApply
                        }
                        onClick={equipSelectedWardrobe}
                        type="button"
                      >
                        Put it on again with these colours
                      </button>
                    </details>
                  ) : null}
                </section>
              ) : null}

              {shownTab === 'paint' ? (
                <section className="overworld-paint">
                  {pixelEditor}
                  <aside className="overworld-paint-side">
                    <strong>Colour</strong>
                    {paintColours}
                    <label className="map-toggle">
                      <input
                        checked={showIndexUsage}
                        onChange={(event) => setShowIndexUsage(event.target.checked)}
                        type="checkbox"
                      />
                      Highlight where it is used
                    </label>
                    <p className="crud-command-note">
                      Paints the pose picked above. Poses that share pixels change together. Change
                      the colours themselves on the Colours tab.
                    </p>
                  </aside>
                </section>
              ) : null}

              {shownTab === 'layers' && creator ? (
                <section className="overworld-part-lab">
                  <aside className="overworld-part-list">
                    {creator.components.map((component) => (
                      <div
                        className={
                          component.id === selectedComponentId
                            ? 'overworld-part-row overworld-part-row--selected'
                            : 'overworld-part-row'
                        }
                        key={component.id}
                      >
                        <button onClick={() => setSelectedComponentId(component.id)} type="button">
                          <strong>{component.label}</strong>
                          <small>{componentOwnedPixelCount(component)} pixels</small>
                        </button>
                        <label title={component.visible ? 'Hide layer' : 'Show layer'}>
                          <input
                            aria-label={`${component.visible ? 'Hide' : 'Show'} ${component.label}`}
                            checked={component.visible}
                            onChange={(event) =>
                              commitCreator(
                                toggleCreatorComponent(creator, component.id, event.target.checked)
                              )
                            }
                            type="checkbox"
                          />
                        </label>
                      </div>
                    ))}
                    <div className="overworld-new-part">
                      <input
                        aria-label="New part name"
                        maxLength={128}
                        onChange={(event) => setNewPartName(event.target.value)}
                        placeholder="Layer name"
                        value={newPartName}
                      />
                      <select
                        aria-label="New part category"
                        onChange={(event) => setNewPartSlot(event.target.value)}
                        value={newPartSlot}
                      >
                        <option value="hair">Hair / hat</option>
                        <option value="top">Top / coat</option>
                        <option value="bottom">Bottom / legs</option>
                        <option value="accessory">Accessory</option>
                        <option value="correction">Fix-up</option>
                      </select>
                      <button
                        className="button button--primary"
                        disabled={creator.components.length >= 16}
                        onClick={createPart}
                        type="button"
                      >
                        Add layer
                      </button>
                    </div>
                  </aside>

                  {pixelEditor}

                  <div className="overworld-part-workbench">
                    {selectedComponent ? (
                      <>
                        <div
                          className="overworld-lab-tools"
                          role="group"
                          aria-label="Part Lab paint mode"
                        >
                          {(
                            [
                              ['capture', 'Grab', 'Move pixels you can see into this layer'],
                              ['paint', 'Paint', 'Paint with the colour chosen below'],
                              ['clear', 'Erase', 'Make this layer see-through here'],
                              ['release', 'Uncover', 'Let the layers underneath show here']
                            ] as const
                          ).map(([mode, label, hint]) => (
                            <button
                              aria-pressed={labEditMode === mode}
                              className={
                                labEditMode === mode
                                  ? 'button button--primary'
                                  : 'button button--quiet'
                              }
                              key={mode}
                              onClick={() => {
                                setLabEditMode(mode)
                                if (mode === 'capture') setLabShapeTool('pencil')
                                setRectangleAnchor(null)
                              }}
                              title={hint}
                              type="button"
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <div
                          className="overworld-lab-tools"
                          role="group"
                          aria-label="Part Lab shape tool"
                        >
                          {(
                            [
                              ['pencil', 'Pencil'],
                              ['fill', 'Fill'],
                              [
                                'rectangle',
                                rectangleAnchor?.frameIndex === selectedFrame &&
                                rectangleAnchor.componentId === selectedComponent.id
                                  ? 'Set corner'
                                  : 'Rectangle'
                              ]
                            ] as const
                          ).map(([tool, label]) => (
                            <button
                              aria-pressed={labShapeTool === tool}
                              className={
                                labShapeTool === tool
                                  ? 'button button--primary'
                                  : 'button button--quiet'
                              }
                              disabled={labEditMode === 'capture' && tool !== 'pencil'}
                              key={tool}
                              onClick={() => {
                                setLabShapeTool(tool)
                                setRectangleAnchor(null)
                              }}
                              type="button"
                            >
                              {label}
                            </button>
                          ))}
                          {rectangleAnchor?.frameIndex === selectedFrame &&
                          rectangleAnchor.componentId === selectedComponent.id ? (
                            <button
                              className="button button--quiet"
                              onClick={() => setRectangleAnchor(null)}
                              type="button"
                            >
                              Cancel rectangle
                            </button>
                          ) : null}
                        </div>
                        {labEditMode === 'paint' ? paintColours : null}
                        <div className="overworld-lab-tools">
                          <button
                            className="button button--quiet"
                            onClick={mirrorSelectedPose}
                            type="button"
                          >
                            Mirror this pose
                          </button>
                        </div>
                        <div className="overworld-copy-pose">
                          <label>
                            <span>Copy this pose to</span>
                            <select
                              aria-label="Copy pose target"
                              onChange={(event) => setCopyPoseTarget(Number(event.target.value))}
                              value={copyPoseTarget}
                            >
                              {ROLE_LABELS.map((label, frameIndex) => (
                                <option
                                  disabled={frameIndex === selectedFrame}
                                  key={label}
                                  value={frameIndex}
                                >
                                  {label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="map-toggle">
                            <input
                              checked={copyPoseMirrored}
                              onChange={(event) => setCopyPoseMirrored(event.target.checked)}
                              type="checkbox"
                            />
                            Mirrored
                          </label>
                          <button
                            className="button button--quiet"
                            disabled={copyPoseTarget === selectedFrame}
                            onClick={copySelectedPose}
                            type="button"
                          >
                            Copy
                          </button>
                        </div>
                        <label className="map-toggle">
                          <input
                            checked={showMaskOverlay}
                            onChange={(event) => setShowMaskOverlay(event.target.checked)}
                            type="checkbox"
                          />
                          Show this layer’s area
                        </label>
                        {!selectedComponent.id.startsWith('zone.') ? (
                          <button
                            className="button button--danger"
                            onClick={() => {
                              if (
                                !window.confirm(
                                  'Remove this layer? Pixels it grabbed stay see-through until that part is picked again on the Build tab.'
                                )
                              ) {
                                return
                              }
                              try {
                                const next = removeCreatorComponent(creator, selectedComponent.id)
                                commitCreator(next)
                                setSelectedComponentId(next.components[0]?.id ?? null)
                              } catch (cause) {
                                setError(messageOf(cause, 'The layer could not be removed.'))
                              }
                            }}
                            type="button"
                          >
                            Remove layer
                          </button>
                        ) : null}
                        {creatorDiagnostics.length > 0 ? (
                          <details className="overworld-diagnostics">
                            <summary>
                              {creatorDiagnostics.length} thing
                              {creatorDiagnostics.length === 1 ? '' : 's'} to check
                            </summary>
                            <ul>
                              {creatorDiagnostics.map((diagnostic, diagnosticIndex) => (
                                <li
                                  className={`overworld-diagnostic overworld-diagnostic--${diagnostic.severity}`}
                                  key={`${diagnostic.code}:${diagnosticIndex}`}
                                >
                                  <button
                                    onClick={() => {
                                      if (diagnostic.frameIndices[0] !== undefined) {
                                        setSelectedFrame(diagnostic.frameIndices[0])
                                      }
                                      if (diagnostic.componentId) {
                                        setSelectedComponentId(diagnostic.componentId)
                                      }
                                    }}
                                    type="button"
                                  >
                                    <strong>{diagnostic.code.replaceAll('-', ' ')}</strong>
                                    <span>{diagnostic.message}</span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </details>
                        ) : null}
                      </>
                    ) : (
                      <p className="crud-command-note">Pick a layer on the left.</p>
                    )}
                  </div>
                </section>
              ) : null}

              {shownTab === 'colours' ? (
                <section className="overworld-palette-panel">
                  {graphic.project ? (
                    // A project's palette is a file, not one of thirty-five
                    // rationed table slots, so there is nothing to choose
                    // between. What is worth saying is which file the picker
                    // below writes and how many characters wear it.
                    <p className="crud-command-note">
                      <code>{graphic.project.paletteFile || graphic.project.paletteTagName}</code> ·
                      worn by {graphic.project.paletteSharedBy} character
                      {graphic.project.paletteSharedBy === 1 ? '' : 's'}
                    </p>
                  ) : (
                    <>
                      <label className="field-control">
                        <span>Use another character’s colours</span>
                        <FilterSelect
                          ariaLabel="Existing overworld palette"
                          disabled={!editable}
                          onChange={choosePalette}
                          options={paletteOptions}
                          placeholder="Filter by tag, slot, or usage…"
                          value={paletteTag ?? graphic.paletteTag}
                        />
                      </label>
                      {editable && !graphic.paletteAssignmentSupported ? (
                        <p className="crud-command-note">
                          This character’s colours are special in the game (reflections or story
                          effects), so they can be edited but not swapped.
                        </p>
                      ) : null}
                    </>
                  )}
                  <div className="overworld-colours">
                    <div>
                      <PaletteEditor
                        colors={draftPalette}
                        selected={paletteSlot}
                        onSelect={(slot) => {
                          setPaletteSlot(slot)
                          if (slot) setSelectedIndex(slot.index)
                        }}
                        onChange={
                          editable
                            ? (slot, color) => {
                                if (slot.index === 0) return
                                commitPalette(
                                  paletteTag ?? graphic.paletteTag,
                                  draftPalette.map((value, index) =>
                                    index === slot.index ? color : value
                                  )
                                )
                              }
                            : undefined
                        }
                        isBankEditable={() => editable}
                        bankLabel={() =>
                          `Palette tag 0x${selectedPalette.tag.toString(16).toUpperCase()}`
                        }
                      />
                      {paletteSlot ? (
                        <ColorPicker
                          color={draftPalette[paletteSlot.index] ?? 0}
                          disabled={paletteSlot.index === 0 || !editable}
                          onChange={(color) => {
                            const index = paletteSlot.index
                            commitPalette(
                              paletteTag ?? graphic.paletteTag,
                              draftPalette.map((value, at) => (at === index ? color : value))
                            )
                          }}
                        />
                      ) : null}
                      <p className="crud-command-note">Colour 0 is always see-through.</p>
                    </div>
                    <div className="overworld-index-roles">
                      {draftPalette.map((color, index) => (
                        <button
                          aria-pressed={selectedIndex === index}
                          className={
                            selectedIndex === index
                              ? 'overworld-index-role overworld-index-role--selected'
                              : 'overworld-index-role'
                          }
                          key={index}
                          onClick={() => {
                            setSelectedIndex(index)
                            setPaletteSlot({ bank: 0, index })
                          }}
                          type="button"
                        >
                          <i style={{ background: index === 0 ? checker() : bgr555ToCss(color) }} />
                          <span>
                            <strong>{index}</strong>
                            <small>{INDEX_ROLES[index]}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  {selectedIndexUsage ? (
                    <details className="overworld-index-usage">
                      <summary>
                        Where colour {selectedIndex} is used · {selectedIndexUsage.total} pixel
                        {selectedIndexUsage.total === 1 ? '' : 's'}
                      </summary>
                      <label className="map-toggle">
                        <input
                          checked={showIndexUsage}
                          onChange={(event) => setShowIndexUsage(event.target.checked)}
                          type="checkbox"
                        />
                        Highlight it on every pose
                      </label>
                      <div className="overworld-index-usage-poses">
                        {selectedIndexUsage.poses.map((pose) => (
                          <button
                            aria-pressed={selectedFrame === pose.frameIndex}
                            key={pose.frameIndex}
                            onClick={() => setSelectedFrame(pose.frameIndex)}
                            title={ROLE_LABELS[pose.frameIndex]}
                            type="button"
                          >
                            <span>{pose.frameIndex}</span>
                            <strong>{pose.count}</strong>
                            <small>px</small>
                          </button>
                        ))}
                      </div>
                      {selectedIndexUsage.contributors.length > 0 ? (
                        <div className="overworld-index-contributors">
                          {selectedIndexUsage.contributors.map((contributor) => (
                            <button
                              disabled={
                                !creator?.components.some(
                                  (component) => component.id === contributor.id
                                )
                              }
                              key={contributor.id}
                              onClick={() => {
                                setTab('layers')
                                setSelectedComponentId(contributor.id)
                              }}
                              type="button"
                            >
                              <span>{contributor.label}</span>
                              <strong>{contributor.visibleCount} visible</strong>
                              <small>
                                {contributor.ownedCount} owned
                                {contributor.enabled ? '' : ' · hidden layer'}
                              </small>
                            </button>
                          ))}
                          {selectedIndexUsage.residualVisibleCount > 0 ? (
                            <div>
                              <span>Base picture</span>
                              <strong>{selectedIndexUsage.residualVisibleCount} visible</strong>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </details>
                  ) : null}
                  {editable ? (
                    <details className="overworld-index-router">
                      <summary>Swap colours in the drawing</summary>
                      <p>
                        Repaint every pixel of one colour with another, on all nine poses at once.
                        The colours themselves stay as they are.
                      </p>
                      <div className="overworld-index-route-grid">
                        {makerIndexUsage.map((count, source) =>
                          source === 0 || count === 0 ? null : (
                            <label key={source}>
                              <span className="overworld-index-route-source">
                                <i style={{ background: bgr555ToCss(draftPalette[source] ?? 0) }} />
                                <strong>{source}</strong>
                                <small>{count} px</small>
                              </span>
                              <span aria-hidden="true">→</span>
                              <FilterSelect
                                ariaLabel={`Route palette index ${source}`}
                                onChange={(target) => {
                                  setMakerIndexRoute((current) =>
                                    current.map((value, index) =>
                                      index === source ? target : value
                                    )
                                  )
                                }}
                                options={makerIndexOptions}
                                placeholder="Filter index, role, hex, or color…"
                                value={makerIndexRoute[source]}
                              />
                            </label>
                          )
                        )}
                      </div>
                      <div className="overworld-index-route-actions">
                        <span>
                          {makerIndexRouteChanges === 0
                            ? 'Nothing to swap yet'
                            : `${makerIndexRouteChanges} pixel${makerIndexRouteChanges === 1 ? '' : 's'} will change`}
                        </span>
                        <button
                          className="button button--quiet"
                          disabled={makerIndexRouteChanges === 0}
                          onClick={() => setMakerIndexRoute(identityIndexRoute())}
                          type="button"
                        >
                          Reset
                        </button>
                        <button
                          className="button button--primary"
                          disabled={makerIndexRouteChanges === 0}
                          onClick={applyMakerIndexRoute}
                          type="button"
                        >
                          Swap
                        </button>
                      </div>
                    </details>
                  ) : null}
                </section>
              ) : null}

              {shownTab === 'animate' ? (
                <AnimationLab
                  frames={draftFrames}
                  graphic={graphic}
                  palette={draftPalette}
                  sessionId={sessionId}
                />
              ) : null}

              {shownTab === 'map' ? (
                <section className="overworld-context-panel">
                  {graphic.usages.length > 0 ? (
                    <div className="overworld-context-layout">
                      <div className="overworld-context-controls">
                        <label className="field-control">
                          <span>Where</span>
                          <FilterSelect
                            ariaLabel="Known map placement"
                            onChange={setSelectedUsageIndex}
                            options={usageOptions}
                            placeholder="Filter by map…"
                            value={Math.min(selectedUsageIndex, graphic.usages.length - 1)}
                          />
                        </label>
                        <p>
                          Your unsaved version, walking on a real spot from the game, among the
                          people around it.
                        </p>
                      </div>
                      <div className="overworld-context-stage">
                        {contextLoading ? (
                          <span className="overview-datum">Drawing the map…</span>
                        ) : null}
                        {contextError ? (
                          <span className="map-head-problem">{contextError}</span>
                        ) : null}
                        {contextRender && selectedUsage ? (
                          <OverworldContextPreview
                            flip={direction === 'east'}
                            frameIndex={animationFrame(direction, animationStep)}
                            frames={draftFrames}
                            height={graphic.height}
                            palette={draftPalette}
                            render={contextRender}
                            usage={selectedUsage}
                            width={graphic.width}
                          />
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <p className="crud-command-note">Nobody uses this character on a map yet.</p>
                  )}
                </section>
              ) : null}
            </>
          )}
        </main>
      </div>
    </div>
  )
}

function SpritePreview({
  pixels,
  width,
  height,
  palette,
  scale,
  flip = false,
  highlightIndex
}: {
  readonly pixels: readonly number[]
  readonly width: number
  readonly height: number
  readonly palette: readonly number[]
  readonly scale: number
  readonly flip?: boolean
  readonly highlightIndex?: number | null
}): React.JSX.Element {
  return (
    <span
      className={
        flip
          ? 'overworld-sprite-preview overworld-sprite-preview--flip'
          : 'overworld-sprite-preview'
      }
    >
      <PixelGrid
        height={height}
        highlightIndex={highlightIndex}
        palette={palette}
        pixels={pixels}
        scale={scale}
        showGrid={false}
        width={width}
      />
    </span>
  )
}

function EmptyOverworld({
  title,
  detail
}: {
  readonly title: string
  readonly detail: string
}): React.JSX.Element {
  return (
    <div className="overworld-empty">
      <span className="brand-mark">OW</span>
      <h1>{title}</h1>
      <p>{detail}</p>
    </div>
  )
}

function pixelsOf(graphic: OverworldGraphicPayload | null): number[][] {
  if (!graphic) return []
  return graphic.frames.map((frame) => [
    ...decodeTiled4bppIndices(fromBase64(frame.tilesBase64), graphic.width, graphic.height)
  ])
}

function framesEqual(
  left: readonly (readonly number[])[],
  right: readonly (readonly number[])[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (frame, index) =>
        frame.length === right[index]?.length &&
        frame.every((pixel, at) => pixel === right[index]?.[at])
    )
  )
}

function linkedGroupsOf(graphic: OverworldGraphicPayload | null): number[][] {
  if (!graphic || graphic.rig !== 'standard-human-16x32') return []
  const seen = new Set<string>()
  const groups: number[][] = []
  for (const frame of graphic.frames) {
    const group = [...new Set(frame.linkedFrameIndices)].sort((left, right) => left - right)
    if (group.length < 2) continue
    const key = group.join(',')
    if (seen.has(key)) continue
    seen.add(key)
    groups.push(group)
  }
  return groups
}

function editCreatorComponentLayers(
  document: CreatorDocument,
  componentId: string,
  frameIndices: readonly number[],
  update: (layer: readonly number[], frameIndex: number) => number[]
): CreatorDocument {
  const targets = new Set(frameIndices)
  let found = false
  const components = document.components.map((component) => {
    if (component.id !== componentId) {
      return {
        ...component,
        provenance: { ...component.provenance },
        layers: component.layers.map((layer) => [...layer])
      }
    }
    found = true
    return {
      ...component,
      provenance: { ...component.provenance },
      layers: component.layers.map((layer, frameIndex) =>
        targets.has(frameIndex) ? update(layer, frameIndex) : [...layer]
      )
    }
  })
  if (!found) throw new Error(`Creator component ${componentId} does not exist`)
  return {
    ...document,
    residualFrames: document.residualFrames.map((frame) => [...frame]),
    components
  }
}

function rectangleFromOffsets(
  start: number,
  end: number
): {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
} {
  const startX = start % 16
  const startY = Math.floor(start / 16)
  const endX = end % 16
  const endY = Math.floor(end / 16)
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX) + 1,
    height: Math.abs(endY - startY) + 1
  }
}

function paletteRolesForRoute(route: WardrobeRampRoute): readonly (OverworldPaletteRole | null)[] {
  const roles: (OverworldPaletteRole | null)[] = [...OVERWORLD_PALETTE_ROLES]
  const swap = (leftStart: number, rightStart: number): void => {
    for (let offset = 0; offset < 3; offset += 1) {
      const left = roles[leftStart + offset]
      roles[leftStart + offset] = roles[rightStart + offset]
      roles[rightStart + offset] = left
    }
  }
  if (route === 'swap-a-b') swap(5, 8)
  if (route === 'swap-a-c') swap(5, 11)
  if (route === 'swap-b-c') swap(8, 11)
  return roles
}

function identityIndexRoute(): number[] {
  return Array.from({ length: 16 }, (_, index) => index)
}

function paletteOptionLabel(palette: OverworldAtlas['palettes'][number]): string {
  const usage = `${palette.graphicsIds.length} graphic${palette.graphicsIds.length === 1 ? '' : 's'}`
  const slots =
    palette.paletteSlots.length === 1
      ? `slot ${palette.paletteSlots[0]}`
      : `slots ${palette.paletteSlots.join(', ')}`
  return `0x${palette.tag.toString(16).toUpperCase().padStart(4, '0')} · ${usage} · ${slots}${palette.assignableToStandardHuman ? '' : ' · inspect/edit only'}`
}

function decodeBgr555SearchTerms(color: number): string {
  const { red, green, blue } = unpackBgr555(color)
  const maximum = Math.max(red, green, blue)
  const minimum = Math.min(red, green, blue)
  if (maximum <= 3) return 'black dark darkest'
  if (minimum >= 27) return 'white light bright'
  if (maximum - minimum <= 3) return 'gray grey neutral'
  if (red >= green * 1.25 && red >= blue * 1.25) return 'red crimson pink warm'
  if (green >= red * 1.25 && green >= blue * 1.25) return 'green lime teal cool'
  if (blue >= red * 1.25 && blue >= green * 1.25) return 'blue cyan purple cool'
  if (red > blue && green > blue) return 'yellow orange gold brown warm'
  if (red > green && blue > green) return 'purple magenta pink'
  return 'mixed color colour'
}

function runtimePaletteSlot(
  graphic: OverworldGraphicPayload,
  palette: OverworldAtlas['palettes'][number],
  paletteTag: number
): number | null {
  if (paletteTag === graphic.paletteTag) return graphic.paletteSlot
  if (palette.paletteSlots.length === 1) return palette.paletteSlots[0]
  return null
}

function labModeLabel(mode: CreatorEditMode): string {
  const labels: Record<CreatorEditMode, string> = {
    capture: 'Grab',
    paint: 'Paint',
    clear: 'Erase',
    release: 'Uncover'
  }
  return labels[mode]
}

function animationFrame(direction: Direction, step: number): number {
  const sequence: Record<Direction, readonly number[]> = {
    south: [3, 0, 4, 0],
    north: [5, 1, 6, 1],
    west: [7, 2, 8, 2],
    east: [7, 2, 8, 2]
  }
  return sequence[direction][step % 4]
}

function checker(): string {
  return 'repeating-linear-gradient(45deg, #2c313f 0 4px, #383e4e 4px 8px)'
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback
}
