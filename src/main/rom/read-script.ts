import type { ScriptBlockCommandsView, ScriptNameTables, ScriptView } from '@gen3/contracts'
import { GbaAddressSpace, type RomImage } from '@gen3/rom-core'
import {
  isPointerDomain,
  renderScript,
  resolveStdScripts,
  walkScriptGraph,
  FLAG_NAMES,
  SPECIAL_NAME_MAP,
  VARIABLE_NAMES,
  type RenderedScript,
  type ScriptGraph,
  type ScriptLabelResolver
} from '@gen3/rom-scripts'
import {
  applyConfiguredTableExtents,
  resolveAnchoredOffsets,
  type TableProfileDefinition
} from '@gen3/rom-tables'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import type { MapProfileDefinition } from '@gen3/rom-maps'
import { collectClaimedSpans } from './claimed-spans'
import { collectScriptOperandOffsets } from './script-operands'
import { collectMapScriptRoots } from './script-roots'
import type { TextEditOptions } from './script-text-edit'
import type { RomDocumentSession } from './document-sessions'
import {
  buildScriptEntityIdentifiers,
  buildScriptLabelResolver,
  type ScriptEntityIdentifiers
} from './script-labels'

/**
 * Reading one script for the renderer.
 *
 * The composition point: `rom-scripts` decodes and projects, `rom-tables`
 * supplies names, and neither knows about the other. What crosses to the
 * renderer is labels and text — never an offset it could act on. Block
 * addresses travel as display metadata only, which is why a rendered argument
 * carries a `blockLabel` rather than a target offset.
 *
 * Nothing here writes. A script that cannot be decoded comes back as
 * `unavailable` with the reason, because a reader reports.
 */

/**
 * Name lookups are rebuilt per ROM, not per script.
 *
 * Reading the item, species, move and trainer tables is a full pass each, and
 * a map's worth of scripts would otherwise pay for it once per NPC. Keyed on
 * the session's current image, so applying a change invalidates it — a stale
 * resolver would show names from before the edit.
 */
const resolvers = new WeakMap<object, ScriptLabelResolver>()
const entityIdentifiers = new WeakMap<object, ScriptEntityIdentifiers>()

/** A project's own names win; a vanilla name is what's left when it has none. */
function mergedNames(
  vanilla: ReadonlyMap<number, string>,
  overrides: ReadonlyMap<number, string>
): ReadonlyMap<number, string> {
  return overrides.size === 0 ? vanilla : new Map([...vanilla, ...overrides])
}

/**
 * Typeable entity identifiers (`ITEM_ORAN_BERRY`), synthesized once per
 * image from the same table reads the display resolver uses. Cached like
 * `resolverFor` and for the same reason: four full table passes per NPC
 * would be paid on every script read otherwise.
 */
export function entityIdentifiersFor(
  session: RomDocumentSession,
  tableProfile: TableProfileDefinition | null
): ScriptEntityIdentifiers {
  const image = session.image
  const cached = entityIdentifiers.get(image)
  if (cached !== undefined) return cached

  const built = buildScriptEntityIdentifiers(
    image,
    tableProfile === null ? null : resolvedProfileFor(image, tableProfile),
    mergedNames(SPECIAL_NAME_MAP, session.projectSidecar.specials)
  )
  entityIdentifiers.set(image, built)
  return built
}

/**
 * Name→id tables for Script Creator's symbolic name input. Flags and
 * variables are the registry-plus-sidecar merge inverted, exactly as
 * `resolverFor` resolves them for display; items/species/moves/trainers/
 * specials are the synthesized identifiers (`entityIdentifiersFor`), so a
 * name only ever types back to the id whose display it came from.
 */
export function readScriptNameTablesForSession(
  session: RomDocumentSession,
  tableProfile: TableProfileDefinition | null
): ScriptNameTables {
  const sidecar = session.projectSidecar
  const flags = mergedNames(FLAG_NAMES, sidecar.flags)
  const variables = mergedNames(VARIABLE_NAMES, sidecar.variables)
  const entities = entityIdentifiersFor(session, tableProfile)
  return {
    flags: Object.fromEntries([...flags].map(([id, name]) => [name, id])),
    variables: Object.fromEntries([...variables].map(([id, name]) => [name, id])),
    items: entities.items.byName,
    species: entities.species.byName,
    moves: entities.moves.byName,
    trainers: entities.trainers.byName,
    specials: entities.specials.byName
  }
}

