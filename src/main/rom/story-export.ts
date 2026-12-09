import { GBA_NULL_POINTER, GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  isConditionalScriptType,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  summarizeMaps,
  type MapDescriptor,
  type MapKey,
  type MapProfileDefinition,
  type MapSummary
} from '@gen3/rom-maps'
import {
  renderScript,
  resolveStdScripts,
  walkScriptGraph,
  type RenderedArgument,
  type RenderedBlock,
  type RenderedScript,
  type RenderedStatement,
  type ScriptLabelResolver
} from '@gen3/rom-scripts'

/** Which part of the world becomes one dialogue document. */
export type StoryExportScope = 'map' | 'location' | 'rom'

export interface StoryExportOptions {
  readonly scope: StoryExportScope
  readonly key: MapKey
  readonly resolver?: ScriptLabelResolver
  /** Clean reference build. Matching semantic scenes can be classified as inherited. */
  readonly baseline?: RomImage
  /** Defaults false when a baseline is present; ignored without one. */
  readonly includeInherited?: boolean
}

export interface StoryDocument {
  readonly status: 'ready' | 'unavailable'
  readonly reason: string
  readonly title: string
  readonly markdown: string
  readonly mapCount: number
  readonly sceneCount: number
  readonly dialogueCount: number
  readonly warningCount: number
  readonly authoredSceneCount: number
  readonly inheritedSceneCount: number
  readonly referenceUsed: boolean
}

type StoryRootKind = 'map' | 'coord' | 'object' | 'background'

interface StoryRoot {
  readonly pointer: number
  readonly kind: StoryRootKind
  readonly rank: number
  readonly origins: readonly string[]
  readonly conditions: readonly string[]
}

interface MutableStoryRoot {
  pointer: number
  kind: StoryRootKind
  rank: number
  origins: string[]
  conditions: string[]
}

interface SceneRendering {
  /** Story body only. Trigger metadata is attached after semantic deduplication. */
  readonly markdown: string
  readonly dialogueCount: number
  readonly warnings: readonly string[]
  readonly title: string
}

interface DocumentCounts {
  scenes: number
  dialogue: number
  warnings: number
  authored: number
  inherited: number
}

interface StorySceneRecord {
  readonly map: MapSummary
  readonly scene: SceneRendering
  readonly root: StoryRoot
}

const STORY_VAR_MIN = 0x4000
const ENGINE_VAR_MIN = 0x8000

function hex(value: number): string {
  return `0x${(value >>> 0).toString(16).toUpperCase()}`
}

function variableName(value: number): string {
  return `VAR_${hex(value)}`
}

function flagName(value: number): string {
  return `FLAG_${hex(value)}`
}

function addUnique(values: string[], value: string): void {
  if (!values.includes(value)) values.push(value)
}

/**
 * Runtime substitutions are two-byte sequences. The ordinary display codec is
 * deliberately byte-oriented, so its readable output is cleaned here at the
 * document boundary rather than changing the lossless text model.
 */
const RUNTIME_PLACEHOLDERS: Readonly<Record<string, string>> = {
  '{FD}À': '[PLAYER]',
  '{FD}Á': '[STR_VAR_1]',
  '{FD}Â': '[STR_VAR_2]',
  '{FD}Ç': '[STR_VAR_3]',
  '{FD}È': '[KUN]',
  '{FD}É': '[RIVAL]',
  '{FD}Ê': '[VERSION]',
  '{FD}Ë': '[EVIL_TEAM]',
  '{FD}Ì': '[GOOD_TEAM]',
  '{FD}{0A}': '[EVIL_LEADER]',
  '{FD}Î': '[GOOD_LEADER]',
  '{FD}Ï': '[LEGENDARY]'
}

export function cleanStoryText(value: string): string {
  let text = value
  if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1)
  text = text.replace(/ ¶ /gu, '\n')
  for (const [encoded, replacement] of Object.entries(RUNTIME_PLACEHOLDERS)) {
    text = text.replaceAll(encoded, replacement)
  }
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
}

