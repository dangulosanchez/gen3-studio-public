import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import type {
  ClaimedSpan,
  DeclaredReference,
  FreeSpaceReport,
  RomPointerScan
} from '@gen3/rom-alloc'
import {
  buildCommandSequence,
  commandSequenceMatches,
  encodeCommands,
  OPERAND_WIDTHS,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptBlockRecord,
  type ScriptCommand,
  type ScriptCommandSpec,
  type ScriptEdge,
  type ScriptGraph
} from '@gen3/rom-scripts'
import { isPayloadRefusal, planOwnedPayload } from './owned-payload'

/**
 * Changing the *shape* of one block — which commands it holds, in what
 * order, and (for a script's own starting block) how many bytes it takes.
 *
 * The prerequisite named before the script creator: authoring a script from
 * nothing needs allocation and a much bigger surface, but reshaping a block
 * that already exists mostly doesn't — `encodeCommands` already serializes
 * an arbitrary command list from pure data (`packages/rom-scripts/src/
 * commands/encoder.ts`), corpus-proven; what was missing was turning typed
 * input into commands (`buildCommand`) and the write-and-verify wiring
 * around it.
 *
 * Two write strategies, chosen by whether the new commands still add up to
 * the block's original byte length:
 *
 * - **Same length.** Rewrite the bytes in place. No allocation, no
 *   repointing, and no question of who else reaches this block, because
 *   nothing about its address changes. Works on *any* block — the script's
 *   own start or one reached from partway through another.
 * - **A different length.** This needs `context` (allocator survey, claimed
 *   spans, a pointer scan) and works on a script's own *starting* block or
 *   an *interior* one — the two differ only in how the one owner allowed to
 *   move it is discovered. `ScriptGraph.knownInbound` is explicit that a
 *   block has no single owner in general (a `goto`, a `call`, or a
 *   fallthrough from the preceding block not terminating can all converge
 *   on the same address). A starting block's owner is a field in event or
 *   table data outside any script graph, found by `RomPointerScan` alone.
 *   An interior block's owner has to be found in the *graph itself* —
 *   `discoverInteriorBlockOwner` below — because the graph is the only
 *   place a fallthrough predecessor is visible at all: it has no stored
 *   pointer for a scan to find, by construction. A fallthrough-only
 *   predecessor is refused by name rather than attempted — fixing it up
 *   would mean making the fallthrough explicit, which grows the
 *   predecessor too, a resize of a *different* block this doesn't do.
 *   Either way, relocating only ever means repointing the one owner found,
 *   exactly the shape `owned-payload.ts` already solves for text and
 *   grids — both paths delegate to it rather than reimplementing
 *   allocate/repoint/verify a second time.
 *
 * Scope, same boundary `buildCommand` itself draws: refuses a block whose
 * proposed commands include a pointer-domain operand. Not a guess — a
 * `ChangeSet` that changed the graph's shape without the walker agreeing it
 * still makes sense would be exactly the kind of quiet corruption this
 * project's write model refuses to risk.
 *
 * One more shape rule, found by testing against the real corpus rather than
 * reasoned out in advance: a block is a run of commands the walker decodes
 * until one of them doesn't continue (`ControlFlowSemantics.continues ===
 * false` — a `return`, an `end`, a `gotostd`, ...). Moving such a command out
 * of last place doesn't just reorder text, it moves *where the walker stops
 * decoding this block* — the tail becomes unreached, orphaned bytes instead
 * of commands. Refused explicitly, by position, rather than left for the
 * generic candidate-verification refusal to catch after the fact.
 */

export interface ScriptBlockRecompileRequest {
  readonly scriptPointer: GbaPointer
  /** Identifies the block — its own start offset, from the current graph. */
  readonly blockOffset: RomOffset
  readonly commands: readonly ScriptCommandSpec[]
}

/**
 * Needed only when the new commands don't add up to the block's original
 * length. A same-length recompile never touches this — nothing about the
 * block's address changes, so there is nothing to survey or repoint.
 *
 * `corpusGraph` is needed only for an *interior* block — the merged graph
 * of every map-derived script root, the one place a fallthrough or a
 * cross-script goto/call into an arbitrary address is visible at all.
 * Absent for a starting-block resize, which never needs it.
 */
export interface ScriptBlockRecompileContext {
  readonly claimed: readonly ClaimedSpan[]
  readonly pointerScan: RomPointerScan
  readonly survey: FreeSpaceReport
  readonly corpusGraph?: ScriptGraph
}

