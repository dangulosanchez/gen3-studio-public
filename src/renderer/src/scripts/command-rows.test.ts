import { describe, expect, it } from 'vitest'
import {
  currentLineStart,
  currentMovementActionSpan,
  currentMsgboxTextSpan,
  currentOperandContext,
  currentQuotedTextSpan,
  formatCommandRow,
  formatScriptBlocks,
  leadingMnemonicToken,
  parseCommandRow,
  parseScriptBlocks,
  currentOperandTokenSpan,
  operandDomainAt
} from './command-rows'

describe('parseCommandRow / formatCommandRow — raw commands', () => {
  it('round-trips a plain command', () => {
    const spec = parseCommandRow('setflag 0x900')
    expect(spec).toEqual({ mnemonic: 'setflag', operands: [0x900] })
    expect(formatCommandRow(spec!)).toBe('setflag 0x900')
  })

  it('round-trips giveitem — already all-numeric, no special case needed', () => {
    const spec = parseCommandRow('giveitem 0xd, 0x1')
    expect(spec).toEqual({ mnemonic: 'giveitem', operands: [0xd, 1] })
    expect(formatCommandRow(spec!)).toBe('giveitem 0xd, 0x1')
  })

  it('a mnemonic with no operands parses to an empty list', () => {
    expect(parseCommandRow('end')).toEqual({ mnemonic: 'end', operands: [] })
  })
})

describe('parseCommandRow / formatCommandRow — msgbox', () => {
  it('parses text and type', () => {
    const spec = parseCommandRow('msgbox "Hello there!", 0x4')
    expect(spec).toEqual({ mnemonic: 'msgbox', operands: [4], text: 'Hello there!' })
  })

  it('round-trips through formatCommandRow', () => {
    const spec = { mnemonic: 'msgbox', operands: [4], text: 'Hello there!' }
    expect(formatCommandRow(spec)).toBe('msgbox "Hello there!", 0x4')
    expect(parseCommandRow(formatCommandRow(spec))).toEqual(spec)
  })

  it('handles an embedded escaped quote', () => {
    const spec = { mnemonic: 'msgbox', operands: [4], text: 'She said "hi".' }
    const formatted = formatCommandRow(spec)
    expect(formatted).toBe('msgbox "She said \\"hi\\".", 0x4')
    expect(parseCommandRow(formatted)).toEqual(spec)
  })

  it('accepts a decimal type', () => {
    expect(parseCommandRow('msgbox "Hi.", 4')).toEqual({
      mnemonic: 'msgbox',
      operands: [4],
      text: 'Hi.'
    })
  })

  it('refuses a missing closing quote', () => {
    expect(parseCommandRow('msgbox "Hello, 0x4')).toBeNull()
  })

  it('refuses a missing type', () => {
    expect(parseCommandRow('msgbox "Hello there!"')).toBeNull()
  })

  it('refuses an unparseable type', () => {
    expect(parseCommandRow('msgbox "Hi.", not-a-number')).toBeNull()
  })
})

describe('parseCommandRow / formatCommandRow — applymovement', () => {
  it('parses the local id and a space-separated movement list', () => {
    const spec = parseCommandRow('applymovement 0xff, [right right run_up]')
    expect(spec).toEqual({
      mnemonic: 'applymovement',
      operands: [0xff],
      movements: ['right', 'right', 'run_up']
    })
  })

  it('round-trips through formatCommandRow', () => {
    const spec = { mnemonic: 'applymovement', operands: [0xff], movements: ['right', 'face_down'] }
    expect(formatCommandRow(spec)).toBe('applymovement 0xff, [right face_down]')
    expect(parseCommandRow(formatCommandRow(spec))).toEqual(spec)
  })

  it('accepts a decimal local id', () => {
    expect(parseCommandRow('applymovement 255, [right]')).toEqual({
      mnemonic: 'applymovement',
      operands: [255],
      movements: ['right']
    })
  })

  it('parses an empty bracket as an empty list — expandIdiomCommands refuses it, not the parser', () => {
    expect(parseCommandRow('applymovement 0xff, []')).toEqual({
      mnemonic: 'applymovement',
      operands: [0xff],
      movements: []
    })
  })

  it('refuses a missing closing bracket', () => {
    expect(parseCommandRow('applymovement 0xff, [right')).toBeNull()
  })

  it('refuses an unparseable local id', () => {
    expect(parseCommandRow('applymovement not-a-number, [right]')).toBeNull()
  })
})

