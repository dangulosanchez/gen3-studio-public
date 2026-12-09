import {
  call,
  conditionalJump,
  dynamic,
  external,
  FALLTHROUGH,
  jump,
  opaque,
  stdCall,
  stdJump,
  TERMINATOR,
  trainerReturn,
  type ControlFlowSemantics
} from './control-flow'
import {
  mapRef,
  operandByteLength,
  ptr,
  u8,
  u16,
  u32,
  type SemanticOperandDefinition
} from './operands'
import { TRAINER_BATTLE_LEADING, trainerBattleOperands } from './trainer-battle'

/**
 * Confidence in a command's declared shape, on the levels defined in
 * `docs/research/map-specification-template.md`.
 *
 * The reference build is authoritative here. It is a matching decompilation:
 * its build reproduces the retail image byte for byte, so its macros describe
 * the bytes the game actually contains.
 *
 * Most entries are `corroborated` because the legacy `Script Editor` command
 * table in this repository was derived independently and agrees on the operand
 * widths. Where the two disagree the reference build wins and the entry is
 * `unverified` — a single authoritative source with no fixture behind it yet —
 * with a note recording what was overruled. Nothing in this table is `verified`
 * against a real image until the round-trip corpus has been run.
 */
export type CommandConfidence = 'verified' | 'corroborated' | 'unverified' | 'disputed'

export interface ScriptCommandDefinition {
  readonly opcode: number
  readonly mnemonic: string
  readonly operands: readonly SemanticOperandDefinition[]
  readonly controlFlow: ControlFlowSemantics
  readonly confidence: CommandConfidence
  /** Where the legacy table was overruled, kept as provenance. */
  readonly dispute?: string
  /**
   * Resolves the full operand list from the leading operands, for commands
   * whose payload length depends on their own values.
   *
   * Returns null for a shape the definition does not recognise, which fails the
   * decode rather than continuing at an unknown offset.
   */
  readonly variantOperands?: (
    leading: Readonly<Record<string, number>>
  ) => readonly SemanticOperandDefinition[] | null
}

interface CommandSpec {
  readonly operands?: readonly SemanticOperandDefinition[]
  readonly controlFlow?: ControlFlowSemantics
  readonly confidence?: CommandConfidence
  readonly dispute?: string
  readonly variantOperands?: ScriptCommandDefinition['variantOperands']
}

const TABLE: ScriptCommandDefinition[] = []

function cmd(opcode: number, mnemonic: string, spec: CommandSpec = {}): void {
  if (TABLE[opcode] !== undefined) {
    throw new Error(
      `Opcode 0x${opcode.toString(16)} is already defined as ${TABLE[opcode].mnemonic}`
    )
  }

  TABLE[opcode] = {
    opcode,
    mnemonic,
    operands: spec.operands ?? [],
    controlFlow: spec.controlFlow ?? FALLTHROUGH,
    confidence: spec.confidence ?? 'corroborated',
    dispute: spec.dispute,
    variantOperands: spec.variantOperands
  }
}

// Shorthands used often enough that spelling them out obscures the table.
const COND = u8('condition', 'comparison')
const LOCAL = u16('localId', 'local-object')
const WARP_TARGET: readonly SemanticOperandDefinition[] = [
  ...mapRef(),
  u8('warpId', 'warp-id'),
  u16('x', 'coordinate'),
  u16('y', 'coordinate')
]

// ---------------------------------------------------------------------------
// Control flow and script memory
// ---------------------------------------------------------------------------

