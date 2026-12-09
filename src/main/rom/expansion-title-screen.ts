import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  describeTitleScreen,
  planTitleScreenPaletteWrite,
  planTitleScreenSheetWrite,
  planTitleScreenTilemapWrite,
  readTitleScreenPaletteColors,
  readTitleScreenSheetIndices,
  readTitleScreenTilemapEntries,
  type TitleScreenAssetFile,
  type TitleScreenLayer,
  type TitleScreenLayerId,
  type TitleScreenPlan,
  type TitleScreenSheet
} from '@gen3/expansion'
import {
  titleScreenEditResultSchema,
  titleScreenSchema,
  type ChangeSetPreview,
  type TitleScreenAssetId,
  type TitleScreenEditRequest,
  type TitleScreenEditResult,
  type TitleScreenPaletteId,
  type TitleScreenPayload
} from '@gen3/contracts'
import { batchPlan, type ExpansionDocumentSession } from './expansion-sessions'

const ASSET_TO_WIRE: Readonly<Record<TitleScreenLayerId, TitleScreenAssetId>> = {
  pokemonLogo: 'pokemon-logo',
  rayquaza: 'rayquaza',
  clouds: 'clouds',
  emeraldVersion: 'emerald-version',
  pressStartCopyright: 'press-start',
  shine: 'logo-shine'
}

const ASSET_FROM_WIRE = Object.fromEntries(
  Object.entries(ASSET_TO_WIRE).map(([source, wire]) => [wire, source])
) as Readonly<Record<TitleScreenAssetId, TitleScreenLayerId>>

const PALETTE_FOR_LAYER: Readonly<Record<TitleScreenLayerId, TitleScreenPaletteId>> = {
  pokemonLogo: 'backgrounds',
  rayquaza: 'backgrounds',
  clouds: 'backgrounds',
  emeraldVersion: 'version',
  pressStartCopyright: 'prompt',
  shine: 'prompt'
}

const DISPLAY_LABEL: Readonly<Record<TitleScreenLayerId, string>> = {
  pokemonLogo: 'Pokémon logo',
  rayquaza: 'Rayquaza',
  clouds: 'Clouds',
  emeraldVersion: 'Emerald Version',
  pressStartCopyright: 'Press Start and copyright',
  shine: 'Logo shine'
}

interface MutableLayer {
  readonly layer: TitleScreenLayer
  readonly originalRaster: Uint8Array
  raster: Uint8Array
  readonly originalTilemap: Uint16Array | null
  tilemap: Uint16Array | null
  sheetTouched: boolean
  tilemapTouched: boolean
}

/**
 * The source-native title screen projected into the same hardware payload the
 * ROM compositor consumes. The projection deliberately models gbagfx's
 * metatile ordering: the preview is the bytes the build loads, not merely how
 * the PNG looks in an image editor.
 */
export function readTitleScreenForProject(session: ExpansionDocumentSession): TitleScreenPayload {
  try {
    const target = describeTitleScreen(session.rootPath)
    const byId = new Map(target.layers.map((layer) => [layer.id, layer]))
    const logo = requireLayer(byId, 'pokemonLogo')
    const rayquaza = requireLayer(byId, 'rayquaza')
    const version = requireLayer(byId, 'emeraldVersion')
    const prompt = requireLayer(byId, 'pressStartCopyright')
    const backgrounds = concat(
      readTitleScreenPaletteColors(requirePalette(logo)),
      readTitleScreenPaletteColors(requirePalette(rayquaza))
    ).subarray(0, 240 * 2)

    const files = sourceFiles(target.layers)
    return titleScreenSchema.parse({
      status: 'ready',
      reason: '',
      profileId: `pokeemerald-expansion ${session.version.major}.${session.version.minor}.${session.version.patch}`,
      backend: 'project',
      sourceFiles: files,
      assets: target.layers.map((layer) => assetPayload(layer)),
      palettes: [
        palettePayload('backgrounds', 'Title backgrounds', backgrounds, logo.sheet),
        palettePayload(
          'version',
          'Emerald Version',
          readTitleScreenPaletteColors(requirePalette(version)),
          version.sheet
        ),
        palettePayload(
          'prompt',
          'Press Start and shine',
          readTitleScreenPaletteColors(requirePalette(prompt)),
          prompt.sheet
        )
      ],
      issues: []
    })
  } catch (cause) {
    return titleScreenSchema.parse({
      status: 'unavailable',
      reason: cause instanceof Error ? cause.message : 'The project title screen could not be read',
      profileId: null,
      backend: 'project',
      sourceFiles: [],
      assets: [],
      palettes: [],
      issues: []
    })
  }
}