describe('parseCommandRow / formatCommandRow — trainerbattle idioms', () => {
  // No local id — the real pret convenience macros of the same name never
  // take one either, hardcoding LOCALID_NONE internally.
  it('parses trainerbattle_single (2 texts) and round-trips', () => {
    const line = 'trainerbattle_single 0x1, "Ready?", "Argh!"'
    const spec = parseCommandRow(line)
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_single',
      operands: [1],
      texts: ['Ready?', 'Argh!']
    })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('parses trainerbattle_no_intro (1 text) and round-trips', () => {
    const line = 'trainerbattle_no_intro 0x1, "Argh!"'
    const spec = parseCommandRow(line)
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_no_intro',
      operands: [1],
      texts: ['Argh!']
    })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('parses trainerbattle_double (3 texts) and round-trips', () => {
    const line = 'trainerbattle_double 0x1, "Ready?", "Argh!", "Not enough!"'
    const spec = parseCommandRow(line)
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_double',
      operands: [1],
      texts: ['Ready?', 'Argh!', 'Not enough!']
    })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('parses trainerbattle_rematch (2 texts) and round-trips', () => {
    const line = 'trainerbattle_rematch 0x1, "Back again?", "Argh!"'
    const spec = parseCommandRow(line)
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_rematch',
      operands: [1],
      texts: ['Back again?', 'Argh!']
    })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('parses trainerbattle_rematch_double (3 texts) and round-trips', () => {
    const line = 'trainerbattle_rematch_double 0x1, "a", "b", "c"'
    const spec = parseCommandRow(line)
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_rematch_double',
      operands: [1],
      texts: ['a', 'b', 'c']
    })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('preserves internal whitespace inside a quoted text — matched before the generic whitespace split runs', () => {
    const spec = parseCommandRow('trainerbattle_single 0x1, "Hello   there", "Bye"')
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_single',
      operands: [1],
      texts: ['Hello   there', 'Bye']
    })
  })

  it('does not mistake a comma inside quoted text for a token separator', () => {
    const spec = parseCommandRow('trainerbattle_double 0x1, "Hi, there", "Bye", "Nope"')
    expect(spec).toEqual({
      mnemonic: 'trainerbattle_double',
      operands: [1],
      texts: ['Hi, there', 'Bye', 'Nope']
    })
  })

  it('round-trips an escaped quote inside the text', () => {
    const spec = { mnemonic: 'trainerbattle_no_intro', operands: [1], texts: ['Say "hi"'] }
    const line = formatCommandRow(spec)
    expect(line).toBe('trainerbattle_no_intro 0x1, "Say \\"hi\\""')
    expect(parseCommandRow(line)).toEqual(spec)
  })

  it('refuses the wrong text count', () => {
    expect(parseCommandRow('trainerbattle_single 0x1, "only one"')).toBeNull()
    expect(parseCommandRow('trainerbattle_double 0x1, "one", "two"')).toBeNull()
  })

  it('refuses a non-numeric trainer id', () => {
    expect(parseCommandRow('trainerbattle_single not-a-number, "a", "b"')).toBeNull()
  })

  it('refuses an unterminated quote', () => {
    expect(parseCommandRow('trainerbattle_double 0x1, "intro, "defeat", "extra"')).toBeNull()
  })

  it('formatCommandRow throws on a hand-built spec missing its operand/text slots', () => {
    expect(() =>
      formatCommandRow({ mnemonic: 'trainerbattle_single', operands: [], texts: ['a', 'b'] })
    ).toThrow(/missing its operand\/text slots/u)
  })
})

describe('parseCommandRow / formatCommandRow — single-text-pointer idioms', () => {
  it.each([
    'message',
    'braillemessage',
    'messageautoscroll',
    'loadhelp',
    'messageinstant',
    'pokenavcall'
  ])('%s "text" round-trips', (mnemonic) => {
    const line = `${mnemonic} "Hello there!"`
    const spec = parseCommandRow(line)
    expect(spec).toEqual({ mnemonic, operands: [], text: 'Hello there!' })
    expect(formatCommandRow(spec!)).toBe(line)
  })

  it('round-trips an escaped quote inside the text', () => {
    const spec = { mnemonic: 'loadhelp', operands: [], text: 'She said "hi".' }
    const line = formatCommandRow(spec)
    expect(line).toBe('loadhelp "She said \\"hi\\"."')
    expect(parseCommandRow(line)).toEqual(spec)
  })

  it('refuses a missing closing quote', () => {
    expect(parseCommandRow('message "Hello')).toBeNull()
  })

  it('refuses a trailing operand — these idioms take text only', () => {
    expect(parseCommandRow('message "Hi.", 0x4')).toBeNull()
  })
})

describe('parseCommandRow / formatCommandRow — pokemart family', () => {
  it.each(['pokemart', 'pokemartdecoration', 'pokemartdecoration2'])(
    '%s [item item ...] round-trips',
    (mnemonic) => {
      const line = `${mnemonic} [0xd 0xe 0xf]`
      const spec = parseCommandRow(line)
      expect(spec).toEqual({ mnemonic, operands: [], martItems: [0xd, 0xe, 0xf] })
      expect(formatCommandRow(spec!)).toBe(line)
    }
  )

  it('parses an empty bracket as an empty list — expandIdiomCommands refuses it, not the parser', () => {
    expect(parseCommandRow('pokemart []')).toEqual({
      mnemonic: 'pokemart',
      operands: [],
      martItems: []
    })
  })

  it('accepts a decimal item id', () => {
    expect(parseCommandRow('pokemart [13]')).toEqual({
      mnemonic: 'pokemart',
      operands: [],
      martItems: [13]
    })
  })

  it('refuses a missing closing bracket', () => {
    expect(parseCommandRow('pokemart [0xd')).toBeNull()
  })

  it('refuses a non-numeric item token', () => {
    expect(parseCommandRow('pokemart [not-a-number]')).toBeNull()
  })
})