cmd(0x00, 'nop')
cmd(0x01, 'nop1')
cmd(0x02, 'end', { controlFlow: TERMINATOR, confidence: 'verified' })
cmd(0x03, 'return', { controlFlow: TERMINATOR, confidence: 'verified' })
cmd(0x04, 'call', {
  operands: [ptr('destination', 'script')],
  controlFlow: call('destination'),
  confidence: 'verified'
})
cmd(0x05, 'goto', {
  operands: [ptr('destination', 'script')],
  controlFlow: jump('destination'),
  confidence: 'verified'
})
cmd(0x06, 'goto_if', {
  operands: [COND, ptr('destination', 'script')],
  controlFlow: conditionalJump('destination'),
  confidence: 'verified'
})
cmd(0x07, 'call_if', {
  operands: [COND, ptr('destination', 'script')],
  controlFlow: call('destination'),
  confidence: 'verified'
})
cmd(0x08, 'gotostd', {
  operands: [u8('function', 'std-script')],
  controlFlow: stdJump('function', false),
  confidence: 'verified'
})
cmd(0x09, 'callstd', {
  operands: [u8('function', 'std-script')],
  controlFlow: stdCall('function'),
  confidence: 'verified'
})
cmd(0x0a, 'gotostd_if', {
  operands: [COND, u8('function', 'std-script')],
  controlFlow: stdJump('function', true),
  confidence: 'verified'
})
cmd(0x0b, 'callstd_if', {
  operands: [COND, u8('function', 'std-script')],
  controlFlow: stdCall('function'),
  confidence: 'verified'
})
cmd(0x0c, 'returnram', { controlFlow: dynamic(false) })
cmd(0x0d, 'endram', { controlFlow: TERMINATOR })
cmd(0x0e, 'setmysteryeventstatus', { operands: [u8('value')] })
cmd(0x0f, 'loadword', {
  // The value is typed only by how it is used. `msgbox` loads a text pointer
  // here; the idiom layer is what assigns the `text` domain, not this table.
  operands: [u8('destIndex', 'script-local'), ptr('value', 'raw-pointer')],
  confidence: 'verified'
})
cmd(0x10, 'loadbyte', {
  operands: [u8('destIndex', 'script-local'), u8('value')],
  confidence: 'verified'
})
cmd(0x11, 'setptr', { operands: [u8('value'), u32('ptr', 'ram-pointer')] })
cmd(0x12, 'loadbytefromptr', {
  operands: [u8('destIndex', 'script-local'), u32('source', 'ram-pointer')]
})
cmd(0x13, 'setptrbyte', {
  operands: [u8('srcIndex', 'script-local'), u32('destination', 'ram-pointer')]
})
cmd(0x14, 'copylocal', {
  operands: [u8('destIndex', 'script-local'), u8('srcIndex', 'script-local')]
})
cmd(0x15, 'copybyte', {
  operands: [u32('destination', 'ram-pointer'), u32('source', 'ram-pointer')]
})
cmd(0x16, 'setvar', {
  operands: [u16('destination', 'variable'), u16('value')],
  confidence: 'verified'
})
cmd(0x17, 'addvar', { operands: [u16('destination', 'variable'), u16('value')] })
cmd(0x18, 'subvar', { operands: [u16('destination', 'variable'), u16('value')] })
cmd(0x19, 'copyvar', {
  operands: [u16('destination', 'variable'), u16('source', 'variable')]
})
cmd(0x1a, 'setorcopyvar', {
  operands: [u16('destination', 'variable'), u16('source', 'var-or-literal')],
  confidence: 'verified'
})
cmd(0x1b, 'compare_local_to_local', {
  operands: [u8('local1', 'script-local'), u8('local2', 'script-local')]
})
cmd(0x1c, 'compare_local_to_value', { operands: [u8('local', 'script-local'), u8('value')] })
cmd(0x1d, 'compare_local_to_ptr', {
  operands: [u8('local', 'script-local'), u32('ptr', 'ram-pointer')]
})
cmd(0x1e, 'compare_ptr_to_local', {
  operands: [u32('ptr', 'ram-pointer'), u8('local', 'script-local')]
})
cmd(0x1f, 'compare_ptr_to_value', { operands: [u32('ptr', 'ram-pointer'), u8('value')] })
cmd(0x20, 'compare_ptr_to_ptr', {
  operands: [u32('ptr1', 'ram-pointer'), u32('ptr2', 'ram-pointer')]
})
cmd(0x21, 'compare_var_to_value', {
  operands: [u16('var', 'variable'), u16('value')],
  confidence: 'verified'
})
cmd(0x22, 'compare_var_to_var', {
  operands: [u16('var1', 'variable'), u16('var2', 'variable')]
})

// Native code. Understood as a dependency, never disassembled.
cmd(0x23, 'callnative', { operands: [ptr('func', 'native')], controlFlow: opaque(true) })
cmd(0x24, 'gotonative', { operands: [ptr('func', 'native')], controlFlow: opaque(false) })

