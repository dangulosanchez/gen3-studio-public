import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import { encodeRgbaPngDataUrl } from '@gen3/gba-graphics'
import {
  indexPory,
  isGeneratedAsm,
  listMapNames,
  loadSymbolRegistry,
  readTable,
  resolve as resolveSymbol,
  scriptReferences,
  stringField,
  type DataRecord,
  type ExpansionMap,
  type PoryIndex,
  type ScriptFilePlan,
  type SymbolRegistry
} from '@gen3/expansion'
import type {
  ShopCatalogEntry,
  ShopEditPreview,
  ShopEditRequest,
  ShopList,
  ShopReferenceSummary,
  ShopSummary
} from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project's Poké Marts, discovered the way `mart-edit.ts` discovers a ROM's:
 * by walking every place a `pokemart`-family command names a stock list, and
 * grouping by that list's identity so a shared clerk (`Pokemart_DefaultItemList`
 * in `data/scripts/mart_clerk.inc`, or a badge-gated dispatcher like Two
 * Island's) shows as one shop with several references rather than several.
 *
 * A ROM has no source form: a `pokemart` command's stock is a byte offset. A
 * project's is a **name** — a label in `data/maps/*\/scripts.inc` or a `mart`
 * block in `.pory` — and that name is what this reader keys a shop by. `offset`
 * and `pointer` and the two per-reference offsets are ROM-only fields the
 * contract still requires a number for; here they are a stable hash of the
 * source identity (`stableHash`), good enough to key a list and to survive
 * unchanged between reads, but they are not addresses and nothing should read
 * them as one.
 *
 * **Two passes, not one.** The scan collects, in one walk of every `.pory` and
 * `.inc` under `data/maps` and `data/scripts` (skipping a `.inc` that is a
 * `.pory`'s build artefact — `isGeneratedAsm` says which): the `pokemart`
 * commands themselves, the item lists their labels name, and a `goto`/`call`
 * adjacency between script labels. The second pass turns that adjacency into
 * an NPC for each shop, by multi-source breadth-first search from every map's
 * object/coord/background events — precisely `labelBlocks` in `mart-edit.ts`,
 * rebuilt over source text instead of a compiled script graph, because Two
 * Island's clerk does not `pokemart` from the label an object event names; it
 * dispatches through a badge check to one of four labels that do.
 *
 * Item and decoration ids are resolved from the project's own constants
 * (`include/constants/items.h` via `session.symbols`, `decorations.h` loaded
 * here) rather than guessed from position, and a name that resolves nothing —
 * a hack's own new item, or a constant this reader's small enum walker
 * declines to evaluate — still gets a readable label by humanizing the
 * `ITEM_`/`DECOR_` constant text, which a ROM shop can never do because it only
 * ever has the number.
 */

interface MartCommand {
  readonly mnemonic: string
  readonly targetLabel: string
  readonly containingLabel: string
  readonly file: string
  readonly line: number
  readonly mapName: string | null
}

interface MartListDefinition {
  readonly items: readonly string[]
  readonly terminated: boolean
  /** Project-relative, so a write knows which file to open. */
  readonly relPath: string
  readonly kind: 'pory' | 'asm'
  /** 1-based line of the label itself (`Label:`), so a write knows where the list starts. */
  readonly labelLine: number
  /**
   * 1-based line of whatever closed the list — `pokemartlistend`, or the
   * `.2byte ITEM_NONE`/`DECOR_NONE` entry when that is how it ends. Null when
   * the run was cut off by a real instruction or the end of the file, which a
   * write refuses to touch rather than guess where the list was meant to end.
   */
  readonly terminatorLine: number | null
  /** Leading whitespace an existing `.2byte` line used, so a write matches it. */
  readonly indent: string
}

interface ScanContext {
  readonly commands: MartCommand[]
  /** Label name to the item/decoration constants its `.2byte`/`mart` body declares. */
  readonly lists: Map<string, MartListDefinition>
  /** Script label to every label a `goto`/`call` in its body can reach. */
  readonly edges: Map<string, Set<string>>
}

interface ScriptFileEntry {
  readonly relPath: string
  readonly kind: 'pory' | 'asm'
  readonly mapName: string | null
}

interface EntryInfo {
  readonly mapName: string
  readonly kind: 'object' | 'coord' | 'background'
  readonly index: number
  readonly localId: string | null
}

const KIND_BY_MNEMONIC: Readonly<Record<string, 'items' | 'decorations'>> = {
  pokemart: 'items',
  pokemartdecoration: 'decorations',
  pokemartdecoration2: 'decorations'
}

const SCRIPTS_DIRECTORY = 'data/scripts'

/**
 * One walk of every script file, shared by the reader and the writer so the
 * two never disagree about where a list lives.
 */
function scanProject(rootPath: string): ScanContext {
  const ctx: ScanContext = { commands: [], lists: new Map(), edges: new Map() }

  for (const file of collectScriptFiles(rootPath)) {
    let source: string
    try {
      source = readFileSync(join(rootPath, file.relPath), 'utf8')
    } catch {
      continue
    }
    if (file.kind === 'asm') scanAsmFile(source, file, ctx)
    else scanPoryFile(source, file, ctx)
  }

  return ctx
}

/**
 * A project item's bag icon, decoded from source rather than from a ROM
 * pointer — backlog item 24.
 *
 * `src/data/items.h` names an item's icon and palette as C identifiers
 * (`.iconPic = gItemIcon_Potion`, `.iconPalette = gItemIconPalette_Potion`);
 * `src/data/graphics/items.h` is where those identifiers become paths
 * (`INCGFX_U32("graphics/items/icons/potion.png", ...)`). Both the PNG and
 * the `.pal` beside it are the *source* the build compiles, in the same
 * JASC-PAL-plus-indexed-PNG shape `project-trainers.ts` decodes for a
 * trainer's portrait and a species' sheet — this reuses that PNG decoder
 * rather than adding a second one, and reads the `.pal` itself since a
 * project's own colours, not the PNG's embedded palette, are what the game
 * loads.
 *
 * Cached per rootPath: the catalog holds on the order of 900 items and every
 * read of the Shops workspace rebuilds it, so decoding is done once per item
 * per project rather than once per read.
 */
interface ItemGraphicsPaths {
  readonly icons: ReadonlyMap<string, string>
  readonly palettes: ReadonlyMap<string, string>
}

const itemGraphicsPathCache = new Map<string, ItemGraphicsPaths>()
const itemIconCache = new Map<string, string>()

function loadItemGraphicsPaths(rootPath: string): ItemGraphicsPaths {
  const cached = itemGraphicsPathCache.get(rootPath)
  if (cached) return cached

  const icons = new Map<string, string>()
  const palettes = new Map<string, string>()
  try {
    const source = readFileSync(join(rootPath, 'src/data/graphics/items.h'), 'utf8')
    for (const match of source.matchAll(/const u32 (\w+)\[\]\s*=\s*INCGFX_U32\("([^"]+)"/g)) {
      icons.set(match[1]!, match[2]!)
    }
    for (const match of source.matchAll(/const u16 (\w+)\[\]\s*=\s*INCGFX_U16\("([^"]+)"/g)) {
      palettes.set(match[1]!, match[2]!)
    }
  } catch {
    // src/data/graphics/items.h is not readable in this project; every icon
    // resolves to '' below, the same empty square the workspace already
    // draws for a shop this reader cannot decorate.
  }

  const result: ItemGraphicsPaths = { icons, palettes }
  itemGraphicsPathCache.set(rootPath, result)
  return result
}

/** A JASC-PAL file's colours as one RGBA byte per channel, alpha 255. */
function readJascPalette(rootPath: string, relativePath: string): Uint8Array | null {
  let text: string
  try {
    text = readFileSync(join(rootPath, relativePath), 'utf8')
  } catch {
    return null
  }

  const lines = text.split(/\r\n|\n/)
  if (lines[0]?.trim() !== 'JASC-PAL') return null
  const count = Number.parseInt(lines[2] ?? '', 10)
  if (!Number.isInteger(count) || count <= 0 || count > 256) return null

  const colors = new Uint8Array(count * 4)
  for (let index = 0; index < count; index += 1) {
    const parts = (lines[3 + index] ?? '').trim().split(/\s+/).map(Number)
    colors[index * 4] = parts[0] ?? 0
    colors[index * 4 + 1] = parts[1] ?? 0
    colors[index * 4 + 2] = parts[2] ?? 0
    colors[index * 4 + 3] = 255
  }
  return colors
}

function projectItemIcon(rootPath: string, record: DataRecord): string {
  const cacheKey = `${rootPath}:${record.key}`
  const cached = itemIconCache.get(cacheKey)
  if (cached !== undefined) return cached

  let url = ''
  try {
    const iconSymbol = record.fields.get('iconPic')?.trim()
    const paletteSymbol = record.fields.get('iconPalette')?.trim()
    if (iconSymbol && paletteSymbol) {
      const graphics = loadItemGraphicsPaths(rootPath)
      const iconPath = graphics.icons.get(iconSymbol)
      const palettePath = graphics.palettes.get(paletteSymbol)
      const palette = palettePath ? readJascPalette(rootPath, palettePath) : null
      if (iconPath && palette) {
        const decoded = decodeIndexedPng(new Uint8Array(readFileSync(join(rootPath, iconPath))))
        const rgba = new Uint8Array(decoded.width * decoded.height * 4)
        for (let pixel = 0; pixel < decoded.width * decoded.height; pixel += 1) {
          // Slot 0 is transparent, the same convention a GBA sprite follows.
          const index = decoded.indices[pixel] ?? 0
          if (index === 0) continue
          const source = index * 4
          rgba[pixel * 4] = palette[source] ?? 0
          rgba[pixel * 4 + 1] = palette[source + 1] ?? 0
          rgba[pixel * 4 + 2] = palette[source + 2] ?? 0
          rgba[pixel * 4 + 3] = 255
        }
        url = encodeRgbaPngDataUrl(decoded.width, decoded.height, rgba)
      }
    }
  } catch {
    // A sheet or palette in a format this decoder cannot read must not blank
    // the rest of the record — the same rule `project-trainers.ts` follows
    // for a portrait or a species sheet.
    url = ''
  }

  itemIconCache.set(cacheKey, url)
  return url
}

export function readShopsForProject(session: ExpansionDocumentSession): ShopList {
  const rootPath = session.rootPath
  const ctx = scanProject(rootPath)

  const owners = resolveOwners(ctx.edges, buildEntryIndex(session))

  let decorations: SymbolRegistry
  try {
    decorations = loadSymbolRegistry(rootPath, { headers: ['decorations.h'] })
  } catch {
    decorations = { values: new Map(), names: new Map() }
  }

  const catalog: ShopCatalogEntry[] = []
  const itemNameByKey = new Map<string, string>()
  try {
    for (const record of readTable(rootPath, 'items').records) {
      const id = resolveSymbol(session.symbols, record.key)
      const name = stringField(record, 'name') ?? humanize(record.key)
      itemNameByKey.set(record.key, name)
      if (id !== null) catalog.push({ id, name, icon: projectItemIcon(rootPath, record) })
    }
  } catch {
    // src/data/items.h is not readable in this project; the mart lists still
    // resolve to their constant text through `humanize`, just without the
    // project's own display names or a dropdown to choose stock from.
  }
  catalog.sort((left, right) => left.id - right.id)

  const grouped = new Map<string, MartCommand[]>()
  for (const command of ctx.commands) {
    const existing = grouped.get(command.targetLabel)
    if (existing) existing.push(command)
    else grouped.set(command.targetLabel, [command])
  }

  const shops: ShopSummary[] = []
  for (const [targetLabel, commands] of grouped) {
    const kind = KIND_BY_MNEMONIC[commands[0]!.mnemonic] ?? 'items'
    const definition = ctx.lists.get(targetLabel)
    const tokens = definition?.items ?? []
    const terminated = definition?.terminated ?? false
    const registry = kind === 'items' ? session.symbols : decorations

    const references: ShopReferenceSummary[] = commands
      .map((command) => ({
        commandOffset: stableHash(`${command.file}#${command.line}#cmd`),
        pointerOffset: stableHash(`${command.file}#${command.line}#ptr`),
        mnemonic: command.mnemonic,
        source: describeSource(command, owners)
      }))
      .sort((left, right) => left.source.localeCompare(right.source))

    shops.push({
      offset: stableHash(targetLabel),
      pointer: stableHash(`pointer:${targetLabel}`),
      // The list's own label, so a panel can show a name instead of the hash
      // above — see the field's own comment in the contract.
      label: targetLabel,
      kind,
      items: tokens.map((token) => resolveSymbol(registry, token) ?? stableHash(token) % 0x10000),
      itemNames: tokens.map((token) =>
        kind === 'items' ? (itemNameByKey.get(token) ?? humanize(token)) : humanize(token)
      ),
      byteLength: tokens.length * 2 + (terminated ? 2 : 0),
      terminated,
      references
    })
  }

  shops.sort((left, right) =>
    (left.references[0]?.source ?? '').localeCompare(right.references[0]?.source ?? '')
  )

  return { shops, catalog }
}

/**
 * The write side of the same list `readShopsForProject` reads.
 *
 * `request.offset` is `stableHash(targetLabel)`, exactly as the read side
 * produced it — a project shop has no address to look up by, so the write
 * re-scans the project (one walk, same as a read) and finds the label whose
 * hash matches. Only a `.2byte` / `pokemartlistend` list can be rewritten —
 * `MartListDefinition.terminatorLine` is null for the `mart { }` DSL form,
 * which no shop in this project uses and which this function refuses rather
 * than mis-edit.
 *
 * Item ids are resolved back to `ITEM_*`/`DECOR_*` tokens from the project's
 * own constants: `session.symbols` is a flat namespace over many headers
 * (species, flags, vars, items among them), so the inverse map here is built
 * from `registry.values` filtered to the shop's own prefix rather than from
 * `registry.names`, which would let an unrelated constant with the same
 * number win the name.
 */
export function previewProjectShopEdit(
  session: ExpansionDocumentSession,
  request: ShopEditRequest
): ShopEditPreview {
  const rootPath = session.rootPath
  const ctx = scanProject(rootPath)

  const grouped = new Map<string, MartCommand[]>()
  for (const command of ctx.commands) {
    const existing = grouped.get(command.targetLabel)
    if (existing) existing.push(command)
    else grouped.set(command.targetLabel, [command])
  }

  let targetLabel: string | null = null
  for (const label of grouped.keys()) {
    if (stableHash(label) === request.offset) {
      targetLabel = label
      break
    }
  }
  if (targetLabel === null) {
    return refusalPreview(
      `No shop in this project's source is stocked from a list matching ` +
        `0x${request.offset.toString(16)}.`
    )
  }

  const commands = grouped.get(targetLabel)!
  const definition = ctx.lists.get(targetLabel)
  if (!definition) {
    return refusalPreview(
      `${targetLabel} is named by a mart command but its stock list could not be found in ` +
        "this project's source."
    )
  }

  if (commands.length > 1 && !request.acceptShared) {
    const owners = buildEntryIndex(session)
    const names = commands
      .map((command) => describeSource(command, owners))
      .sort((left, right) => left.localeCompare(right))
    return refusalPreview(
      `${targetLabel}: ${names.length} clerks read this — ${names.join(', ')} — but the edit ` +
        'was planned as exclusive. Changing it changes all of them.'
    )
  }

  if (definition.terminatorLine === null) {
    return refusalPreview(
      `${targetLabel}'s stock list in ${definition.relPath} is not a \`.2byte\` / ` +
        '`pokemartlistend` list this tool can rewrite in place.'
    )
  }

  const kind = KIND_BY_MNEMONIC[commands[0]!.mnemonic] ?? 'items'
  const prefix = kind === 'items' ? 'ITEM_' : 'DECOR_'

  let registry: SymbolRegistry
  if (kind === 'items') {
    registry = session.symbols
  } else {
    try {
      registry = loadSymbolRegistry(rootPath, { headers: ['decorations.h'] })
    } catch {
      registry = { values: new Map(), names: new Map() }
    }
  }
  const tokenById = new Map<number, string>()
  for (const [name, value] of registry.values) {
    if (name.startsWith(prefix) && !tokenById.has(value)) tokenById.set(value, name)
  }

  const tokens: string[] = []
  for (const itemId of request.items) {
    const token = tokenById.get(itemId)
    if (!token) {
      return refusalPreview(`No ${prefix}* constant in this project resolves to id ${itemId}.`)
    }
    tokens.push(token)
  }

  const path = join(rootPath, definition.relPath)
  let before: string
  try {
    before = readFileSync(path, 'utf8')
  } catch {
    return refusalPreview(`${definition.relPath} could not be read.`)
  }

  // The label line stays; the terminator line (`pokemartlistend`, or the
  // `NONE` entry that plays its role) stays; only the `.2byte` run between
  // them is replaced.
  const lines = before.split('\n')
  const head = lines.slice(0, definition.labelLine)
  const tail = lines.slice(definition.terminatorLine - 1)
  const newItemLines = tokens.map((token) => `${definition.indent}.2byte ${token}`)
  const after = [...head, ...newItemLines, ...tail].join('\n')
  const unchanged = after === before

  const plan: ScriptFilePlan = {
    path,
    file: definition.relPath,
    before,
    after,
    reason: `Restock ${targetLabel}`,
    unchanged
  }

  const id = randomUUID()
  session.stage(id, plan)

  return {
    id,
    title: 'Shop stock',
    changedByteCount: Math.abs(after.length - before.length),
    canApply: !unchanged,
    blockedReason: unchanged ? 'That shop already stocks that' : null,
    patches: [],
    files: [
      {
        path: definition.relPath,
        summary: `Restock ${targetLabel} (${tokens.length} item${tokens.length === 1 ? '' : 's'})`,
        byteDelta: after.length - before.length
      }
    ],
    strategy: 'in-place',
    destination: null,
    refusal: null
  }
}

/**
 * A preview that stages nothing, in the same shape the ROM handler's own
 * `emptyChangeSetPreview` builds — a shared shop or an unresolved item is an
 * ordinary answer, not an error, and the panel renders one code path for both.
 */
function refusalPreview(detail: string): ShopEditPreview {
  return {
    id: randomUUID(),
    title: 'Shop stock',
    changedByteCount: 0,
    canApply: false,
    blockedReason: detail,
    patches: [],
    files: [],
    strategy: null,
    destination: null,
    refusal: detail
  }
}

/** `Oldale Town — object event, local id 1` when the NPC is known; the script's own name otherwise. */
function describeSource(command: MartCommand, owners: ReadonlyMap<string, EntryInfo>): string {
  const owner = owners.get(command.containingLabel)
  if (owner) {
    const kind =
      owner.kind === 'object'
        ? 'object event'
        : owner.kind === 'coord'
          ? 'coord event'
          : 'background event'
    const id = owner.localId !== null ? `local id ${owner.localId}` : `#${owner.index}`
    return `${owner.mapName} — ${kind}, ${id}`
  }
  if (command.mapName) return `${command.mapName} — ${command.containingLabel}`
  return `${command.containingLabel} (${command.file})`
}

/* -------------------------------------------------------------------------- */
/* Finding every script file, once each                                       */
/* -------------------------------------------------------------------------- */

function collectScriptFiles(rootPath: string): ScriptFileEntry[] {
  const files: ScriptFileEntry[] = []

  const addFrom = (absoluteDir: string, relativeDir: string, mapName: string | null): Dirent[] => {
    let entries: Dirent[]
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true })
    } catch {
      return []
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!entry.name.endsWith('.pory') && !entry.name.endsWith('.inc')) continue
      const relPath = `${relativeDir}/${entry.name}`
      // A `.inc` beside a same-named `.pory` is what the Makefile regenerates
      // from it — scanning both would count every command in it twice.
      if (entry.name.endsWith('.inc') && isGeneratedAsm(rootPath, relPath)) continue
      files.push({ relPath, kind: entry.name.endsWith('.pory') ? 'pory' : 'asm', mapName })
    }
    return entries
  }

  for (const mapName of listMapNames(rootPath)) {
    addFrom(join(rootPath, 'data/maps', mapName), `data/maps/${mapName}`, mapName)
  }

  const walk = (relativeDir: string): void => {
    const entries = addFrom(join(rootPath, relativeDir), relativeDir, null)
    for (const entry of entries) {
      if (entry.isDirectory()) walk(`${relativeDir}/${entry.name}`)
    }
  }
  walk(SCRIPTS_DIRECTORY)

  return files
}