export interface ScriptBlockRecompilePlan {
  readonly changeSet: ChangeSet
  /** The block as re-decoded from the candidate, proving the write took. */
  readonly observed: ScriptBlockRecord
  readonly strategy: 'in-place' | 'relocated'
  /** Where this block lives after the edit — unchanged unless it relocated. */
  readonly pointer: GbaPointer
}

function findBlock(graph: ScriptGraph, blockOffset: RomOffset): ScriptBlockRecord | null {
  for (const block of graph.blocks.values()) {
    if (block.offset === blockOffset) return block
  }
  return null
}

/** Validates, writes, and verifies a whole block's command list in one `ChangeSet`. */
export function planScriptBlockRecompile(
  rom: RomImage,
  request: ScriptBlockRecompileRequest,
  context?: ScriptBlockRecompileContext
): ScriptBlockRecompilePlan {
  const stdScripts = resolveStdScripts(rom)
  const graph = walkScriptGraph(
    rom,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    { stdScripts }
  )

  const block = findBlock(graph, request.blockOffset)
  if (!block) {
    throw new Error(
      `No block at 0x${request.blockOffset.toString(16).toUpperCase()} in this script.`
    )
  }

  if (request.commands.length === 0) {
    throw new Error('A block needs at least one command — this would leave it empty.')
  }

  const sequence = buildCommandSequence(request.commands)
  if (!sequence.ok) throw new Error(sequence.detail)
  const built = sequence.commands

  const encoded = encodeCommands(built)

  if (encoded.length === block.length) {
    return recompileInPlace(rom, request, block, built, encoded)
  }

  return resizeBlock(rom, request, graph, block, built, encoded, context)
}

function recompileInPlace(
  rom: RomImage,
  request: ScriptBlockRecompileRequest,
  block: ScriptBlockRecord,
  built: readonly ScriptCommand[],
  encoded: Uint8Array
): ScriptBlockRecompilePlan {
  const builder = new ChangeSetBuilder(
    rom,
    `Recompile block at 0x${block.offset.toString(16).toUpperCase()} (${built.length} command${built.length === 1 ? '' : 's'})`
  )
  builder.patch(block.offset, encoded, 'block commands')
  const changeSet = builder.build()
  const candidate = applyChangeSet(rom, changeSet)

  const candidateGraph = walkScriptGraph(
    candidate,
    [{ pointer: request.scriptPointer, source: { kind: 'manual' } }],
    { stdScripts: resolveStdScripts(candidate) }
  )
  const observed = findBlock(candidateGraph, request.blockOffset)
  if (observed === null || !commandSequenceMatches(observed.commands, built)) {
    throw new Error(
      `Candidate verification failed while rereading the block at 0x${block.offset.toString(16).toUpperCase()}.`
    )
  }

  return { changeSet, observed, strategy: 'in-place', pointer: request.scriptPointer }
}

/**
 * Grows or shrinks a script's starting block, or an interior one — the two
 * differ only in how the *one* owner allowed to move it is found.
 *
 * A starting block's owner is a field in event or table data outside any
 * script graph, so `RomPointerScan.referrersTo` — a scan for every ROM
 * offset holding this exact pointer value — is the only tool that can find
 * it, and it doubles as the convergence safety net for free: a `goto`
 * elsewhere holding the same pointer value shows up as a second match, and
 * `planOwnedPayload` refuses rather than silently repointing one of two
 * things that name this block.
 *
 * An interior block's owner instead has to come from `discoverInteriorBlockOwner`
 * — the graph is the only place a fallthrough predecessor is visible at
 * all, since it has no stored pointer for any scan to find.
 */
function resizeBlock(
  rom: RomImage,
  request: ScriptBlockRecompileRequest,
  graph: ScriptGraph,
  block: ScriptBlockRecord,
  built: readonly ScriptCommand[],
  encoded: Uint8Array,
  context: ScriptBlockRecompileContext | undefined
): ScriptBlockRecompilePlan {
  if (!context) {
    throw new Error(
      `This block is ${block.length} bytes; these commands would take ${encoded.length}. Growing or shrinking a script needs allocator context to find room and know what to repoint.`
    )
  }

  const isStartingBlock = graph.entryPoints.some((entry) => entry.blockId === block.id)
  if (isStartingBlock) {
    const { matches } = context.pointerScan.referrersTo(request.scriptPointer)
    const owners: DeclaredReference[] = matches.map((match) => ({
      offset: match.offset,
      describedBy: `pointer at 0x${match.offset.toString(16).toUpperCase()}`
    }))
    return relocateOwnedBlock(rom, block, built, encoded, owners, context)
  }

  if (!context.corpusGraph) {
    throw new Error(
      `This block is ${block.length} bytes; these commands would take ${encoded.length}. Growing or shrinking a block reached from partway through another script needs a corpus-wide script graph, to check whether anything falls through into it.`
    )
  }

  const outcome = discoverInteriorBlockOwner(
    rom,
    graph,
    block,
    context.pointerScan,
    context.corpusGraph
  )
  if ('refusal' in outcome) {
    throw new Error(
      `This block is ${block.length} bytes; these commands would take ${encoded.length}. ${outcome.refusal.detail}`
    )
  }

  return relocateOwnedBlock(rom, block, built, encoded, [outcome.owner], context)
}