function resolverFor(
  session: RomDocumentSession,
  tableProfile: TableProfileDefinition | null
): ScriptLabelResolver {
  const image = session.image
  const cached = resolvers.get(image)
  if (cached !== undefined) return cached

  // Flags, variables and specials have no ROM table behind them at all — a
  // registry plus this project's own overrides is the whole answer, and
  // neither needs `tableProfile` to exist. Only item/species/move/trainer/
  // song do, which is why those used to gate this entire function on it.
  const sidecar = session.projectSidecar
  const names = {
    flags: mergedNames(FLAG_NAMES, sidecar.flags),
    variables: mergedNames(VARIABLE_NAMES, sidecar.variables),
    specials: mergedNames(SPECIAL_NAME_MAP, sidecar.specials)
  }

  const resolver: ScriptLabelResolver =
    tableProfile === null
      ? {
          flag: (id) => names.flags.get(id) ?? null,
          variable: (id) => names.variables.get(id) ?? null,
          special: (id) => names.specials.get(id) ?? null
        }
      : buildScriptLabelResolver(image, resolvedProfileFor(image, tableProfile), names)

  resolvers.set(image, resolver)
  return resolver
}

/**
 * The same two rewrites `resolveTableDefinition` (register-studio-handlers)
 * applies before any other editor reads a table: follow anchors to where
 * this ROM actually keeps each table, then apply the configured extent
 * overrides that measure where an *expanded* table really ends. Without
 * the second step, a hack built on an expansion patch (more species, more
 * items) shows its new entries everywhere else in the app but the script
 * lane caps names and identifiers at the vanilla counts.
 */
function resolvedProfileFor(
  image: RomDocumentSession['image'],
  tableProfile: TableProfileDefinition
): TableProfileDefinition {
  const anchored = tableProfile.anchors
    ? resolveAnchoredOffsets(image, tableProfile, tableProfile.anchors).value
    : tableProfile
  return applyConfiguredTableExtents(image, anchored).value
}

/** Called after a project name changes, so the next read picks it up. */
export function invalidateResolver(session: RomDocumentSession): void {
  resolvers.delete(session.image)
  // Specials' identifiers merge the sidecar too, so a rename invalidates both.
  entityIdentifiers.delete(session.image)
}

/**
 * A resolver whose answers are the *typeable identifiers*, for the source
 * serializer — only names that uniquely invert are ever returned, so a
 * `source` line never carries a name the parser would refuse or, worse,
 * resolve to a different id than it displayed from.
 */
function sourceResolverFor(
  session: RomDocumentSession,
  tableProfile: TableProfileDefinition | null
): ScriptLabelResolver {
  const entities = entityIdentifiersFor(session, tableProfile)
  return {
    item: (id) => entities.items.byId.get(id) ?? null,
    species: (id) => entities.species.byId.get(id) ?? null,
    move: (id) => entities.moves.byId.get(id) ?? null,
    trainer: (id) => entities.trainers.byId.get(id) ?? null,
    special: (id) => entities.specials.byId.get(id) ?? null
  }
}

function toView(
  rendered: RenderedScript,
  issues: readonly string[],
  coverage: {
    level: string
    pendingStdCalls: number
    unresolvableBranches: number
    decodeFailures: number
  }
): ScriptView {
  return {
    status: 'ready',
    reason: '',
    entryLabel: rendered.entryLabel,
    blocks: rendered.blocks.map((block) => ({
      label: block.label,
      address: block.offset,
      byteLength: block.length,
      knownInbound: block.knownInbound,
      statements: block.statements.map((statement) => ({
        id: statement.id,
        mnemonic: statement.mnemonic,
        idiom: statement.idiom?.id ?? null,
        commandCount: statement.commandSpan.length,
        source: statement.source,
        args: statement.args.map((argument) => ({
          key: argument.key,
          domain: argument.domain,
          value: argument.value,
          text: argument.text,
          resolved: argument.resolved,
          // Resolved against the labels of this graph, so the view can link
          // one block to another without ever seeing an address.
          blockLabel:
            argument.blockId === undefined
              ? null
              : (rendered.blocks.find((entry) => entry.id === argument.blockId)?.label ?? null),
          commandOffset: argument.commandOffset,
          operandKey: argument.operandKey
        }))
      }))
    })),
    coverage,
    issues: [...issues]
  }
}

function unavailable(reason: string): ScriptView {
  return {
    status: 'unavailable',
    reason,
    entryLabel: null,
    blocks: [],
    coverage: {
      level: 'partial',
      pendingStdCalls: 0,
      unresolvableBranches: 0,
      decodeFailures: 0
    },
    issues: []
  }
}

