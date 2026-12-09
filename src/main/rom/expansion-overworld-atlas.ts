import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  overworldAtlasSchema,
  type OverworldAnimationCommandPayload,
  type OverworldAnimationPayload,
  type OverworldAtlas,
  type OverworldFramePayload,
  type OverworldGraphicPayload,
  type OverworldPalettePayload
} from '@gen3/contracts'
import { decodePalette, encodeTiled4bppIndices } from '@gen3/gba-graphics/tiles'
import {
  blankComments,
  describeSpriteSheets,
  findDeclarationBody,
  readDesignatedArray,
  readSheetIndices,
  readStructFields,
  resolveValue,
  splitTopLevel,
  type SpriteSheetTarget,
  type SymbolRegistry
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * The Character foundry's atlas, read from a pokeemerald-expansion project
 * instead of a ROM.
 *
 * `overworld-atlas.ts` walks one binary structure per graphics id. A project
 * spreads the same information across five files, and `describeSpriteSheets`
 * (`@gen3/expansion`) already does that walk for the write path — this reuses
 * it rather than re-deriving frame geometry or re-reading the sheet PNG or the
 * shared JASC palette a second time. What it adds is everything
 * `describeSpriteSheets` has no reason to know: which struct fields describe
 * the pose (`.tracks`, `.shadowSize`, `.paletteSlot`, `.inanimate`), which
 * animation table each sprite plays, which rig that makes it, and which maps
 * place it.
 *
 * **Rig detection mirrors the ROM's, deliberately.** `readObjectGraphicsInventory`
 * (`packages/rom-maps`) does not trust "16×32 means standard human" on its own
 * — a berry tree's late-stage graphic and Quinty Plump are both 32×32, but a
 * custom NPC could in principle be given any animation table. It instead finds
 * whichever `.anims` table the *majority* of 16×32 non-inanimate descriptors
 * share, and only sprites on that table get the nine-pose treatment. The same
 * rule is reproduced here against the project's `.anims` field text, because
 * a project can rename `sAnimTable_Standard` (a hack that renamed it would
 * otherwise show zero standard humans), and because it is the same honesty
 * this codebase already committed to for the ROM path.
 *
 * **Fields with no project meaning are filled with the value the contract
 * allows, not guessed.** `paletteAssignmentSupported` gates a *write* feature
 * (reassigning which palette a standard human uses) this module does not
 * build; it is `false` for every project graphic rather than computed from a
 * `disableReflectionPaletteLoad` bit this project's struct does not expose
 * under that name. `palettes[].assignableToStandardHuman` is `false` for the
 * same reason. `palettes[].tableIndex` has no ROM table to index into, so it
 * is assigned in first-seen order — stable within one read, meaningless
 * across two, exactly as honest as a synthetic index can be.
 */

const SOURCE_FILES = {
  info: 'src/data/object_events/object_event_graphics_info.h',
  anims: 'src/data/object_events/object_event_anims.h',
  pointers: 'src/data/object_events/object_event_graphics_info_pointers.h'
} as const

const STANDARD_FRAME_ROLES = [
  'face-south',
  'face-north',
  'face-west',
  'walk-south-a',
  'walk-south-b',
  'walk-north-a',
  'walk-north-b',
  'walk-west-a',
  'walk-west-b'
] as const

const UNAVAILABLE: OverworldAtlas = {
  status: 'unavailable',
  reason: '',
  graphics: [],
  palettes: [],
  runtimeGraphicsIdBase: 240,
  issues: []
}

interface ResolvedGraphic {
  readonly graphicsId: number
  readonly infoSymbol: string
  readonly target: SpriteSheetTarget
  readonly paletteSlot: number
  readonly shadowSize: number
  readonly inanimate: boolean
  readonly tracks: number
  readonly animsSymbol: string | null
  readonly frames: OverworldFramePayload[]
}

export function readOverworldAtlasForProject(session: ExpansionDocumentSession): OverworldAtlas {
  const symbols = session.symbols
  const declaredIds = session.sprites.declaredIds()

  const infoSource = readSource(session.rootPath, SOURCE_FILES.info)
  const animsSource = readSource(session.rootPath, SOURCE_FILES.anims)
  // PALSLOT_* lives in include/event_object_movement.h, not under
  // include/constants/ — the one directory loadSymbolRegistry reads — so it
  // is invisible to `symbols` no matter which header list is asked for. Read
  // separately rather than widening the shared registry's search path for
  // one enum only this reader needs.
  const palSlotSymbols = readPalSlotSymbols(session.rootPath)

  if (declaredIds.length === 0) {
    return overworldAtlasSchema.parse({
      ...UNAVAILABLE,
      status: 'unavailable',
      reason: `${SOURCE_FILES.pointers} declares no graphics ids`
    })
  }

  const issues: string[] = []
  const resolved: ResolvedGraphic[] = []

  for (const graphicsId of declaredIds) {
    try {
      const targets = describeSpriteSheets(session.rootPath, symbols, graphicsId)
      const target = targets[0]

      const fields = readStructFields(infoSource, target.infoSymbol)
      const paletteSlotText = fields.get('paletteSlot')?.text.trim()
      const paletteSlot =
        resolveValue(symbols, paletteSlotText) ??
        (paletteSlotText === undefined ? null : (palSlotSymbols.get(paletteSlotText) ?? null))
      const shadowSize = resolveValue(symbols, fields.get('shadowSize')?.text)
      const tracks = resolveValue(symbols, fields.get('tracks')?.text)
      if (paletteSlot === null || shadowSize === null || tracks === null) {
        issues.push(
          `Graphics #${graphicsId}: ${target.infoSymbol} declares .paletteSlot/.shadowSize/` +
            `.tracks this reader cannot resolve to a number`
        )
        continue
      }

      const inanimateText = fields.get('inanimate')?.text.trim() ?? 'FALSE'
      const inanimate = inanimateText === 'TRUE' || resolveValue(symbols, inanimateText) === 1

      const animsSymbol = stripAddressOf(fields.get('anims')?.text ?? '') || null

      const frames = decodeFrames(session.rootPath, target)

      resolved.push({
        graphicsId,
        infoSymbol: target.infoSymbol,
        target,
        paletteSlot,
        shadowSize,
        inanimate,
        tracks,
        animsSymbol,
        frames
      })
    } catch (cause) {
      issues.push(
        `Graphics #${graphicsId}: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
  }

  const dominantAnimsSymbol = dominantStandardAnimsSymbol(resolved)
  const usages = readUsages(session, symbols)

  // Sharing groups, each including the id itself — the same convention
  // `idsGroupedBy` uses on the ROM side (a group of one is "shared by nobody
  // else", not "shared by nothing").
  const byInfoSymbol = groupBy(resolved, (entry) => entry.infoSymbol)
  const bySheetSymbol = groupBy(resolved, (entry) => entry.target.sheetSymbol)
  const byAnimsSymbol = groupBy(
    resolved.filter((entry) => entry.animsSymbol !== null),
    (entry) => entry.animsSymbol as string
  )

  const paletteEntries = new Map<
    number,
    { colors: number[]; graphicsIds: number[]; paletteSlots: Set<number>; tableIndex: number }
  >()

  const graphics: OverworldGraphicPayload[] = []

  for (const entry of resolved) {
    const paletteTagValue = resolveValue(symbols, entry.target.paletteTag)
    if (paletteTagValue === null) {
      issues.push(
        `Graphics #${entry.graphicsId}: paletteTag ${entry.target.paletteTag} does not ` +
          `resolve to a number`
      )
      continue
    }

    // The wardrobe creator asserts every standard-rig donor has exactly nine
    // frames — the nine roles in STANDARD_FRAME_ROLES — so a sprite sharing
    // the dominant table but declaring a shorter sheet (Cook's is three) must
    // fall back to 'generic' rather than being marked a rig it cannot supply
    // poses for. The ROM reader gets this for free by reading exactly
    // STANDARD_OBJECT_FRAME_COUNT frames from the image table; a project's
    // sheet has to be checked explicitly since its frame count is measured
    // from the pic table, not assumed.
    const rig: OverworldGraphicPayload['rig'] =
      entry.target.frameWidth === 16 &&
      entry.target.frameHeight === 32 &&
      entry.target.frameCount === STANDARD_FRAME_ROLES.length &&
      !entry.inanimate &&
      entry.animsSymbol !== null &&
      entry.animsSymbol === dominantAnimsSymbol
        ? 'standard-human-16x32'
        : 'generic'

    const { animations, animationFrameSpan } = entry.animsSymbol
      ? decodeAnimations(animsSource, symbols, entry.animsSymbol)
      : { animations: [], animationFrameSpan: 0 }

    if (entry.target.palette && !paletteEntries.has(paletteTagValue)) {
      paletteEntries.set(paletteTagValue, {
        colors: decodePalette(entry.target.palette),
        graphicsIds: [],
        paletteSlots: new Set(),
        tableIndex: paletteEntries.size
      })
    }
    const paletteEntry = paletteEntries.get(paletteTagValue)
    paletteEntry?.graphicsIds.push(entry.graphicsId)
    paletteEntry?.paletteSlots.add(entry.paletteSlot)

    graphics.push({
      graphicsId: entry.graphicsId,
      label: humanizeInfoSymbol(entry.infoSymbol),
      width: entry.target.frameWidth,
      height: entry.target.frameHeight,
      frameSize: (entry.target.frameWidth * entry.target.frameHeight) / 2,
      paletteTag: paletteTagValue,
      paletteSlot: entry.paletteSlot,
      shadowSize: entry.shadowSize,
      inanimate: entry.inanimate,
      tracks: entry.tracks,
      rig,
      animations,
      animationFrameSpan,
      // No write path builds a palette reassignment for a project sprite yet
      // — see the module comment — so this is always false rather than a
      // guess at a bit this project's struct does not expose under the ROM's
      // name for it.
      paletteAssignmentSupported: false,
      // What the palette panel needs to stop describing a ROM's table. The
      // sheet is here too because "which file am I painting" is the same
      // question and the panel would otherwise have to ask a second channel
      // for an answer this read already has in its hand.
      project: {
        paletteTagName: entry.target.paletteTag,
        paletteFile: entry.target.palettePath ?? '',
        paletteSharedBy: entry.target.paletteSharedBy,
        sheetFile: entry.target.sheetPath
      },
      frames:
        rig === 'standard-human-16x32'
          ? entry.frames.map((frame, index) => ({
              ...frame,
              role: STANDARD_FRAME_ROLES[index] ?? 'frame'
            }))
          : entry.frames,
      descriptorSharedByIds: byInfoSymbol.get(entry.infoSymbol) ?? [entry.graphicsId],
      imageSharedByIds: bySheetSymbol.get(entry.target.sheetSymbol) ?? [entry.graphicsId],
      animationSharedByCount: entry.animsSymbol
        ? (byAnimsSymbol.get(entry.animsSymbol)?.length ?? 1)
        : 1,
      usages: usages.get(entry.graphicsId) ?? []
    })
  }

  const palettes: OverworldPalettePayload[] = [...paletteEntries.entries()].map(
    ([tag, entry]) => ({
      tableIndex: entry.tableIndex,
      tag,
      colors: entry.colors,
      // See the module comment: no project write path assigns a standard
      // human's palette yet, so nothing is ever offered as a donor.
      assignableToStandardHuman: false,
      graphicsIds: entry.graphicsIds,
      paletteSlots: [...entry.paletteSlots]
    })
  )

  return overworldAtlasSchema.parse({
    status: 'ready',
    reason: `Read ${graphics.length} graphics and ${palettes.length} tag-addressed palettes`,
    graphics,
    palettes,
    runtimeGraphicsIdBase: resolveValue(symbols, 'OBJ_EVENT_GFX_VARS') ?? 240,
    issues
  })
}

/** Every frame a sheet declares, sliced left to right then down and re-tiled. */
function decodeFrames(rootPath: string, target: SpriteSheetTarget): OverworldFramePayload[] {
  const indices = readSheetIndices(rootPath, target)
  const tiles: Uint8Array[] = []

  for (let frameIndex = 0; frameIndex < target.frameCount; frameIndex += 1) {
    const originX = (frameIndex % target.columns) * target.frameWidth
    const originY = Math.floor(frameIndex / target.columns) * target.frameHeight
    const pixels = new Uint8Array(target.frameWidth * target.frameHeight)
    for (let y = 0; y < target.frameHeight; y += 1) {
      const from = (originY + y) * target.sheetWidth + originX
      pixels.set(indices.subarray(from, from + target.frameWidth), y * target.frameWidth)
    }
    tiles.push(encodeTiled4bppIndices(pixels, target.frameWidth, target.frameHeight))
  }

  return tiles.map((tile, index) => ({
    index,
    role: 'frame',
    tilesBase64: Buffer.from(tile).toString('base64'),
    // Content-based, not pointer-based: a project sheet has no address for two
    // poses to share, but two frames whose pixels are byte-identical are the
    // same fact a shared pointer would have stated on a ROM.
    linkedFrameIndices: tiles
      .map((candidate, candidateIndex) => ({ candidateIndex, candidate }))
      .filter(({ candidate }) => sameBytes(candidate, tile))
      .map(({ candidateIndex }) => candidateIndex)
  }))
}

/**
 * Which `.anims` table the majority of standard-shaped descriptors share.
 *
 * Ported from `dominantStandardAnimationPointer` (`packages/rom-maps/src/object-graphics.ts`):
 * counts *descriptor* identities (info symbols), not graphics ids, so aliases
 * cannot manufacture a majority for an uncommon table; requires at least two
 * members and refuses a tie for first place rather than pick one arbitrarily.
 */
function dominantStandardAnimsSymbol(entries: readonly ResolvedGraphic[]): string | null {
  const bySymbol = new Map<string, Set<string>>()
  for (const entry of entries) {
    if (entry.target.frameWidth !== 16 || entry.target.frameHeight !== 32 || entry.inanimate) {
      continue
    }
    if (!entry.animsSymbol) continue
    const descriptors = bySymbol.get(entry.animsSymbol) ?? new Set<string>()
    descriptors.add(entry.infoSymbol)
    bySymbol.set(entry.animsSymbol, descriptors)
  }

  const ranked = [...bySymbol.entries()].sort((left, right) => right[1].size - left[1].size)
  if (ranked.length === 0 || ranked[0][1].size < 2) return null
  if (ranked[1] && ranked[1][1].size === ranked[0][1].size) return null
  return ranked[0][0]
}

/**
 * One animation table (`sAnimTable_Standard` and its siblings), decoded into
 * the same command shape the ROM's `object-animations.ts` produces.
 *
 * The table is a designated array keyed by `ANIM_STD_*` names; each value
 * names a sequence, and each sequence is itself an array of `ANIMCMD_*`
 * macro calls. `ANIMCMD_END` is the one command with no parentheses — it
 * expands to a bare `{.type = -1}` — so it is matched by exact text rather
 * than through the parenthesised-call helpers the other three commands use.
 */
function decodeAnimations(
  animsSource: string,
  symbols: SymbolRegistry,
  animsSymbol: string
): { animations: OverworldAnimationPayload[]; animationFrameSpan: number } {
  const table = readDesignatedArray(animsSource, animsSymbol)
  const animations: OverworldAnimationPayload[] = []
  let span = 0

  for (const [key, value] of table) {
    const index = resolveValue(symbols, key)
    if (index === null) continue

    const commands = decodeAnimSequence(animsSource, value.text.trim())
    for (const command of commands) {
      if (command.kind === 'frame' && command.frameIndex + 1 > span) span = command.frameIndex + 1
    }
    animations.push({ index, commands })
  }

  return { animations, animationFrameSpan: span }
}

function decodeAnimSequence(source: string, symbol: string): OverworldAnimationCommandPayload[] {
  const body = findDeclarationBody(source, symbol)
  if (!body) return []

  const commands: OverworldAnimationCommandPayload[] = []
  for (const part of splitTopLevel(body.text)) {
    const text = part.text.trim()
    if (text === '') continue

    if (text === 'ANIMCMD_END') {
      commands.push({ kind: 'end' })
      continue
    }

    const frame = /^ANIMCMD_FRAME\s*\(([\s\S]*)\)$/.exec(text)
    if (frame) {
      const args = splitTopLevel(frame[1]).map((argument) => argument.text.trim())
      const frameIndex = Number.parseInt(args[0] ?? '', 10)
      const duration = Number.parseInt(args[1] ?? '', 10)
      if (Number.isInteger(frameIndex) && frameIndex >= 0 && Number.isInteger(duration)) {
        commands.push({
          kind: 'frame',
          frameIndex,
          duration: clamp(duration, 0, 63),
          hFlip: args.some((argument) => /\.hFlip\s*=\s*TRUE/.test(argument)),
          vFlip: args.some((argument) => /\.vFlip\s*=\s*TRUE/.test(argument))
        })
      }
      continue
    }

    const loop = /^ANIMCMD_LOOP\s*\(([\s\S]*)\)$/.exec(text)
    if (loop) {
      const count = Number.parseInt(loop[1].trim(), 10)
      if (Number.isInteger(count)) commands.push({ kind: 'loop', count: clamp(count, 0, 63) })
      continue
    }

    const jump = /^ANIMCMD_JUMP\s*\(([\s\S]*)\)$/.exec(text)
    if (jump) {
      const target = Number.parseInt(jump[1].trim(), 10)
      if (Number.isInteger(target)) commands.push({ kind: 'jump', target: clamp(target, 0, 63) })
    }
  }

  return commands
}

/**
 * Which maps place each graphics id, read from every `map.json`'s
 * `object_events`.
 *
 * A project has no `(group, number)` pair the way a ROM's map table does —
 * `session.map()` derives one from `map_groups.json` for its own purposes,
 * and that is reused here rather than invented a second way, so the badge
 * this feeds reads the same identity the Maps workspace already shows.
 */
function readUsages(
  session: ExpansionDocumentSession,
  symbols: SymbolRegistry
): Map<number, { group: number; number: number; mapName: string; localId: number }[]> {
  const usages = new Map<
    number,
    { group: number; number: number; mapName: string; localId: number }[]
  >()

  for (const name of session.mapNames()) {
    let map: ReturnType<ExpansionDocumentSession['map']>
    try {
      map = session.map(name)
    } catch {
      // An unreadable map contributes no usages rather than failing the
      // whole atlas — the same tolerance every other id-level failure here
      // gets.
      continue
    }

    map.objectEvents.forEach((event, index) => {
      const graphicsId = resolveValue(symbols, event.graphics_id)
      if (graphicsId === null) return
      const current = usages.get(graphicsId) ?? []
      current.push({
        group: map.position.group,
        number: map.position.number,
        mapName: map.name,
        localId: index + 1
      })
      usages.set(graphicsId, current)
    })
  }

  return usages
}

/** Groups resolved graphics by a string identity, each group listing its member ids. */
function groupBy(
  items: readonly ResolvedGraphic[],
  key: (item: ResolvedGraphic) => string
): Map<string, number[]> {
  const groups = new Map<string, number[]>()
  for (const item of items) {
    const identity = key(item)
    const ids = groups.get(identity) ?? []
    ids.push(item.graphicsId)
    groups.set(identity, ids)
  }
  return groups
}

/**
 * `gObjectEventGraphicsInfo_BrendanNormal` -> `Brendan Normal`.
 *
 * A project can name thousands of sprites — species followers among them —
 * so labels are derived from the declaration rather than looked up in a
 * curated list the way the ROM path's `emeraldOverworldLabel` does. Not
 * perfect on every acronym (`SSAnne` splits as `SS Anne`), which is a fair
 * trade against a list that would need updating every time a hack adds a
 * sprite.
 */
function humanizeInfoSymbol(infoSymbol: string): string {
  const stripped = infoSymbol.replace(/^gObjectEventGraphicsInfo_/, '')
  return stripped
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .trim()
}

function stripAddressOf(text: string): string {
  return text.replace(/^&\s*/, '').trim()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function readSource(rootPath: string, relativePath: string): string {
  try {
    return readFileSync(join(rootPath, relativePath), 'utf8')
  } catch {
    return ''
  }
}

/**
 * `PALSLOT_PLAYER`, `PALSLOT_NPC_1`, ... from the first unnamed `enum` in
 * `include/event_object_movement.h` — the file's own comment names it "Palette
 * slots for overworld NPCs", and every member is implicit (no `= N`), so
 * sequential numbering from zero is exactly what the compiler assigns.
 */
function readPalSlotSymbols(rootPath: string): Map<string, number> {
  const symbols = new Map<string, number>()
  const source = blankComments(readSource(rootPath, 'include/event_object_movement.h'))
  const match = /enum\s*\{([^}]*)\}/.exec(source)
  if (!match) return symbols

  let next = 0
  for (const rawEntry of match[1].split(',')) {
    const entry = rawEntry.trim()
    if (entry === '') continue
    const bare = /^([A-Za-z_]\w*)$/.exec(entry)
    if (!bare) break
    symbols.set(bare[1], next)
    next += 1
  }
  return symbols
}