export type InteriorOwnerRefusalReason = 'fallthrough-only' | 'shared' | 'none-found' | 'undeclared'

interface InteriorOwnerRefusal {
  readonly reason: InteriorOwnerRefusalReason
  readonly detail: string
}

type InteriorOwnerOutcome =
  { readonly owner: DeclaredReference } | { readonly refusal: InteriorOwnerRefusal }

/** Edge kinds this function knows how to repoint — a real, patchable branch operand. */
const REPOINTABLE_EDGE_KINDS: ReadonlySet<ScriptEdge['kind']> = new Set([
  'goto',
  'call',
  'conditional'
])

/**
 * Finds the one thing allowed to name an interior block's new address, or
 * refuses and says which of four ways this isn't safe.
 *
 * Three sources are merged, because none alone is enough: `graph.edges` (this
 * script's own walk) sees a local predecessor and, critically, whether one of
 * them is a fallthrough — the one case `RomPointerScan` structurally cannot
 * see, since a fallthrough edge has no stored pointer value at all
 * (`targetPointer: null` by construction). `corpusGraph.edges` (every
 * map-derived script walked together) extends both of those checks past
 * this one script, catching a `goto` or a fallthrough belonging to some
 * other NPC's script entirely. `scan.referrersTo` is the ROM-wide net for
 * anything holding this exact address that neither graph resolved to an
 * edge — an undeclared referrer, refused rather than silently trusted.
 *
 * Exported for direct testing: the production caller (`resizeBlock`) only
 * ever passes a single-root local `graph`, under which a block boundary
 * with *only* a fallthrough edge and nothing else naming it is vanishingly
 * rare to construct honestly (a fallthrough target has to already be a
 * recognized block for some other reason, or `findBlock` would have
 * refused before this function is ever reached) — the defensive branches
 * below are exercised directly, with hand-built multi-root graphs, rather
 * than fought into existence through a realistic single ROM fixture.
 */
export function discoverInteriorBlockOwner(
  rom: RomImage,
  graph: ScriptGraph,
  block: ScriptBlockRecord,
  scan: RomPointerScan,
  corpusGraph: ScriptGraph
): InteriorOwnerOutcome {
  const space = new GbaAddressSpace(rom.size)
  const declared = new Map<RomOffset, DeclaredReference>()
  let fallsThrough = false
  let unresolvedEdgeKind: ScriptEdge['kind'] | null = null

  const scanEdges = (sourceGraph: ScriptGraph, targetBlockId: ScriptBlockRecord['id']): void => {
    for (const edge of sourceGraph.edges) {
      if (edge.to !== targetBlockId) continue
      if (edge.kind === 'fallthrough') {
        fallsThrough = true
        continue
      }
      if (!REPOINTABLE_EDGE_KINDS.has(edge.kind)) {
        unresolvedEdgeKind = edge.kind
        continue
      }
      const offset = operandStorageOffset(sourceGraph, edge)
      if (offset === null) continue
      declared.set(offset, {
        offset,
        describedBy: `${edge.kind} at 0x${edge.viaOffset.toString(16).toUpperCase()}`
      })
    }
  }

  scanEdges(graph, block.id)

  const corpusBlock = [...corpusGraph.blocks.values()].find(
    (entry) => entry.offset === block.offset
  )
  if (corpusBlock !== undefined) scanEdges(corpusGraph, corpusBlock.id)

  const { matches } = scan.referrersTo(space.toPointer(block.offset))
  const undeclared = matches.filter((match) => !declared.has(match.offset))

  if (
    fallsThrough &&
    declared.size === 0 &&
    undeclared.length === 0 &&
    unresolvedEdgeKind === null
  ) {
    return {
      refusal: {
        reason: 'fallthrough-only',
        detail:
          'This block is reached only by falling through from the block before it — there is no pointer there to repoint. Fixing that up would mean making the fallthrough explicit, which grows that earlier block too; not supported yet.'
      }
    }
  }
  if (fallsThrough) {
    return {
      refusal: {
        reason: 'shared',
        detail:
          'This block both falls through from the block before it and is also pointed at directly. Changing it changes more than one thing that reaches it.'
      }
    }
  }
  if (unresolvedEdgeKind !== null) {
    return {
      refusal: {
        reason: 'undeclared',
        detail: `This block is reached by a "${unresolvedEdgeKind}" edge this doesn't know how to repoint.`
      }
    }
  }
  if (undeclared.length > 0) {
    return {
      refusal: {
        reason: 'undeclared',
        detail: `Something points at this block's address that neither script graph resolved to a known branch — 0x${undeclared[0]!.offset.toString(16).toUpperCase()}. Changing it could leave that reference dangling.`
      }
    }
  }
  if (declared.size === 0) {
    return {
      refusal: {
        reason: 'none-found',
        detail:
          "Nothing found reaches this block's address, which usually means it isn't really reachable."
      }
    }
  }
  if (declared.size > 1) {
    return {
      refusal: {
        reason: 'shared',
        detail: `${declared.size} places reach this block. Changing it changes all of them.`
      }
    }
  }

  return { owner: [...declared.values()][0]! }
}