/** Plans every touched source file once and stages the files as one undo step. */
export function previewProjectTitleScreenEdit(
  session: ExpansionDocumentSession,
  request: TitleScreenEditRequest
): TitleScreenEditResult {
  const target = describeTitleScreen(session.rootPath)
  const states = new Map<TitleScreenLayerId, MutableLayer>()
  for (const layer of target.layers) {
    const raster = readTitleScreenSheetIndices(layer.sheet)
    const tilemap = layer.tilemap ? readTitleScreenTilemapEntries(layer.tilemap) : null
    states.set(layer.id, {
      layer,
      originalRaster: raster,
      raster: raster.slice(),
      originalTilemap: tilemap,
      tilemap: tilemap?.slice() ?? null,
      sheetTouched: false,
      tilemapTouched: false
    })
  }

  const palettes = readWirePalettes(states)
  const originalPalettes = new Map(
    [...palettes].map(([id, colors]) => [id, colors.slice()] as const)
  )

  for (const edit of request.edits) {
    if (edit.kind === 'palette-colour') {
      const colors = requireWirePalette(palettes, edit.paletteId)
      setColor(colors, edit.index, edit.color)
      continue
    }

    const id = ASSET_FROM_WIRE[edit.assetId]
    const state = requireState(states, id)
    if (edit.kind === 'tile-pixel') {
      setStoredPixel(
        state.raster,
        state.layer.sheet,
        edit.tileId,
        edit.x,
        edit.y,
        edit.paletteIndex
      )
      state.sheetTouched = true
      continue
    }
    if (edit.kind === 'tilemap-cell') {
      if (!state.tilemap || !state.layer.tilemap) {
        throw new Error(`${state.layer.label} has no tilemap`)
      }
      if (edit.x >= state.layer.tilemap.width || edit.y >= state.layer.tilemap.height) {
        throw new Error(`Cell ${edit.x}, ${edit.y} is outside ${state.layer.tilemap.sourcePath}`)
      }
      state.tilemap[edit.y * state.layer.tilemap.width + edit.x] = edit.entry
      state.tilemapTouched = true
      continue
    }

    state.raster = rasterFromStored(bytes(edit.tilesBase64), state.layer.sheet)
    state.sheetTouched = true
    if (edit.tilemapBase64 !== null) {
      if (!state.layer.tilemap) throw new Error(`${state.layer.label} has no tilemap to replace`)
      state.tilemap = entriesFromBytes(bytes(edit.tilemapBase64), state.layer.tilemap.bytesPerEntry)
      state.tilemapTouched = true
    }
    if (edit.paletteBase64 !== null) {
      const wanted = bytes(edit.paletteBase64)
      const held = requireWirePalette(palettes, PALETTE_FOR_LAYER[id])
      if (wanted.length !== held.length) {
        throw new Error(
          `${state.layer.label}'s shared palette is ${held.length / 2} colours; the replacement carries ${wanted.length / 2}`
        )
      }
      held.set(wanted)
    }
  }

  const plans: TitleScreenPlan[] = []
  for (const state of states.values()) {
    const paletteId = PALETTE_FOR_LAYER[state.layer.id]
    const paletteChanged = !sameBytes(
      requireWirePalette(palettes, paletteId),
      requireWirePalette(originalPalettes, paletteId)
    )
    if (state.sheetTouched) {
      const ownPalette =
        state.layer.palette?.kind === 'sheet' && paletteChanged
          ? requireWirePalette(palettes, paletteId)
          : undefined
      plans.push(
        planTitleScreenSheetWrite(
          session.rootPath,
          state.layer.id,
          {
            width: state.layer.sheet.width,
            height: state.layer.sheet.height,
            indices: state.raster,
            ...(ownPalette ? { palette: ownPalette } : {})
          },
          { target }
        )
      )
    }
    if (state.tilemapTouched && state.tilemap) {
      plans.push(
        planTitleScreenTilemapWrite(session.rootPath, state.layer.id, state.tilemap, { target })
      )
    }
  }

  planChangedPalettes(session, states, target, palettes, originalPalettes, plans)
  const changed = coalescePlans(plans.filter((plan) => !plan.unchanged))
  const id = randomUUID()
  const preview = previewFor(id, changed)
  if (changed.length > 0) {
    session.stage(
      id,
      changed.length === 1 ? changed[0] : batchPlan('Update the project title screen', changed)
    )
  }

  return titleScreenEditResultSchema.parse({
    status: 'ready',
    diagnostics: changed.flatMap((plan) =>
      plan.notes.map((note) => ({
        severity: 'advisory' as const,
        code: 'project-title-source-note',
        message: note,
        reason: 'This is a measured property of the source file or its build declaration.',
        where: plan.sourcePath
      }))
    ),
    streams: changed.map((plan) => ({
      assetId: ASSET_TO_WIRE[plan.layerId],
      part: plan.asset === 'tiles' ? 'tiles' : plan.asset,
      changed: true,
      encoded: plan.after.length,
      originalSpan: plan.before.length,
      destinationOffset: 0,
      strategy: 'source-file' as const
    })),
    preview
  })
}

