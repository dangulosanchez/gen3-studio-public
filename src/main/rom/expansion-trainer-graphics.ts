import { randomUUID } from 'node:crypto'
import { encodeIndexed4bppPngDataUrl } from '@gen3/gba-graphics'
import { decodeTiled4bppIndices, encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import {
  listTrainerPortraits,
  planTrainerPortraitWrite,
  readTrainerPortrait,
  type TrainerPortraitWritePlan
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  SpriteAssetDetail,
  SpriteAssetEditRequest,
  SpriteAssetEditResult,
  SpriteAssetSummary
} from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

export function listTrainerPortraitAssets(
  session: ExpansionDocumentSession
): readonly SpriteAssetSummary[] {
  return listTrainerPortraits(session.rootPath).map((target) => {
    const data = readTrainerPortrait(session.rootPath, target)
    return {
      id: target.id,
      label: target.label,
      image: encodeIndexed4bppPngDataUrl(
        target.width,
        target.height,
        [...data.indices],
        data.colors
      )
    }
  })
}

export function readTrainerPortraitAsset(
  session: ExpansionDocumentSession,
  id: number
): SpriteAssetDetail {
  const data = readTrainerPortrait(session.rootPath, id)
  const { target } = data
  return {
    status: 'ready',
    reason: '',
    kind: 'trainer-portrait',
    id,
    label: target.label,
    backend: 'project',
    graphics: [
      {
        part: 'front',
        tiles: Buffer.from(
          encodeTiled4bppIndices(data.indices, target.width, target.height)
        ).toString('base64'),
        width: target.width,
        height: target.height,
        sharedWithIds: [...target.graphicsSharedWithIds]
      }
    ],
    palettes: [
      {
        variant: 'normal',
        colors: [...data.colors],
        sharedWithIds: [...target.paletteSharedWithIds]
      }
    ],
    paletteEditable: true,
    sourceFiles: [
      {
        path: target.path,
        role: 'authoritative indexed portrait',
        declaredBy: target.declaredBy
      },
      ...(target.palettePath === target.path
        ? []
        : [
            {
              path: target.palettePath,
              role: 'authoritative palette',
              declaredBy: target.declaredBy
            }
          ])
    ]
  }
}

export function previewProjectTrainerPortraitEdit(
  session: ExpansionDocumentSession,
  request: SpriteAssetEditRequest
): SpriteAssetEditResult {
  if (request.kind !== 'trainer-portrait') {
    throw new Error('Project Sprite Studio currently writes trainer portraits only')
  }
  const data = readTrainerPortrait(session.rootPath, request.id)
  const graphic = request.graphics.find((entry) => entry.part === 'front')
  const palette = request.palettes.find((entry) => entry.variant === 'normal')
  const shared = new Set([
    ...(graphic ? data.target.graphicsSharedWithIds : []),
    ...(palette ? data.target.paletteSharedWithIds : [])
  ])
  if (shared.size > 1 && !request.acceptShared) {
    throw new Error(
      `This source is shared by trainer portrait ids ${[...shared].join(', ')}. ` +
        'Acknowledge the shared change before preparing it.'
    )
  }

  const plans = planTrainerPortraitWrite(session.rootPath, request.id, {
    indices: graphic
      ? decodeTiled4bppIndices(
          Uint8Array.from(Buffer.from(graphic.tiles, 'base64')),
          data.target.width,
          data.target.height
        )
      : undefined,
    colors: palette?.colors
  })
  const changed = plans.filter((plan) => !plan.unchanged)
  const id = randomUUID()
  if (changed.length === 1) session.stage(id, changed[0])
  else if (changed.length > 1) {
    session.stage(id, batchPlan(`Edit ${data.target.label} portrait`, changed))
  }

  return {
    streams: plans.map((plan) => ({
      part:
        plan.changedPixels > 0 && plan.changedColors > 0
          ? 'front + normal palette'
          : plan.changedPixels > 0
            ? 'front'
            : 'normal palette',
      strategy: 'source-file',
      encoded: plan.after.length,
      originalSpan: plan.before.length,
      destinationOffset: 0,
      sourcePath: relativePath(session.rootPath, plan.path)
    })),
    preview: previewFor(session.rootPath, id, plans)
  }
}

function previewFor(
  rootPath: string,
  id: string,
  plans: readonly TrainerPortraitWritePlan[]
): ChangeSetPreview {
  const changed = plans.filter((plan) => !plan.unchanged)
  const canApply = changed.length > 0
  return {
    id,
    title: canApply ? changed.map((plan) => plan.reason).join(' + ') : 'Portrait already matches',
    changedByteCount: changed.reduce(
      (sum, plan) => sum + differingBytes(plan.before, plan.after),
      0
    ),
    canApply,
    blockedReason: canApply ? null : 'The authoritative source already holds exactly this',
    patches: [],
    files: plans.map((plan) => ({
      path: relativePath(rootPath, plan.path),
      summary:
        [
          plan.changedPixels > 0 ? `${plan.changedPixels} changed pixels` : '',
          plan.changedColors > 0 ? `${plan.changedColors} changed colours` : ''
        ]
          .filter(Boolean)
          .join(', ') || 'No source changes',
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}

function differingBytes(before: Uint8Array, after: Uint8Array): number {
  let changed = Math.abs(before.length - after.length)
  for (let at = 0; at < Math.min(before.length, after.length); at += 1) {
    if (before[at] !== after[at]) changed += 1
  }
  return changed
}

function relativePath(rootPath: string, path: string): string {
  return rootPath && path.startsWith(`${rootPath}/`) ? path.slice(rootPath.length + 1) : path
}
