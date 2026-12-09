import { randomUUID } from 'node:crypto'
import {
  describeSpriteSheets,
  planSpriteFrameWrite,
  planSpriteSheetWrite,
  readSheetIndices,
  type SpriteSheetTarget
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectSpriteEditRequest,
  ProjectSpriteReadRequest,
  ProjectSpriteSheet,
  ProjectSpriteSheetData,
  ProjectSpriteSheetsView
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * An overworld sprite's artwork, from the PNG the build reads.
 *
 * `overworld-write.ts` carries the chain and every refusal along it. Three
 * facts decide what crosses this bridge:
 *
 * **A sheet, not a sprite.** Six sprites in this project draw frames from more
 * than one PNG, and 14 PNGs are drawn from by more than one sprite. So the read
 * describes sheets and an edit names the one it means; "replace this sprite's
 * art" is not a question with one answer.
 *
 * **The palette is never written, and the count says why.** The palette the
 * game uses is the shared file behind the tag — 65 sprites name
 * `OBJ_EVENT_PAL_TAG_NPC_1` — so writing it to suit one recolours sixty-four
 * others. The PNG's own `PLTE` is not the sprite's palette either: the build
 * ignores it, and one sheet can be drawn by two sprites with different tags.
 * The pixels that cross are palette *indices*, and the colours ride along only
 * so the renderer can draw them.
 *
 * **Refusals are answers.** 372 of the project's 386 declared sprites describe
 * cleanly; the other 14 are generated `.4bpp` sheets, 8bpp sheets, and PNGs
 * that are not a whole grid of the declared frame. Each comes back as a reason
 * on `status: 'unavailable'` rather than an empty list.
 */
export const SPRITE_SHEETS_UNAVAILABLE: ProjectSpriteSheetsView = {
  status: 'unavailable',
  reason: "Sprite sheets here come from a project's PNGs; this session is a ROM",
  graphicsId: 0,
  sheets: []
}

export function describeSpriteSheetsForProject(
  session: ExpansionDocumentSession,
  request: ProjectSpriteReadRequest
): ProjectSpriteSheetsView {
  try {
    const targets = describeSpriteSheets(session.rootPath, session.symbols, request.graphicsId)
    return {
      status: 'ready',
      reason: '',
      graphicsId: request.graphicsId,
      sheets: targets.map(toWire)
    }
  } catch (cause) {
    // The writer's refusals are the useful half of this channel: "this sprite's
    // sheet is generated from a PNG the build makes" is what a person needs,
    // and an empty list would say none of it.
    return {
      status: 'unavailable',
      reason: cause instanceof Error ? cause.message : 'This sprite could not be described',
      graphicsId: request.graphicsId,
      sheets: []
    }
  }
}

export function readSpriteSheetForProject(
  session: ExpansionDocumentSession,
  request: ProjectSpriteReadRequest
): ProjectSpriteSheetData {
  const targets = describeSpriteSheets(session.rootPath, session.symbols, request.graphicsId)
  const target = pick(targets, request.sheetSymbol)
  const indices = readSheetIndices(session.rootPath, target)

  return {
    sheet: toWire(target),
    image: {
      width: target.sheetWidth,
      height: target.sheetHeight,
      indicesBase64: Buffer.from(indices).toString('base64')
    },
    paletteBase64: target.palette === null ? null : Buffer.from(target.palette).toString('base64')
  }
}

export function previewProjectSpriteEdit(
  session: ExpansionDocumentSession,
  request: ProjectSpriteEditRequest
): ChangeSetPreview {
  const image = {
    width: request.image.width,
    height: request.image.height,
    indices: new Uint8Array(Buffer.from(request.image.indicesBase64, 'base64'))
  }

  if (image.indices.length !== image.width * image.height) {
    throw new Error(
      `That image says it is ${image.width}×${image.height} but carries ` +
        `${image.indices.length} pixels, not ${image.width * image.height}`
    )
  }

  const plan =
    request.frameIndex === null
      ? planSpriteSheetWrite(
          session.rootPath,
          session.symbols,
          request.graphicsId,
          image,
          request.sheetSymbol
        )
      : planSpriteFrameWrite(
          session.rootPath,
          session.symbols,
          request.graphicsId,
          request.frameIndex,
          image,
          request.sheetSymbol
        )

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: plan.reason,
    // A PNG's byte count moves with its compression, so this is the size of the
    // file rather than a measure of the change. `changedPixels` is the number
    // that means something, and it goes in the summary.
    changedByteCount: Math.abs(plan.after.length - plan.before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'Those are the pixels the sheet already holds' : null,
    patches: [],
    files: [
      {
        path: plan.target.sheetPath,
        summary: sharedNote(plan.target, plan.changedPixels),
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

/**
 * How many pixels moved, and who else is looking at this file.
 *
 * The sharing is the part worth seeing before applying: 14 sheets in this
 * project are drawn from by more than one pic table, so a change meant for one
 * character lands on every character reading that PNG.
 */
function sharedNote(target: SpriteSheetTarget, changedPixels: number): string {
  const pixels = `${changedPixels.toLocaleString()} ${changedPixels === 1 ? 'pixel' : 'pixels'}`
  return target.usedBy.length > 1
    ? `${pixels} — this sheet is also drawn from by ${target.usedBy.filter((name) => name !== target.picTable).join(', ')}`
    : pixels
}

function pick(targets: readonly SpriteSheetTarget[], sheetSymbol?: string): SpriteSheetTarget {
  if (sheetSymbol === undefined) {
    if (targets.length > 1) {
      throw new Error(
        `This sprite draws from ${targets.length} sheets (${targets
          .map((target) => target.sheetSymbol)
          .join(', ')}); say which one`
      )
    }
    return targets[0]
  }
  const found = targets.find((target) => target.sheetSymbol === sheetSymbol)
  if (!found) {
    throw new Error(
      `${sheetSymbol} is not one of this sprite's sheets (${targets
        .map((target) => target.sheetSymbol)
        .join(', ')})`
    )
  }
  return found
}

function toWire(target: SpriteSheetTarget): ProjectSpriteSheet {
  return {
    graphicsId: target.graphicsId,
    infoSymbol: target.infoSymbol,
    picTable: target.picTable,
    sheetSymbol: target.sheetSymbol,
    sheetPath: target.sheetPath,
    frameWidth: target.frameWidth,
    frameHeight: target.frameHeight,
    sheetWidth: target.sheetWidth,
    sheetHeight: target.sheetHeight,
    columns: target.columns,
    rows: target.rows,
    frameCount: target.frameCount,
    paletteTag: target.paletteTag,
    palettePath: target.palettePath,
    paletteSharedBy: target.paletteSharedBy,
    usedBy: [...target.usedBy],
    ascending: target.ascending,
    notes: [...target.notes]
  }
}