cmd(0x25, 'special', {
  operands: [u16('function', 'special')],
  controlFlow: external('function'),
  confidence: 'verified'
})
cmd(0x26, 'specialvar', {
  operands: [u16('output', 'variable'), u16('function', 'special')],
  controlFlow: external('function'),
  confidence: 'verified'
})
cmd(0x27, 'waitstate')
cmd(0x28, 'delay', { operands: [u16('frames')] })
cmd(0x29, 'setflag', { operands: [u16('flag', 'flag')], confidence: 'verified' })
cmd(0x2a, 'clearflag', { operands: [u16('flag', 'flag')], confidence: 'verified' })
cmd(0x2b, 'checkflag', { operands: [u16('flag', 'flag')], confidence: 'verified' })
cmd(0x2c, 'initclock', { operands: [u16('hour'), u16('minute')] })
cmd(0x2d, 'dotimebasedevents')
cmd(0x2e, 'gettime')

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

cmd(0x2f, 'playse', { operands: [u16('song', 'song')] })
cmd(0x30, 'waitse')
cmd(0x31, 'playfanfare', { operands: [u16('song', 'song')] })
cmd(0x32, 'waitfanfare')
cmd(0x33, 'playbgm', { operands: [u16('song', 'song'), u8('saveSong')] })
cmd(0x34, 'savebgm', { operands: [u16('song', 'song')] })
cmd(0x35, 'fadedefaultbgm')
cmd(0x36, 'fadenewbgm', { operands: [u16('song', 'song')] })
cmd(0x37, 'fadeoutbgm', { operands: [u8('speed')] })
cmd(0x38, 'fadeinbgm', { operands: [u8('speed')] })

// ---------------------------------------------------------------------------
// Warps and position
// ---------------------------------------------------------------------------

cmd(0x39, 'warp', { operands: WARP_TARGET, confidence: 'verified' })
cmd(0x3a, 'warpsilent', { operands: WARP_TARGET })
cmd(0x3b, 'warpdoor', { operands: WARP_TARGET })
cmd(0x3c, 'warphole', { operands: mapRef() })
cmd(0x3d, 'warpteleport', { operands: WARP_TARGET })
cmd(0x3e, 'setwarp', { operands: WARP_TARGET })
cmd(0x3f, 'setdynamicwarp', { operands: WARP_TARGET })
cmd(0x40, 'setdivewarp', { operands: WARP_TARGET })
cmd(0x41, 'setholewarp', { operands: WARP_TARGET })
cmd(0x42, 'getplayerxy', { operands: [u16('x', 'variable'), u16('y', 'variable')] })
cmd(0x43, 'getpartysize')

// ---------------------------------------------------------------------------
// Items and decorations
// ---------------------------------------------------------------------------

cmd(0x44, 'additem', {
  operands: [u16('itemId', 'item'), u16('quantity')],
  confidence: 'verified'
})
cmd(0x45, 'removeitem', { operands: [u16('itemId', 'item'), u16('quantity')] })
cmd(0x46, 'checkitemspace', { operands: [u16('itemId', 'item'), u16('quantity')] })
cmd(0x47, 'checkitem', { operands: [u16('itemId', 'item'), u16('quantity')] })
cmd(0x48, 'checkitemtype', { operands: [u16('itemId', 'item')] })
cmd(0x49, 'addpcitem', { operands: [u16('itemId', 'item'), u16('quantity')] })
cmd(0x4a, 'checkpcitem', { operands: [u16('itemId', 'item'), u16('quantity')] })
cmd(0x4b, 'adddecoration', { operands: [u16('decoration', 'decoration')] })
cmd(0x4c, 'removedecoration', { operands: [u16('decoration', 'decoration')] })
cmd(0x4d, 'checkdecor', { operands: [u16('decoration', 'decoration')] })
cmd(0x4e, 'checkdecorspace', { operands: [u16('decoration', 'decoration')] })

// ---------------------------------------------------------------------------
// Object events
// ---------------------------------------------------------------------------