function quoteMarkdown(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`.trimEnd())
    .join('\n')
}

/** Pulls an explicit `Speaker:` prefix out of authored dialogue. */
export function dialogueMarkdown(text: string, label = 'Dialogue'): string {
  const cleaned = cleanStoryText(text)
  const match = /^([^\n:]{1,40}):\s*(.*)$/su.exec(cleaned)
  if (match) {
    const [, speaker, speech] = match
    return `**${speaker}:**\n\n${quoteMarkdown(speech)}`
  }
  return `**${label}:**\n\n${quoteMarkdown(cleaned)}`
}

function textArgument(statement: RenderedStatement, key?: string): RenderedArgument | undefined {
  return statement.args.find(
    (argument) => argument.domain === 'text' && (key === undefined || argument.key === key)
  )
}

function argument(statement: RenderedStatement, key: string): RenderedArgument | undefined {
  return statement.args.find((entry) => entry.key === key)
}

function persistentVariable(argumentValue: RenderedArgument | undefined): boolean {
  return (
    argumentValue !== undefined &&
    argumentValue.value >= STORY_VAR_MIN &&
    argumentValue.value < ENGINE_VAR_MIN
  )
}

function conditionForBranch(statement: RenderedStatement): string | null {
  const mnemonic = statement.mnemonic
  if (!mnemonic.startsWith('goto_if_') && !mnemonic.startsWith('call_if_')) return null

  const flag = statement.args.find((entry) => entry.domain === 'flag')
  if (mnemonic.endsWith('_set') && flag) return `${flag.text} is set`
  if (mnemonic.endsWith('_unset') && flag) return `${flag.text} is not set`

  const left = argument(statement, 'left')
  const right = argument(statement, 'right')
  if (!left || !right) return null
  const operator = mnemonic.endsWith('_eq')
    ? 'equals'
    : mnemonic.endsWith('_ne')
      ? 'does not equal'
      : mnemonic.endsWith('_lt')
        ? 'is less than'
        : mnemonic.endsWith('_le')
          ? 'is at most'
          : mnemonic.endsWith('_gt')
            ? 'is greater than'
            : mnemonic.endsWith('_ge')
              ? 'is at least'
              : null
  return operator ? `${left.text} ${operator} ${right.text}` : null
}

function branchAnnotations(script: RenderedScript): ReadonlyMap<string, readonly string[]> {
  const annotations = new Map<string, string[]>()
  for (const block of script.blocks) {
    for (const statement of block.statements) {
      const condition = conditionForBranch(statement)
      if (!condition) continue
      const target = statement.args.find((entry) => entry.blockId !== undefined)?.blockId
      if (!target) continue
      const values = annotations.get(target) ?? []
      addUnique(values, condition)
      annotations.set(target, values)
    }
  }
  return annotations
}

function orderBlocks(script: RenderedScript): readonly RenderedBlock[] {
  const start = script.blocks.find((block) => block.label === script.entryLabel)
  if (!start) return script.blocks
  return [start, ...script.blocks.filter((block) => block !== start)]
}

function stateChange(statement: RenderedStatement): string | null {
  if (statement.mnemonic === 'setflag' || statement.mnemonic === 'clearflag') {
    const flag = statement.args.find((entry) => entry.domain === 'flag')
    if (!flag) return null
    return `${statement.mnemonic === 'setflag' ? 'Set' : 'Clear'} \`${flag.text}\`.`
  }

  if (statement.mnemonic === 'setvar') {
    const destination = argument(statement, 'destination')
    const value = argument(statement, 'value')
    if (!persistentVariable(destination) || !value) return null
    return `Set \`${destination!.text}\` to \`${value.text}\`.`
  }
  if (statement.mnemonic === 'addvar' || statement.mnemonic === 'subvar') {
    const destination = argument(statement, 'destination')
    const value = argument(statement, 'value')
    if (!persistentVariable(destination) || !value) return null
    return `${statement.mnemonic === 'addvar' ? 'Add' : 'Subtract'} \`${value.text}\` ${
      statement.mnemonic === 'addvar' ? 'to' : 'from'
    } \`${destination!.text}\`.`
  }
  return null
}