function planChangedPalettes(
  session: ExpansionDocumentSession,
  states: Map<TitleScreenLayerId, MutableLayer>,
  target: ReturnType<typeof describeTitleScreen>,
  palettes: Map<TitleScreenPaletteId, Uint8Array>,
  originals: Map<TitleScreenPaletteId, Uint8Array>,
  plans: TitleScreenPlan[]
): void {
  const changed = (id: TitleScreenPaletteId): boolean =>
    !sameBytes(requireWirePalette(palettes, id), requireWirePalette(originals, id))

  if (changed('backgrounds')) {
    const colors = requireWirePalette(palettes, 'backgrounds')
    const logo = requireState(states, 'pokemonLogo')
    plans.push(
      planTitleScreenPaletteWrite(
        session.rootPath,
        'pokemonLogo',
        withUnusedPalette(colors, logo.layer),
        {
          target
        }
      )
    )
    plans.push(
      planTitleScreenPaletteWrite(session.rootPath, 'rayquaza', colors.subarray(224 * 2), {
        target
      })
    )
  }

  for (const [paletteId, layerId] of [
    ['version', 'emeraldVersion'],
    ['prompt', 'pressStartCopyright']
  ] as const) {
    if (!changed(paletteId)) continue
    const state = requireState(states, layerId)
    // A sheet edit already carries this PNG-owned palette in the same plan.
    if (state.sheetTouched) continue
    plans.push(
      planTitleScreenPaletteWrite(
        session.rootPath,
        layerId,
        requireWirePalette(palettes, paletteId),
        {
          target
        }
      )
    )
  }
}

/** Preserve the logo palette's 32 source colours that -num_colors does not ship. */
function withUnusedPalette(shipped: Uint8Array, layer: TitleScreenLayer): Uint8Array {
  const full = readTitleScreenPaletteColors(requirePalette(layer))
  full.set(shipped.subarray(0, 224 * 2), 0)
  return full
}