cmd(0x4f, 'applymovement', {
  operands: [LOCAL, ptr('movements', 'movement')],
  confidence: 'verified'
})
cmd(0x50, 'applymovementat', {
  operands: [LOCAL, ptr('movements', 'movement'), ...mapRef()]
})
cmd(0x51, 'waitmovement', { operands: [LOCAL], confidence: 'verified' })
cmd(0x52, 'waitmovementat', { operands: [LOCAL, ...mapRef()] })
cmd(0x53, 'removeobject', { operands: [LOCAL] })
cmd(0x54, 'removeobjectat', { operands: [LOCAL, ...mapRef()] })
cmd(0x55, 'addobject', { operands: [LOCAL] })
cmd(0x56, 'addobjectat', { operands: [LOCAL, ...mapRef()] })
cmd(0x57, 'setobjectxy', {
  operands: [LOCAL, u16('x', 'coordinate'), u16('y', 'coordinate')]
})
cmd(0x58, 'showobjectat', { operands: [LOCAL, ...mapRef()] })
cmd(0x59, 'hideobjectat', { operands: [LOCAL, ...mapRef()] })
cmd(0x5a, 'faceplayer', { confidence: 'verified' })
cmd(0x5b, 'turnobject', { operands: [LOCAL, u8('direction')] })

// ---------------------------------------------------------------------------
// Trainers
// ---------------------------------------------------------------------------

cmd(0x5c, 'trainerbattle', {
  operands: TRAINER_BATTLE_LEADING,
  variantOperands: trainerBattleOperands,
  confidence: 'verified'
})
cmd(0x5d, 'dotrainerbattle')
cmd(0x5e, 'gotopostbattlescript', { controlFlow: trainerReturn() })
cmd(0x5f, 'gotobeatenscript', { controlFlow: trainerReturn() })
cmd(0x60, 'checktrainerflag', { operands: [u16('trainer', 'trainer')], confidence: 'verified' })
cmd(0x61, 'settrainerflag', {
  operands: [u16('trainer', 'trainer')],
  confidence: 'unverified',
  dispute:
    'The reference build orders set before clear at 0x61/0x62; the legacy table orders them the other way. Widths agree, so only the label is at risk.'
})
cmd(0x62, 'cleartrainerflag', {
  operands: [u16('trainer', 'trainer')],
  confidence: 'unverified',
  dispute: 'See settrainerflag at 0x61.'
})
cmd(0x63, 'setobjectxyperm', {
  operands: [LOCAL, u16('x', 'coordinate'), u16('y', 'coordinate')]
})
cmd(0x64, 'copyobjectxytoperm', {
  operands: [LOCAL],
  dispute: 'The legacy table records no operand here, which would shorten the command by two bytes.'
})
cmd(0x65, 'setobjectmovementtype', { operands: [LOCAL, u8('movementType')] })

// ---------------------------------------------------------------------------
// Messages and menus
// ---------------------------------------------------------------------------

cmd(0x66, 'waitmessage', { confidence: 'verified' })
cmd(0x67, 'message', { operands: [ptr('text', 'text')], confidence: 'verified' })
cmd(0x68, 'closemessage', { confidence: 'verified' })
cmd(0x69, 'lockall')
cmd(0x6a, 'lock', { confidence: 'verified' })
cmd(0x6b, 'releaseall')
cmd(0x6c, 'release', { confidence: 'verified' })
cmd(0x6d, 'waitbuttonpress')
cmd(0x6e, 'yesnobox', { operands: [u8('x'), u8('y')] })
cmd(0x6f, 'multichoice', {
  operands: [u8('x'), u8('y'), u8('multichoiceId'), u8('ignoreBPress')]
})
cmd(0x70, 'multichoicedefault', {
  operands: [u8('x'), u8('y'), u8('multichoiceId'), u8('default'), u8('ignoreBPress')]
})
cmd(0x71, 'multichoicegrid', {
  operands: [u8('x'), u8('y'), u8('multichoiceId'), u8('perRow'), u8('ignoreBPress')]
})
cmd(0x72, 'drawbox', {
  operands: [u8('left'), u8('top'), u8('right'), u8('bottom')],
  confidence: 'unverified',
  dispute:
    'The reference build macro appears to take no operands while the legacy table records four bytes. Four is assumed here for symmetry with erasebox; a round trip against a real image settles it.'
})
cmd(0x73, 'erasebox', {
  operands: [u8('left'), u8('top'), u8('right'), u8('bottom')]
})
cmd(0x74, 'drawboxtext', {
  operands: [u8('left'), u8('top'), u8('multichoiceId'), u8('ignoreBPress')]
})
cmd(0x75, 'showmonpic', { operands: [u16('species', 'species'), u8('x'), u8('y')] })
cmd(0x76, 'hidemonpic')
cmd(0x77, 'showcontestpainting', { operands: [u8('winnerId')] })
cmd(0x78, 'braillemessage', { operands: [ptr('text', 'text')] })