describe('parseCommandRow / formatCommandRow — labels', () => {
  it('parses goto/call with a bare label', () => {
    expect(parseCommandRow('goto loop')).toEqual({
      mnemonic: 'goto',
      operands: [0],
      labelRef: 'loop'
    })
    expect(parseCommandRow('call finish')).toEqual({
      mnemonic: 'call',
      operands: [0],
      labelRef: 'finish'
    })
  })

  it('parses goto_if/call_if with a condition and a label', () => {
    expect(parseCommandRow('goto_if 0x1, loop')).toEqual({
      mnemonic: 'goto_if',
      operands: [1, 0],
      labelRef: 'loop'
    })
  })

  it('round-trips through formatCommandRow', () => {
    const goto = { mnemonic: 'goto', operands: [0], labelRef: 'loop' }
    expect(formatCommandRow(goto)).toBe('goto loop')
    expect(parseCommandRow(formatCommandRow(goto))).toEqual(goto)

    const gotoIf = { mnemonic: 'goto_if', operands: [1, 0], labelRef: 'loop' }
    expect(formatCommandRow(gotoIf)).toBe('goto_if 0x1, loop')
    expect(parseCommandRow(formatCommandRow(gotoIf))).toEqual(gotoIf)
  })

  it('refuses a numeric destination — labels are the only accepted shape', () => {
    expect(parseCommandRow('goto 0x8001234')).toBeNull()
  })

  it('refuses the wrong operand count', () => {
    expect(parseCommandRow('goto_if loop')).toBeNull()
    expect(parseCommandRow('goto a, b, loop')).toBeNull()
  })

  it('accepts an XSE-style @label reference, storing the bare name', () => {
    expect(parseCommandRow('goto @loop')).toEqual({
      mnemonic: 'goto',
      operands: [0],
      labelRef: 'loop'
    })
    expect(parseCommandRow('goto_if_eq 0x8010, 0x5, @loop')).toEqual({
      mnemonic: 'goto_if_eq',
      operands: [0x8010, 5, 0],
      labelRef: 'loop'
    })
  })

  it('formats an @-typed reference back as the bare name — one-directional sugar', () => {
    const parsed = parseCommandRow('goto @loop')!
    expect(formatCommandRow(parsed)).toBe('goto loop')
  })

  it('still refuses an @-prefixed non-identifier destination', () => {
    expect(parseCommandRow('goto @0x8001234')).toBeNull()
  })

  it('still refuses an @-prefixed token on a plain numeric operand', () => {
    expect(parseCommandRow('setflag @foo')).toBeNull()
  })

  it('formatCommandRow throws on a hand-built spec missing its label placeholder', () => {
    // goto_if's label lives at operands[1] — a spec with only one operand
    // has nowhere for it, which parseLabelRow itself would never produce.
    expect(() =>
      formatCommandRow({ mnemonic: 'goto_if', operands: [1], labelRef: 'loop' })
    ).toThrow(/missing its label operand slot/u)
  })
})

describe('parseCommandRow / formatCommandRow — flag/compare branch idioms', () => {
  it('parses goto_if_set with a flag and a label', () => {
    expect(parseCommandRow('goto_if_set 0x862, done')).toEqual({
      mnemonic: 'goto_if_set',
      operands: [0x862, 0],
      labelRef: 'done'
    })
  })

  it.each(['goto_if_set', 'goto_if_unset', 'call_if_set', 'call_if_unset'])(
    '%s round-trips through formatCommandRow',
    (mnemonic) => {
      const spec = { mnemonic, operands: [0x862, 0], labelRef: 'done' }
      const formatted = formatCommandRow(spec)
      expect(formatted).toBe(`${mnemonic} 0x862, done`)
      expect(parseCommandRow(formatted)).toEqual(spec)
    }
  )

  it('parses goto_if_eq with a variable, a value, and a label', () => {
    expect(parseCommandRow('goto_if_eq 0x8010, 0x5, loop')).toEqual({
      mnemonic: 'goto_if_eq',
      operands: [0x8010, 5, 0],
      labelRef: 'loop'
    })
  })

  it.each([
    'goto_if_lt',
    'goto_if_eq',
    'goto_if_gt',
    'goto_if_le',
    'goto_if_ge',
    'goto_if_ne',
    'call_if_lt',
    'call_if_eq',
    'call_if_gt',
    'call_if_le',
    'call_if_ge',
    'call_if_ne'
  ])('%s round-trips through formatCommandRow', (mnemonic) => {
    const spec = { mnemonic, operands: [0x8010, 5, 0], labelRef: 'loop' }
    const formatted = formatCommandRow(spec)
    expect(formatted).toBe(`${mnemonic} 0x8010, 0x5, loop`)
    expect(parseCommandRow(formatted)).toEqual(spec)
  })

  it('refuses the wrong operand count', () => {
    expect(parseCommandRow('goto_if_set loop')).toBeNull()
    expect(parseCommandRow('goto_if_set 0x862, 0x1, loop')).toBeNull()
    expect(parseCommandRow('goto_if_eq 0x8010, loop')).toBeNull()
    expect(parseCommandRow('goto_if_eq 0x8010, 0x5, 0x6, loop')).toBeNull()
  })

  it('refuses a numeric destination — labels are the only accepted shape', () => {
    expect(parseCommandRow('goto_if_set 0x862, 0x8001234')).toBeNull()
    expect(parseCommandRow('goto_if_eq 0x8010, 0x5, 0x8001234')).toBeNull()
  })
})

describe('parseCommandRow — XSE-style comments', () => {
  it('strips a trailing comment on a plain command', () => {
    expect(parseCommandRow("setflag 0x900 ' the badge flag")).toEqual({
      mnemonic: 'setflag',
      operands: [0x900]
    })
  })

  it('a comment-only line parses to nothing (null), same as any empty line would once stripped', () => {
    expect(parseCommandRow("' just a note")).toBeNull()
  })

  it('does not strip an apostrophe inside msgbox quoted text', () => {
    expect(parseCommandRow('msgbox "Can\'t go there", 0x4')).toEqual({
      mnemonic: 'msgbox',
      operands: [4],
      text: "Can't go there"
    })
  })

  it("strips a trailing comment after msgbox's quoted text and type", () => {
    expect(parseCommandRow('msgbox "Hi.", 0x4 \' the greeting')).toEqual({
      mnemonic: 'msgbox',
      operands: [4],
      text: 'Hi.'
    })
  })

  it('strips a trailing comment after an applymovement bracket list', () => {
    expect(parseCommandRow("applymovement 0xff, [right] ' step aside")).toEqual({
      mnemonic: 'applymovement',
      operands: [0xff],
      movements: ['right']
    })
  })

  it('does not strip apostrophes inside any of several trainerbattle quoted texts, only a real trailing comment', () => {
    expect(
      parseCommandRow(
        'trainerbattle_double 0x1, "Can\'t back down!", "Argh!", "Not enough." \' a double battle'
      )
    ).toEqual({
      mnemonic: 'trainerbattle_double',
      operands: [1],
      texts: ["Can't back down!", 'Argh!', 'Not enough.']
    })
  })

  it('strips a trailing comment on a label reference line', () => {
    expect(parseCommandRow("goto loop ' back to the top")).toEqual({
      mnemonic: 'goto',
      operands: [0],
      labelRef: 'loop'
    })
  })

  it('strips a trailing comment on a branch idiom line', () => {
    expect(parseCommandRow("goto_if_set 0x862, done ' already seen it")).toEqual({
      mnemonic: 'goto_if_set',
      operands: [0x862, 0],
      labelRef: 'done'
    })
  })

  it('an unterminated quote still refuses, not silently truncated at a stray apostrophe', () => {
    expect(parseCommandRow('msgbox "Hello, 0x4')).toBeNull()
  })
})