/** At most one plan may write a path; a PNG can carry both pixels and palette. */
function coalescePlans(plans: readonly TitleScreenPlan[]): TitleScreenPlan[] {
  const byPath = new Map<string, TitleScreenPlan>()
  for (const plan of plans) {
    const existing = byPath.get(plan.path)
    if (!existing) {
      byPath.set(plan.path, plan)
      continue
    }
    if (sameBytes(existing.after, plan.after)) continue
    throw new Error(
      `${plan.sourcePath} received two independent title edits. Reopen the title screen and apply the combined edit once.`
    )
  }
  return [...byPath.values()]
}

function previewFor(id: string, plans: readonly TitleScreenPlan[]): ChangeSetPreview {
  const changedByteCount = plans.reduce(
    (total, plan) => total + differingBytes(plan.before, plan.after),
    0
  )
  return {
    id,
    title:
      plans.length === 0
        ? 'The project title screen is unchanged'
        : 'Update the project title screen',
    changedByteCount,
    canApply: plans.length > 0,
    blockedReason:
      plans.length === 0 ? 'The authoritative source files already hold exactly this' : null,
    patches: [],
    files: plans.map((plan) => ({
      path: plan.sourcePath,
      summary: plan.notes.length > 0 ? `${plan.reason} — ${plan.notes.join('; ')}` : plan.reason,
      byteDelta: plan.after.length - plan.before.length
    }))
  }
}

function assetPayload(layer: TitleScreenLayer): TitleScreenPayload['assets'][number] {
  const raster = readTitleScreenSheetIndices(layer.sheet)
  const stored = storedFromRaster(raster, layer.sheet)
  const tilemap = layer.tilemap
    ? entryBytes(readTitleScreenTilemapEntries(layer.tilemap), layer.tilemap.bytesPerEntry)
    : null
  return {
    id: ASSET_TO_WIRE[layer.id],
    label: DISPLAY_LABEL[layer.id],
    kind:
      layer.id === 'pokemonLogo'
        ? 'affine-bg'
        : layer.id === 'rayquaza' || layer.id === 'clouds'
          ? 'text-bg'
          : layer.id === 'shine'
            ? 'window-mask'
            : 'sprite-sheet',
    bitsPerPixel: layer.sheet.storedBitDepth as 4 | 8,
    width: layer.sheet.width,
    height: layer.sheet.height,
    tileCount: layer.sheet.sheetTileCount,
    maxTiles: layer.sheet.sheetTileCount,
    tilesBase64: base64(stored),
    tilemapBase64: tilemap ? base64(tilemap) : null,
    tilemapWidth: layer.tilemap?.width ?? 0,
    tilemapHeight: layer.tilemap?.height ?? 0,
    paletteId: PALETTE_FOR_LAYER[layer.id],
    paletteBaseIndex:
      layer.id === 'rayquaza' || layer.id === 'clouds' ? 224 : (layer.palette?.baseIndex ?? 0),
    tilesSource: sourcePayload(layer.sheet),
    tilemapSource: layer.tilemap ? sourcePayload(layer.tilemap) : null
  }
}

function palettePayload(
  id: TitleScreenPaletteId,
  label: string,
  colors: Uint8Array,
  source: TitleScreenAssetFile
): TitleScreenPayload['palettes'][number] {
  return {
    id,
    label,
    colorsBase64: base64(colors),
    colorCount: colors.length / 2,
    source: sourcePayload(source)
  }
}

function sourcePayload(
  file: TitleScreenAssetFile
): TitleScreenPayload['assets'][number]['tilesSource'] {
  return {
    offset: 0,
    length: Math.max(1, readFileSync(file.path).length),
    compressed: false,
    ownerOffsets: []
  }
}

