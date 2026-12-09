import { describe, expect, it } from 'vitest'
import {
  COMMAND_SUGGESTIONS,
  filterCommandSuggestions,
  filterMovementActionNames
} from './command-suggestions'

describe('COMMAND_SUGGESTIONS', () => {
  it('has one entry per raw opcode plus one per idiom, no duplicates', () => {
    const raw = COMMAND_SUGGESTIONS.filter((entry) => entry.kind === 'raw')
    const idiom = COMMAND_SUGGESTIONS.filter((entry) => entry.kind === 'idiom')
    expect(raw).toHaveLength(227)
    expect(idiom).toHaveLength(25)

    const mnemonics = COMMAND_SUGGESTIONS.map((entry) => entry.mnemonic)
    expect(new Set(mnemonics).size).toBe(mnemonics.length)
  })

  it('is sorted alphabetically by mnemonic', () => {
    const mnemonics = COMMAND_SUGGESTIONS.map((entry) => entry.mnemonic)
    const sorted = [...mnemonics].sort((a, b) => a.localeCompare(b))
    expect(mnemonics).toEqual(sorted)
  })

  it('overrides goto/call/goto_if/call_if to show <label>, not the raw pointer key', () => {
    const byMnemonic = new Map(COMMAND_SUGGESTIONS.map((entry) => [entry.mnemonic, entry]))
    expect(byMnemonic.get('goto')?.signature).toBe('<label>')
    expect(byMnemonic.get('call')?.signature).toBe('<label>')
    expect(byMnemonic.get('goto_if')?.signature).toBe('<condition>, <label>')
    expect(byMnemonic.get('call_if')?.signature).toBe('<condition>, <label>')
  })

  it('leaves an ordinary raw command using its real operand keys', () => {
    const byMnemonic = new Map(COMMAND_SUGGESTIONS.map((entry) => [entry.mnemonic, entry]))
    expect(byMnemonic.get('checkflag')?.signature).toBe('<flag>')
    expect(byMnemonic.get('setvar')?.signature).toBe('<destination>, <value>')
  })

  it("labels applymovement's own movement operand as a bracket list, reusing its existing raw entry rather than adding a duplicate idiom one", () => {
    const entry = COMMAND_SUGGESTIONS.find((candidate) => candidate.mnemonic === 'applymovement')
    expect(entry?.kind).toBe('raw')
    expect(entry?.operands[1]?.kind).toBe('movement-list')
    // Confirmed above: exactly 227 raw + 20 idiom entries, no duplicates —
    // this mnemonic appears exactly once.
    expect(
      COMMAND_SUGGESTIONS.filter((candidate) => candidate.mnemonic === 'applymovement')
    ).toHaveLength(1)
  })

  it('does not relabel applymovementat — its trailing mapRef operands make the bracket syntax unsupported there', () => {
    const entry = COMMAND_SUGGESTIONS.find((candidate) => candidate.mnemonic === 'applymovementat')
    expect(entry?.operands[1]?.kind).toBe('numeric')
  })

  it.each([
    'message',
    'braillemessage',
    'messageautoscroll',
    'loadhelp',
    'messageinstant',
    'pokenavcall'
  ])(
    "labels %s's own text operand as text, reusing its existing raw entry rather than adding a duplicate idiom one",
    (mnemonic) => {
      const entry = COMMAND_SUGGESTIONS.find((candidate) => candidate.mnemonic === mnemonic)
      expect(entry?.kind).toBe('raw')
      expect(entry?.operands[0]?.kind).toBe('text')
      expect(
        COMMAND_SUGGESTIONS.filter((candidate) => candidate.mnemonic === mnemonic)
      ).toHaveLength(1)
    }
  )

  it('does not relabel bufferstring — its leading stringVarId operand makes the row shape different', () => {
    const entry = COMMAND_SUGGESTIONS.find((candidate) => candidate.mnemonic === 'bufferstring')
    expect(entry?.operands[1]?.kind).toBe('numeric')
  })

  it.each(['pokemart', 'pokemartdecoration', 'pokemartdecoration2'])(
    "labels %s's own products operand as an item list, reusing its existing raw entry rather than adding a duplicate idiom one",
    (mnemonic) => {
      const entry = COMMAND_SUGGESTIONS.find((candidate) => candidate.mnemonic === mnemonic)
      expect(entry?.kind).toBe('raw')
      expect(entry?.operands[0]?.kind).toBe('item-list')
      expect(
        COMMAND_SUGGESTIONS.filter((candidate) => candidate.mnemonic === mnemonic)
      ).toHaveLength(1)
    }
  )
})

describe('filterMovementActionNames', () => {
  it('matches an alias by prefix', () => {
    expect(filterMovementActionNames('rig')).toContain('right')
  })

  it('matches a real action name by prefix', () => {
    expect(filterMovementActionNames('walk_normal_r')).toContain('walk_normal_right')
  })

  it('returns nothing for an empty prefix', () => {
    expect(filterMovementActionNames('')).toEqual([])
  })

  it('returns nothing when nothing matches', () => {
    expect(filterMovementActionNames('moonwalk')).toEqual([])
  })

  it('never suggests step_end — it is never typed on the authoring side', () => {
    expect(filterMovementActionNames('step')).toEqual([])
  })
})