describe('parseCommandRow — symbolic names', () => {
  const resolver = {
    flag: (name: string) => (name === 'FLAG_SYS_POKEMON_GET' ? 0x82a : null),
    variable: (name: string) =>
      ({ VAR_RESULT: 0x800d, VAR_TEMP_0: 0x8000 })[name as 'VAR_RESULT' | 'VAR_TEMP_0'] ?? null
  }

  it('resolves a std-script name for msgbox — static, needs no resolver', () => {
    expect(parseCommandRow('msgbox "Want a Potion?", MSGBOX_YESNO')).toEqual({
      mnemonic: 'msgbox',
      operands: [5],
      text: 'Want a Potion?'
    })
  })

  it('a numeric msgbox type still parses with no resolver-like lookup involved', () => {
    expect(parseCommandRow('msgbox "Hi.", 0x4')).toEqual({
      mnemonic: 'msgbox',
      operands: [4],
      text: 'Hi.'
    })
  })

  it('refuses an unrecognized std-script name', () => {
    expect(parseCommandRow('msgbox "Hi.", NOT_A_REAL_TYPE')).toBeNull()
  })

  it('resolves a flag name on setflag/clearflag/checkflag given a resolver', () => {
    expect(parseCommandRow('setflag FLAG_SYS_POKEMON_GET', resolver)).toEqual({
      mnemonic: 'setflag',
      operands: [0x82a]
    })
    expect(parseCommandRow('checkflag FLAG_SYS_POKEMON_GET', resolver)).toEqual({
      mnemonic: 'checkflag',
      operands: [0x82a]
    })
  })

  it('a flag name with no resolver given refuses, same as any other unparseable token', () => {
    expect(parseCommandRow('setflag FLAG_SYS_POKEMON_GET')).toBeNull()
  })

  it('resolves a flag name on the goto_if_set idiom family given a resolver', () => {
    expect(parseCommandRow('goto_if_set FLAG_SYS_POKEMON_GET, done', resolver)).toEqual({
      mnemonic: 'goto_if_set',
      operands: [0x82a, 0],
      labelRef: 'done'
    })
  })

  it('resolves a variable name on setvar/addvar/compare_var_to_value given a resolver', () => {
    expect(parseCommandRow('setvar VAR_TEMP_0, 0x5', resolver)).toEqual({
      mnemonic: 'setvar',
      operands: [0x8000, 5]
    })
  })

  it('resolves BOTH of copyvar’s operands by name — the operand this session’s hand-list would have missed', () => {
    expect(parseCommandRow('copyvar VAR_RESULT, VAR_TEMP_0', resolver)).toEqual({
      mnemonic: 'copyvar',
      operands: [0x800d, 0x8000]
    })
  })

  it('resolves a variable name on the goto_if_eq idiom family given a resolver', () => {
    expect(parseCommandRow('goto_if_eq VAR_RESULT, 0x1, done', resolver)).toEqual({
      mnemonic: 'goto_if_eq',
      operands: [0x800d, 1, 0],
      labelRef: 'done'
    })
  })

  it('numeric always wins over a name, even with a resolver given', () => {
    expect(parseCommandRow('setflag 0x900', resolver)).toEqual({
      mnemonic: 'setflag',
      operands: [0x900]
    })
  })

  it('refuses a name the resolver does not recognize', () => {
    expect(parseCommandRow('setflag FLAG_NOT_REAL', resolver)).toBeNull()
  })

  const entityResolver = {
    ...resolver,
    item: (name: string) =>
      ({ ITEM_POTION: 13, ITEM_ORAN_BERRY: 0x85 })[name as 'ITEM_POTION' | 'ITEM_ORAN_BERRY'] ??
      null,
    species: (name: string) => (name === 'SPECIES_TREECKO' ? 277 : null),
    move: (name: string) => (name === 'MOVE_POUND' ? 1 : null),
    trainer: (name: string) => (name === 'TRAINER_YOUNGSTER_CALVIN' ? 34 : null),
    special: (name: string) => (name === 'HealPlayerParty' ? 0 : null)
  }

  it('resolves an item name on the giveitem idiom and on raw checkitem alike', () => {
    expect(parseCommandRow('giveitem ITEM_POTION, 1', entityResolver)).toEqual({
      mnemonic: 'giveitem',
      operands: [13, 1]
    })
    expect(parseCommandRow('checkitem ITEM_ORAN_BERRY, 1', entityResolver)).toEqual({
      mnemonic: 'checkitem',
      operands: [0x85, 1]
    })
  })

  it('resolves species, move, trainer, and special names on their raw commands', () => {
    expect(parseCommandRow('giveegg SPECIES_TREECKO', entityResolver)).toEqual({
      mnemonic: 'giveegg',
      operands: [277]
    })
    expect(parseCommandRow('checkpartymove MOVE_POUND', entityResolver)).toEqual({
      mnemonic: 'checkpartymove',
      operands: [1]
    })
    expect(parseCommandRow('checktrainerflag TRAINER_YOUNGSTER_CALVIN', entityResolver)).toEqual({
      mnemonic: 'checktrainerflag',
      operands: [34]
    })
    expect(parseCommandRow('special HealPlayerParty', entityResolver)).toEqual({
      mnemonic: 'special',
      operands: [0]
    })
  })

  it('resolves a trainer name on the trainerbattle idioms', () => {
    expect(
      parseCommandRow(
        'trainerbattle_single TRAINER_YOUNGSTER_CALVIN, "Go!", "Argh."',
        entityResolver
      )
    ).toEqual({
      mnemonic: 'trainerbattle_single',
      operands: [34],
      texts: ['Go!', 'Argh.']
    })
  })

  it('resolves item names inside a pokemart bracket list, mixed with numbers', () => {
    expect(parseCommandRow('pokemart [ITEM_POTION 0x63 ITEM_ORAN_BERRY]', entityResolver)).toEqual({
      mnemonic: 'pokemart',
      operands: [],
      martItems: [13, 0x63, 0x85]
    })
  })

  it('an entity name with no resolver given refuses, same as flags always have', () => {
    expect(parseCommandRow('giveitem ITEM_POTION, 1')).toBeNull()
    expect(parseCommandRow('giveitem ITEM_POTION, 1', resolver)).toBeNull()
  })
})

