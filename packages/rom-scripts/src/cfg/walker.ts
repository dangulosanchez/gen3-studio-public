import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { decodeCommand, type CommandDecodeFailure, type ScriptCommand } from '../commands/decoder'
import { TRAINER_BATTLE_OPCODE } from '../commands/trainer-battle'
import { isPointerDomain, isWorkRamPointer, type SemanticDomain } from '../commands/operands'
import { StandardScriptRegistry } from '../registries/std-scripts'
import { ScriptIdentityAllocator, type ScriptBlockId, type ScriptEntryPointId } from './identity'

/** Where a reference into script space came from. */
export type ScriptEntryKind =
  | 'object-event'
  | 'coord-event'
  | 'bg-event'
  | 'map-script'
  | 'map-script-condition'
  | 'std-script'
  | 'manual'

export interface ScriptEntrySource {
  readonly kind: ScriptEntryKind
  /** Human-readable origin, such as a map name and local id. */
  readonly label?: string
}

export interface ScriptEntryRequest {
  readonly pointer: GbaPointer
  readonly source: ScriptEntrySource
}

export interface ScriptEntryPoint {
  readonly id: ScriptEntryPointId
  readonly blockId: ScriptBlockId | null
  readonly pointer: GbaPointer
  readonly source: ScriptEntrySource
}

export type ScriptEdgeKind =
  | 'goto'
  | 'call'
  | 'conditional'
  /** A script pointer carried by a command that is not itself a branch. */
  | 'continuation'
  /** Execution runs off the end of one block into the next. */
  | 'fallthrough'
  /** Resolves through the standard-script registry, which is not loaded yet. */
  | 'std'
  /** Return to the script a preceding `trainerbattle` registered. */
  | 'trainer-return'
  /** Computed at runtime; not statically resolvable. */
  | 'dynamic'

export interface ScriptEdge {
  readonly from: ScriptBlockId
  /** Null when the destination could not be resolved to a decoded block. */
  readonly to: ScriptBlockId | null
  readonly kind: ScriptEdgeKind
  readonly viaOffset: RomOffset
  readonly targetPointer: GbaPointer | null
  readonly stdIndex: number | null
  /** Reference-build name for a standard-script index, when known. */
  readonly stdName?: string | null
}

/** A non-script resource a block points at: text, movements, a mart list. */
export interface ScriptResourceReference {
  readonly blockId: ScriptBlockId
  readonly commandOffset: RomOffset
  readonly operandKey: string
  readonly domain: SemanticDomain
  readonly pointer: GbaPointer
  /** Null when the pointer does not address this ROM. */
  readonly offset: RomOffset | null
  /** True when the pointer addresses work RAM, which is valid but not in ROM. */
  readonly workRam: boolean
}

export interface ScriptBlockRecord {
  readonly id: ScriptBlockId
  readonly offset: RomOffset
  readonly length: number
  readonly commands: readonly ScriptCommand[]
  /** True when the block ends on a command that does not continue. */
  readonly terminated: boolean
}

export interface ScriptGraphIssue {
  readonly kind: 'decode' | 'bounds' | 'unresolved-target' | 'coverage'
  readonly detail: string
  readonly offset?: RomOffset
  /** Structured cause for a decode issue, so callers need not parse `detail`. */
  readonly failure?: CommandDecodeFailure
  /** The byte that could not be decoded, for `unknown-opcode`. */
  readonly opcode?: number
}

/**
 * How much of the reference picture this graph represents.
 *
 * Never `complete` from a walk alone. A walk finds what its roots reach; it
 * cannot prove no other reference exists.
 */
export type ReferenceCoverage = 'complete' | 'known-roots' | 'partial' | 'dynamic'

/**
 * Why a graph is less than fully resolved, counted by cause.
 *
 * The distinction the level alone cannot carry: an edge into the standard
 * script table has a *known* destination that this walk simply has not loaded,
 * which is a different state from a branch whose destination cannot be known
 * statically. Collapsing the two would downgrade almost every script in the
 * game, because `msgbox` compiles to `loadword` plus `callstd`.
 *
 * A warning that fires on the ordinary case stops being read, and then it is
 * not protecting the cases that need it.
 */