function outcome(statement: RenderedStatement): string | null {
  if (statement.mnemonic === 'giveitem' || statement.mnemonic === 'finditem') {
    const item = statement.args.find((entry) => entry.domain === 'item')
    const amount = argument(statement, 'amount') ?? argument(statement, 'quantity')
    if (!item) return null
    return `Receive${amount && amount.value !== 1 ? ` ${amount.text} ×` : ''} ${item.text}.`
  }
  if (statement.mnemonic === 'givemon') {
    const species = statement.args.find((entry) => entry.domain === 'species')
    const level = argument(statement, 'level')
    if (!species) return null
    return `${species.text} joins the party${level ? ` at level ${level.text}` : ''}.`
  }
  return null
}

function battleMarkdown(statement: RenderedStatement): { markdown: string; dialogue: number } {
  const trainer = statement.args.find((entry) => entry.domain === 'trainer')
  const sections: string[] = [`**Battle${trainer ? ` — ${trainer.text}` : ''}**`]
  let dialogue = 0
  const fields: readonly [string, string][] = [
    ['introText', 'Before battle'],
    ['defeatText', 'After defeat'],
    ['notEnoughMonsText', 'Not enough Pokémon']
  ]
  for (const [key, label] of fields) {
    const text = textArgument(statement, key)
    if (!text) continue
    sections.push(dialogueMarkdown(text.text, label))
    dialogue += 1
  }
  return { markdown: sections.join('\n\n'), dialogue }
}

function sceneTitle(firstText: string | null, root: StoryRoot): string {
  if (firstText) {
    const cleaned = cleanStoryText(firstText).replace(/\s+/gu, ' ')
    const speaker = /^([^:]{1,40}):/u.exec(cleaned)?.[1]
    if (speaker) return speaker
    return cleaned.length > 64 ? `${cleaned.slice(0, 61)}…` : cleaned
  }
  return root.kind === 'map'
    ? 'Map story event'
    : root.kind === 'coord'
      ? 'Triggered scene'
      : root.kind === 'object'
        ? 'Conversation'
        : 'Background text'
}

function renderScene(
  rom: RomImage,
  root: StoryRoot,
  resolver: ScriptLabelResolver | undefined,
  stdScripts: ReturnType<typeof resolveStdScripts>
): SceneRendering {
  const graph = walkScriptGraph(
    rom,
    [{ pointer: root.pointer, source: { kind: 'manual', label: root.origins.join('; ') } }],
    { stdScripts }
  )
  if (graph.blocks.size === 0) {
    return {
      markdown: '',
      dialogueCount: 0,
      warnings: graph.issues.map((issue) => issue.detail),
      title: sceneTitle(null, root)
    }
  }

  const rendered = renderScript(rom, graph, { resolver, textLimit: 0 })
  const annotations = branchAnnotations(rendered)
  const body: string[] = []
  const changes: string[] = []
  let dialogueCount = 0
  let firstText: string | null = null

  for (const block of orderBlocks(rendered)) {
    const pathConditions = annotations.get(block.id) ?? []
    if (pathConditions.length > 0) body.push(`**Path — ${pathConditions.join(' or ')}**`)

    for (const statement of block.statements) {
      if (statement.mnemonic === 'trainerbattle') {
        const battle = battleMarkdown(statement)
        body.push(battle.markdown)
        dialogueCount += battle.dialogue
        const battleText = textArgument(statement)
        if (!firstText && battleText) firstText = battleText.text
        continue
      }

      const text = textArgument(statement)
      if (text) {
        if (!firstText) firstText = text.text
        const type = argument(statement, 'type')?.text
        const label =
          type === 'MSGBOX_YESNO'
            ? 'Choice'
            : root.kind === 'background'
              ? 'Sign / environment'
              : 'Dialogue'
        const renderedText = dialogueMarkdown(text.text, label)
        body.push(
          type === 'MSGBOX_YESNO' ? `**Choice prompt — Yes / No**\n\n${renderedText}` : renderedText
        )
        dialogueCount += 1
        continue
      }

      if (statement.mnemonic === 'yesnobox') {
        body.push('**Choice:** Yes / No')
        continue
      }
      if (statement.mnemonic.startsWith('multichoice')) {
        const choice = argument(statement, 'multichoiceId')
        body.push(`**Choice menu${choice ? ` ${choice.text}` : ''}.**`)
        continue
      }

      const effect = stateChange(statement)
      if (effect) addUnique(changes, effect)
      const result = outcome(statement)
      if (result) body.push(`**Outcome:** ${result}`)
    }
  }

  // Item balls and other mechanical scripts disappear naturally: a scene only
  // earns a place in this document when it contains authored words.
  if (dialogueCount === 0) {
    return {
      markdown: '',
      dialogueCount,
      warnings: graph.issues.map((issue) => issue.detail),
      title: sceneTitle(firstText, root)
    }
  }

  if (changes.length > 0) {
    body.push(`**State changes**\n\n${changes.map((change) => `- ${change}`).join('\n')}`)
  }

  return {
    markdown: body.join('\n\n').trim(),
    dialogueCount,
    warnings: graph.issues.map((issue) => issue.detail),
    title: sceneTitle(firstText, root)
  }
}