describe('currentOperandTokenSpan', () => {
  it('finds the comma-delimited token the caret sits in, with its typed prefix', () => {
    const value = 'giveitem ITEM_OR, 1'
    const caret = 'giveitem ITEM_OR'.length
    expect(currentOperandTokenSpan(value, caret)).toEqual({
      start: 'giveitem '.length,
      end: 'giveitem ITEM_OR'.length,
      partial: 'ITEM_OR'
    })
  })

  it('moves to the second token past a comma', () => {
    const value = 'checkitem 0xd, ITEM'
    expect(currentOperandTokenSpan(value, value.length)).toEqual({
      start: 'checkitem 0xd, '.length,
      end: value.length,
      partial: 'ITEM'
    })
  })

  it('is null inside quotes, inside brackets, after a comment, and before operands', () => {
    const quoted = 'msgbox "ITEM_'
    expect(currentOperandTokenSpan(quoted, quoted.length)).toBeNull()
    const bracketed = 'applymovement 0xff, [wal'
    expect(currentOperandTokenSpan(bracketed, bracketed.length)).toBeNull()
    const commented = "release ' ITEM_"
    expect(currentOperandTokenSpan(commented, commented.length)).toBeNull()
    expect(currentOperandTokenSpan('giveitem', 'giveitem'.length)).toBeNull()
  })
})

describe('operandDomainAt', () => {
  it('answers by idiom overlay, derived raw table, and null for plain numerics', () => {
    expect(operandDomainAt('giveitem', 0)).toBe('item')
    expect(operandDomainAt('giveitem', 1)).toBeNull()
    expect(operandDomainAt('checkitem', 0)).toBe('item')
    expect(operandDomainAt('setflag', 0)).toBe('flag')
    expect(operandDomainAt('goto_if_eq', 0)).toBe('variable')
    expect(operandDomainAt('lock', 0)).toBeNull()
  })
})