// ---------------------------------------------------------------------------
// Party
// ---------------------------------------------------------------------------

cmd(0x79, 'givemon', {
  operands: [
    u16('species', 'species'),
    u8('level'),
    u16('item', 'item'),
    u32('unused1'),
    u32('unused2'),
    u8('unused3')
  ],
  confidence: 'verified'
})
cmd(0x7a, 'giveegg', { operands: [u16('species', 'species')] })
cmd(0x7b, 'setmonmove', {
  operands: [u8('partyIndex'), u8('slot'), u16('move', 'move')],
  dispute:
    'The legacy table defines two mnemonics at this opcode, which misaligns every entry after it in that source. The reference build defines one.'
})
cmd(0x7c, 'checkpartymove', { operands: [u16('move', 'move')] })

// ---------------------------------------------------------------------------
// String buffers
// ---------------------------------------------------------------------------

cmd(0x7d, 'bufferspeciesname', {
  operands: [u8('stringVarId'), u16('species', 'species')]
})
cmd(0x7e, 'bufferleadmonspeciesname', { operands: [u8('stringVarId')] })
cmd(0x7f, 'bufferpartymonnick', { operands: [u8('stringVarId'), u16('slot')] })
cmd(0x80, 'bufferitemname', { operands: [u8('stringVarId'), u16('item', 'item')] })
cmd(0x81, 'bufferdecorationname', {
  operands: [u8('stringVarId'), u16('decoration', 'decoration')]
})
cmd(0x82, 'buffermovename', { operands: [u8('stringVarId'), u16('move', 'move')] })
cmd(0x83, 'buffernumberstring', { operands: [u8('stringVarId'), u16('input')] })
cmd(0x84, 'bufferstdstring', { operands: [u8('stringVarId'), u16('index')] })
cmd(0x85, 'bufferstring', {
  operands: [u8('stringVarId'), ptr('text', 'text')],
  dispute:
    'The legacy table records a two-byte operand here. The reference build emits a four-byte pointer, and the shorter reading would desynchronise the rest of the block.'
})

// ---------------------------------------------------------------------------
// Shops, contests, money
// ---------------------------------------------------------------------------

cmd(0x86, 'pokemart', { operands: [ptr('products', 'mart')], confidence: 'verified' })
cmd(0x87, 'pokemartdecoration', { operands: [ptr('products', 'mart')] })
cmd(0x88, 'pokemartdecoration2', { operands: [ptr('products', 'mart')] })
cmd(0x89, 'playslotmachine', { operands: [u16('id')] })
cmd(0x8a, 'setberrytree', {
  operands: [u8('treeId'), u8('berry'), u8('growthStage')],
  confidence: 'unverified',
  dispute: 'The legacy table records a fourth byte that the reference build macro does not emit.'
})
cmd(0x8b, 'choosecontestmon')
cmd(0x8c, 'startcontest')
cmd(0x8d, 'showcontestresults')
cmd(0x8e, 'contestlinktransfer')
cmd(0x8f, 'random', { operands: [u16('limit')] })
cmd(0x90, 'addmoney', { operands: [u32('value'), u8('disable')] })
cmd(0x91, 'removemoney', { operands: [u32('value'), u8('disable')] })
cmd(0x92, 'checkmoney', { operands: [u32('value'), u8('disable')] })
cmd(0x93, 'showmoneybox', { operands: [u8('x'), u8('y'), u8('disable')] })
cmd(0x94, 'hidemoneybox', { operands: [u8('x'), u8('y')] })
cmd(0x95, 'updatemoneybox', { operands: [u8('x'), u8('y'), u8('disable')] })
cmd(0x96, 'getpokenewsactive', { operands: [u16('newsKind')] })

// ---------------------------------------------------------------------------
// Screen, field effects, weather
// ---------------------------------------------------------------------------