function collectRoots(
  rom: RomImage,
  descriptor: MapDescriptor,
  resolver: ScriptLabelResolver | undefined
): readonly StoryRoot[] {
  const namedVariable = (id: number): string => resolver?.variable?.(id) ?? variableName(id)
  const namedFlag = (id: number): string => resolver?.flag?.(id) ?? flagName(id)
  const roots = new Map<number, MutableStoryRoot>()
  const space = new GbaAddressSpace(rom.size)

  const add = (
    pointer: number,
    kind: StoryRootKind,
    rank: number,
    origin: string,
    condition?: string
  ): void => {
    if (pointer === GBA_NULL_POINTER || !space.isValidPointer(pointer)) return
    const existing = roots.get(pointer)
    if (existing) {
      addUnique(existing.origins, origin)
      if (condition) addUnique(existing.conditions, condition)
      existing.rank = Math.min(existing.rank, rank)
      return
    }
    roots.set(pointer, {
      pointer,
      kind,
      rank,
      origins: [origin],
      conditions: condition ? [condition] : []
    })
  }

  const scripts = readMapScripts(rom, descriptor.header)
  for (const entry of scripts.entries) {
    if (isConditionalScriptType(entry.type)) {
      for (const condition of entry.conditions) {
        // Corrupt or unterminated condition tables tend to become arbitrary
        // words and pointers. Only script-looking destinations become roots.
        add(
          condition.script,
          'map',
          0,
          entry.typeLabel,
          `${namedVariable(condition.variable)} equals ${condition.value}`
        )
      }
    } else if (entry.script !== null) {
      add(entry.script, 'map', 0, entry.typeLabel)
    }
  }

  const events = readMapEvents(rom, descriptor.header)
  for (const coord of events.coordEvents) {
    add(
      coord.script,
      'coord',
      1,
      `Step trigger near (${coord.x}, ${coord.y})`,
      `${namedVariable(coord.triggerVariable)} equals ${coord.comparisonValue}`
    )
  }
  for (const object of events.objects) {
    add(
      object.script,
      'object',
      2,
      `Conversation ${object.localId}`,
      object.flagId === 0 ? undefined : `${namedFlag(object.flagId)} is not set`
    )
  }
  for (const background of events.bgEvents) {
    if (background.type !== 'script') continue
    add(
      background.script,
      'background',
      3,
      `Background interaction near (${background.x}, ${background.y})`
    )
  }

  return [...roots.values()].sort((left, right) => left.rank - right.rank)
}