describe('parseScriptBlocks / formatScriptBlocks', () => {
  it('no label anywhere → one implicit unlabeled block', () => {
    const { blocks, firstBadLine } = parseScriptBlocks('setflag 0x900\nreturn')
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      {
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 1 },
          { mnemonic: 'return', operands: [], sourceLine: 2 }
        ]
      }
    ])
  })

  it('empty text parses to zero blocks, not a refusal', () => {
    expect(parseScriptBlocks('')).toEqual({ blocks: [], firstBadLine: null, dynamicOffset: null })
  })

  it('parses a labeled multi-block script', () => {
    const text = 'start:\ngoto finish\n\nfinish:\nsetflag 0x900\nreturn'
    const { blocks, firstBadLine } = parseScriptBlocks(text)
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish', sourceLine: 2 }]
      },
      {
        label: 'finish',
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 5 },
          { mnemonic: 'return', operands: [], sourceLine: 6 }
        ]
      }
    ])
  })

  it('refuses a label anywhere but the first line once labels are used', () => {
    const text = 'setflag 0x900\nloop:\nreturn'
    const { blocks, firstBadLine } = parseScriptBlocks(text)
    expect(blocks).toBeNull()
    expect(firstBadLine).toBe(1)
  })

  it('round-trips a multi-block script through formatScriptBlocks', () => {
    const text = 'start:\ngoto finish\n\nfinish:\nreturn'
    const { blocks } = parseScriptBlocks(text)
    expect(formatScriptBlocks(blocks!)).toBe(text)
  })

  it('formats a single unlabeled block exactly like formatCommandLines', () => {
    const blocks = [
      {
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
    expect(formatScriptBlocks(blocks)).toBe('setflag 0x900\nreturn')
  })

  it('reads a leading #dynamic directive as a hex offset, on an otherwise unlabeled script', () => {
    const { blocks, firstBadLine, dynamicOffset } = parseScriptBlocks(
      '#dynamic 0x800000\nsetflag 0x900\nreturn'
    )
    expect(firstBadLine).toBeNull()
    expect(dynamicOffset).toBe(0x800000)
    expect(blocks).toEqual([
      {
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 2 },
          { mnemonic: 'return', operands: [], sourceLine: 3 }
        ]
      }
    ])
  })

  it('reads a leading #dynamic directive on a labeled multi-block script too', () => {
    const text = '#dynamic 0x900000\nstart:\ngoto finish\n\nfinish:\nsetflag 0x900\nreturn'
    const { blocks, firstBadLine, dynamicOffset } = parseScriptBlocks(text)
    expect(firstBadLine).toBeNull()
    expect(dynamicOffset).toBe(0x900000)
    expect(blocks).toEqual([
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish', sourceLine: 3 }]
      },
      {
        label: 'finish',
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 6 },
          { mnemonic: 'return', operands: [], sourceLine: 7 }
        ]
      }
    ])
  })

  it('accepts a decimal #dynamic offset too, same convention as any other operand', () => {
    const { dynamicOffset } = parseScriptBlocks('#dynamic 8388608\nreturn')
    expect(dynamicOffset).toBe(0x800000)
  })

  it('is null when no #dynamic directive is given', () => {
    const { dynamicOffset } = parseScriptBlocks('setflag 0x900\nreturn')
    expect(dynamicOffset).toBeNull()
  })

  it('refuses a #dynamic line with no valid offset', () => {
    const { blocks, firstBadLine, dynamicOffset } = parseScriptBlocks('#dynamic nowhere\nreturn')
    expect(blocks).toBeNull()
    expect(firstBadLine).toBe(1)
    expect(dynamicOffset).toBeNull()
  })

  it('does not recognize #dynamic once something real precedes it', () => {
    // Blank lines before it are fine (still "the first content line"); a
    // real command before it is not — this row parser only checks shape,
    // so `#dynamic` there parses as an ordinary (if unrecognized) mnemonic
    // rather than the directive, and dynamicOffset stays null. The
    // downstream command table is what actually refuses an unknown
    // mnemonic, at Preview time, the same as any other typo.
    const { dynamicOffset } = parseScriptBlocks('return\n#dynamic 0x800000')
    expect(dynamicOffset).toBeNull()
  })

  it('treats a leading blank line as still before the first content line', () => {
    const { dynamicOffset, firstBadLine } = parseScriptBlocks('\n\n#dynamic 0x800000\nreturn')
    expect(firstBadLine).toBeNull()
    expect(dynamicOffset).toBe(0x800000)
  })

  it('round-trips a #dynamic script through formatScriptBlocks unaffected — the directive is request-level, not part of a block', () => {
    const text = '#dynamic 0x800000\nstart:\ngoto finish\n\nfinish:\nreturn'
    const { blocks } = parseScriptBlocks(text)
    expect(formatScriptBlocks(blocks!)).toBe('start:\ngoto finish\n\nfinish:\nreturn')
  })

  it('accepts #org @label in place of name: — the exact shape a real XSE script uses', () => {
    const text = '#org @start\ngoto @finish\n\n#org @finish\nsetflag 0x900\nreturn'
    const { blocks, firstBadLine } = parseScriptBlocks(text)
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish', sourceLine: 2 }]
      },
      {
        label: 'finish',
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 5 },
          { mnemonic: 'return', operands: [], sourceLine: 6 }
        ]
      }
    ])
  })

  it('freely mixes #org @label and name: in one script', () => {
    const text = 'start:\ngoto @finish\n\n#org @finish\nreturn'
    const { blocks, firstBadLine } = parseScriptBlocks(text)
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      {
        label: 'start',
        commands: [{ mnemonic: 'goto', operands: [0], labelRef: 'finish', sourceLine: 2 }]
      },
      { label: 'finish', commands: [{ mnemonic: 'return', operands: [], sourceLine: 5 }] }
    ])
  })

  it('#org coexists with a leading #dynamic directive', () => {
    const { dynamicOffset, blocks, firstBadLine } = parseScriptBlocks(
      '#dynamic 0x800000\n#org @start\nreturn'
    )
    expect(firstBadLine).toBeNull()
    expect(dynamicOffset).toBe(0x800000)
    expect(blocks).toEqual([
      { label: 'start', commands: [{ mnemonic: 'return', operands: [], sourceLine: 3 }] }
    ])
  })

  it('does not recognize a malformed #org line (missing @) as a directive', () => {
    // "#org start" is neither a valid `name:` line nor a valid `#org @name`
    // line — it should refuse as an unparseable line, not silently start an
    // unlabeled block or get swallowed some other way.
    const { blocks, firstBadLine } = parseScriptBlocks('#org start\nreturn')
    expect(blocks).toBeNull()
    expect(firstBadLine).toBe(1)
  })

  it('round-trips an #org-authored script back through the app’s own name: convention — input-only sugar', () => {
    const text = '#org @start\ngoto @finish\n\n#org @finish\nreturn'
    const { blocks } = parseScriptBlocks(text)
    expect(formatScriptBlocks(blocks!)).toBe('start:\ngoto finish\n\nfinish:\nreturn')
  })

  it('a leading comment line does not stop #dynamic from being recognized on the next line', () => {
    // Regression: an earlier version of the leading-content search only
    // skipped blank lines, so a header comment before #dynamic became "the
    // first content line" and the directive on the next line was silently
    // never read.
    const { dynamicOffset, firstBadLine } = parseScriptBlocks(
      "' header comment\n#dynamic 0x800000\nreturn"
    )
    expect(firstBadLine).toBeNull()
    expect(dynamicOffset).toBe(0x800000)
  })

  it('a leading comment line does not falsely refuse a script before its first name: block', () => {
    const { blocks, firstBadLine } = parseScriptBlocks("' header comment\nstart:\nreturn")
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      { label: 'start', commands: [{ mnemonic: 'return', operands: [], sourceLine: 3 }] }
    ])
  })

  it('a leading comment line does not falsely refuse a script before its first #org @label block', () => {
    const { blocks, firstBadLine } = parseScriptBlocks("' header comment\n#org @start\nreturn")
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      { label: 'start', commands: [{ mnemonic: 'return', operands: [], sourceLine: 3 }] }
    ])
  })

  it('parses every form the projection’s source serializer emits', () => {
    // The other half of the round-trip contract render.test.ts pins from the
    // emitting side: these exact spellings are what `statement.source`
    // produces, and every one must parse. If either side changes shape, one
    // of the two suites fails.
    const source = [
      'start:',
      'lock',
      'msgbox "A{FA}B", MSGBOX_NPC',
      'applymovement 0xff, [walk_normal_right]',
      'pokemart [0xd 0x63]',
      'warp 0x9, 0x2, 0xff, 6, 6',
      'setflag 0x900',
      'compare_var_to_var 0x8000, 0x8001',
      'goto_if 0x1, loc_1',
      'goto_if_eq 0x8000, 3, loc_1',
      'additem 0xd, 1',
      'end',
      '',
      'loc_1:',
      'release',
      'end'
    ].join('\n')
    const { blocks, firstBadLine } = parseScriptBlocks(source)

    expect(firstBadLine).toBeNull()
    expect(blocks).toHaveLength(2)
    expect(blocks![0].commands.map((command) => command.mnemonic)).toEqual([
      'lock',
      'msgbox',
      'applymovement',
      'pokemart',
      'warp',
      'setflag',
      'compare_var_to_var',
      'goto_if',
      'goto_if_eq',
      'additem',
      'end'
    ])
  })

  it('a comment-only line between two commands is skipped like a blank one', () => {
    const { blocks, firstBadLine } = parseScriptBlocks(
      "setflag 0x900\n' a note in the middle\nreturn"
    )
    expect(firstBadLine).toBeNull()
    expect(blocks).toEqual([
      {
        commands: [
          { mnemonic: 'setflag', operands: [0x900], sourceLine: 1 },
          { mnemonic: 'return', operands: [], sourceLine: 3 }
        ]
      }
    ])
  })
})

