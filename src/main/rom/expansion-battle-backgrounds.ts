import { randomUUID } from 'node:crypto'
import { encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import {
  listProjectBattleBackgrounds,
  planBattleBackgroundPaletteWrite,
  planBattleBackgroundSheetWrite,
  planBattleBackgroundTilemapWrite,
  readProjectBattleBackground,
  type BattleBackgroundGraphicsPlan
} from '@gen3/expansion'
import type {
  BattleBackgroundEditRequest,
  BattleBackgroundsPayload,
  ChangeSetPreview
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

export function readBattleBackgroundsForProject(
  session: ExpansionDocumentSession
): BattleBackgroundsPayload {
  try {
    const targets = listProjectBattleBackgrounds(session.rootPath)
    return {
      status: 'ready',
      reason: '',
      backend: 'project',
      backgrounds: targets.map((target) => {
        const data = readProjectBattleBackground(session.rootPath, target)
        return {
          id: target.id,
          symbol: target.symbol,
          label: target.label,
          usedByMoves: [...target.usedByMoves],
          tilesBase64: Buffer.from(
            encodeTiled4bppIndices(data.indices, target.sheetWidth, target.sheetHeight)
          ).toString('base64'),
          tilemapBase64: Buffer.from(data.tilemap).toString('base64'),
          tilemapWidth: target.tilemapWidth,
          tilemapHeight: target.tilemapHeight,
          paletteBase64: Buffer.from(data.palette).toString('base64'),
          backend: 'project',
          sheetWidth: target.sheetWidth,
          sheetHeight: target.sheetHeight,
          sourceFiles: uniqueSources(target)
        }
      }),
      issues: []
    }
  } catch (cause) {
    return {
      status: 'unavailable',
      reason:
        cause instanceof Error ? cause.message : 'Project battle backgrounds could not be read',
      backend: 'project',
      backgrounds: [],
      issues: []
    }
  }
}

export function previewProjectBattleBackgroundEdit(
  session: ExpansionDocumentSession,
  request: BattleBackgroundEditRequest
): ChangeSetPreview {
  const target = listProjectBattleBackgrounds(session.rootPath).find(
    (candidate) => candidate.id === request.id
  )
  if (!target) throw new Error(`Battle background #${request.id} is not declared by the project`)
  const shared =
    request.edit.kind === 'sheet'
      ? target.imageSharedWithIds
      : request.edit.kind === 'palette'
        ? target.paletteSharedWithIds
        : target.tilemapSharedWithIds
  if (shared.length > 1 && !request.acceptShared) {
    throw new Error(
      `${target.label}'s ${request.edit.kind} source is also used by background ids ` +
        `${shared.filter((id) => id !== target.id).join(', ')}. Acknowledge the shared change first.`
    )
  }
  const plan = planFor(session, request)
  const id = randomUUID()
  if (!plan.unchanged) session.stage(id, plan)
  return {
    id,
    title: plan.reason,
    changedByteCount: differingBytes(plan.before, plan.after),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'The authoritative source already holds exactly this' : null,
    patches: [],
    files: [
      {
        path: relative(session.rootPath, plan.path),
        summary: `${plan.changedUnits} changed ${plan.asset === 'sheet' ? 'pixels' : plan.asset === 'palette' ? 'colours' : 'cells'}`,
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function planFor(
  session: ExpansionDocumentSession,
  request: BattleBackgroundEditRequest
): BattleBackgroundGraphicsPlan {
  if (request.edit.kind === 'sheet') {
    return planBattleBackgroundSheetWrite(
      session.rootPath,
      request.id,
      request.edit.width,
      request.edit.height,
      Uint8Array.from(Buffer.from(request.edit.indicesBase64, 'base64'))
    )
  }
  if (request.edit.kind === 'palette') {
    return planBattleBackgroundPaletteWrite(
      session.rootPath,
      request.id,
      Uint8Array.from(Buffer.from(request.edit.paletteBase64, 'base64'))
    )
  }
  return planBattleBackgroundTilemapWrite(
    session.rootPath,
    request.id,
    Uint8Array.from(Buffer.from(request.edit.tilemapBase64, 'base64'))
  )
}

function uniqueSources(target: ReturnType<typeof listProjectBattleBackgrounds>[number]): {
  path: string
  role: string
  declaredBy: string
  sharedWithIds: number[]
}[] {
  const sources = new Map<string, { roles: string[]; sharedWithIds: number[] }>()
  for (const [path, role, sharedWithIds] of [
    [target.imagePath, 'authoritative indexed sheet', target.imageSharedWithIds],
    [target.palettePath, 'authoritative palette', target.paletteSharedWithIds],
    [target.tilemapPath, 'authoritative tilemap', target.tilemapSharedWithIds]
  ] as const) {
    const held = sources.get(path)
    if (held) {
      held.roles.push(role)
      held.sharedWithIds.push(...sharedWithIds)
    } else sources.set(path, { roles: [role], sharedWithIds: [...sharedWithIds] })
  }
  return [...sources].map(([path, source]) => ({
    path,
    role: source.roles.join(' + '),
    declaredBy: target.declaredBy.join(' → '),
    sharedWithIds: [...new Set(source.sharedWithIds)]
  }))
}

function relative(rootPath: string, path: string): string {
  return path.startsWith(`${rootPath}/`) ? path.slice(rootPath.length + 1) : path
}

function differingBytes(before: Uint8Array, after: Uint8Array): number {
  let changed = Math.abs(before.length - after.length)
  for (let at = 0; at < Math.min(before.length, after.length); at += 1) {
    if (before[at] !== after[at]) changed += 1
  }
  return changed
}