function groupLabel(summary: MapSummary): string {
  const label = summary.groupSymbol
    .replace(/^gMapGroup_/u, '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .trim()
  if (label.startsWith('Indoor ')) return 'Interior'
  if (label === 'Towns And Routes') return 'Overworld'
  return label
}

function mergeRoots(left: StoryRoot, right: StoryRoot): StoryRoot {
  return {
    ...left,
    origins: [...new Set([...left.origins, ...right.origins])],
    conditions: [...new Set([...left.conditions, ...right.conditions])]
  }
}

function attachTrigger(scene: SceneRendering, root: StoryRoot): string {
  const metadata: string[] = []
  if (root.origins.length > 0) metadata.push(`- Trigger: ${root.origins.join('; ')}`)
  for (const condition of root.conditions) metadata.push(`- Condition: ${condition}`)
  return [...metadata, '', scene.markdown].join('\n').trim()
}

/**
 * Authorship comparison deliberately ignores casing and layout. Hacks often
 * re-encode or lightly reflow stock text while moving it to another map; that
 * does not make the inherited writing newly authored.
 */
function inheritanceFingerprint(markdown: string): string {
  return markdown.normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/gu, '')
}

function narrativeMetadata(record: StorySceneRecord): string {
  const map = record.map
  return [
    `- Map: ${map.regionName || 'Unnamed map'} — ${groupLabel(map)} (${mapKeyToString(map.key)})`,
    attachTrigger(record.scene, record.root)
  ].join('\n')
}

function appendLocations(lines: string[], records: readonly StorySceneRecord[]): void {
  const byLocation = new Map<string, StorySceneRecord[]>()
  for (const record of records) {
    const location = record.map.regionName || `Map ${mapKeyToString(record.map.key)}`
    const group = byLocation.get(location) ?? []
    group.push(record)
    byLocation.set(location, group)
  }
  for (const [location, scenes] of byLocation) {
    lines.push(`## ${location}`, '')
    scenes.forEach((record, index) => {
      lines.push(`### Scene ${index + 1} — ${record.scene.title}`, '', narrativeMetadata(record), '')
    })
  }
}

function selectedMaps(
  maps: readonly MapSummary[],
  current: MapSummary,
  scope: StoryExportScope
): readonly MapSummary[] {
  if (scope === 'rom') return maps
  if (scope === 'location') {
    return maps.filter((map) => map.regionSectionId === current.regionSectionId)
  }
  return [current]
}

function documentTitle(current: MapSummary, scope: StoryExportScope): string {
  if (scope === 'rom') return 'Complete ROM Dialogue & Story'
  const name = current.regionName || `Map ${mapKeyToString(current.key)}`
  return scope === 'map' ? `${name} — Map Dialogue & Story` : `${name} — Dialogue & Story`
}