describe('currentLineStart', () => {
  it('is 0 on the first line', () => {
    expect(currentLineStart('goto_if_eq 0x8010', 5)).toBe(0)
  })

  it('finds the start of a later line', () => {
    const text = 'start:\ngoto_if_eq 0x8010, 0x5, done'
    expect(currentLineStart(text, text.length)).toBe(7)
  })

  it('is correct right after the newline itself', () => {
    const text = 'start:\ngoto'
    expect(currentLineStart(text, 7)).toBe(7)
  })

  it('is 0 at caret 0', () => {
    expect(currentLineStart('anything', 0)).toBe(0)
  })
})

describe('leadingMnemonicToken', () => {
  it('returns the partial mnemonic mid-word', () => {
    expect(leadingMnemonicToken('goto_if_e', 9)).toEqual({ token: 'goto_if_e', start: 0 })
  })

  it('returns the token up to the caret, not the whole word', () => {
    expect(leadingMnemonicToken('goto_if_eq', 6)).toEqual({ token: 'goto_i', start: 0 })
  })

  it('returns null once a space has been typed on the line', () => {
    expect(leadingMnemonicToken('setflag 0x900', 9)).toBeNull()
  })

  it('returns an empty token at the very start of a line', () => {
    expect(leadingMnemonicToken('', 0)).toEqual({ token: '', start: 0 })
  })

  it('only considers the current line in multi-line text', () => {
    const text = 'start:\ngoto_i'
    expect(leadingMnemonicToken(text, text.length)).toEqual({ token: 'goto_i', start: 7 })
  })

  it('treats a label line the same as any other token, until the colon', () => {
    // No mnemonic actually starts with a colon, so this naturally never
    // matches anything once the colon is typed — no special-casing needed.
    expect(leadingMnemonicToken('star', 4)).toEqual({ token: 'star', start: 0 })
    expect(leadingMnemonicToken('start:', 6)).toEqual({ token: 'start:', start: 0 })
  })
})

describe('currentOperandContext', () => {
  it('returns null while still typing the mnemonic', () => {
    expect(currentOperandContext('goto_if_e', 9)).toBeNull()
  })

  it('is on operand 0 right after the mnemonic and its space', () => {
    const text = 'setvar 0x8010, '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'setvar',
      operandIndex: 1
    })
  })

  it('is on operand 0 before any comma has been typed', () => {
    const text = 'setvar 0x80'
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'setvar',
      operandIndex: 0
    })
  })

  it('counts commas outside quotes for a plain numeric command', () => {
    const text = 'goto_if_eq 0x8010, 0x5, '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'goto_if_eq',
      operandIndex: 2
    })
  })

  it('does not count a comma inside msgbox’s quoted text', () => {
    const text = 'msgbox "Hello, world!", '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'msgbox',
      operandIndex: 1
    })
  })

  it('stays on operand 0 while still inside the opening quote', () => {
    const text = 'msgbox "Hello, wor'
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'msgbox',
      operandIndex: 0
    })
  })

  it('treats an escaped quote as text, not a real closing quote', () => {
    const text = 'msgbox "She said \\"hi, there\\" and left", '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'msgbox',
      operandIndex: 1
    })
  })

  it('only considers the current line in multi-line text', () => {
    const text = 'start:\nsetvar 0x8010, '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'setvar',
      operandIndex: 1
    })
  })

  it('does not count anything inside an applymovement bracket as a new operand', () => {
    const text = 'applymovement 0xff, [right, wal'
    // A stray comma mid-edit, inside the brackets, must not be read as a
    // real operand separator — the whole bracket is one opaque span, the
    // same way a quoted string already is.
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'applymovement',
      operandIndex: 1
    })
  })

  it('resumes counting normally once the bracket has closed', () => {
    const text = 'applymovement 0xff, [right right], '
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'applymovement',
      operandIndex: 2
    })
  })

  it('does not count a comma inside a trailing comment', () => {
    // A caret sitting inside `' this flag, once set, matters` must not read
    // the comment's own prose commas as real operand separators.
    const text = "setflag 0x900 ' this flag, once set, "
    expect(currentOperandContext(text, text.length)).toEqual({
      mnemonic: 'setflag',
      operandIndex: 0
    })
  })
})