describe('filterCommandSuggestions', () => {
  it('matches case-insensitively by prefix', () => {
    const results = filterCommandSuggestions('GOTO_IF_E')
    expect(results.map((r) => r.mnemonic)).toEqual(['goto_if_eq'])
  })

  it('returns every mnemonic sharing a prefix, alphabetically', () => {
    const results = filterCommandSuggestions('goto_if_')
    expect(results.map((r) => r.mnemonic)).toEqual([
      'goto_if_eq',
      'goto_if_ge',
      'goto_if_gt',
      'goto_if_le',
      'goto_if_lt',
      'goto_if_ne',
      'goto_if_set',
      'goto_if_unset'
    ])
  })

  it('returns nothing for an empty prefix', () => {
    expect(filterCommandSuggestions('')).toEqual([])
  })

  it('returns nothing when no mnemonic matches', () => {
    expect(filterCommandSuggestions('xyz_not_real')).toEqual([])
  })
})

/**
 * A guard against the catalog silently drifting from what
 * `src/main/rom/idiom-expand.ts` actually requires. Deliberately *not* a
 * cross-check that calls `expandIdiomCommands` directly — that file is
 * main-process-only (pulls in `@gen3/rom-alloc`/`@gen3/operations`, neither
 * wired into `tsconfig.web.json`, on purpose: the renderer shouldn't depend
 * on main-only ROM-write internals). `idiom-expand.test.ts` already proves
 * the real per-family operand counts behaviorally (success + wrong-count
 * refusal, for every mnemonic) — this test instead asserts the counts
 * declared *here* are internally consistent with each other by family, and
 * were hand-cross-referenced against that file when written: flag-branch
 * idioms take exactly 2 placeholders (flag, label), compare-branch exactly
 * 3 (variable, value, label), msgbox exactly 1 (its type — text is a
 * separate quoted argument, not a placeholder).
 */
describe('idiom signatures are internally consistent by family', () => {
  function placeholderCount(signature: string): number {
    return (signature.match(/<[^>]+>/gu) ?? []).length
  }

  const idioms = COMMAND_SUGGESTIONS.filter((entry) => entry.kind === 'idiom')
  const byMnemonic = new Map(idioms.map((entry) => [entry.mnemonic, entry]))

  it('flag-branch idioms take exactly a flag and a label', () => {
    for (const mnemonic of ['goto_if_set', 'goto_if_unset', 'call_if_set', 'call_if_unset']) {
      const entry = byMnemonic.get(mnemonic)
      expect(entry, mnemonic).toBeDefined()
      expect(placeholderCount(entry!.signature), mnemonic).toBe(2)
      expect(entry!.signature.endsWith('<label>'), mnemonic).toBe(true)
    }
  })

  it('compare-branch idioms take exactly a variable, a value, and a label', () => {
    for (const suffix of ['lt', 'eq', 'gt', 'le', 'ge', 'ne']) {
      for (const branch of ['goto_if', 'call_if']) {
        const mnemonic = `${branch}_${suffix}`
        const entry = byMnemonic.get(mnemonic)
        expect(entry, mnemonic).toBeDefined()
        expect(placeholderCount(entry!.signature), mnemonic).toBe(3)
        expect(entry!.signature.endsWith('<label>'), mnemonic).toBe(true)
      }
    }
  })

  it('msgbox takes exactly one bracketed placeholder, its type', () => {
    const entry = byMnemonic.get('msgbox')
    expect(entry).toBeDefined()
    expect(placeholderCount(entry!.signature)).toBe(1)
    expect(entry!.signature).toContain('"text"')
  })

  it('giveitem/finditem take exactly an item and an amount', () => {
    for (const mnemonic of ['giveitem', 'finditem']) {
      const entry = byMnemonic.get(mnemonic)
      expect(entry, mnemonic).toBeDefined()
      expect(placeholderCount(entry!.signature), mnemonic).toBe(2)
    }
  })

  it('givedecoration takes exactly one placeholder, the decoration', () => {
    const entry = byMnemonic.get('givedecoration')
    expect(entry).toBeDefined()
    expect(placeholderCount(entry!.signature)).toBe(1)
  })

  function quotedTextCount(signature: string): number {
    return (signature.match(/"text"/gu) ?? []).length
  }

  it('trainerbattle idioms take exactly a trainer id (no local id) and their declared text count', () => {
    // No local id: the real pret convenience macros of the same name never
    // take one either, hardcoding LOCALID_NONE internally.
    const expected: Readonly<Record<string, number>> = {
      trainerbattle_single: 2,
      trainerbattle_no_intro: 1,
      trainerbattle_double: 3,
      trainerbattle_rematch: 2,
      trainerbattle_rematch_double: 3
    }
    for (const [mnemonic, textCount] of Object.entries(expected)) {
      const entry = byMnemonic.get(mnemonic)
      expect(entry, mnemonic).toBeDefined()
      expect(placeholderCount(entry!.signature), mnemonic).toBe(1)
      expect(quotedTextCount(entry!.signature), mnemonic).toBe(textCount)
    }
  })

  it('every idiom is accounted for by exactly one of the checks above', () => {
    const covered = new Set([
      'goto_if_set',
      'goto_if_unset',
      'call_if_set',
      'call_if_unset',
      'msgbox',
      'giveitem',
      'finditem',
      'givedecoration',
      'trainerbattle_single',
      'trainerbattle_no_intro',
      'trainerbattle_double',
      'trainerbattle_rematch',
      'trainerbattle_rematch_double',
      ...['lt', 'eq', 'gt', 'le', 'ge', 'ne'].flatMap((suffix) => [
        `goto_if_${suffix}`,
        `call_if_${suffix}`
      ])
    ])
    expect(new Set(idioms.map((entry) => entry.mnemonic))).toEqual(covered)
  })
})