/* -------------------------------------------------------------------------- */
/* Scanning `.inc` assembly                                                   */
/* -------------------------------------------------------------------------- */

const ASM_LABEL = /^([A-Za-z_]\w*)(::?)\s*$/
const ASM_BYTE2 = /^\.2byte\s+([A-Za-z_]\w*)\s*$/
const ASM_MART =
  /^(pokemart|pokemartdecoration|pokemartdecoration2)\b\s*(?:,?\s*([A-Za-z_]\w*))?\s*$/
const ASM_GOTO_OR_CALL = /^(goto\w*|call\w*)\b(.*)$/
const IDENTIFIER = /[A-Za-z_]\w*/g

function scanAsmFile(source: string, file: ScriptFileEntry, ctx: ScanContext): void {
  scanAsmLines(source.split('\n'), 0, file, ctx)
}

/**
 * The line-by-line assembly scan, shared by a real `.inc` file (`lineOffset`
 * 0, so line N of `rawLines` is line N of the file) and a `raw` block inside
 * a `.pory` file (`lineOffset` the line before the block's first line, since
 * `rawLines` there is a slice of the whole file's text). Recording each
 * list's file, label line and terminator line is what lets a write find the
 * same span the read found, without re-parsing at write time.
 */
function scanAsmLines(
  rawLines: readonly string[],
  lineOffset: number,
  file: ScriptFileEntry,
  ctx: ScanContext
): void {
  let currentLabel: string | null = null
  let collecting: {
    readonly label: string
    readonly labelLine: number
    items: string[]
    indent: string | null
  } | null = null

  const finishList = (terminated: boolean, terminatorLine: number | null): void => {
    if (collecting && collecting.items.length > 0 && !ctx.lists.has(collecting.label)) {
      ctx.lists.set(collecting.label, {
        items: collecting.items,
        terminated,
        relPath: file.relPath,
        kind: file.kind,
        labelLine: collecting.labelLine,
        terminatorLine,
        indent: collecting.indent ?? '\t'
      })
    }
    collecting = null
  }

  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNumber = lineOffset + index + 1
    // `@` is the GNU assembler's comment character throughout this project's
    // macros; stripping it keeps a trailing note from being read as an operand.
    const rawLine = rawLines[index]!.replace(/\s+@.*$/, '')
    const line = rawLine.trim()
    if (line === '') continue

    const label = ASM_LABEL.exec(line)
    if (label) {
      finishList(false, null)
      currentLabel = label[1]!
      collecting = { label: currentLabel, labelLine: lineNumber, items: [], indent: null }
      continue
    }

    const byte = ASM_BYTE2.exec(line)
    if (byte && collecting) {
      const token = byte[1]!
      if (collecting.indent === null) {
        const indentMatch = /^(\s*)\.2byte\b/.exec(rawLine)
        collecting.indent = indentMatch ? indentMatch[1]! : '\t'
      }
      if (token === 'ITEM_NONE' || token === 'DECOR_NONE') finishList(true, lineNumber)
      else collecting.items.push(token)
      continue
    }

    if (line === 'pokemartlistend') {
      finishList(true, lineNumber)
      continue
    }

    // Real instructions (or any other directive) close a `.2byte` run: past
    // this point the label is a script body, not a data table.
    if (collecting) finishList(false, null)

    const mart = ASM_MART.exec(line)
    if (mart && currentLabel) {
      const mnemonic = mart[1]!
      const target = mart[2] ?? (mnemonic === 'pokemart' ? 'Pokemart_DefaultItemList' : null)
      if (target) {
        ctx.commands.push({
          mnemonic,
          targetLabel: target,
          containingLabel: currentLabel,
          file: file.relPath,
          line: lineNumber,
          mapName: file.mapName
        })
      }
      continue
    }

    const jump = ASM_GOTO_OR_CALL.exec(line)
    if (jump && currentLabel) {
      const identifiers = [...jump[2]!.matchAll(IDENTIFIER)].map((match) => match[0])
      const target = identifiers.at(-1)
      if (target) addEdge(ctx.edges, currentLabel, target)
    }
  }
  finishList(false, null)
}