function sourceFiles(
  layers: readonly TitleScreenLayer[]
): NonNullable<TitleScreenPayload['sourceFiles']> {
  const rows = new Map<string, NonNullable<TitleScreenPayload['sourceFiles']>[number]>()
  const visit = (file: TitleScreenAssetFile | null): void => {
    if (!file || rows.has(file.sourcePath)) return
    rows.set(file.sourcePath, {
      path: file.sourcePath,
      role: 'authoritative',
      generatedFrom: null,
      generatedBy: null,
      declaredBy: [...file.declaredBy]
    })
    if (file.generatedAs && !rows.has(file.generatedAs)) {
      rows.set(file.generatedAs, {
        path: file.generatedAs,
        role: 'generated',
        generatedFrom: file.sourcePath,
        generatedBy: file.generatedBy,
        declaredBy: [...file.declaredBy]
      })
    }
  }
  for (const layer of layers) {
    visit(layer.sheet)
    visit(layer.tilemap)
    visit(layer.palette)
  }
  return [...rows.values()]
}

function readWirePalettes(
  states: Map<TitleScreenLayerId, MutableLayer>
): Map<TitleScreenPaletteId, Uint8Array> {
  const logo = requireState(states, 'pokemonLogo').layer
  const ray = requireState(states, 'rayquaza').layer
  const version = requireState(states, 'emeraldVersion').layer
  const prompt = requireState(states, 'pressStartCopyright').layer
  return new Map([
    [
      'backgrounds',
      concat(
        readTitleScreenPaletteColors(requirePalette(logo)).subarray(0, 224 * 2),
        readTitleScreenPaletteColors(requirePalette(ray))
      )
    ],
    ['version', readTitleScreenPaletteColors(requirePalette(version))],
    ['prompt', readTitleScreenPaletteColors(requirePalette(prompt))]
  ])
}

/** gbagfx emits tiles a metatile block at a time, then rows within each block. */
function storedTileToRasterTile(sheet: TitleScreenSheet, storedTile: number): number {
  const tilesAcross = sheet.width / 8
  const tilesDown = sheet.height / 8
  const blockWidth = sheet.metatileWidth
  const blockHeight = sheet.metatileHeight
  const blocksAcross = Math.ceil(tilesAcross / blockWidth)
  const tilesPerBlock = blockWidth * blockHeight
  const block = Math.floor(storedTile / tilesPerBlock)
  const within = storedTile % tilesPerBlock
  const x = (block % blocksAcross) * blockWidth + (within % blockWidth)
  const y = Math.floor(block / blocksAcross) * blockHeight + Math.floor(within / blockWidth)
  if (x >= tilesAcross || y >= tilesDown) {
    throw new Error(`${sheet.sourcePath}'s metatile ordering points outside its PNG`)
  }
  return y * tilesAcross + x
}

function storedFromRaster(raster: Uint8Array, sheet: TitleScreenSheet): Uint8Array {
  const bytesPerTile = sheet.storedBitDepth === 4 ? 32 : 64
  const stored = new Uint8Array(sheet.sheetTileCount * bytesPerTile)
  for (let tile = 0; tile < sheet.sheetTileCount; tile += 1) {
    const rasterTile = storedTileToRasterTile(sheet, tile)
    for (let pixel = 0; pixel < 64; pixel += 1) {
      const x = (rasterTile % sheet.tilesPerRow) * 8 + (pixel & 7)
      const y = Math.floor(rasterTile / sheet.tilesPerRow) * 8 + (pixel >>> 3)
      const value = raster[y * sheet.width + x]
      if (sheet.storedBitDepth === 8) stored[tile * 64 + pixel] = value
      else {
        const at = tile * 32 + (pixel >>> 1)
        if (pixel & 1) stored[at] |= value << 4
        else stored[at] |= value
      }
    }
  }
  return stored
}

