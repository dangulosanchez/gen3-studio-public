import { GbaAddressSpace, type GbaPointer, type RomImage, type RomOffset } from '@gen3/rom-core'
import { resolveTableAnchor, type TableAnchor } from '@gen3/rom-profiles'

/**
 * The standard script table.
 *
 * `callstd` and `gotostd` encode a one-byte *index*, not a pointer, so an edge
 * through them cannot be followed without this table. That matters more than
 * the instruction count suggests: `msgbox` compiles to `loadword` plus
 * `callstd`, so the single most common thing a script does resolves here.
 *
 * Entry order is the table's own, taken from the reference build's
 * `data/event_scripts.s`. It is not alphabetical and not the order the
 * constants are usually listed in — `MSGBOX_NPC` is index 2.
 */
export const STD_SCRIPT_NAMES: readonly string[] = [
  'STD_OBTAIN_ITEM',
  'STD_FIND_ITEM',
  'MSGBOX_NPC',
  'MSGBOX_SIGN',
  'MSGBOX_DEFAULT',
  'MSGBOX_YESNO',
  'MSGBOX_AUTOCLOSE',
  'STD_OBTAIN_DECORATION',
  'STD_REGISTER_MATCH_CALL',
  'MSGBOX_GETPOINTS',
  'MSGBOX_POKENAV'
]

/** Bounded by the `gStdScripts` / `gStdScripts_End` symbol pair. */
export const STD_SCRIPT_COUNT = STD_SCRIPT_NAMES.length

export const STD_SCRIPT_ENTRY_SIZE = 4

export const StdScript = {
  ObtainItem: 0,
  FindItem: 1,
  MsgboxNpc: 2,
  MsgboxSign: 3,
  MsgboxDefault: 4,
  MsgboxYesNo: 5,
  MsgboxAutoclose: 6,
  ObtainDecoration: 7,
  RegisterMatchCall: 8,
  MsgboxGetPoints: 9,
  MsgboxPokenav: 10
} as const

/** Indices `msgbox` may use as its type argument. */
const MSGBOX_INDICES = new Set<number>([
  StdScript.MsgboxNpc,
  StdScript.MsgboxSign,
  StdScript.MsgboxDefault,
  StdScript.MsgboxYesNo,
  StdScript.MsgboxAutoclose,
  StdScript.MsgboxGetPoints,
  StdScript.MsgboxPokenav
])

export function isMsgboxStdScript(index: number): boolean {
  return MSGBOX_INDICES.has(index)
}

export function stdScriptName(index: number): string | null {
  return STD_SCRIPT_NAMES[index] ?? null
}

const STD_SCRIPT_INDEX_BY_NAME: ReadonlyMap<string, number> = new Map(
  STD_SCRIPT_NAMES.map((name, index) => [name, index])
)

/** The reverse of `stdScriptName` — for typing `MSGBOX_YESNO` back in. */
export function stdScriptIndex(name: string): number | null {
  return STD_SCRIPT_INDEX_BY_NAME.get(name) ?? null
}

/**
 * Names standard-script indices, and resolves them to pointers when the table
 * root is known.
 *
 * Naming and resolving are deliberately separable. The index meanings come from
 * the reference build and hold for any compatible image, whereas the root is a
 * per-ROM location that has to be anchored with its own evidence. A registry
 * without a root still turns `callstd 2` into `callstd MSGBOX_NPC`, which is
 * most of the readability benefit and requires no claim about this ROM.
 */
export class StandardScriptRegistry {
  readonly #rootOffset: RomOffset | null

  private constructor(rootOffset: RomOffset | null) {
    this.#rootOffset = rootOffset
  }

  /** Names indices only. Cannot resolve edges. */
  static namesOnly(): StandardScriptRegistry {
    return new StandardScriptRegistry(null)
  }

  /** Names indices and resolves them against a table root in this ROM. */
  static atRoot(rootOffset: RomOffset): StandardScriptRegistry {
    return new StandardScriptRegistry(rootOffset)
  }

  get rootOffset(): RomOffset | null {
    return this.#rootOffset
  }

  get canResolve(): boolean {
    return this.#rootOffset !== null
  }

  nameFor(index: number): string | null {
    return stdScriptName(index)
  }

  /**
   * The script pointer for an index, or null when the root is unknown, the
   * index is out of range, or the entry does not address this ROM.
   */
  pointerFor(rom: RomImage, index: number): GbaPointer | null {
    if (this.#rootOffset === null) return null
    if (!Number.isInteger(index) || index < 0 || index >= STD_SCRIPT_COUNT) return null

    const entry = this.#rootOffset + index * STD_SCRIPT_ENTRY_SIZE
    if (entry + STD_SCRIPT_ENTRY_SIZE > rom.size) return null

    const pointer = rom.readU32LE(entry)
    return new GbaAddressSpace(rom.size).isValidPointer(pointer) ? pointer : null
  }
}

/**
 * `gStdScripts`'s address, per the reference build.
 *
 * `src/scrcmd.c` names it exactly four times — `ScrCmd_gotostd`,
 * `ScrCmd_callstd`, `ScrCmd_gotostd_if`, `ScrCmd_callstd_if` — and nowhere
 * else in the whole reference build. Found by disassembling
 * `pokeemerald.elf` (built, unstripped) and reading each function's
 * literal-pool word; all four sites agree, and are the entirety of how the
 * game ever loads this table's address, so this is a complete write
 * inventory, not merely a read subset.
 */
export const STD_SCRIPTS_ANCHOR: TableAnchor = {
  symbol: 'gStdScripts',
  baselineAddress: 0x081dc2a0,
  referenceSites: [0x099530, 0x099560, 0x0995ac, 0x0995f8]
}

/**
 * Names and, when the root resolves, follows standard-script indices.
 *
 * `resolveTableAnchor` reads all four reference sites and votes; a clean or
 * unmodified-region ROM agrees unanimously. A ROM whose code was recompiled
 * or otherwise disturbed at those sites falls back to `namesOnly()` — still
 * legible, just unable to resolve `callstd`/`gotostd` edges.
 */
export function resolveStdScripts(rom: RomImage): StandardScriptRegistry {
  const resolution = resolveTableAnchor(rom, STD_SCRIPTS_ANCHOR)
  return resolution.resolved
    ? StandardScriptRegistry.atRoot(resolution.resolved.offset)
    : StandardScriptRegistry.namesOnly()
}