describe('currentMovementActionSpan', () => {
  it('finds the token span with the caret in the middle of it', () => {
    const text = 'applymovement 0xff, [right right run_up]'
    const firstRight = text.indexOf('right')
    const caret = firstRight + 2 // inside "ri|ght"
    expect(currentMovementActionSpan(text, caret)).toEqual({
      start: firstRight,
      end: firstRight + 'right'.length,
      partial: 'ri'
    })
  })

  it('finds the second token independently of the first', () => {
    const text = 'applymovement 0xff, [right right run_up]'
    const secondRight = text.lastIndexOf('right', text.indexOf('run_up'))
    const caret = secondRight + 'right'.length
    expect(currentMovementActionSpan(text, caret)).toEqual({
      start: secondRight,
      end: secondRight + 'right'.length,
      partial: 'right'
    })
  })

  it('sits right after the opening bracket with nothing typed yet', () => {
    const text = 'applymovement 0xff, ['
    expect(currentMovementActionSpan(text, text.length)).toEqual({
      start: text.length,
      end: text.length,
      partial: ''
    })
  })

  it('returns null once the caret is past the closing bracket', () => {
    const text = 'applymovement 0xff, [right]'
    expect(currentMovementActionSpan(text, text.length)).toBeNull()
  })

  it('returns null for a non-applymovement line', () => {
    expect(currentMovementActionSpan('msgbox "Hello!", 0x4', 10)).toBeNull()
  })

  it('only considers the current line in multi-line text', () => {
    const text = 'start:\napplymovement 0xff, [right]'
    const caret = text.indexOf('right') + 2
    const rightStart = text.indexOf('right')
    expect(currentMovementActionSpan(text, caret)).toEqual({
      start: rightStart,
      end: rightStart + 'right'.length,
      partial: 'ri'
    })
  })
})

describe('currentMsgboxTextSpan', () => {
  it('finds the span with the caret in the middle of the text', () => {
    const text = 'msgbox "Hello there!", 0x4'
    const caret = text.indexOf('there')
    expect(currentMsgboxTextSpan(text, caret)).toEqual({ start: 8, end: 20 })
  })

  it('includes the boundary right after the opening quote', () => {
    const text = 'msgbox "Hello there!", 0x4'
    expect(currentMsgboxTextSpan(text, 8)).toEqual({ start: 8, end: 20 })
  })

  it('includes the boundary right before the closing quote', () => {
    const text = 'msgbox "Hello there!", 0x4'
    expect(currentMsgboxTextSpan(text, 20)).toEqual({ start: 8, end: 20 })
  })

  it('returns null once the caret is past the closing quote', () => {
    const text = 'msgbox "Hello there!", 0x4'
    expect(currentMsgboxTextSpan(text, 22)).toBeNull()
  })

  it('returns null for a non-msgbox line', () => {
    expect(currentMsgboxTextSpan('setflag 0x900', 5)).toBeNull()
  })

  it('skips an escaped quote when finding the closing quote', () => {
    const text = 'msgbox "She said \\"hi\\" today", 0x4'
    const caret = text.indexOf('today')
    expect(currentMsgboxTextSpan(text, caret)).toEqual({ start: 8, end: 29 })
    const span = currentMsgboxTextSpan(text, caret)
    expect(text.slice(span!.start, span!.end)).toBe('She said \\"hi\\" today')
  })

  it('still finds an open span on an unterminated line, mid-type', () => {
    const text = 'msgbox "Hello wor'
    expect(currentMsgboxTextSpan(text, text.length)).toEqual({ start: 8, end: text.length })
  })

  it('only considers the current line in multi-line text', () => {
    const text = 'start:\nmsgbox "Hi!", 0x4'
    const caret = text.indexOf('Hi')
    expect(currentMsgboxTextSpan(text, caret)).toEqual({ start: 15, end: 18 })
  })
})

describe('currentQuotedTextSpan', () => {
  it('finds a later operand’s quoted span, not just operand 0', () => {
    const text = 'trainerbattle_single 0x1, "Ready?", "Argh!"'
    const introCaret = text.indexOf('Ready')
    expect(currentQuotedTextSpan(text, introCaret, 1)).toEqual({
      start: text.indexOf('Ready?'),
      end: text.indexOf('Ready?') + 'Ready?'.length
    })
  })

  it('finds the third text argument independently of the first two', () => {
    const text = 'trainerbattle_double 0x1, "Ready?", "Argh!", "Not enough!"'
    const notEnoughCaret = text.indexOf('Not enough')
    expect(currentQuotedTextSpan(text, notEnoughCaret, 3)).toEqual({
      start: text.indexOf('Not enough!'),
      end: text.indexOf('Not enough!') + 'Not enough!'.length
    })
  })

  it('does not match when the caret is inside a different operand’s quotes', () => {
    const text = 'trainerbattle_single 0x1, "Ready?", "Argh!"'
    const introCaret = text.indexOf('Ready')
    // Asking for operand 2 (defeatText) while the caret sits in operand 1's
    // (introText's) text should not match.
    expect(currentQuotedTextSpan(text, introCaret, 2)).toBeNull()
  })

  it('never matches inside a purely numeric operand', () => {
    const text = 'trainerbattle_single 0x1, "Ready?", "Argh!"'
    const numericCaret = text.indexOf('0x1')
    expect(currentQuotedTextSpan(text, numericCaret, 1)).toBeNull()
  })

  it('is equivalent to currentMsgboxTextSpan at operand 0', () => {
    const text = 'msgbox "Hello there!", 0x4'
    const caret = text.indexOf('Hello')
    expect(currentQuotedTextSpan(text, caret, 0)).toEqual(currentMsgboxTextSpan(text, caret))
  })
})
