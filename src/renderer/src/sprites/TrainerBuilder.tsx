import type { SpriteAssetSummary } from '@gen3/contracts'
import { bgr555ToCss } from '@gen3/gba-graphics/color'
import React, { useEffect, useMemo, useState } from 'react'
import { PixelGrid } from '../graphics/PixelGrid'
import { requireStudioApi } from '../studio-api'
import { bytesFromBase64, indicesFromTiles } from './sprite-model'
import { TrainerPartShelf, type ShelfEntry, type ShelfGroup } from './TrainerPartShelf'
import {
  compileTrainerPortrait,
  type TrainerPortraitImportResult,
  type TrainerSkinProfile
} from './trainer-image-import'
import {
  EMERALD_TRAINER_PORTRAIT_NAMES,
  TRAINER_ANATOMY_LAYERS,
  TRAINER_ASSEMBLY_LAYER_ORDER,
  alignTrainerAssembly,
  composeTrainerAssembly,
  recolourTrainerPalette,
  resolveStoredTrainerAnatomy,
  scaleTrainerPart,
  trainerAccessoryPieces,
  trainerAnatomyLandmarks,
  trainerAnatomyLegacyStorageKey,
  trainerAnatomyStorageKey,
  trainerPaletteRamps,
  trainerPartCutout,
  trainerPartMaterial,
  trainerPose,
  type TrainerAccessoryPiece,
  type TrainerAnatomyLandmarks,
  type TrainerAnatomyLayer,
  type TrainerAssemblyComposite,
  type TrainerPose
} from './trainer-anatomy-model'

type AssemblyLayer = Exclude<TrainerAnatomyLayer, 0>

interface LoadedSource {
  readonly id: number
  readonly pixels: readonly number[]
  readonly palette: readonly number[]
  readonly ownership: Uint8Array
  readonly authoredMask: boolean
  /** Where this portrait's joints are; parts are lined up by them. */
  readonly landmarks: TrainerAnatomyLandmarks | null
  /** Its accessories, one by one: each is picked and anchored on its own. */
  readonly pieces: readonly TrainerAccessoryPiece[]
  /** How it stands and holds its arms, for the shelves and the pose warning. */
  readonly pose: TrainerPose | null
}

interface AccessoryChoice {
  readonly key: string
  readonly sourceId: number
  readonly pieceId: number
  readonly offsetX: number
  readonly offsetY: number
  readonly visible: boolean
}

const ANCHOR_LABEL: Record<TrainerAccessoryPiece['anchor'], string> = {
  head: 'on the head',
  hand: 'in the hand',
  body: 'on the body',
  legs: 'at the legs',
  ground: 'on the ground'
}

interface PartChoice {
  readonly layer: AssemblyLayer
  readonly sourceId: number
  /** A nudge on top of the automatic alignment, not a position. */
  readonly offsetX: number
  readonly offsetY: number
  readonly visible: boolean
}

interface CompiledAssembly {
  readonly composite: TrainerAssemblyComposite
  readonly compiled: TrainerPortraitImportResult
}

const WIDTH = 64
const HEIGHT = 64

function sourceName(id: number): string {
  return EMERALD_TRAINER_PORTRAIT_NAMES[id] ?? `Portrait #${id}`
}

const ARMS_LABEL: Record<TrainerPose['arms'], string> = {
  down: 'Arms down',
  bent: 'One arm bent',
  'both-bent': 'Both arms bent',
  out: 'One arm out',
  'both-out': 'Both arms out',
  raised: 'One arm raised',
  'both-raised': 'Both arms raised',
  hidden: 'Arms tucked in'
}

const STANCE_LABEL: Record<TrainerPose['stance'], string> = {
  together: 'Feet together',
  apart: 'Feet apart',
  wide: 'Wide stance',
  crouched: 'Crouching or seated'
}

const HAIR_LABEL: Record<TrainerPose['hair'], string> = {
  cropped: 'Bald or cropped',
  short: 'Short hair',
  tall: 'Tall hair or a hat',
  long: 'Long hair'
}

/** Which shelf is open: one body part, whole figures to start from, or accessories. */
type Shelf = AssemblyLayer | 'base' | 'accessories'

/**
 * What decides whether a part from one portrait fits another: arms and
 * torsos go by how the arms are held, legs and shoes by the stance, a head by
 * its hair. Whole figures are shelved by their arms.
 */