export interface ScriptCoverage {
  readonly level: ReferenceCoverage
  /** Standard-script edges, resolvable once that registry exists. */
  readonly pendingStdCalls: number
  /** Branches whose destination genuinely cannot be resolved statically. */
  readonly unresolvableBranches: number
  /** Pointers that address neither ROM nor work RAM. */
  readonly brokenPointers: number
  /** Pointers into work RAM, such as the engine's string buffers. Valid. */
  readonly workRamPointers: number
  /** Commands the table could not decode. */
  readonly decodeFailures: number
}

export interface ScriptGraph {
  readonly entryPoints: readonly ScriptEntryPoint[]
  readonly blocks: ReadonlyMap<ScriptBlockId, ScriptBlockRecord>
  readonly edges: readonly ScriptEdge[]
  readonly resources: readonly ScriptResourceReference[]
  readonly issues: readonly ScriptGraphIssue[]
  readonly coverage: ScriptCoverage
  /**
   * Known incoming references per block, counting entry points and edges.
   *
   * A count of one means one *known* reference, never one owner. Nothing here
   * authorises editing a block in place.
   */
  readonly knownInbound: ReadonlyMap<ScriptBlockId, number>
}

/**
 * Guards against a malformed ROM producing an unbounded walk.
 *
 * The default suits one entry point's subgraph. A corpus run over every map in
 * a ROM legitimately exceeds it and raises the cap through `WalkOptions`.
 */
const DEFAULT_MAX_BLOCKS = 4096
const MAX_COMMANDS_PER_RUN = 4096

interface Discovery {
  readonly commands: Map<RomOffset, ScriptCommand>
  readonly leaders: Set<RomOffset>
  readonly issues: ScriptGraphIssue[]
}

/**
 * Pass one: decode every command reachable from the roots, and record which
 * offsets are branch targets.
 *
 * Targets are collected as *leaders* rather than immediately becoming blocks,
 * because a jump frequently lands in the middle of a run that another path
 * already decoded. Splitting at leaders in pass two is what keeps those from
 * becoming two overlapping blocks over the same bytes.
 */
function discover(
  rom: RomImage,
  space: GbaAddressSpace,
  entries: readonly RomOffset[],
  registry: StandardScriptRegistry
): Discovery {
  const commands = new Map<RomOffset, ScriptCommand>()
  const leaders = new Set<RomOffset>(entries)
  const issues: ScriptGraphIssue[] = []
  const startedRuns = new Set<RomOffset>()
  const worklist = [...entries]

  while (worklist.length > 0) {
    const start = worklist.pop()!
    if (startedRuns.has(start)) continue
    startedRuns.add(start)

    let cursor = start

    for (let step = 0; step < MAX_COMMANDS_PER_RUN; step += 1) {
      if (commands.has(cursor)) break

      const result = decodeCommand(rom, cursor)
      if (!result.ok) {
        issues.push({
          kind: result.failure === 'out-of-bounds' ? 'bounds' : 'decode',
          detail: result.detail,
          offset: cursor,
          failure: result.failure,
          opcode: cursor < rom.size ? rom.readU8(cursor) : undefined
        })
        break
      }

      const command = result.command
      commands.set(cursor, command)

      for (const operand of command.operands) {
        if (operand.domain !== 'script') continue

        const target = space.tryToOffset(operand.value)
        if (target === null) {
          issues.push({
            kind: 'unresolved-target',
            detail: `${command.mnemonic}.${operand.key} does not address this ROM`,
            offset: cursor
          })
          continue
        }

        leaders.add(target)
        worklist.push(target)
      }

      // A standard-script call names its destination by index, so it can only
      // be followed once a table root is available. Without one the target is
      // simply not part of the graph, which is what leaves the edge pending.
      const flow = command.controlFlow
      if ((flow.kind === 'std-jump' || flow.kind === 'std-call') && registry.canResolve) {
        const index = command.operands.find((operand) => operand.key === flow.indexOperand)
        const pointer = index === undefined ? null : registry.pointerFor(rom, index.value)
        const target = pointer === null ? null : space.tryToOffset(pointer)

        if (target !== null) {
          leaders.add(target)
          worklist.push(target)
        }
      }

      if (!command.controlFlow.continues) break
      cursor += command.length
    }
  }

  return { commands, leaders, issues }
}

