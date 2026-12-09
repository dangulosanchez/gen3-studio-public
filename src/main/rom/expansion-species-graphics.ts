import { randomUUID } from 'node:crypto'
import {
  describeSpeciesGraphics,
  describeSpeciesPalette,
  describeSpeciesSheet,
  planSpeciesFrameWrite,
  planSpeciesGraphicWrite,
  planSpeciesPaletteWrite,
  readSpeciesDisplayNames,
  readSpeciesSheetIndices,
  type SpeciesGraphicWritePlan,
  type SpeciesPalette,
  type SpeciesPaletteField,
  type SpeciesPicField,
  type SpeciesSheet
} from '@gen3/expansion'
import type {
  ChangeSetPreview,
  ProjectSpeciesGraphicsEditRequest,
  ProjectSpeciesGraphicsRequest,
  ProjectSpeciesGraphicsView,
  ProjectSpeciesPalette,
  ProjectSpeciesSheet,
  ProjectSpeciesSheetData
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A species' battle sprites, as the project's PNGs rather than a ROM's bytes.
 *
 * Sprite Studio has edited these for years — in a ROM. On a project they are
 * five files under `graphics/pokemon/`, reached through two hops: the species
 * entry names a symbol, and `src/data/graphics/pokemon.h` binds that symbol to
 * a file. `species-graphics-write.ts` walks that chain; this is the bridge.
 *
 * Two facts shape what crosses:
 *
 * **The palette is per species, so it is writable.** 6,210 `.pal` files under
 * `graphics/pokemon/` and not one is named by two symbols; the only sharing is
 * sibling forms of the same Pokémon. That is the opposite of an overworld
 * sprite, and it is why colours come across as editable values rather than as
 * a read-only note.
 *
 * **Bit depth is the file's, not a constant.** 3,152 of these PNGs are 4-bit
 * and 838 are 8-bit, including most of gen 9's front pics. The writer keeps
 * each file's own depth and rewrites only `IDAT`, so a palette of 256 entries
 * survives an edit that a 4bpp re-encode would have flattened.
 */
export const SPECIES_GRAPHICS_UNAVAILABLE: ProjectSpeciesGraphicsView = {
  status: 'unavailable',
  reason: "Species sprites here come from a project's PNGs; this session is a ROM",
  species: '',
  sourcePath: '',
  sheets: [],
  palettes: [],
  speciesChoices: []
}

export function readSpeciesGraphicsForProject(
  session: ExpansionDocumentSession,
  request: ProjectSpeciesGraphicsRequest
): ProjectSpeciesGraphicsView {
  try {
    const found = describeSpeciesGraphics(session.rootPath, session.symbols, request.species)
    return {
      status: 'ready',
      reason: '',
      species: found.species,
      sourcePath: found.sourcePath,
      sheets: [found.frontPic, found.backPic, found.icon].map(toWireSheet),
      palettes: [found.palette, found.shinyPalette].map(toWirePalette),
      speciesChoices: [...readSpeciesDisplayNames(session.rootPath).keys()]
    }
  } catch (cause) {
    // 243 of the project's species designators are written through a macro
    // (`UNOWN_MISC_INFO(A, …)`, `VIVILLON_MISC_INFO(…)`) that names no fields
    // the reader can see. That is the file's own shape, and the message says
    // so rather than reporting an empty species.
    return {
      ...SPECIES_GRAPHICS_UNAVAILABLE,
      species: request.species,
      reason: cause instanceof Error ? cause.message : 'This species could not be described',
      // Filled on the failing path too, and deliberately: a species that could
      // not be described is most often one whose constant was mistyped, which
      // is precisely the moment the list of real ones is worth having.
      speciesChoices: [...readSpeciesDisplayNames(session.rootPath).keys()]
    }
  }
}

export function readSpeciesSheetForProject(
  session: ExpansionDocumentSession,
  request: ProjectSpeciesGraphicsRequest
): ProjectSpeciesSheetData {
  const field = (request.field ?? 'frontPic') as SpeciesPicField
  const sheet = describeSpeciesSheet(session.rootPath, session.symbols, request.species, field)
  const indices = readSpeciesSheetIndices(session.rootPath, sheet)

  // The species' own palette, because a sheet's PLTE is not what the game
  // loads — the `.pal` file is, and drawing by the PNG's own colours would
  // show a picture the hardware never puts on screen.
  const palette = describeSpeciesPalette(
    session.rootPath,
    session.symbols,
    request.species,
    'palette'
  )

  return {
    sheet: toWireSheet(sheet),
    indicesBase64: Buffer.from(indices).toString('base64'),
    colors: palette.colors.map((color) => ({
      red: color.red,
      green: color.green,
      blue: color.blue
    }))
  }
}

export function previewProjectSpeciesGraphicsEdit(
  session: ExpansionDocumentSession,
  request: ProjectSpeciesGraphicsEditRequest
): ChangeSetPreview {
  const plan = planFor(session, request)
  const id = randomUUID()
  if (!plan.unchanged) session.stage(id, plan)

  const relative = plan.path.startsWith(session.rootPath)
    ? plan.path.slice(session.rootPath.length + 1)
    : plan.path

  return {
    id,
    title: plan.reason,
    changedByteCount: differingBytes(plan.before, plan.after),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'That file already holds exactly this' : null,
    patches: [],
    files: [
      {
        path: relative,
        summary: describePlan(plan),
        byteDelta: plan.after.length - plan.before.length
      }
    ]
  }
}

function differingBytes(before: Uint8Array, after: Uint8Array): number {
  let changed = Math.abs(before.length - after.length)
  for (let at = 0; at < Math.min(before.length, after.length); at += 1) {
    if (before[at] !== after[at]) changed += 1
  }
  return changed
}

/**
 * What moved, in the unit that means something for this file.
 *
 * A PNG's byte count follows its compressor, so the pixel count is the honest
 * number; a `.pal` is text and its changed-slot count is.
 */
function describePlan(plan: SpeciesGraphicWritePlan): string {
  const shared =
    plan.target.usedBy.length > 1
      ? ` — also used by ${plan.target.usedBy.filter((name) => name !== plan.target.species).join(', ')}`
      : ''
  return plan.kind === 'sheet'
    ? `${plan.changedPixels.toLocaleString()} ${plan.changedPixels === 1 ? 'pixel' : 'pixels'}${shared}`
    : `${plan.changedColors} ${plan.changedColors === 1 ? 'colour' : 'colours'}${shared}`
}

function planFor(
  session: ExpansionDocumentSession,
  request: ProjectSpeciesGraphicsEditRequest
): SpeciesGraphicWritePlan {
  const edit = request.edit
  if (edit.kind === 'palette') {
    return planSpeciesPaletteWrite(
      session.rootPath,
      session.symbols,
      request.species,
      edit.field as SpeciesPaletteField,
      edit.colors.map((color) => ({ red: color.red, green: color.green, blue: color.blue }))
    )
  }

  const indices = new Uint8Array(Buffer.from(edit.indicesBase64, 'base64'))
  if (indices.length !== edit.width * edit.height) {
    throw new Error(
      `That image says it is ${edit.width}×${edit.height} but carries ${indices.length} pixels, not ${edit.width * edit.height}`
    )
  }
  const image = { width: edit.width, height: edit.height, indices }
  const field = edit.field as SpeciesPicField

  return edit.frameIndex === null
    ? planSpeciesGraphicWrite(session.rootPath, session.symbols, request.species, field, image)
    : planSpeciesFrameWrite(
        session.rootPath,
        session.symbols,
        request.species,
        field,
        edit.frameIndex,
        image
      )
}

function toWireSheet(sheet: SpeciesSheet): ProjectSpeciesSheet {
  return {
    species: sheet.species,
    field: sheet.field,
    symbol: sheet.symbol,
    path: sheet.path,
    sheetWidth: sheet.sheetWidth,
    sheetHeight: sheet.sheetHeight,
    frameWidth: sheet.frameWidth,
    frameHeight: sheet.frameHeight,
    frameCount: sheet.frameCount,
    bitDepth: sheet.bitDepth,
    paletteSize: sheet.paletteSize,
    drawnWidth: sheet.drawnSize?.width ?? null,
    drawnHeight: sheet.drawnSize?.height ?? null,
    usedBy: [...sheet.usedBy],
    notes: [...sheet.notes]
  }
}

function toWirePalette(palette: SpeciesPalette): ProjectSpeciesPalette {
  return {
    species: palette.species,
    field: palette.field,
    symbol: palette.symbol,
    path: palette.path,
    colors: palette.colors.map((color) => ({
      red: color.red,
      green: color.green,
      blue: color.blue
    })),
    usedBy: [...palette.usedBy],
    notes: [...palette.notes]
  }
}