function rasterFromStored(stored: Uint8Array, sheet: TitleScreenSheet): Uint8Array {
  const bytesPerTile = sheet.storedBitDepth === 4 ? 32 : 64
  const expected = sheet.sheetTileCount * bytesPerTile
  if (stored.length !== expected) {
    throw new Error(
      `${sheet.sourcePath} builds to ${expected} bytes; the replacement carries ${stored.length}`
    )
  }
  const raster = new Uint8Array(sheet.width * sheet.height)
  for (let tile = 0; tile < sheet.sheetTileCount; tile += 1) {
    const rasterTile = storedTileToRasterTile(sheet, tile)
    for (let pixel = 0; pixel < 64; pixel += 1) {
      const x = (rasterTile % sheet.tilesPerRow) * 8 + (pixel & 7)
      const y = Math.floor(rasterTile / sheet.tilesPerRow) * 8 + (pixel >>> 3)
      const packed =
        stored[tile * bytesPerTile + (sheet.storedBitDepth === 8 ? pixel : pixel >>> 1)]
      raster[y * sheet.width + x] =
        sheet.storedBitDepth === 8 ? packed : pixel & 1 ? packed >>> 4 : packed & 0x0f
    }
  }
  return raster
}

function setStoredPixel(
  raster: Uint8Array,
  sheet: TitleScreenSheet,
  tile: number,
  x: number,
  y: number,
  value: number
): void {
  if (tile < 0 || tile >= sheet.sheetTileCount)
    throw new Error(`Tile ${tile} is outside ${sheet.sourcePath}`)
  const rasterTile = storedTileToRasterTile(sheet, tile)
  const at =
    (Math.floor(rasterTile / sheet.tilesPerRow) * 8 + y) * sheet.width +
    (rasterTile % sheet.tilesPerRow) * 8 +
    x
  raster[at] = value
}

function entriesFromBytes(value: Uint8Array, bytesPerEntry: number): Uint16Array {
  if (value.length % bytesPerEntry !== 0)
    throw new Error('The title tilemap ends in a partial entry')
  const entries = new Uint16Array(value.length / bytesPerEntry)
  for (let at = 0; at < entries.length; at += 1) {
    entries[at] = bytesPerEntry === 1 ? value[at] : value[at * 2] | (value[at * 2 + 1] << 8)
  }
  return entries
}

function entryBytes(entries: Uint16Array, bytesPerEntry: number): Uint8Array {
  const out = new Uint8Array(entries.length * bytesPerEntry)
  for (let at = 0; at < entries.length; at += 1) {
    out[at * bytesPerEntry] = entries[at] & 0xff
    if (bytesPerEntry === 2) out[at * 2 + 1] = entries[at] >>> 8
  }
  return out
}

function setColor(colors: Uint8Array, index: number, color: number): void {
  if (index < 0 || index * 2 + 1 >= colors.length)
    throw new Error(`Palette colour ${index} does not exist`)
  colors[index * 2] = color & 0xff
  colors[index * 2 + 1] = color >>> 8
}

function requireLayer(
  layers: Map<TitleScreenLayerId, TitleScreenLayer>,
  id: TitleScreenLayerId
): TitleScreenLayer {
  const layer = layers.get(id)
  if (!layer) throw new Error(`The project declares no ${id} title layer`)
  return layer
}

function requireState(
  states: Map<TitleScreenLayerId, MutableLayer>,
  id: TitleScreenLayerId
): MutableLayer {
  const state = states.get(id)
  if (!state) throw new Error(`The project declares no ${id} title layer`)
  return state
}

function requirePalette(layer: TitleScreenLayer): NonNullable<TitleScreenLayer['palette']> {
  if (!layer.palette) throw new Error(`${layer.label} has no palette of its own`)
  return layer.palette
}

function requireWirePalette(
  palettes: Map<TitleScreenPaletteId, Uint8Array>,
  id: TitleScreenPaletteId
): Uint8Array {
  const palette = palettes.get(id)
  if (!palette) throw new Error(`The title screen declares no ${id} palette`)
  return palette
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function bytes(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'base64'))
}

function base64(value: Uint8Array): string {
  return Buffer.from(value).toString('base64')
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, at) => value === right[at])
}

function differingBytes(before: Uint8Array, after: Uint8Array): number {
  let changed = Math.abs(before.length - after.length)
  for (let at = 0; at < Math.min(before.length, after.length); at += 1) {
    if (before[at] !== after[at]) changed += 1
  }
  return changed
}