/** Pass two: cut the decoded command stream into blocks at leader offsets. */
function buildBlocks(
  discovery: Discovery,
  allocator: ScriptIdentityAllocator,
  maxBlocks: number
): Map<ScriptBlockId, ScriptBlockRecord> {
  const blocks = new Map<ScriptBlockId, ScriptBlockRecord>()
  const ordered = [...discovery.leaders].sort((a, b) => a - b)

  for (const leader of ordered) {
    if (!discovery.commands.has(leader)) continue
    if (blocks.size >= maxBlocks) break

    const commands: ScriptCommand[] = []
    let cursor = leader
    let terminated = false

    while (discovery.commands.has(cursor)) {
      const command = discovery.commands.get(cursor)!
      commands.push(command)

      const next = cursor + command.length
      if (!command.controlFlow.continues) {
        terminated = true
        break
      }

      // Another block starts here, so this one ends and falls through to it.
      if (discovery.leaders.has(next)) break
      cursor = next
    }

    const id = allocator.blockForOrigin(leader)
    const last = commands[commands.length - 1]

    blocks.set(id, {
      id,
      offset: leader,
      length: last.offset + last.length - leader,
      commands,
      terminated
    })
  }

  return blocks
}

function collectEdgesAndResources(
  space: GbaAddressSpace,
  blocks: ReadonlyMap<ScriptBlockId, ScriptBlockRecord>,
  allocator: ScriptIdentityAllocator,
  rom: RomImage,
  registry: StandardScriptRegistry
): { edges: ScriptEdge[]; resources: ScriptResourceReference[] } {
  const edges: ScriptEdge[] = []
  const resources: ScriptResourceReference[] = []

  const blockAt = (offset: RomOffset): ScriptBlockId | null => {
    const id = allocator.knownOrigin(offset)
    return id !== undefined && blocks.has(id) ? id : null
  }

  for (const block of blocks.values()) {
    for (const command of block.commands) {
      const flow = command.controlFlow
      const primaryKey = flow.targetOperand

      for (const operand of command.operands) {
        if (operand.domain === 'script') {
          const target = space.tryToOffset(operand.value)
          const isPrimary = operand.key === primaryKey

          edges.push({
            from: block.id,
            to: target === null ? null : blockAt(target),
            kind: isPrimary ? primaryEdgeKind(flow.kind) : 'continuation',
            viaOffset: command.offset,
            targetPointer: operand.value,
            stdIndex: null
          })
          continue
        }

        if (isPointerDomain(operand.domain)) {
          resources.push({
            blockId: block.id,
            commandOffset: command.offset,
            operandKey: operand.key,
            domain: operand.domain,
            pointer: operand.value,
            offset: space.tryToOffset(operand.value),
            workRam: isWorkRamPointer(operand.value)
          })
        }
      }

      if (flow.kind === 'std-jump' || flow.kind === 'std-call') {
        const index = command.operands.find((operand) => operand.key === flow.indexOperand)
        const stdIndex = index?.value ?? null
        const pointer = stdIndex === null ? null : registry.pointerFor(rom, stdIndex)
        const target = pointer === null ? null : space.tryToOffset(pointer)
        const targetId = target === null ? undefined : allocator.knownOrigin(target)

        edges.push({
          from: block.id,
          to: targetId !== undefined && blocks.has(targetId) ? targetId : null,
          kind: 'std',
          viaOffset: command.offset,
          targetPointer: pointer,
          stdIndex,
          stdName: stdIndex === null ? null : registry.nameFor(stdIndex)
        })
      }

      if (flow.kind === 'dynamic') {
        edges.push({
          from: block.id,
          to: null,
          kind: 'dynamic',
          viaOffset: command.offset,
          targetPointer: null,
          stdIndex: null
        })
      }
    }

    // A block that ends without a terminator runs into whatever follows it.
    if (!block.terminated) {
      const next = block.offset + block.length
      const target = blockAt(next)
      if (target !== null) {
        edges.push({
          from: block.id,
          to: target,
          kind: 'fallthrough',
          viaOffset: next,
          targetPointer: null,
          stdIndex: null
        })
      }
    }
  }

  return { edges, resources }
}