export function readScriptForSession(
  session: RomDocumentSession,
  pointer: number,
  tableProfile: TableProfileDefinition | null
): ScriptView {
  const image = session.image
  const space = new GbaAddressSpace(image.size)

  if (space.isNullPointer(pointer)) return unavailable('This event runs no script.')
  if (!space.isValidPointer(pointer)) {
    return unavailable(`0x${(pointer >>> 0).toString(16).toUpperCase()} does not address this ROM.`)
  }

  const graph = walkScriptGraph(image, [{ pointer, source: { kind: 'manual' } }], {
    stdScripts: resolveStdScripts(image)
  })
  if (graph.blocks.size === 0) {
    const first = graph.issues[0]?.detail
    return unavailable(first ?? 'Nothing here decodes as a script.')
  }

  // Full text crosses the bridge; the view decides how much of it to show.
  // Truncating here would make the expanded reading surface impossible without
  // a second round trip, and a script's dialogue is bytes, not megabytes.
  const rendered = renderScript(image, graph, {
    resolver: resolverFor(session, tableProfile),
    sourceResolver: sourceResolverFor(session, tableProfile),
    textLimit: 0
  })

  return toView(
    rendered,
    graph.issues.map((issue) => issue.detail),
    {
      level: graph.coverage.level,
      pendingStdCalls: graph.coverage.pendingStdCalls,
      unresolvableBranches: graph.coverage.unresolvableBranches,
      decodeFailures: graph.coverage.decodeFailures
    }
  )
}

function unavailableBlockCommands(reason: string): ScriptBlockCommandsView {
  return {
    status: 'unavailable',
    reason,
    byteLength: 0,
    eligible: false,
    ineligibleReason: null,
    resizeEligible: false,
    resizeIneligibleReason: null,
    commands: []
  }
}

/**
 * The raw, un-collapsed commands behind one block — what a same-length
 * structural recompile edits.
 *
 * Deliberately un-projected: no idiom recognition, no name resolution. This
 * editor works in the same raw hex the ordinary viewer already falls back to
 * for anything unresolved, so there is no reverse name→id lookup to get
 * wrong, and no idiom-vs-raw ambiguity about which command a written value
 * lands on.
 */
export function readScriptBlockCommandsForSession(
  session: RomDocumentSession,
  pointer: number,
  blockOffset: number
): ScriptBlockCommandsView {
  const image = session.image
  const space = new GbaAddressSpace(image.size)
  if (!space.isValidPointer(pointer)) {
    return unavailableBlockCommands(
      `0x${(pointer >>> 0).toString(16).toUpperCase()} does not address this ROM.`
    )
  }

  const graph = walkScriptGraph(image, [{ pointer, source: { kind: 'manual' } }], {
    stdScripts: resolveStdScripts(image)
  })
  const block = [...graph.blocks.values()].find((entry) => entry.offset === blockOffset)
  if (!block)
    return unavailableBlockCommands(`No block at 0x${blockOffset.toString(16)} in this script.`)

  // Eligible only when nothing in the block would be refused by `buildCommand`
  // if typed back — computed here so the UI can explain why before anyone
  // opens the editor, not just when a preview fails.
  const pointerCommand = block.commands.find((command) =>
    command.operands.some((operand) => isPointerDomain(operand.domain))
  )
  const ineligibleReason =
    pointerCommand !== undefined
      ? `${pointerCommand.mnemonic} carries a pointer operand — structural editing of pointer-carrying blocks isn't supported yet.`
      : null

  // A hint, not a promise: this only knows what the *local* graph shows.
  // A block that's fine here can still be refused at Preview time — by a
  // cross-script fallthrough or an undeclared referrer neither the local
  // graph nor this cheap check can see (`discoverInteriorBlockOwner`,
  // `script-structural-edit.ts`). But a same-length edit needs no ownership
  // check at all, so a fallthrough-reached block is never ineligible here.
  const isStartingBlock = graph.entryPoints.some((entry) => entry.blockId === block.id)
  const locallyFallsThrough = graph.edges.some(
    (edge) => edge.to === block.id && edge.kind === 'fallthrough'
  )
  const resizeIneligibleReason =
    !isStartingBlock && locallyFallsThrough
      ? "This block is reached by falling through from the block before it. Growing or shrinking it isn't supported — there is no pointer there to repoint."
      : null

  return {
    status: 'ready',
    reason: '',
    byteLength: block.length,
    eligible: ineligibleReason === null,
    ineligibleReason,
    resizeEligible: resizeIneligibleReason === null,
    resizeIneligibleReason,
    commands: block.commands.map((command) => ({
      mnemonic: command.mnemonic,
      operands: command.operands.map((operand) => operand.value)
    }))
  }
}

/**
 * Everything a text edit needs to know about the rest of the ROM.
 *
 * Claims and script operand offsets each cost a full pass, so they are built
 * once per image and thrown away the moment one is applied — the next edit is
 * planned against the ROM as it now is, not as it was.
 */
