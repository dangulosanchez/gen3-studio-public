/**
 * Operand typing for script commands.
 *
 * Storage is how many bytes the operand occupies. Domain is what the value
 * means. Legacy Gen III tooling records only the former, which is why every
 * script in those tools reads as a wall of magic numbers: `setflag 41 WORD`
 * knows the width of a flag id but not that it is a flag.
 *
 * Separating the two is what lets the same numeric operand be rendered as a
 * species picker, resolved against the entity tables, and validated on write.
 */

/** How many bytes an operand occupies, and how it is read. */
export type OperandStorage = 'u8' | 'u16' | 'u32' | 'pointer'

export const OPERAND_WIDTHS: Readonly<Record<OperandStorage, number>> = {
  u8: 1,
  u16: 2,
  u32: 4,
  pointer: 4
}

/**
 * What an operand value means.
 *
 * `literal` is an honest answer, not a placeholder: plenty of operands really
 * are plain numbers. `unknown` means the domain has not been established yet
 * and the renderer must not invent a label for it.
 */
export type SemanticDomain =
  // Plain values
  | 'literal'
  | 'coordinate'
  | 'unknown'
  // Script memory
  | 'flag'
  | 'variable'
  | 'var-or-literal'
  | 'script-local'
  | 'comparison'
  // Entity references, resolvable through the table editors
  | 'species'
  | 'item'
  | 'move'
  | 'trainer'
  | 'decoration'
  | 'map-group'
  | 'map-number'
  | 'warp-id'
  | 'song'
  | 'local-object'
  // Registry indices
  | 'std-script'
  | 'special'
  | 'trainer-battle-type'
  // Pointer targets
  | 'text'
  | 'script'
  | 'movement'
  | 'mart'
  | 'native'
  | 'raw-pointer'
  | 'ram-pointer'

/** Domains whose value is a GBA pointer into script-adjacent data. */
const POINTER_DOMAINS = new Set<SemanticDomain>([
  'text',
  'script',
  'movement',
  'mart',
  'native',
  'raw-pointer'
])

export function isPointerDomain(domain: SemanticDomain): boolean {
  return POINTER_DOMAINS.has(domain)
}

export interface SemanticOperandDefinition {
  readonly key: string
  readonly storage: OperandStorage
  readonly domain: SemanticDomain
}

export function operandByteLength(operands: readonly SemanticOperandDefinition[]): number {
  let total = 0
  for (const operand of operands) total += OPERAND_WIDTHS[operand.storage]
  return total
}

/** A decoded operand: the stored number plus the definition it was read with. */
export interface ScriptOperand {
  readonly key: string
  readonly storage: OperandStorage
  readonly domain: SemanticDomain
  readonly value: number
}

// Builders. These exist so the command table reads as data rather than as a
// few hundred repeated object literals.

export function u8(key: string, domain: SemanticDomain = 'literal'): SemanticOperandDefinition {
  return { key, storage: 'u8', domain }
}

export function u16(key: string, domain: SemanticDomain = 'literal'): SemanticOperandDefinition {
  return { key, storage: 'u16', domain }
}

export function u32(key: string, domain: SemanticDomain = 'literal'): SemanticOperandDefinition {
  return { key, storage: 'u32', domain }
}

export function ptr(
  key: string,
  domain: SemanticDomain = 'raw-pointer'
): SemanticOperandDefinition {
  return { key, storage: 'pointer', domain }
}

/**
 * A map reference, which the reference build's `map` assembler macro emits as
 * two bytes rather than one operand.
 *
 * Recording it as a single byte is the kind of error that shortens a command by
 * one and desynchronizes every command after it.
 */
export function mapRef(prefix = 'map'): readonly SemanticOperandDefinition[] {
  return [u8(`${prefix}Group`, 'map-group'), u8(`${prefix}Number`, 'map-number')]
}

/**
 * GBA work RAM, where a script may legitimately point.
 *
 * `loadword 0, gStringVar4` and `message gStringVar4` display a string the
 * engine built at runtime, so the operand holds an EWRAM address rather than a
 * ROM one. Counting those as broken pointers would report ordinary buffered
 * text as ROM corruption.
 */
const EWRAM_START = 0x02000000
const EWRAM_END = 0x02040000
const IWRAM_START = 0x03000000
const IWRAM_END = 0x03008000

export function isWorkRamPointer(pointer: number): boolean {
  const value = pointer >>> 0
  return (value >= EWRAM_START && value < EWRAM_END) || (value >= IWRAM_START && value < IWRAM_END)
}