function primaryEdgeKind(kind: string): ScriptEdgeKind {
  if (kind === 'jump') return 'goto'
  if (kind === 'conditional-jump') return 'conditional'
  if (kind === 'call') return 'call'
  return 'continuation'
}

/**
 * Finds the continuation script a `trainerbattle` registered before control
 * reached this point.
 *
 * The battle machinery stores that pointer and `gotobeatenscript` jumps to it,
 * so the destination is absent from the jump's own bytes but present a few
 * commands earlier. Searching backwards recovers it.
 *
 * Two `trainerbattle`s on different paths into the same return would make the
 * destination path-dependent, so that reports ambiguous rather than picking
 * one. A guess here would be a fabricated edge in a graph whose whole purpose
 * is to be trusted about what reaches what.
 */
function findTrainerContinuation(
  blocks: ReadonlyMap<ScriptBlockId, ScriptBlockRecord>,
  predecessors: ReadonlyMap<ScriptBlockId, readonly ScriptBlockId[]>,
  startBlock: ScriptBlockId,
  beforeOffset: RomOffset
): { pointer: GbaPointer | null; ambiguous: boolean } {
  const found = new Set<GbaPointer>()
  const visited = new Set<ScriptBlockId>()
  const queue: { id: ScriptBlockId; limit: RomOffset | null }[] = [
    { id: startBlock, limit: beforeOffset }
  ]

  while (queue.length > 0) {
    const { id, limit } = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)

    const block = blocks.get(id)
    if (block === undefined) continue

    for (const command of block.commands) {
      if (limit !== null && command.offset >= limit) break
      if (command.opcode !== TRAINER_BATTLE_OPCODE) continue

      for (const operand of command.operands) {
        if (operand.key === 'continueScript') found.add(operand.value)
      }
    }

    if (found.size > 0) continue

    for (const parent of predecessors.get(id) ?? []) {
      queue.push({ id: parent, limit: null })
    }
  }

  if (found.size === 0) return { pointer: null, ambiguous: false }
  if (found.size > 1) return { pointer: null, ambiguous: true }
  return { pointer: [...found][0], ambiguous: false }
}

/**
 * Second edge pass, once predecessors are known.
 *
 * Trainer returns cannot be resolved while the edges they depend on are still
 * being built, so they are added here rather than inline.
 */
function resolveTrainerReturns(
  space: GbaAddressSpace,
  blocks: ReadonlyMap<ScriptBlockId, ScriptBlockRecord>,
  edges: ScriptEdge[],
  allocator: ScriptIdentityAllocator
): void {
  const predecessors = new Map<ScriptBlockId, ScriptBlockId[]>()
  for (const edge of edges) {
    if (edge.to === null) continue
    const list = predecessors.get(edge.to)
    if (list === undefined) predecessors.set(edge.to, [edge.from])
    else list.push(edge.from)
  }

  const pending: ScriptEdge[] = []

  for (const block of blocks.values()) {
    for (const command of block.commands) {
      if (command.controlFlow.kind !== 'trainer-return') continue

      const { pointer, ambiguous } = findTrainerContinuation(
        blocks,
        predecessors,
        block.id,
        command.offset
      )

      const target = pointer === null ? null : space.tryToOffset(pointer)
      const targetId = target === null ? undefined : allocator.knownOrigin(target)

      pending.push({
        from: block.id,
        to: targetId !== undefined && blocks.has(targetId) ? targetId : null,
        // An ambiguous or missing registration is genuinely unresolvable, and
        // is reported as such rather than hidden behind the friendlier kind.
        kind: pointer === null || ambiguous ? 'dynamic' : 'trainer-return',
        viaOffset: command.offset,
        targetPointer: pointer,
        stdIndex: null
      })
    }
  }

  edges.push(...pending)
}