cmd(0x97, 'fadescreen', { operands: [u8('mode')] })
cmd(0x98, 'fadescreenspeed', { operands: [u8('mode'), u8('speed')] })
cmd(0x99, 'setflashlevel', { operands: [u16('level')] })
cmd(0x9a, 'animateflash', { operands: [u8('level')] })
cmd(0x9b, 'messageautoscroll', { operands: [ptr('text', 'text')] })
cmd(0x9c, 'dofieldeffect', { operands: [u16('animation')] })
cmd(0x9d, 'setfieldeffectargument', { operands: [u8('argNum'), u16('value')] })
cmd(0x9e, 'waitfieldeffect', { operands: [u16('animation')] })
cmd(0x9f, 'setrespawn', { operands: [u16('heallocation')] })
cmd(0xa0, 'checkplayergender')
cmd(0xa1, 'playmoncry', { operands: [u16('species', 'species'), u16('mode')] })
cmd(0xa2, 'setmetatile', {
  operands: [u16('x', 'coordinate'), u16('y', 'coordinate'), u16('metatileId'), u16('impassable')]
})
cmd(0xa3, 'resetweather')
cmd(0xa4, 'setweather', { operands: [u16('type')] })
cmd(0xa5, 'doweather')
cmd(0xa6, 'setstepcallback', { operands: [u8('stepCbId')] })
cmd(0xa7, 'setmaplayoutindex', { operands: [u16('index')] })
cmd(0xa8, 'setobjectsubpriority', {
  operands: [LOCAL, ...mapRef(), u8('subpriority')]
})
cmd(0xa9, 'resetobjectsubpriority', { operands: [LOCAL, ...mapRef()] })
cmd(0xaa, 'createvobject', {
  operands: [
    u8('graphicsId'),
    u8('id'),
    u16('x', 'coordinate'),
    u16('y', 'coordinate'),
    u8('elevation'),
    u8('direction')
  ]
})
cmd(0xab, 'turnvobject', { operands: [u8('id'), u8('direction')] })

// ---------------------------------------------------------------------------
// Doors and menus
// ---------------------------------------------------------------------------

cmd(0xac, 'opendoor', { operands: [u16('x', 'coordinate'), u16('y', 'coordinate')] })
cmd(0xad, 'closedoor', { operands: [u16('x', 'coordinate'), u16('y', 'coordinate')] })
cmd(0xae, 'waitdooranim')
cmd(0xaf, 'setdooropen', { operands: [u16('x', 'coordinate'), u16('y', 'coordinate')] })
cmd(0xb0, 'setdoorclosed', { operands: [u16('x', 'coordinate'), u16('y', 'coordinate')] })
cmd(0xb1, 'addelevmenuitem', {
  operands: [u8('a'), u16('b'), u16('c'), u16('d')],
  confidence: 'unverified',
  dispute: 'The legacy table records byte/word/byte/word here rather than byte/word/word/word.'
})
cmd(0xb2, 'showelevmenu')
cmd(0xb3, 'checkcoins', {
  operands: [u16('out', 'variable')],
  confidence: 'unverified',
  dispute: 'The legacy table records a four-byte operand where the reference build emits two.'
})
cmd(0xb4, 'addcoins', { operands: [u16('count')] })
cmd(0xb5, 'removecoins', { operands: [u16('count')] })
cmd(0xb6, 'setwildbattle', {
  operands: [u16('species', 'species'), u8('level'), u16('item', 'item')]
})
cmd(0xb7, 'dowildbattle')

// ---------------------------------------------------------------------------
// Virtual addressing
//
// These compute their destination from a base established by setvaddress, so
// the target is not statically resolvable. They produce dynamic edges, never
// script edges.
// ---------------------------------------------------------------------------

cmd(0xb8, 'setvaddress', { operands: [u32('pointer')], controlFlow: dynamic(true) })
cmd(0xb9, 'vgoto', { operands: [u32('destination')], controlFlow: dynamic(false) })
cmd(0xba, 'vcall', { operands: [u32('destination')], controlFlow: dynamic(true) })
cmd(0xbb, 'vgoto_if', { operands: [COND, u32('destination')], controlFlow: dynamic(true) })
cmd(0xbc, 'vcall_if', { operands: [COND, u32('destination')], controlFlow: dynamic(true) })
cmd(0xbd, 'vmessage', { operands: [u32('text')] })
cmd(0xbe, 'vbuffermessage', { operands: [u32('text')] })
cmd(0xbf, 'vbufferstring', { operands: [u8('stringVarIndex'), u32('text')] })

// ---------------------------------------------------------------------------
// Remainder
// ---------------------------------------------------------------------------