/* -------------------------------------------------------------------------- */
/* Scanning `.pory`                                                           */
/* -------------------------------------------------------------------------- */

const PORY_MART_CALL =
  /\b(pokemart|pokemartdecoration|pokemartdecoration2)\s*(?:\(\s*([A-Za-z_]\w*)?\s*\))?/g
const PORY_GOTO_CALL = /\b(?:goto|call)\s*\(\s*([A-Za-z_]\w*)\s*\)/g
const ITEM_OR_DECOR_TOKEN = /\b(?:ITEM|DECOR)_[A-Za-z0-9_]+\b/g

function scanPoryFile(source: string, file: ScriptFileEntry, ctx: ScanContext): void {
  let index: PoryIndex
  try {
    index = indexPory(source)
  } catch {
    return
  }

  for (const statement of index.statements) {
    // Most of this project's marts live here: existing assembly a hand-edited
    // `.pory` keeps verbatim inside `raw \`...\``, `.2byte` lines and all. The
    // asm scanner reads it the same way it reads a real `.inc`; only the line
    // numbers need shifting, since `statement.text` starts partway through the
    // file (`raw \`` itself, on `statement.startLine`).
    if (statement.kind === 'raw') {
      scanAsmLines(statement.text.split('\n'), statement.startLine - 1, file, ctx)
      continue
    }

    if (statement.kind === 'mart' && statement.name) {
      const open = statement.text.indexOf('{')
      const close = statement.text.lastIndexOf('}')
      if (open === -1 || close === -1) continue
      const items = [...statement.text.slice(open + 1, close).matchAll(ITEM_OR_DECOR_TOKEN)].map(
        (match) => match[0]
      )
      // The poryscript compiler appends the terminator itself; a `mart` block
      // is always a complete list, unlike an `.inc` run that can trail off.
      if (items.length > 0 && !ctx.lists.has(statement.name)) {
        // `terminatorLine: null` marks this list as read-only for a write: the
        // `mart { }` DSL is a comma list inside braces, not `.2byte` lines
        // between a label and `pokemartlistend`, and none of this project's
        // shops use it — a write only knows the second shape.
        ctx.lists.set(statement.name, {
          items,
          terminated: true,
          relPath: file.relPath,
          kind: 'pory',
          labelLine: statement.startLine,
          terminatorLine: null,
          indent: ''
        })
      }
      continue
    }

    if (statement.kind !== 'script' || !statement.name) continue
    const name = statement.name

    for (const match of statement.text.matchAll(PORY_MART_CALL)) {
      const mnemonic = match[1]!
      const target = match[2] ?? (mnemonic === 'pokemart' ? 'Pokemart_DefaultItemList' : null)
      if (!target) continue
      const line = statement.startLine + newlineCount(statement.text.slice(0, match.index))
      ctx.commands.push({
        mnemonic,
        targetLabel: target,
        containingLabel: name,
        file: file.relPath,
        line,
        mapName: file.mapName
      })
    }

    for (const match of statement.text.matchAll(PORY_GOTO_CALL)) {
      addEdge(ctx.edges, name, match[1]!)
    }
  }
}