/**
 * Walks every block reachable from the given entry points.
 *
 * The result describes what these roots reach. It is not a claim about the ROM
 * as a whole: standard scripts resolve through a registry this walk does not
 * load, virtual-address branches are not statically resolvable at all, and
 * scripts referenced only from machine code are invisible here. Coverage is
 * reported rather than assumed.
 */
export interface WalkOptions {
  /**
   * Standard-script table. Without one, `callstd` edges carry only an index.
   * With names, they carry a label; with a resolved root, a real destination.
   */
  readonly stdScripts?: StandardScriptRegistry
  /**
   * Block ceiling for this walk. Raise it for a corpus run over many entry
   * points; the result reports a coverage issue when the cap is reached.
   */
  readonly maxBlocks?: number
}

export function walkScriptGraph(
  rom: RomImage,
  entries: readonly ScriptEntryRequest[],
  options: WalkOptions = {}
): ScriptGraph {
  const space = new GbaAddressSpace(rom.size)
  const allocator = new ScriptIdentityAllocator()
  const issues: ScriptGraphIssue[] = []

  const resolvedEntries: { request: ScriptEntryRequest; offset: RomOffset | null }[] = []
  const entryOffsets: RomOffset[] = []

  for (const request of entries) {
    const offset = space.tryToOffset(request.pointer)
    if (offset === null) {
      issues.push({
        kind: 'unresolved-target',
        detail: `Entry point 0x${(request.pointer >>> 0).toString(16)} does not address this ROM`
      })
    } else {
      entryOffsets.push(offset)
    }
    resolvedEntries.push({ request, offset })
  }

  const registry = options.stdScripts ?? StandardScriptRegistry.namesOnly()
  const discovery = discover(rom, space, entryOffsets, registry)
  issues.push(...discovery.issues)

  const maxBlocks = options.maxBlocks ?? DEFAULT_MAX_BLOCKS
  const blocks = buildBlocks(discovery, allocator, maxBlocks)
  const { edges, resources } = collectEdgesAndResources(space, blocks, allocator, rom, registry)
  resolveTrainerReturns(space, blocks, edges, allocator)

  const entryPoints: ScriptEntryPoint[] = resolvedEntries.map(({ request, offset }) => {
    const known = offset === null ? undefined : allocator.knownOrigin(offset)
    return {
      id: allocator.mintEntryPoint(),
      blockId: known !== undefined && blocks.has(known) ? known : null,
      pointer: request.pointer,
      source: request.source
    }
  })

  const knownInbound = new Map<ScriptBlockId, number>()
  for (const id of blocks.keys()) knownInbound.set(id, 0)

  const bump = (id: ScriptBlockId | null): void => {
    if (id === null) return
    knownInbound.set(id, (knownInbound.get(id) ?? 0) + 1)
  }

  for (const entry of entryPoints) bump(entry.blockId)
  for (const edge of edges) bump(edge.to)

  if (blocks.size >= maxBlocks) {
    issues.push({
      kind: 'coverage',
      detail: `The walk stopped at ${maxBlocks} blocks; the result is partial`
    })
  }

  const pendingStdCalls = edges.filter((edge) => edge.kind === 'std' && edge.to === null).length
  const unresolvableBranches = edges.filter((edge) => edge.kind === 'dynamic').length
  const workRamPointers = resources.filter((resource) => resource.workRam).length
  const brokenPointers =
    issues.filter((issue) => issue.kind === 'unresolved-target').length +
    resources.filter((resource) => resource.offset === null && !resource.workRam).length
  const decodeFailures = issues.filter(
    (issue) => issue.kind === 'decode' || issue.kind === 'bounds'
  ).length

  // A pending standard-script call is a known destination behind a registry
  // this walk has not loaded. It does not make the graph less trustworthy about
  // the blocks it did resolve, so it does not lower the level.
  let level: ReferenceCoverage = 'known-roots'
  if (decodeFailures > 0 || brokenPointers > 0) level = 'partial'
  else if (unresolvableBranches > 0) level = 'dynamic'

  return {
    entryPoints,
    blocks,
    edges,
    resources,
    issues,
    coverage: {
      level,
      pendingStdCalls,
      unresolvableBranches,
      brokenPointers,
      workRamPointers,
      decodeFailures
    },
    knownInbound
  }
}