/**
 * Exactly the options a text edit takes, so a caller cannot assemble a partial
 * one.
 *
 * It was a plain bag of four fields and the handler forwarded two of them,
 * silently rebuilding a sixteen-million-position scan on every preview. Typing
 * the context *as* the options removes the chance to do that again — the
 * handler passes the whole object or it does not compile.
 */
export type TextEditContext = Required<
  Pick<TextEditOptions, 'claimed' | 'scriptOperandOffsets' | 'pointerScan' | 'survey'>
> &
  Pick<TextEditOptions, 'minOffset'>

const editContexts = new WeakMap<object, TextEditContext>()

export function textEditContextFor(
  session: RomDocumentSession,
  mapProfile: MapProfileDefinition,
  tableProfile: TableProfileDefinition,
  /**
   * The image to describe, when it is not the session's own.
   *
   * An operation that writes two structures — both halves of a map join, say —
   * has to plan the second against the first one's result, or the allocator
   * offers the same free run twice. The session's own sidecar still supplies
   * the floor and the released spans; only the bytes differ.
   */
  against?: RomImage
): TextEditContext {
  const image = against ?? session.image
  // The floor is applied on the way out rather than cached with the rest. The
  // scan and the survey are derived from the image and are what the WeakMap
  // exists to avoid rebuilding; the floor is a project setting that can change
  // while the image does not, and baking it in would leave a stale one in force
  // until the next edit.
  const minOffset = session.projectSidecar.allocationFloor ?? undefined
  const cached = editContexts.get(image)
  if (cached !== undefined) return { ...cached, minOffset }

  const claimed = collectClaimedSpans(image, { mapProfile, tableProfile }).claims
  const pointerScan = RomPointerScan.of(image)

  // Spans earlier edits abandoned, offered back only if nothing points into
  // them *now*. The list is a memory of what was moved; whether the bytes are
  // still dead is a question about the image in front of us, and a hack that
  // has since pointed something at that room must keep it.
  //
  // Referrers *inside* the span do not count, and missing that made the whole
  // feature report zero. An abandoned map group block still contains the old
  // `gMapGroups`, whose 34 entries point at the old arrays beside them — a
  // structure pointing at itself is not something keeping it alive, it is the
  // corpse. Only a pointer from outside means the room is still in use.
  // A word landing in a 2 KB span at an offset four cannot produce is not a
  // reference to it. The two that block a stock Emerald's abandoned map group
  // block are 0xD4C and 0xD6E, both naming unaligned bytes inside it, and both
  // are pairs of Thumb instructions being read as one word. `map-create` states
  // the same rule for the same span; this is that rule, applied to any span.
  const released = session.projectSidecar.releasedSpans.filter((span) => {
    const end = span.start + span.length
    return pointerScan
      .referrersInto({ start: span.start, length: span.length })
      .matches.filter((match) => (match.targetOffset - span.start) % 4 === 0)
      .every((match) => match.offset >= span.start && match.offset < end)
  })

  const context: TextEditContext = {
    claimed,
    scriptOperandOffsets: collectScriptOperandOffsets(image, { mapProfile }).offsets,
    pointerScan,
    survey: surveyFreeSpace(image, {
      claims: claimed,
      fillByte: 0xff,
      pointerScan,
      released: released.map((span) => ({ start: span.start, length: span.length }))
    })
  }
  editContexts.set(image, context)
  return { ...context, minOffset }
}

/**
 * Every script the map data reaches, walked together in one graph.
 *
 * What an interior block's resize needs that a starting block's never did:
 * `RomPointerScan` can only ever find a *stored* pointer value, and a
 * fallthrough predecessor has none — the bytes just continue, by
 * construction (`walkScriptGraph`'s fallthrough edges always carry
 * `targetPointer: null`). This graph's `edges` are the only way to see that
 * kind of predecessor at all, local to the current script or anywhere else
 * in the corpus. Same lifetime contract as `textEditContextFor` — thrown
 * away the moment the image changes, rebuilt lazily on next use.
 */
const corpusGraphs = new WeakMap<object, ScriptGraph>()

export function corpusScriptGraphFor(
  session: RomDocumentSession,
  mapProfile: MapProfileDefinition
): ScriptGraph {
  const image = session.image
  const cached = corpusGraphs.get(image)
  if (cached !== undefined) return cached

  const graph = walkScriptGraph(image, collectMapScriptRoots(image, mapProfile), {
    maxBlocks: 65536,
    stdScripts: resolveStdScripts(image)
  })
  corpusGraphs.set(image, graph)
  return graph
}