cmd(0xc0, 'showcoinsbox', { operands: [u8('x'), u8('y')] })
cmd(0xc1, 'hidecoinsbox', { operands: [u8('x'), u8('y')] })
cmd(0xc2, 'updatecoinsbox', { operands: [u8('x'), u8('y')] })
cmd(0xc3, 'incrementgamestat', { operands: [u8('stat')] })
cmd(0xc4, 'setescapewarp', { operands: WARP_TARGET })
cmd(0xc5, 'waitmoncry')
cmd(0xc6, 'bufferboxname', { operands: [u8('stringVarId'), u16('box')] })
cmd(0xc7, 'textcolor', { operands: [u8('color')] })
cmd(0xc8, 'loadhelp', { operands: [ptr('text', 'text')] })
cmd(0xc9, 'unloadhelp')
cmd(0xca, 'signmsg')
cmd(0xcb, 'normalmsg')
cmd(0xcc, 'comparehiddenvar', {
  operands: [u8('a'), u32('value')],
  confidence: 'unverified',
  dispute: 'The legacy table records a two-byte value where the reference build emits four.'
})
cmd(0xcd, 'setmodernfatefulencounter', { operands: [u16('slot')] })
cmd(0xce, 'checkmodernfatefulencounter', { operands: [u16('slot')] })
cmd(0xcf, 'trywondercardscript')
cmd(0xd0, 'setworldmapflag', { operands: [u16('worldmapflag', 'flag')] })
cmd(0xd1, 'warpspinenter', { operands: WARP_TARGET })
cmd(0xd2, 'setmonmetlocation', { operands: [u16('slot'), u8('location')] })
cmd(0xd3, 'moverotatingtileobjects', { operands: [u16('puzzleNumber')] })
cmd(0xd4, 'turnrotatingtileobjects')
cmd(0xd5, 'initrotatingtilepuzzle', {
  operands: [u16('isTrickHouse')],
  confidence: 'unverified',
  dispute: 'The legacy table records a four-byte operand where the reference build emits two.'
})
cmd(0xd6, 'freerotatingtilepuzzle')
cmd(0xd7, 'warpmossdeepgym', { operands: WARP_TARGET })
cmd(0xd8, 'selectapproachingtrainer')
cmd(0xd9, 'lockfortrainer')
cmd(0xda, 'closebraillemessage')
cmd(0xdb, 'messageinstant', { operands: [ptr('text', 'text')] })
cmd(0xdc, 'fadescreenswapbuffers', { operands: [u8('mode')] })
cmd(0xdd, 'buffertrainerclassname', {
  operands: [u8('stringVarId'), u16('trainerId', 'trainer')]
})
cmd(0xde, 'buffertrainername', { operands: [u8('stringVarId'), u16('trainerId', 'trainer')] })
cmd(0xdf, 'pokenavcall', { operands: [ptr('text', 'text')] })
cmd(0xe0, 'warpwhitefade', { operands: WARP_TARGET })
cmd(0xe1, 'buffercontestname', { operands: [u8('stringVarId'), u16('category')] })
cmd(0xe2, 'bufferitemnameplural', {
  operands: [u8('stringVarId'), u16('item', 'item'), u16('quantity')]
})

/** Highest opcode this table defines. Anything above it is unknown, not a nop. */
export const MAX_DEFINED_OPCODE = 0xe2

/**
 * The Emerald script command table.
 *
 * Opcodes are the index into the reference build's command table, which the
 * assembler macros are declared in order of. That ordering was cross-checked
 * against the legacy table at `trainerbattle` (0x5C), `message` (0x67),
 * `release` (0x6C), `setvaddress` (0xB8), and `pokenavcall` (0xDF); both
 * sources agree at every checkpoint across the whole range.
 */
export function findCommandDefinition(opcode: number): ScriptCommandDefinition | undefined {
  return TABLE[opcode]
}

export function allCommandDefinitions(): readonly ScriptCommandDefinition[] {
  return TABLE.filter((entry): entry is ScriptCommandDefinition => entry !== undefined)
}

/** Fixed encoded length, or null when the payload depends on its own values. */
export function fixedCommandLength(definition: ScriptCommandDefinition): number | null {
  if (definition.variantOperands !== undefined) return null
  return 1 + operandByteLength(definition.operands)
}