function poseLabel(pose: TrainerPose | null, shelf: Shelf): string {
  if (!pose) return 'Not measured'
  if (shelf === 1 || shelf === 2) return HAIR_LABEL[pose.hair]
  if (shelf === 6 || shelf === 7) return STANCE_LABEL[pose.stance]
  return ARMS_LABEL[pose.arms]
}

const SHELF_ORDER = [
  ...Object.values(HAIR_LABEL),
  ...Object.values(STANCE_LABEL),
  ...Object.values(ARMS_LABEL),
  ...Object.values(ANCHOR_LABEL).map((label) => `Accessories ${label}`),
  'Not measured'
]

/** The body's seven parts. Accessories are listed separately, one by one. */
function initialChoices(sourceId: number): PartChoice[] {
  return TRAINER_ASSEMBLY_LAYER_ORDER.filter((layer) => layer !== 8).map((layer) => ({
    layer,
    sourceId,
    offsetX: 0,
    offsetY: 0,
    visible: true
  }))
}

export function TrainerBuilder({
  assets,
  onUseAssembly,
  sessionId,
  targetId
}: {
  readonly assets: readonly SpriteAssetSummary[]
  readonly onUseAssembly: (indices: readonly number[], colors: readonly number[]) => void
  readonly sessionId: string
  readonly targetId: number
}): React.JSX.Element {
  const [baseId, setBaseId] = useState(targetId)
  const [choices, setChoices] = useState<PartChoice[]>(() => initialChoices(targetId))
  const [accessorySources, setAccessorySources] = useState<number[]>([targetId])
  const [accessoryEdits, setAccessoryEdits] = useState<Record<string, Partial<AccessoryChoice>>>({})
  const [sources, setSources] = useState<Map<number, LoadedSource>>(new Map())
  const [skinProfile, setSkinProfile] = useState<TrainerSkinProfile>('emerald-three-tone')
  const [headPercent, setHeadPercent] = useState(100)
  const [error, setError] = useState<string | null>(null)
  const [shelf, setShelf] = useState<Shelf | null>(null)
  // Hair recoloured into one of the base's own materials, or null: as drawn.
  const [hairColours, setHairColours] = useState<readonly number[] | null>(null)
  const [unreadable, setUnreadable] = useState<ReadonlySet<number>>(new Set())

  // The base is always loaded, even with every part swapped away from it:
  // its head is what everything else is hung from.
  const requestedIds = useMemo(
    () => [
      ...new Set([
        baseId,
        ...accessorySources,
        ...choices.filter((choice) => choice.visible).map((choice) => choice.sourceId)
      ])
    ],
    [accessorySources, baseId, choices]
  )

  // An open shelf shows every portrait, so every portrait is loaded for it.
  // One that cannot be read is an error only if the figure is using it; on a
  // shelf it is simply not there.
  const wantedIds = useMemo(
    () =>
      shelf === null
        ? requestedIds
        : [...new Set([...requestedIds, ...assets.map((asset) => asset.id)])],
    [assets, requestedIds, shelf]
  )

  useEffect(() => {
    let cancelled = false
    const missing = wantedIds.filter((id) => !sources.has(id) && !unreadable.has(id))
    if (missing.length === 0) return
    Promise.all(
      missing.map(async (id): Promise<LoadedSource | Error> => {
        const result = await requireStudioApi().readSpriteAsset(sessionId, 'trainer-portrait', id)
        if (result.status !== 'ready') return new Error(result.reason)
        const graphic = result.graphics.find((candidate) => candidate.part === 'front')
        const palette = result.palettes.find((candidate) => candidate.variant === 'normal')
        if (!graphic || !palette || graphic.width !== WIDTH || graphic.height !== HEIGHT) {
          return new Error(`${sourceName(id)} is not a standard 64×64 Emerald portrait.`)
        }
        const pixels = indicesFromTiles(bytesFromBase64(graphic.tiles), WIDTH, HEIGHT)
        const stored = resolveStoredTrainerAnatomy(
          window.localStorage.getItem(trainerAnatomyStorageKey(id, pixels)),
          window.localStorage.getItem(trainerAnatomyLegacyStorageKey(id, pixels)),
          pixels,
          palette.colors,
          WIDTH,
          HEIGHT
        )
        // Read from the mask in use, so a waist or a face corrected in the
        // workshop is the one the parts are joined by.
        const landmarks = trainerAnatomyLandmarks(
          pixels,
          palette.colors,
          stored.ownership,
          WIDTH,
          HEIGHT
        )
        return {
          id,
          pixels,
          palette: palette.colors.slice(0, 16),
          ownership: stored.ownership,
          authoredMask: stored.authored,
          landmarks,
          pieces: trainerAccessoryPieces(pixels, stored.ownership, landmarks, WIDTH, HEIGHT),
          pose: landmarks && trainerPose(pixels, stored.ownership, landmarks, WIDTH, HEIGHT)
        }
      })
    )
      .then((loaded) => {
        if (cancelled) return
        const failure = loaded.find(
          (source, index): source is Error =>
            source instanceof Error && requestedIds.includes(missing[index]!)
        )
        const failed = missing.filter((_, index) => loaded[index] instanceof Error)
        if (failed.length > 0) setUnreadable((current) => new Set([...current, ...failed]))
        setSources((current) => {
          const next = new Map(current)
          for (const source of loaded) if (!(source instanceof Error)) next.set(source.id, source)
          return next
        })
        setError(failure ? failure.message : null)
      })
      .catch((cause: unknown) => {
        if (!cancelled)
          setError(cause instanceof Error ? cause.message : 'A source could not load.')
      })
    return () => {
      cancelled = true
    }
  }, [requestedIds, sessionId, sources, unreadable, wantedIds])

  // Every accessory of the portraits in use, once they have loaded, each
  // with its own nudge. The base's own start switched on, except what sat on
  // a head whose hair is no longer in use: a ponytail or a hair clip the masks
  // filed under accessories belongs to the old hairstyle, and would land on
  // the new face. From a portrait added for its accessories only the largest
  // starts on: someone who adds the Bug Catcher wants the net, not the strap
  // of his bag as well.
  const hairSourceId = choices.find((choice) => choice.layer === 2)?.sourceId
  const accessories = useMemo<AccessoryChoice[]>(
    () =>
      accessorySources.flatMap((id) => {
        const pieces = sources.get(id)?.pieces ?? []
        const largest = Math.max(0, ...pieces.map((piece) => piece.size))
        return pieces.map((piece) => {
          const key = `${id}:${piece.id}`
          return {
            key,
            sourceId: id,
            pieceId: piece.id,
            offsetX: 0,
            offsetY: 0,
            visible:
              piece.anchor === 'head'
                ? id === hairSourceId
                : id === baseId || piece.size === largest,
            ...accessoryEdits[key]
          }
        })
      }),
    [accessoryEdits, accessorySources, baseId, hairSourceId, sources]
  )

  // Everything that goes into the figure, in one list: the body's parts, then
  // each accessory as a part of its own.
  const partList = useMemo(() => {
    if (requestedIds.some((id) => !sources.has(id))) return null
    // Hair in a chosen colour is the same drawing through another palette:
    // its shades take the chosen ones, lightest first. A face follows the
    // hair it is wearing, because its eyebrows and its beard are drawn in
    // its own portrait's hair colour and would otherwise stay that colour.
    const sourceOf = (layer: AssemblyLayer): LoadedSource | undefined => {
      const choice = choices.find((candidate) => candidate.layer === layer)
      return choice?.visible ? sources.get(choice.sourceId) : undefined
    }
    const hairOf = (source: LoadedSource | undefined): ReturnType<typeof trainerPartMaterial> =>
      source ? trainerPartMaterial(source.pixels, source.palette, source.ownership, 2) : null
    const worn = hairColours ?? hairOf(sourceOf(2))?.colours ?? null
    const paletteFor = (layer: AssemblyLayer, source: LoadedSource): readonly number[] =>
      (layer === 2 && hairColours) ||
      (layer === 1 && worn && (hairColours || sourceOf(1) !== sourceOf(2)))
        ? recolourTrainerPalette(source.palette, hairOf(source)?.slots ?? [], worn ?? [])
        : source.palette
    const body = choices.flatMap((choice) => {
      const source = sources.get(choice.sourceId)
      if (!choice.visible || !source) return []
      // A head resized for the body it sits on: the face about its chin, so
      // it stays on the neck, and the hair about the eye line it is set by.
      const marks = source.landmarks
      const resized =
        headPercent !== 100 && marks && (choice.layer === 1 || choice.layer === 2)
          ? scaleTrainerPart(
              source.pixels,
              source.palette,
              source.ownership,
              choice.layer,
              marks.faceCenter,
              choice.layer === 1 ? marks.chin : marks.eyeLine,
              headPercent,
              WIDTH,
              HEIGHT,
              // Hair keeps the face it sat on beside it: composing reads the
              // forehead that goes with a hairstyle from there.
              choice.layer === 2 ? [1] : []
            )
          : null
      return [
        {
          layer: choice.layer,
          pixels: resized?.pixels ?? source.pixels,
          palette: paletteFor(choice.layer, source),
          ownership: (resized?.ownership ?? source.ownership) as ArrayLike<number>,
          landmarks:
            resized && marks && choice.layer === 1
              ? {
                  ...marks,
                  eyeLine: Math.round(
                    marks.chin - ((marks.chin - marks.eyeLine) * headPercent) / 100
                  )
                }
              : marks,
          piece: undefined as TrainerAccessoryPiece | undefined,
          nudgeX: choice.offsetX,
          nudgeY: choice.offsetY
        }
      ]
    })
    const carried = accessories.flatMap((entry) => {
      const source = sources.get(entry.sourceId)
      const piece = source?.pieces[entry.pieceId]
      return !entry.visible || !source || !piece
        ? []
        : [
            {
              layer: 8 as AssemblyLayer,
              pixels: source.pixels,
              palette: source.palette,
              ownership: piece.ownership as ArrayLike<number>,
              landmarks: source.landmarks,
              piece: piece as TrainerAccessoryPiece | undefined,
              nudgeX: entry.offsetX,
              nudgeY: entry.offsetY
            }
          ]
    })
    return [...body, ...carried]
  }, [accessories, choices, hairColours, headPercent, requestedIds, sources])

  // Two portraits put the same body in different places on the canvas, so
  // parts are first moved to meet at the neck, the waist and the eye line,
  // and each accessory to whatever it touched in its own portrait.
  const alignment = useMemo(
    () =>
      partList &&
      alignTrainerAssembly(
        sources.get(baseId)?.landmarks ?? null,
        partList.map((part) => ({
          layer: part.layer,
          pixels: part.pixels,
          ownership: part.ownership,
          landmarks: part.landmarks,
          piece: part.piece
        })),
        WIDTH,
        HEIGHT
      ),
    [baseId, partList, sources]
  )

  const assembly = useMemo<CompiledAssembly | null>(() => {
    if (!partList || !alignment) return null
    const parts = partList.map((part, index) => ({
      layer: part.layer,
      pixels: part.pixels,
      palette: part.palette,
      ownership: part.ownership,
      offsetX: (alignment[index]?.offsetX ?? 0) + part.nudgeX,
      offsetY: (alignment[index]?.offsetY ?? 0) + part.nudgeY,
      behindBelow: alignment[index]?.behindBelow
    }))
    const composite = composeTrainerAssembly(parts, WIDTH, HEIGHT)
    if (composite.placedPixels === 0) return null
    try {
      return {
        composite,
        compiled: compileTrainerPortrait(
          composite.rgba,
          { skinProfile, effectTheme: 'none', addElectricArcs: false },
          composite.skin
        )
      }
    } catch {
      return null
    }
  }, [alignment, partList, skinProfile])

  const updateChoice = (layer: AssemblyLayer, patch: Partial<PartChoice>): void => {
    setChoices((current) => {
      // Bare arms are drawn as skin, not sleeve, so they live on the hands
      // layer. Taking the sleeves from another portrait while keeping these
      // arms gives the trainer four of them; the hands follow the sleeves
      // unless they have already been pointed somewhere else.
      const sleeves = current.find((choice) => choice.layer === 4)
      const handsFollow =
        layer === 4 &&
        patch.sourceId !== undefined &&
        current.find((choice) => choice.layer === 5)?.sourceId === sleeves?.sourceId
      return current.map((choice) =>
        choice.layer === layer
          ? { ...choice, ...patch }
          : handsFollow && choice.layer === 5
            ? { ...choice, sourceId: patch.sourceId ?? choice.sourceId }
            : choice
      )
    })
  }

  const updateAccessory = (key: string, patch: Partial<AccessoryChoice>): void => {
    setAccessoryEdits((current) => ({ ...current, [key]: { ...current[key], ...patch } }))
  }

  const setWholeBase = (id: number): void => {
    setBaseId(id)
    setChoices(initialChoices(id))
    setAccessorySources([id])
    setAccessoryEdits({})
    setHeadPercent(100)
    setHairColours(null)
  }

  // One accessory picked from the shelf. A portrait arriving for this one
  // piece brings only it; on a portrait already here, the piece is switched.
  const pickAccessory = (key: string): void => {
    const [sourceId, pieceId] = key.split(':').map(Number) as [number, number]
    const source = sources.get(sourceId)
    if (!source) return
    const arriving = !accessorySources.includes(sourceId)
    if (arriving) setAccessorySources([...accessorySources, sourceId])
    const shown = accessories.find((entry) => entry.key === key)?.visible ?? false
    setAccessoryEdits((current) => {
      const next = { ...current, [key]: { ...current[key], visible: arriving || !shown } }
      if (arriving) {
        for (const piece of source.pieces) {
          if (piece.id !== pieceId) next[`${sourceId}:${piece.id}`] = { visible: false }
        }
      }
      return next
    })
  }

  // What the open shelf holds: every loaded portrait's version of the part,
  // each as the piece that would arrive, grouped by the pose that decides
  // whether it fits. The base's own group comes first.
  const basePose = sources.get(baseId)?.pose ?? null
  // The colours hair can take for nothing: the base's own materials.
  const baseSource = sources.get(baseId)
  const hairRamps = useMemo(
    () => (baseSource ? trainerPaletteRamps(baseSource.pixels, baseSource.palette) : []),
    [baseSource]
  )
  const shelfGroups = useMemo<ShelfGroup[]>(() => {
    if (shelf === null) return []
    const grouped = new Map<string, ShelfEntry[]>()
    const put = (label: string, entry: ShelfEntry): void => {
      grouped.set(label, [...(grouped.get(label) ?? []), entry])
    }
    for (const source of [...sources.values()].sort((first, second) => first.id - second.id)) {
      if (shelf === 'accessories') {
        for (const piece of source.pieces) {
          // Under sixteen pixels is a strap end or a button, not a thing to pick.
          const cut =
            piece.size >= 16 &&
            trainerPartCutout(source.pixels, piece.ownership, [8], WIDTH, HEIGHT)
          if (!cut) continue
          put(`Accessories ${ANCHOR_LABEL[piece.anchor]}`, {
            ...cut,
            key: `${source.id}:${piece.id}`,
            name: sourceName(source.id),
            palette: source.palette
          })
        }
        continue
      }
      const layers = shelf === 'base' ? [1, 2, 3, 4, 5, 6, 7, 8] : [shelf]
      const cut = trainerPartCutout(source.pixels, source.ownership, layers, WIDTH, HEIGHT)
      if (!cut) continue
      put(poseLabel(source.pose, shelf), {
        ...cut,
        key: String(source.id),
        name: sourceName(source.id),
        palette: source.palette
      })
    }
    const likeTheBase = shelf === 'accessories' ? null : poseLabel(basePose, shelf)
    return [...grouped.entries()]
      .sort(
        ([first], [second]) =>
          Number(second === likeTheBase) - Number(first === likeTheBase) ||
          SHELF_ORDER.indexOf(first) - SHELF_ORDER.indexOf(second)
      )
      .map(([label, entries]) => ({
        label: label === likeTheBase && shelf !== 'base' ? `${label} · like the base` : label,
        // Accessories largest first: the nets and capes before the gloves.
        entries:
          shelf === 'accessories'
            ? [...entries].sort((first, second) => second.pixels.length - first.pixels.length)
            : entries
      }))
  }, [basePose, shelf, sources])
  const shelfLoading = shelf !== null && sources.size + unreadable.size < assets.length
  const shelfFor = (which: Shelf, title: string): React.JSX.Element | null =>
    shelf !== which ? null : (
      <TrainerPartShelf
        groups={shelfGroups}
        loading={shelfLoading}
        onClose={() => setShelf(null)}
        onPick={(key) => {
          if (which === 'accessories') pickAccessory(key)
          else if (which === 'base') setWholeBase(Number(key))
          else updateChoice(which, { sourceId: Number(key) })
        }}
        selected={
          new Set(
            which === 'accessories'
              ? accessories.filter((entry) => entry.visible).map((entry) => entry.key)
              : [
                  String(
                    which === 'base' ? baseId : choices.find((c) => c.layer === which)?.sourceId
                  )
                ]
          )
        }
        title={title}
      />
    )

  // A torso or arms drawn for another arm pose, or legs for another stance,
  // will not meet the rest of the figure however well the joints line up.
  const mismatched = choices.filter((choice) => {
    const pose = sources.get(choice.sourceId)?.pose
    if (!choice.visible || choice.sourceId === baseId || !pose || !basePose) return false
    if (choice.layer === 6 || choice.layer === 7) return pose.stance !== basePose.stance
    return choice.layer !== 1 && choice.layer !== 2 && pose.arms !== basePose.arms
  })
  const automaticMasks = requestedIds.filter((id) => sources.get(id)?.authoredMask === false)

  return (
    <div className="trainer-builder">
      <header className="trainer-builder-head">
        <div>
          <h2>General trainer builder</h2>
          <p>
            Assemble authored parts from any Emerald portrait, then compile the result into one
            legal 16-colour trainer sprite.
          </p>
        </div>
        <div className="trainer-builder-base">
          <label>
            Base pose
            <select onChange={(event) => setWholeBase(Number(event.target.value))} value={baseId}>
              {assets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  #{asset.id} {sourceName(asset.id)}
                </option>
              ))}
            </select>
          </label>
          <button
            aria-expanded={shelf === 'base'}
            className="trainer-builder-browse"
            onClick={() => setShelf(shelf === 'base' ? null : 'base')}
            type="button"
          >
            Browse poses
          </button>
        </div>
        <label title="Resizes the face and hair together, for a head that is too big or too small for this body">
          Head size
          <select
            onChange={(event) => setHeadPercent(Number(event.target.value))}
            value={headPercent}
          >
            {[80, 85, 90, 95, 100, 105, 110, 115, 120].map((percent) => (
              <option key={percent} value={percent}>
                {percent}%
              </option>
            ))}
          </select>
        </label>
        <div
          className="trainer-builder-hair-colour"
          title="Hair, eyebrows and beard redrawn in one of the base's own materials. A borrowed head of hair in a colour of its own spends three of the sprite's fifteen colours; these spend none."
        >
          <span>Hair colour</span>
          <div>
            <button
              aria-pressed={hairColours === null}
              onClick={() => setHairColours(null)}
              type="button"
            >
              as drawn
            </button>
            {hairRamps.map((ramp) => (
              <button
                aria-label="Hair in this material's colours"
                aria-pressed={hairColours?.join() === ramp.join()}
                key={ramp.join()}
                onClick={() => setHairColours(ramp)}
                type="button"
              >
                {ramp.map((color, index) => (
                  <i key={index} style={{ background: bgr555ToCss(color) }} />
                ))}
              </button>
            ))}
          </div>
        </div>
      </header>

      {shelfFor('base', 'Start from a pose')}

      <div className="trainer-builder-layout">
        <section className="trainer-builder-parts">
          <div className="trainer-builder-section-head">
            <div>
              <h3>Part sources</h3>
              <p>
                Parts keep their size and are lined up at the neck, the waist and the eyes. X and Y
                nudge a part from there.
              </p>
            </div>
            <span>
              {basePose
                ? `${ARMS_LABEL[basePose.arms]} · ${STANCE_LABEL[basePose.stance]}`.toLowerCase()
                : 'base'}
            </span>
          </div>
          <div className="trainer-builder-part-list">
            {choices.map((choice) => {
              const definition = TRAINER_ANATOMY_LAYERS[choice.layer]
              const asset = assets.find((candidate) => candidate.id === choice.sourceId)
              const picked = sources.get(choice.sourceId)
              const cut =
                picked &&
                trainerPartCutout(picked.pixels, picked.ownership, [choice.layer], WIDTH, HEIGHT)
              return (
                <React.Fragment key={choice.layer}>
                  <div className="trainer-builder-part">
                    <label className="trainer-builder-visible" title="Include this layer">
                      <input
                        checked={choice.visible}
                        onChange={(event) =>
                          updateChoice(choice.layer, { visible: event.target.checked })
                        }
                        type="checkbox"
                      />
                    </label>
                    <button
                      aria-expanded={shelf === choice.layer}
                      className="trainer-builder-pick"
                      onClick={() => setShelf(shelf === choice.layer ? null : choice.layer)}
                      title={`Choose the ${definition.label.toLowerCase()} from pictures`}
                      type="button"
                    >
                      {cut && picked ? (
                        <PixelGrid
                          height={cut.height}
                          palette={picked.palette}
                          pixels={cut.pixels}
                          scale={Math.max(1, Math.floor(38 / Math.max(cut.width, cut.height)))}
                          showGrid={false}
                          width={cut.width}
                        />
                      ) : asset?.image ? (
                        <img alt="" src={asset.image} />
                      ) : (
                        '?'
                      )}
                    </button>
                    <label>
                      <strong>{definition.label}</strong>
                      <select
                        disabled={!choice.visible}
                        onChange={(event) =>
                          updateChoice(choice.layer, { sourceId: Number(event.target.value) })
                        }
                        value={choice.sourceId}
                      >
                        {assets.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            #{candidate.id} {sourceName(candidate.id)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      X
                      <input
                        disabled={!choice.visible}
                        max={16}
                        min={-16}
                        onChange={(event) =>
                          updateChoice(choice.layer, { offsetX: Number(event.target.value) })
                        }
                        type="number"
                        value={choice.offsetX}
                      />
                    </label>
                    <label>
                      Y
                      <input
                        disabled={!choice.visible}
                        max={16}
                        min={-16}
                        onChange={(event) =>
                          updateChoice(choice.layer, { offsetY: Number(event.target.value) })
                        }
                        type="number"
                        value={choice.offsetY}
                      />
                    </label>
                    <button
                      disabled={choice.offsetX === 0 && choice.offsetY === 0}
                      onClick={() => updateChoice(choice.layer, { offsetX: 0, offsetY: 0 })}
                      title="Back to where the joints line up"
                      type="button"
                    >
                      reset
                    </button>
                  </div>
                  {shelfFor(choice.layer, `${definition.label} from every portrait`)}
                </React.Fragment>
              )
            })}
          </div>

          <div className="trainer-builder-section-head">
            <div>
              <h3>Accessories</h3>
              <p>
                One at a time. Each follows what it touched in its own portrait: a hand, the head,
                the body, the ground.
              </p>
            </div>
            <label>
              Add from
              <select
                onChange={(event) => {
                  const id = Number(event.target.value)
                  if (id >= 0 && !accessorySources.includes(id)) {
                    setAccessorySources([...accessorySources, id])
                  }
                }}
                value={-1}
              >
                <option value={-1}>another portrait…</option>
                {assets.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    #{candidate.id} {sourceName(candidate.id)}
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-expanded={shelf === 'accessories'}
              className="trainer-builder-browse"
              onClick={() => setShelf(shelf === 'accessories' ? null : 'accessories')}
              type="button"
            >
              Browse all
            </button>
          </div>
          {shelfFor('accessories', 'Accessories from every portrait')}
          <div className="trainer-builder-part-list">
            {accessories.map((entry) => {
              const source = sources.get(entry.sourceId)
              const piece = source?.pieces[entry.pieceId]
              if (!source || !piece) return null
              const pieceWidth = piece.right - piece.left + 1
              const pieceHeight = piece.bottom - piece.top + 1
              const cropped = Array.from({ length: pieceWidth * pieceHeight }, (_, at) => {
                const offset =
                  (piece.top + Math.floor(at / pieceWidth)) * WIDTH + piece.left + (at % pieceWidth)
                return piece.ownership[offset] === 8 ? (source.pixels[offset] ?? 0) : 0
              })
              return (
                <div className="trainer-builder-part" key={entry.key}>
                  <label className="trainer-builder-visible" title="Include this accessory">
                    <input
                      checked={entry.visible}
                      onChange={(event) =>
                        updateAccessory(entry.key, { visible: event.target.checked })
                      }
                      type="checkbox"
                    />
                  </label>
                  <PixelGrid
                    height={pieceHeight}
                    palette={source.palette}
                    pixels={cropped}
                    scale={Math.max(1, Math.floor(40 / Math.max(pieceWidth, pieceHeight)))}
                    showGrid={false}
                    width={pieceWidth}
                  />
                  <label>
                    <strong>
                      {sourceName(entry.sourceId)} · {ANCHOR_LABEL[piece.anchor]}
                    </strong>
                    <small>{piece.size} pixels</small>
                  </label>
                  <label>
                    X
                    <input
                      disabled={!entry.visible}
                      max={32}
                      min={-32}
                      onChange={(event) =>
                        updateAccessory(entry.key, { offsetX: Number(event.target.value) })
                      }
                      type="number"
                      value={entry.offsetX}
                    />
                  </label>
                  <label>
                    Y
                    <input
                      disabled={!entry.visible}
                      max={32}
                      min={-32}
                      onChange={(event) =>
                        updateAccessory(entry.key, { offsetY: Number(event.target.value) })
                      }
                      type="number"
                      value={entry.offsetY}
                    />
                  </label>
                  <button
                    disabled={entry.offsetX === 0 && entry.offsetY === 0}
                    onClick={() => updateAccessory(entry.key, { offsetX: 0, offsetY: 0 })}
                    title="Back to where it is anchored"
                    type="button"
                  >
                    reset
                  </button>
                </div>
              )
            })}
            {accessories.length === 0 && <p>No accessories on the portraits in use.</p>}
          </div>
        </section>

        <aside className="trainer-builder-preview-panel">
          <section>
            <div className="trainer-builder-section-head">
              <div>
                <h3>Compiled preview</h3>
                <p>What the current target portrait will receive.</p>
              </div>
              <span>
                {assembly ? `${assembly.compiled.report.paletteIndicesUsed}/16 indices` : 'loading'}
              </span>
            </div>
            <div className="trainer-builder-preview">
              {assembly ? (
                <PixelGrid
                  height={HEIGHT}
                  palette={assembly.compiled.colors}
                  pixels={assembly.compiled.indices}
                  scale={6}
                  showGrid={false}
                  width={WIDTH}
                />
              ) : (
                <p>Loading selected source parts…</p>
              )}
            </div>
          </section>

          <section className="trainer-builder-output">
            <label>
              Final skin ramp
              <select
                onChange={(event) => setSkinProfile(event.target.value as TrainerSkinProfile)}
                value={skinProfile}
              >
                <option value="emerald-three-tone">Emerald three-tone</option>
                <option value="classic">Classic light</option>
                <option value="pale">Pale warm</option>
                <option value="warm">Warm</option>
                <option value="medium">Medium</option>
              </select>
            </label>
            {assembly && (
              <ul>
                <li>{assembly.composite.sourceColors} distinct source colours before compile</li>
                <li>{assembly.composite.placedPixels} part pixels placed</li>
                <li>{assembly.composite.overlapPixels} intentional layer overlaps</li>
                <li>{assembly.composite.outlinePixels} outline pixels kept at the seams</li>
                <li>{assembly.composite.filledPixels} pixels painted in under the new parts</li>
                <li>{assembly.composite.clippedPixels} pixels clipped outside 64×64</li>
              </ul>
            )}
            {automaticMasks.length > 0 && (
              <p className="trainer-builder-warning">
                Automatic starting masks: {automaticMasks.map(sourceName).join(', ')}. Refine them
                in Anatomy workshop for production-quality boundaries.
              </p>
            )}
            {mismatched.length > 0 && (
              <p className="trainer-builder-warning">
                Different pose:{' '}
                {mismatched.map((choice) => TRAINER_ANATOMY_LAYERS[choice.layer].label).join(', ')}{' '}
                come from a portrait that stands or holds its arms differently from the base. They
                may not meet the rest of the figure; the shelf lists the ones that match first.
              </p>
            )}
            {error && <p className="sprite-studio-error">{error}</p>}
            <button
              className="trainer-builder-use"
              disabled={!assembly}
              onClick={() => {
                if (assembly) onUseAssembly(assembly.compiled.indices, assembly.compiled.colors)
              }}
              type="button"
            >
              Use in portrait #{targetId}
              {assembly && assembly.composite.clippedPixels > 0
                ? ` (loses ${assembly.composite.clippedPixels} clipped pixels)`
                : ''}
            </button>
            <p>
              This changes only the current Sprite Studio draft. Prepare and Apply remain the ROM
              safety boundary.
            </p>
          </section>
        </aside>
      </div>
    </div>
  )
}
