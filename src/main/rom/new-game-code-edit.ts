import { ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import type { RomImage, RomOffset } from '@gen3/rom-core'

/**
 * The values in the opening that are instructions rather than data.
 *
 * The starting map, the starting money, and the Pokémon Birch releases were
 * previously named on the New Game panel and left uneditable, which was honest
 * but not much use — they are among the first things anyone changes in a hack.
 * They are editable now, and the reason they were held back still shapes how:
 * **each one is a byte inside a compiled instruction or a word in a literal
 * pool, so nothing here can be written until the surrounding code is proven to
 * still be code these offsets were measured against.**
 *
 * That guard is the whole design, and it is a guard on *shape*, not on retail:
 * a value may be owned by more than one recognised compilation of the code
 * around it. WarpToTruck is the case that forced this. Retail compiles it as
 *
 * ```
 * movs r3, #1 ; negs r3, r3      x = -1
 * str  r3, [sp]                  y = -1
 * movs r0, #25                   <- map group,  one byte
 * movs r1, #40                   <- map number, one byte
 * adds r2, r3, #0                warpId = WARP_ID_NONE
 * bl   SetWarpDestination
 * ```
 *
 * but the map tools that predate this app (AdvanceMap's "change start map"
 * among them) do not patch those immediates — they rewrite the whole window so
 * the call carries an explicit landing tile instead of retail's -1/-1:
 *
 * ```
 * movs r2, #1 ; negs r2, r2      warpId = WARP_ID_NONE
 * movs r0, #Y ; str r0, [sp]     <- spawn y, one byte
 * movs r0, #G                    <- map group,  one byte
 * movs r1, #N                    <- map number, one byte
 * movs r3, #X                    <- spawn x, one byte
 * bl   SetWarpDestination
 * ```
 *
 * Both shapes are recognised, each with a guard covering every byte of the
 * window that is not a value, and the first shape whose guard holds is the one
 * read and written. A ROM matching neither refuses the write rather than
 * patching a hack that has already recompiled `new_game.c` into something
 * else. Getting this wrong does not produce a wrong number; it produces a ROM
 * that crashes on a new game, which is why the check is a precondition rather
 * than a warning.
 *
 * The money and Birch's-Pokémon literals keep their single retail shape:
 *
 * ```
 * NewGameInitData                 ldr  r1, =3000 <- money,      literal word
 * ...Sub_InitPokeBall             ldr  r2, =295  <- Lotad,      literal word
 * NewGameBirchSpeech_CreateLotad  ldr  r2, =295  <- Lotad again
 * ```
 *
 * Two sites, one value, for Birch's Pokémon: the ball sprite and the affine
 * picture are separate call sites, and changing one without the other releases
 * one species from a ball that shows another. They are written together or not
 * at all.
 */

export type CodeValueKind = 'map-group' | 'map-number' | 'money' | 'species' | 'spawn-x' | 'spawn-y'

/** One contiguous run of bytes that must still read exactly this. */
export interface GuardRun {
  readonly offset: RomOffset
  readonly bytes: readonly number[]
}

/** One place the value's bytes actually live, within one recognised shape. */
export interface CodeValueSite {
  readonly offset: RomOffset
  readonly width: 1 | 4
  /**
   * The instruction window that owns the value, minus the value bytes
   * themselves: an edited ROM should stay editable, a recompiled one should
   * not.
   */
  readonly guards: readonly GuardRun[]
  readonly describedBy: string
}

/** One recognised compilation of the code that owns a value. */
export interface CodeValueVariant {
  /** Where these instructions come from, in a phrase fit for a refusal. */
  readonly shape: string
  readonly sites: readonly CodeValueSite[]
}

export interface CodeValueDefinition {
  readonly id: string
  readonly kind: CodeValueKind
  readonly label: string
  /** Where it lives in the reference build's source, in a sentence. */
  readonly detail: string
  /** Tried in order; the first whose every guard holds is the live one. */
  readonly variants: readonly CodeValueVariant[]
  readonly minimum: number
  readonly maximum: number
  /**
   * What retail holds, kept as provenance rather than as a compatibility
   * test. Null when retail's own shape does not carry this value at all.
   */
  readonly reference: number | null
  /**
   * Omit the reading entirely when no variant matches, for values that only
   * exist in some shapes — a retail ROM has no spawn coordinates to show.
   */
  readonly omitWhenUnmatched?: boolean
}

/**
 * `movs rN, #imm8` is stored little-endian, so the immediate is the low byte
 * and the opcode is the high one: 0x2019 lands in the ROM as `19 20`.
 */
const MOVS_R0 = 0x20
const MOVS_R1 = 0x21
const MOVS_R3 = 0x23

/**
 * WarpToTruck's SetWarpDestination call, 0x84450–0x8445f, as retail compiled
 * it. Everything but the two immediates, including the first halfword of the
 * `bl`, must match — read straight out of the reference build.
 */
const RETAIL_WARP_GUARDS: readonly GuardRun[] = [
  // movs r3, #1 ; negs r3, r3 ; str r3, [sp]
  { offset: 0x08_4450, bytes: [0x01, 0x23, 0x5b, 0x42, 0x00, 0x93] },
  { offset: 0x08_4457, bytes: [MOVS_R0] },
  // movs r1 opcode ; adds r2, r3, #0 ; both bl calls ; the epilogue
  {
    offset: 0x08_4459,
    bytes: [
      MOVS_R1,
      0x1a,
      0x1c,
      0x00,
      0xf0,
      0xc6,
      0xfb,
      0x00,
      0xf0,
      0xba,
      0xfb,
      0x01,
      0xb0,
      0x01,
      0xbc,
      0x00,
      0x47
    ]
  }
]

/**
 * The same window as the older map tools rewrite it: the call gains an
 * explicit landing tile, every instruction shifts, and the `bl`'s offset field
 * moves by exactly the one halfword the shift costs (0xc6 → 0xc5 in this
 * build, which is why only its 0x00/0xf0 halfword is guarded).
 */
const REWRITTEN_WARP_GUARDS: readonly GuardRun[] = [
  // movs r2, #1 ; negs r2, r2
  { offset: 0x08_4450, bytes: [0x01, 0x22, 0x52, 0x42] },
  // movs r0 opcode (spawn y) ; str r0, [sp]
  { offset: 0x08_4455, bytes: [MOVS_R0, 0x00, 0x90] },
  { offset: 0x08_4459, bytes: [MOVS_R0] },
  { offset: 0x08_445b, bytes: [MOVS_R1] },
  // movs r3 opcode (spawn x) ; bl's first halfword
  { offset: 0x08_445d, bytes: [MOVS_R3, 0x00, 0xf0] },
  // bl's second halfword ; bl WarpIntoMap ; the shifted epilogue
  {
    offset: 0x08_4460,
    bytes: [0xc5, 0xfb, 0x00, 0xf0, 0xb9, 0xfb, 0x01, 0xb0, 0x01, 0xbc, 0x00, 0x47]
  }
]

export const EMERALD_US_NEW_GAME_CODE_VALUES: readonly CodeValueDefinition[] = [
  {
    id: 'starting-map-group',
    kind: 'map-group',
    label: 'Starting map group',
    detail:
      'WarpToTruck calls SetWarpDestination with MAP_GROUP(MAP_INSIDE_OF_TRUCK) as an eight-bit immediate, so a group above 255 cannot be reached without changing the instruction itself.',
    variants: [
      {
        shape: 'the reference build',
        sites: [
          {
            offset: 0x08_4456,
            width: 1,
            guards: RETAIL_WARP_GUARDS,
            describedBy: 'WarpToTruck’s movs r0'
          }
        ]
      },
      {
        shape: 'the explicit-coordinates rewrite older map tools install',
        sites: [
          {
            offset: 0x08_4458,
            width: 1,
            guards: REWRITTEN_WARP_GUARDS,
            describedBy: 'the rewritten WarpToTruck’s movs r0'
          }
        ]
      }
    ],
    minimum: 0,
    maximum: 0xff,
    reference: 25
  },
  {
    id: 'starting-map-number',
    kind: 'map-number',
    label: 'Starting map number',
    detail: 'The second immediate of the same call: MAP_NUM(MAP_INSIDE_OF_TRUCK).',
    variants: [
      {
        shape: 'the reference build',
        sites: [
          {
            offset: 0x08_4458,
            width: 1,
            guards: RETAIL_WARP_GUARDS,
            describedBy: 'WarpToTruck’s movs r1'
          }
        ]
      },
      {
        shape: 'the explicit-coordinates rewrite older map tools install',
        sites: [
          {
            offset: 0x08_445a,
            width: 1,
            guards: REWRITTEN_WARP_GUARDS,
            describedBy: 'the rewritten WarpToTruck’s movs r1'
          }
        ]
      }
    ],
    minimum: 0,
    maximum: 0xff,
    reference: 40
  },
  {
    id: 'starting-spawn-x',
    kind: 'spawn-x',
    label: 'Starting spawn X',
    detail:
      'This ROM’s WarpToTruck was rewritten to land the player on an explicit tile instead of retail’s -1/-1, so the X coordinate is an immediate of its own. It stays where it is when the starting map changes — check it is inside, and walkable on, the new map.',
    variants: [
      {
        shape: 'the explicit-coordinates rewrite older map tools install',
        sites: [
          {
            offset: 0x08_445c,
            width: 1,
            guards: REWRITTEN_WARP_GUARDS,
            describedBy: 'the rewritten WarpToTruck’s movs r3'
          }
        ]
      }
    ],
    minimum: 0,
    // The engine takes these as signed bytes; past 127 they go negative.
    maximum: 127,
    reference: null,
    omitWhenUnmatched: true
  },
  {
    id: 'starting-spawn-y',
    kind: 'spawn-y',
    label: 'Starting spawn Y',
    detail: 'The Y half of the same rewritten call, passed on the stack.',
    variants: [
      {
        shape: 'the explicit-coordinates rewrite older map tools install',
        sites: [
          {
            offset: 0x08_4454,
            width: 1,
            guards: REWRITTEN_WARP_GUARDS,
            describedBy: 'the rewritten WarpToTruck’s stacked Y'
          }
        ]
      }
    ],
    minimum: 0,
    maximum: 127,
    reference: null,
    omitWhenUnmatched: true
  },
  {
    id: 'starting-money',
    kind: 'money',
    label: 'Starting money',
    detail:
      'NewGameInitData calls SetMoney(&gSaveBlock1Ptr->money, 3000). The 3000 is a literal-pool word, so it is a full u32 — but SetMoney clamps to the game’s own ceiling of 999,999, and anything above that is money the player never sees.',
    variants: [
      {
        shape: 'the reference build',
        sites: [
          {
            offset: 0x08_45bc,
            width: 4,
            // ldr r1, [pc, #172] — the instruction that reaches this literal.
            guards: [{ offset: 0x08_450e, bytes: [0x2b, 0x49] }],
            describedBy: 'NewGameInitData’s money literal'
          }
        ]
      }
    ],
    minimum: 0,
    maximum: 999_999,
    reference: 3000
  },
  {
    id: 'birch-pokemon',
    kind: 'species',
    label: 'The Pokémon Birch releases',
    detail:
      'SPECIES_LOTAD (295) appears as a literal at two separate call sites in main_menu.c — the Poké Ball sprite and the affine picture. Both are written together; changing one alone releases one species from a ball showing another.',
    variants: [
      {
        shape: 'the reference build',
        sites: [
          {
            offset: 0x03_0b0c,
            width: 4,
            // ldr r2, [pc, #64] in Task_NewGameBirchSpeechSub_InitPokeBall.
            guards: [{ offset: 0x03_0ac8, bytes: [0x10, 0x4a] }],
            describedBy: 'the Poké Ball release'
          },
          {
            offset: 0x03_1924,
            width: 4,
            // ldr r2, [pc, #32] in NewGameBirchSpeech_CreateLotadSprite.
            guards: [{ offset: 0x03_1900, bytes: [0x08, 0x4a] }],
            describedBy: 'the affine picture'
          }
        ]
      }
    ],
    minimum: 0,
    maximum: 0xffff,
    reference: 295
  }
]

export interface CodeValueReading {
  readonly id: string
  readonly kind: CodeValueKind
  readonly label: string
  readonly detail: string
  /** Meaningless (zero) when blockedReason is set — there is nothing to read. */
  readonly value: number
  readonly reference: number | null
  readonly minimum: number
  readonly maximum: number
  /** Null when some variant matched; otherwise why this cannot be written. */
  readonly blockedReason: string | null
  /** True when the sites disagree, which means something already patched one. */
  readonly sitesDisagree: boolean
}

function readSite(rom: RomImage, site: CodeValueSite): number {
  return site.width === 1 ? rom.readU8(site.offset) : rom.readU32LE(site.offset)
}

function matchVariant(
  rom: RomImage,
  definition: CodeValueDefinition
): CodeValueVariant | undefined {
  return definition.variants.find((variant) =>
    variant.sites.every((site) => guardsHold(rom, site.guards))
  )
}

function unmatchedReason(definition: CodeValueDefinition): string {
  const described = definition.variants[0]!.sites.map((site) => site.describedBy).join(' and ')
  const shapes = definition.variants.map((variant) => variant.shape)
  const known =
    shapes.length === 1 ? shapes[0]! : `${shapes.slice(0, -1).join(', ')} or ${shapes.at(-1)!}`
  return `The code around ${described} matches neither ${known} — this ROM has already changed it in a way this panel does not recognise. Writing here would patch an instruction that is no longer the one described.`
}

export function readCodeValues(
  rom: RomImage,
  definitions: readonly CodeValueDefinition[] = EMERALD_US_NEW_GAME_CODE_VALUES
): readonly CodeValueReading[] {
  const readings: CodeValueReading[] = []

  for (const definition of definitions) {
    const variant = matchVariant(rom, definition)
    if (variant === undefined && definition.omitWhenUnmatched === true) continue

    const values = variant === undefined ? [] : variant.sites.map((site) => readSite(rom, site))

    readings.push({
      id: definition.id,
      kind: definition.kind,
      label: definition.label,
      detail: definition.detail,
      value: values[0] ?? 0,
      reference: definition.reference,
      minimum: definition.minimum,
      maximum: definition.maximum,
      blockedReason: variant === undefined ? unmatchedReason(definition) : null,
      sitesDisagree: values.some((value) => value !== values[0])
    })
  }

  return readings
}

export class CodeValueEditError extends Error {}

export interface CodeValueEditRequest {
  readonly id: string
  readonly value: number
}

export interface PlannedCodeValueEdit {
  readonly changeSet: ChangeSet
  readonly before: number
  /** Every site the write touches, so the panel can say it changed both. */
  readonly sites: number
}

/**
 * Writes one value across every site of whichever recognised shape this ROM
 * carries.
 *
 * Refuses when no shape matches rather than warning, because the failure mode
 * is a ROM that crashes when a new game starts rather than one that shows the
 * wrong number.
 */
export function planCodeValueEdit(
  rom: RomImage,
  request: CodeValueEditRequest,
  definitions: readonly CodeValueDefinition[] = EMERALD_US_NEW_GAME_CODE_VALUES
): PlannedCodeValueEdit {
  const definition = definitions.find((entry) => entry.id === request.id)
  if (!definition) throw new CodeValueEditError(`There is no code value named ${request.id}`)

  if (
    !Number.isInteger(request.value) ||
    request.value < definition.minimum ||
    request.value > definition.maximum
  ) {
    throw new CodeValueEditError(
      `${definition.label} takes ${definition.minimum} to ${definition.maximum}`
    )
  }

  const variant = matchVariant(rom, definition)
  if (variant === undefined) {
    const described = definition.variants[0]!.sites.map((site) => site.describedBy).join(' and ')
    throw new CodeValueEditError(
      `${definition.label} cannot be written: the code around ${described} has already been changed into a shape this panel does not recognise.`
    )
  }

  const builder = new ChangeSetBuilder(rom, definition.label)
  for (const site of variant.sites) {
    const bytes =
      site.width === 1
        ? Uint8Array.of(request.value & 0xff)
        : Uint8Array.of(
            request.value & 0xff,
            (request.value >>> 8) & 0xff,
            (request.value >>> 16) & 0xff,
            (request.value >>> 24) & 0xff
          )
    builder.patch(site.offset, bytes, `${definition.label} at ${site.describedBy}`)
  }

  return {
    changeSet: builder.build(),
    before: readSite(rom, variant.sites[0]!),
    sites: variant.sites.length
  }
}

/**
 * Putting an edited region back to the reference build, byte for byte.
 *
 * The values above edit *within* a recognised shape; a restore undoes the
 * shape change itself — an old tool's wholesale rewrite of the opening's code.
 * Restoring is only offered while two proofs hold: the bytes *around* the
 * region still read exactly as retail (so the region still sits where it was
 * measured, with the `bl` targets its retail bytes encode still meaningful),
 * and the region itself is either already retail or a rewrite this module
 * recognises. A region in any other state refuses, for the same reason the
 * values do: stomping retail bytes into recompiled code crashes a new game.
 */
export interface CodeRestoreDefinition {
  readonly id: string
  readonly label: string
  readonly detail: string
  /** Bytes around the region that must still read exactly as retail. */
  readonly guards: readonly GuardRun[]
  /**
   * The rewrite this restore knows how to undo, as guard runs over the
   * region's non-value bytes. Empty when the region is a bare operand — any
   * value there is the recognised edit, since the guards prove its owner.
   */
  readonly editedShapeGuards: readonly GuardRun[]
  readonly offset: RomOffset
  readonly retailBytes: readonly number[]
}

export const EMERALD_US_NEW_GAME_CODE_RESTORES: readonly CodeRestoreDefinition[] = [
  {
    id: 'warp-to-truck',
    label: 'The starting warp',
    detail:
      'Puts WarpToTruck back to the reference build byte for byte: a new game once again begins inside the moving truck, headed for the map its scripts unload onto, with no explicit landing tile. The starting map and spawn values above change with it.',
    guards: [
      // WarpToTruck's own prologue, and the next function's.
      { offset: 0x08_444c, bytes: [0x00, 0xb5, 0x81, 0xb0] },
      { offset: 0x08_446c, bytes: [0x00, 0xb5] }
    ],
    editedShapeGuards: REWRITTEN_WARP_GUARDS,
    offset: 0x08_4450,
    retailBytes: [
      0x01, 0x23, 0x5b, 0x42, 0x00, 0x93, 0x19, 0x20, 0x28, 0x21, 0x1a, 0x1c, 0x00, 0xf0, 0xc6,
      0xfb, 0x00, 0xf0, 0xba, 0xfb, 0x01, 0xb0, 0x01, 0xbc, 0x00, 0x47, 0x00, 0x00
    ]
  },
  {
    id: 'truck-sequence-task',
    label: 'The truck ride’s handler',
    detail:
      'ExecuteTruckSequence creates the task that plays the truck’s sounds and drives the camera shake. A common way to silence the ride is repointing that one literal at some harmless function instead; restoring points it back at Task_HandleTruckSequence, so the ride plays as retail shipped it.',
    guards: [
      // The literal pool's neighbouring words — metatile ids, the palette
      // buffer, CpuFastFill's argument — and the next function's prologue.
      {
        offset: 0x0f_b530,
        bytes: [0x1d, 0x02, 0x00, 0x00, 0x14, 0x7b, 0x03, 0x02, 0x00, 0x01, 0x00, 0x01]
      },
      { offset: 0x0f_b540, bytes: [0x70, 0xb5, 0x81, 0xb0] }
    ],
    editedShapeGuards: [],
    offset: 0x0f_b53c,
    retailBytes: [0x6d, 0xb3, 0x0f, 0x08]
  }
]

export type CodeRestoreState = 'retail' | 'edited' | 'unrecognized'

export interface CodeRestoreReading {
  readonly id: string
  readonly label: string
  readonly detail: string
  readonly state: CodeRestoreState
  /** How many bytes of the region differ from the reference build. */
  readonly differingBytes: number
  /** Set when the state is unrecognized: why restoring refuses. */
  readonly blockedReason: string | null
}

function guardsHold(rom: RomImage, guards: readonly GuardRun[]): boolean {
  return guards.every(({ offset, bytes }) => {
    if (offset + bytes.length > rom.size) return false
    return bytes.every((byte, index) => rom.readU8(offset + index) === byte)
  })
}

function restoreState(rom: RomImage, definition: CodeRestoreDefinition): CodeRestoreReading {
  const identity = { id: definition.id, label: definition.label, detail: definition.detail }

  const surroundingsIntact = guardsHold(rom, definition.guards)
  const differingBytes = definition.retailBytes.reduce(
    (count, byte, index) =>
      definition.offset + index < rom.size && rom.readU8(definition.offset + index) === byte
        ? count
        : count + 1,
    0
  )

  if (surroundingsIntact && differingBytes === 0) {
    return { ...identity, state: 'retail', differingBytes: 0, blockedReason: null }
  }
  if (surroundingsIntact && guardsHold(rom, definition.editedShapeGuards)) {
    return { ...identity, state: 'edited', differingBytes, blockedReason: null }
  }
  return {
    ...identity,
    state: 'unrecognized',
    differingBytes,
    blockedReason: `The code around ${definition.label.toLowerCase()} is not a rewrite this panel recognises, so putting retail bytes back could land inside instructions that have moved. Nothing is offered rather than a write that crashes a new game.`
  }
}

export function readCodeRestores(
  rom: RomImage,
  definitions: readonly CodeRestoreDefinition[] = EMERALD_US_NEW_GAME_CODE_RESTORES
): readonly CodeRestoreReading[] {
  return definitions.map((definition) => restoreState(rom, definition))
}

export interface PlannedCodeRestore {
  readonly changeSet: ChangeSet
  readonly differingBytes: number
}

export function planCodeRestore(
  rom: RomImage,
  id: string,
  definitions: readonly CodeRestoreDefinition[] = EMERALD_US_NEW_GAME_CODE_RESTORES
): PlannedCodeRestore {
  const definition = definitions.find((entry) => entry.id === id)
  if (!definition) throw new CodeValueEditError(`There is no code restore named ${id}`)

  const reading = restoreState(rom, definition)
  if (reading.state === 'unrecognized') {
    throw new CodeValueEditError(reading.blockedReason!)
  }
  if (reading.state === 'retail') {
    throw new CodeValueEditError(`${definition.label} already matches the reference build.`)
  }

  const changeSet = new ChangeSetBuilder(rom, `Restore ${definition.label.toLowerCase()}`)
    .patch(
      definition.offset,
      Uint8Array.from(definition.retailBytes),
      `${definition.label} back to the reference build`
    )
    .build()

  return { changeSet, differingBytes: reading.differingBytes }
}

export interface StartWarpTarget {
  readonly group: number
  readonly number: number
  readonly x: number
  readonly y: number
}

/**
 * CB2_NewGame's `gFieldCallback = ExecuteTruckSequence`, as a literal word, and
 * the words either side of it in the pool (gFieldCallback, gFieldCallback2).
 * The truck sequence runs on whatever map a new game lands on: it stamps the
 * truck's door blocks at (4,1)–(4,3), blacks the palettes and locks the player
 * for the ride. Pointing it at FieldCB_WarpExitFadeFromBlack instead — the
 * arrival every ordinary warp uses — is what lets a playtest land cleanly.
 */
const NEW_GAME_FIELD_CALLBACK = {
  offset: 0x08_5f44,
  guards: [
    { offset: 0x08_5f40, bytes: [0xac, 0x5d, 0x00, 0x03, 0xe1, 0xb4, 0x0f, 0x08] },
    { offset: 0x08_5f48, bytes: [0xb0, 0x5d, 0x00, 0x03] },
    // CB2_NewGame's own prologue, push {lr}.
    { offset: 0x08_5ef8, bytes: [0x00, 0xb5] }
  ],
  fadeFromBlack: [0xc9, 0xf3, 0x0a, 0x08]
} as const

/**
 * A new game that lands on one exact tile, for Play from here's throwaway copy.
 *
 * Retail's WarpToTruck has no landing tile at all, so the window becomes the
 * explicit-coordinates shape the older map tools install — the bytes
 * `REWRITTEN_WARP_GUARDS` recognises, with the four values filled in — from
 * either recognised shape. The proof is the restore's: the code around the
 * window must still read as retail, so the shifted `bl` lands where it was
 * measured to. Anything else refuses. The truck ride is skipped when its
 * literal is where retail keeps it, and noted when it is not.
 */
export function planPlaytestStart(
  rom: RomImage,
  to: StartWarpTarget
): { changeSet: ChangeSet; notes: string[] } {
  const restore = EMERALD_US_NEW_GAME_CODE_RESTORES.find((entry) => entry.id === 'warp-to-truck')!
  const reading = restoreState(rom, restore)
  if (reading.state === 'unrecognized') throw new CodeValueEditError(reading.blockedReason!)

  const bytes = new Uint8Array(restore.retailBytes.length)
  for (const run of REWRITTEN_WARP_GUARDS) bytes.set(run.bytes, run.offset - restore.offset)
  const values: readonly (readonly [CodeValueKind, number])[] = [
    ['map-group', to.group],
    ['map-number', to.number],
    ['spawn-x', to.x],
    ['spawn-y', to.y]
  ]
  for (const [kind, value] of values) {
    const definition = EMERALD_US_NEW_GAME_CODE_VALUES.find((entry) => entry.kind === kind)!
    if (!Number.isInteger(value) || value < definition.minimum || value > definition.maximum)
      throw new CodeValueEditError(
        `${definition.label} takes ${definition.minimum} to ${definition.maximum}, not ${value}`
      )
    const site = definition.variants.find(
      (variant) => variant.sites[0]!.guards === REWRITTEN_WARP_GUARDS
    )!.sites[0]!
    bytes[site.offset - restore.offset] = value
  }

  const builder = new ChangeSetBuilder(rom, 'Start a new game here').patch(
    restore.offset,
    bytes,
    'WarpToTruck with an explicit landing tile'
  )
  const notes: string[] = []
  if (guardsHold(rom, NEW_GAME_FIELD_CALLBACK.guards))
    builder.patch(
      NEW_GAME_FIELD_CALLBACK.offset,
      Uint8Array.from(NEW_GAME_FIELD_CALLBACK.fadeFromBlack),
      'Arrive with an ordinary fade instead of the truck ride'
    )
  else
    notes.push(
      'CB2_NewGame is not where retail keeps it, so the truck ride was left alone; it may play on arrival.'
    )
  return { changeSet: builder.build(), notes }
}