/** The byte offset of a branch edge's own operand — where its pointer is stored, not the opcode. */
function operandStorageOffset(sourceGraph: ScriptGraph, edge: ScriptEdge): RomOffset | null {
  const sourceBlock = sourceGraph.blocks.get(edge.from)
  const command = sourceBlock?.commands.find((candidate) => candidate.offset === edge.viaOffset)
  if (command === undefined) return null

  const targetKey = command.controlFlow.targetOperand
  if (targetKey === undefined) return null

  let at = command.offset + 1
  for (const operand of command.operands) {
    if (operand.key === targetKey) return at
    at += OPERAND_WIDTHS[operand.storage]
  }
  return null
}

/**
 * The shared allocate/write/patch-owner/verify machinery both a starting
 * block and an interior one use once their one owner is known — the actual
 * relocation work, reused wholesale from `owned-payload.ts` either way.
 */
function relocateOwnedBlock(
  rom: RomImage,
  block: ScriptBlockRecord,
  built: readonly ScriptCommand[],
  encoded: Uint8Array,
  owners: readonly DeclaredReference[],
  context: ScriptBlockRecompileContext
): ScriptBlockRecompilePlan {
  const space = new GbaAddressSpace(rom.size)
  const consumer = { id: 'script-block', describedBy: 'this block' }
  const outcome = planOwnedPayload<readonly ScriptCommand[]>(
    rom,
    {
      source: { start: block.offset, length: block.length },
      payload: encoded,
      owners,
      impact: { consumers: [consumer], requestedConsumer: consumer, policy: 'exclusive' },
      decode: (candidate, at) => {
        const candidateGraph = walkScriptGraph(
          candidate,
          [{ pointer: space.toPointer(at), source: { kind: 'manual' } }],
          { stdScripts: resolveStdScripts(candidate) }
        )
        const decodedBlock = findBlock(candidateGraph, at)
        if (decodedBlock === null) {
          throw new Error('the ordinary reader could not find a block at the new address')
        }
        return decodedBlock.commands
      },
      intended: built,
      differences: (intended, observed) =>
        commandSequenceMatches(observed, intended)
          ? []
          : ['the recompiled block did not decode back to the intended commands'],
      describedBy: `script block at 0x${block.offset.toString(16).toUpperCase()}`
    },
    { claimed: context.claimed, pointerScan: context.pointerScan, survey: context.survey }
  )

  if (isPayloadRefusal(outcome)) {
    throw new Error(outcome.refusal.detail)
  }

  const { plan } = outcome
  const pointer = space.toPointer(plan.destination.start)

  // planOwnedPayload's own `decode` only needed the command list to verify
  // the write; this re-walks once more for the full `ScriptBlockRecord`
  // this function promises its own callers.
  const finalCandidate = applyChangeSet(rom, plan.changeSet)
  const finalGraph = walkScriptGraph(finalCandidate, [{ pointer, source: { kind: 'manual' } }], {
    stdScripts: resolveStdScripts(finalCandidate)
  })
  const observed = findBlock(finalGraph, plan.destination.start)
  if (observed === null) {
    throw new Error('Candidate verification failed while rereading the resized block.')
  }

  return { changeSet: plan.changeSet, observed, strategy: plan.strategy, pointer }
}