function newlineCount(text: string): number {
  let count = 0
  for (const character of text) if (character === '\n') count += 1
  return count
}

/* -------------------------------------------------------------------------- */
/* Which map and NPC reaches a script, by multi-source BFS over goto/call     */
/* -------------------------------------------------------------------------- */

function buildEntryIndex(session: ExpansionDocumentSession): Map<string, EntryInfo> {
  const entries = new Map<string, EntryInfo>()
  for (const mapName of session.mapNames()) {
    let map: ExpansionMap
    try {
      map = session.map(mapName)
    } catch {
      continue
    }
    for (const reference of scriptReferences(map)) {
      if (!entries.has(reference.script)) {
        entries.set(reference.script, {
          mapName,
          kind: reference.kind,
          index: reference.index,
          localId: reference.localId
        })
      }
    }
  }
  return entries
}

/** `labelBlocks` in `mart-edit.ts`, over a text-scanned adjacency instead of a compiled graph. */
function resolveOwners(
  edges: ReadonlyMap<string, Set<string>>,
  entries: ReadonlyMap<string, EntryInfo>
): Map<string, EntryInfo> {
  const owners = new Map<string, EntryInfo>()
  const queue: string[] = []

  for (const [label, info] of entries) {
    if (owners.has(label)) continue
    owners.set(label, info)
    queue.push(label)
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!
    const info = owners.get(current)!
    for (const next of edges.get(current) ?? []) {
      if (owners.has(next)) continue
      owners.set(next, info)
      queue.push(next)
    }
  }

  return owners
}

function addEdge(edges: Map<string, Set<string>>, from: string, to: string): void {
  let set = edges.get(from)
  if (!set) {
    set = new Set()
    edges.set(from, set)
  }
  set.add(to)
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

/** `ITEM_SUPER_POTION` to `Super Potion`, for a name this project's own tables don't carry. */
function humanize(token: string): string {
  return token
    .replace(/^(ITEM|DECOR)_/, '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * A stable, deterministic FNV-1a hash, standing in for a ROM address the
 * project does not have. Two reads of the same source give the same number,
 * which is all a React key or an "unchanged since last read" check needs; it
 * is never a byte offset and must never be treated as one.
 */
function stableHash(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}