export function buildStoryDocument(
  rom: RomImage,
  profile: MapProfileDefinition,
  options: StoryExportOptions
): StoryDocument {
  const summaries = summarizeMaps(rom, profile)
  const current = summaries.maps.find(
    (map) => map.key.group === options.key.group && map.key.number === options.key.number
  )
  if (!current) {
    return {
      status: 'unavailable',
      reason: `Map ${mapKeyToString(options.key)} is not in this ROM.`,
      title: '',
      markdown: '',
      mapCount: 0,
      sceneCount: 0,
      dialogueCount: 0,
      warningCount: 0,
      authoredSceneCount: 0,
      inheritedSceneCount: 0,
      referenceUsed: options.baseline !== undefined
    }
  }

  const index = readMapIndex(rom, profile)
  const maps = selectedMaps(summaries.maps, current, options.scope)
  const title = documentTitle(current, options.scope)
  const lines: string[] = [
    `# ${title}`,
    '',
    '> Dialogue-first extraction from the ROM. Movement, sound, sprite bookkeeping, item balls, and duplicate triggers are omitted. Flags and persistent variables are retained as story conditions and state changes.',
    ''
  ]
  if (options.baseline) {
    lines.push(
      `> Compared with a clean Emerald reference. Inherited scenes are ${options.includeInherited ? 'included' : 'hidden'}; changed and original scenes remain.`,
      ''
    )
  }
  const counts: DocumentCounts = {
    scenes: 0,
    dialogue: 0,
    warnings: 0,
    authored: 0,
    inherited: 0
  }
  const records: StorySceneRecord[] = []
  const baselineIndex = options.baseline ? readMapIndex(options.baseline, profile) : null
  const inheritedContent = new Set<string>()
  if (options.baseline && baselineIndex) {
    // Global rather than map-local: a repurposed interior commonly carries a
    // stock bedroom, PC, clerk, or sign script from some other vanilla map.
    const baselineStdScripts = resolveStdScripts(options.baseline)
    for (const descriptor of baselineIndex.maps) {
      for (const root of collectRoots(options.baseline, descriptor, options.resolver)) {
        const scene = renderScene(options.baseline, root, options.resolver, baselineStdScripts)
        if (scene.dialogueCount > 0) {
          inheritedContent.add(inheritanceFingerprint(scene.markdown))
        }
      }
    }
  }

  const stdScripts = resolveStdScripts(rom)
  for (const map of maps) {
    const descriptor = index.get(map.key)
    if (!descriptor) continue

    const renderedScenes: { scene: SceneRendering; root: StoryRoot }[] = []
    const byContent = new Map<string, number>()
    for (const root of collectRoots(rom, descriptor, options.resolver)) {
      const scene = renderScene(rom, root, options.resolver, stdScripts)
      counts.warnings += scene.warnings.length
      if (scene.dialogueCount === 0) continue
      const existingIndex = byContent.get(scene.markdown)
      if (existingIndex !== undefined) {
        const existing = renderedScenes[existingIndex]
        renderedScenes[existingIndex] = { ...existing, root: mergeRoots(existing.root, root) }
        continue
      }
      byContent.set(scene.markdown, renderedScenes.length)
      renderedScenes.push({ scene, root })
    }

    const visibleScenes = renderedScenes.filter(({ scene }) => {
      const inherited = inheritedContent.has(inheritanceFingerprint(scene.markdown))
      if (inherited) counts.inherited += 1
      else counts.authored += 1
      if (inherited && options.includeInherited !== true) return false
      counts.scenes += 1
      counts.dialogue += scene.dialogueCount
      return true
    })
    if (visibleScenes.length === 0) continue

    for (const { scene, root } of visibleScenes) records.push({ map, scene, root })
  }

  if (options.scope === 'rom') {
    appendLocations(lines, records)
  } else {
    for (const map of maps) {
      const scenes = records.filter(
        (record) =>
          record.map.key.group === map.key.group && record.map.key.number === map.key.number
      )
      if (scenes.length === 0) continue
      const name = map.regionName || `Map ${mapKeyToString(map.key)}`
      lines.push(`## ${name} — ${groupLabel(map)} (${mapKeyToString(map.key)})`, '')
      scenes.forEach(({ scene, root }, sceneIndex) => {
        lines.push(
          `### Scene ${sceneIndex + 1} — ${scene.title}`,
          '',
          attachTrigger(scene, root),
          ''
        )
      })
    }
  }

  if (counts.warnings > 0) {
    lines.push(
      '## Extraction notes',
      '',
      `${counts.warnings} script-walk warning${counts.warnings === 1 ? '' : 's'} occurred. The document includes all dialogue that could be reached statically; computed or malformed branches may need manual review.`,
      ''
    )
  }

  return {
    status: 'ready',
    reason: '',
    title,
    markdown: lines.join('\n').trimEnd() + '\n',
    mapCount: maps.length,
    sceneCount: counts.scenes,
    dialogueCount: counts.dialogue,
    warningCount: counts.warnings,
    authoredSceneCount: counts.authored,
    inheritedSceneCount: counts.inherited,
    referenceUsed: options.baseline !== undefined
  }
}
