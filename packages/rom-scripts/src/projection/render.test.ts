import { GBA_ROM_BASE } from '@gen3/rom-core'
import { describe, expect, it } from 'vitest'
import { walkScriptGraph, type ScriptEntryRequest } from '../cfg/walker'
import { StdScript } from '../registries/std-scripts'
import { pointerTo, ScriptRomBuilder, u16le } from '../synthetic-script.fixture'
import { formatScript, renderScript, type ScriptLabelResolver } from './render'

const entry = (offset: number): ScriptEntryRequest => ({
  pointer: (GBA_ROM_BASE + offset) >>> 0,
  source: { kind: 'object-event' }
})

/** "AB" then the 0xFF terminator, in the Gen III western character set. */
const TEXT_AB = [0xbb, 0xbc, 0xff]

const RESOLVER: ScriptLabelResolver = {
  item: (id) => (id === 13 ? 'POTION' : null),
  trainer: (id) => (id === 34 ? 'YOUNGSTER CALVIN' : null),
  flag: (id) => (id === 0x862 ? 'FLAG_RECEIVED_POTION' : null)
}

function render(bytes: readonly number[], at: number, resolver?: ScriptLabelResolver): string {
  const rom = new ScriptRomBuilder().write(at, bytes).write(0x300, TEXT_AB).build()
  return formatScript(renderScript(rom, walkScriptGraph(rom, [entry(at)]), { resolver }))
}

describe('renderScript', () => {
  it('labels blocks rather than printing addresses', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x6a, // lock
        0x06,
        0x01,
        ...pointerTo(0x140), // goto_if EQUAL, @0x140
        0x02 // end
      ])
      .write(0x140, [0x6c, 0x02]) // release; end
      .build()
    const out = formatScript(renderScript(rom, walkScriptGraph(rom, [entry(0x100)])))

    expect(out).toContain('@start:')
    expect(out).toContain('@loc_1')
    expect(out).not.toContain('0x8000140')
  })

  it('leaves a branch target it could not decode as a bare address', () => {
    // Honest: the label vocabulary only covers blocks that exist. Inventing a
    // label for an unreachable target would imply the graph knows more than it
    // does.
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x6a, 0x06, 0x01, ...pointerTo(0x140), 0x02])
      .build()
    const out = formatScript(renderScript(rom, walkScriptGraph(rom, [entry(0x100)])))

    expect(out).toContain('0x8000140')
  })

  it('decodes a message inline instead of showing its pointer', () => {
    const out = render([0x67, ...pointerTo(0x300), 0x02], 0x100)

    expect(out).toContain('"AB"')
    expect(out).not.toContain('0x8000300')
  })

  it('uses the resolver for entity operands', () => {
    const bytes = [0x44, ...u16le(13), ...u16le(1), 0x02] // additem 13, 1
    expect(render(bytes, 0x100, RESOLVER)).toContain('POTION')
  })

  it('prints an honest placeholder when nothing can name the operand', () => {
    // A ROM whose tables cannot be read is not an error state; it is a ROM
    // whose names are unknown, and the number is the truthful rendering.
    const bytes = [0x44, ...u16le(99), ...u16le(1), 0x02]
    expect(render(bytes, 0x100, RESOLVER)).toContain('ITEM#99')
  })

  it('marks which arguments a resolver supplied', () => {
    const rom = new ScriptRomBuilder().write(0x100, [0x44, ...u16le(13), ...u16le(1), 0x02]).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { resolver: RESOLVER })
    const [item, quantity] = script.blocks[0].statements[0].args

    expect(item.resolved).toBe(true)
    expect(quantity.resolved).toBe(false)
  })

  it('names a trainerbattle variant rather than printing its selector byte', () => {
    const bytes = [
      0x5c,
      0x00, // TRAINER_BATTLE_SINGLE
      ...u16le(34),
      ...u16le(0),
      ...pointerTo(0x300),
      ...pointerTo(0x300),
      0x02
    ]
    const out = render(bytes, 0x100, RESOLVER)

    expect(out).toContain('Single')
    expect(out).toContain('YOUNGSTER CALVIN')
  })

  it('names a special through the resolver, not from a built-in table', () => {
    // `render.ts` no longer knows the vanilla special names itself — a
    // project's own overrides have to be able to win, so the caller supplies
    // the whole lookup, vanilla included, the same way it already does for
    // flag/variable names.
    const bytes = [0x25, ...u16le(0), 0x02] // special #0
    const out = render(bytes, 0x100, { special: (id) => (id === 0 ? 'HealPlayerParty' : null) })
    expect(out).toContain('HealPlayerParty')
  })

  it('falls back to the raw index without a special resolver', () => {
    const bytes = [0x25, ...u16le(42), 0x02] // special #42, no resolver supplied
    expect(render(bytes, 0x100)).toContain('42')
  })

  it('prints an honest placeholder for a special index past the table', () => {
    const bytes = [0x25, ...u16le(5000), 0x02]
    expect(render(bytes, 0x100)).toContain('5000')
  })

  it('decodes a shop into the items it sells', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x86, ...pointerTo(0x200), 0x02])
      .write(0x200, [...u16le(13), ...u16le(99), ...u16le(0)])
      .build()
    const out = formatScript(
      renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { resolver: RESOLVER })
    )

    expect(out).toContain('{ POTION, ITEM#99 }')
  })

  it('renders a map reference as one argument, not two loose numbers', () => {
    // `warp` stores group and number as separate bytes. Showing them apart
    // would read as two unrelated integers.
    const bytes = [0x39, 0x09, 0x02, 0xff, ...u16le(6), ...u16le(6), 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), {
      resolver: { map: (group, number) => (group === 9 && number === 2 ? 'PETALBURG CITY' : null) }
    })
    const warp = script.blocks[0].statements[0]

    // The warp id stays hexadecimal because 0xFF is its "no warp, use the
    // coordinates" sentinel, and 255 hides that.
    expect(warp.args.map((argument) => argument.text)).toEqual(['PETALBURG CITY', '0xFF', '6', '6'])
  })

  it('reports how many referrers a shared block has', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x04, ...pointerTo(0x200), 0x05, ...pointerTo(0x200)])
      .write(0x200, [0x6c, 0x02])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const shared = script.blocks.find((block) => block.offset === 0x200)!

    expect(shared.knownInbound).toBe(2)
    expect(formatScript(script)).toContain('2 referrers')
  })

  it('keeps the command span behind every line', () => {
    // Selection, deletion and byte highlighting all index through this, so a
    // collapsed idiom must still say which commands it stands for.
    const bytes = [0x0f, 0x00, ...pointerTo(0x300), 0x09, StdScript.MsgboxNpc, 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).write(0x300, TEXT_AB).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const [msgbox] = script.blocks[0].statements

    expect(msgbox.mnemonic).toBe('msgbox')
    expect(msgbox.commandSpan).toHaveLength(2)
    expect(msgbox.idiom?.id).toBe('msgbox')
  })

  it('resolves each idiom argument to its own underlying command, not the first', () => {
    // `text` comes from the `loadword` at 0x100; `type` comes from the
    // `callstd` six bytes later, at 0x106. Collapsing them into one line must
    // not collapse which command each value edits.
    const bytes = [0x0f, 0x00, ...pointerTo(0x300), 0x09, StdScript.MsgboxNpc, 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).write(0x300, TEXT_AB).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const [msgbox] = script.blocks[0].statements

    const text = msgbox.args.find((argument) => argument.key === 'text')
    const type = msgbox.args.find((argument) => argument.key === 'type')

    expect(text?.commandOffset).toBe(0x100)
    expect(text?.operandKey).toBe('value')
    expect(type?.commandOffset).toBe(0x106)
    expect(type?.operandKey).toBe('function')
  })

  it('sources every statement in the authoring parser’s own spelling', () => {
    // The display says `obj:255` and elides long lists; source must say what
    // Script Creator reads back. warp keeps all five operands even though the
    // display collapses group+number into one argument and drops the second.
    const bytes = [0x39, 0x09, 0x02, 0xff, ...u16le(6), ...u16le(6), 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const [warp, end] = script.blocks[0].statements

    expect(warp.source).toBe('warp 0x9, 0x2, 0xff, 6, 6')
    expect(end.source).toBe('end')
  })

  it('sources a branch destination as its block label, and an unwalked one as its address', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x06, 0x01, ...pointerTo(0x140), 0x06, 0x01, ...pointerTo(0x900), 0x02])
      .write(0x140, [0x6c, 0x02])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const [known, unknown] = script.blocks.find((block) => block.offset === 0x100)!.statements

    expect(known.source).toBe('goto_if 0x1, loc_1')
    // 0x900 was never walked — no label exists, and inventing one would lie.
    expect(unknown.source).toBe('goto_if 0x1, 0x8000900')
  })

  it('sources message text through the lossless codec, escapes intact', () => {
    // 0xFA is a line break: the display shows ¶ (unencodable), the source
    // keeps the {FA} escape the creator’s own encoder accepts.
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x67, ...pointerTo(0x300), 0x02])
      .write(0x300, [0xbb, 0xfa, 0xbc, 0xff])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))

    expect(script.blocks[0].statements[0].source).toBe('message "A{FA}B"')
  })

  it('sources the msgbox idiom with its type name', () => {
    const bytes = [0x0f, 0x00, ...pointerTo(0x300), 0x09, StdScript.MsgboxNpc, 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).write(0x300, TEXT_AB).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))

    expect(script.blocks[0].statements[0].source).toBe('msgbox "AB", MSGBOX_NPC')
  })

  it('sources a movement list in full, by resolvable action names, without obj:', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x4f, ...u16le(0xff), ...pointerTo(0x200), 0x02])
      .write(0x200, [0x10, 0xfe]) // one action, then the terminator
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const source = script.blocks[0].statements[0].source

    expect(source).toMatch(/^applymovement 0xff, \[[a-z0-9_]+\]$/)
    expect(source).not.toContain('obj:')
  })

  it('sources a shop as its bracketed item ids, not resolved names', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x86, ...pointerTo(0x200), 0x02])
      .write(0x200, [...u16le(13), ...u16le(99), ...u16le(0)])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { resolver: RESOLVER })

    expect(script.blocks[0].statements[0].source).toBe('pokemart [0xd 0x63]')
  })

  it('sources a resolved flag by name and an unresolved one numerically', () => {
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x29, ...u16le(0x862), 0x29, ...u16le(0x900), 0x02])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { resolver: RESOLVER })
    const [named, numeric] = script.blocks[0].statements

    expect(named.source).toBe('setflag FLAG_RECEIVED_POTION')
    expect(numeric.source).toBe('setflag 0x900')
  })

  it('sources the var-to-var compare flavour as its raw pair, never as goto_if_eq', () => {
    // The creator’s goto_if_eq always writes compare_var_to_value — spelling
    // this flavour that way would silently turn the second variable’s id
    // into a literal on recompile.
    const rom = new ScriptRomBuilder()
      .write(0x100, [
        0x22,
        ...u16le(0x8000),
        ...u16le(0x8001),
        0x06,
        0x01,
        ...pointerTo(0x140),
        0x02
      ])
      .write(0x140, [0x6c, 0x02])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]))
    const [collapsed] = script.blocks.find((block) => block.offset === 0x100)!.statements

    expect(collapsed.mnemonic).toBe('goto_if_eq')
    expect(collapsed.source).toBe('compare_var_to_var 0x8000, 0x8001\ngoto_if 0x1, loc_1')
  })

  it('sources an item id numerically when no sourceResolver names it', () => {
    // The display resolver's names (`POTION`, spaces and all) are never
    // source material — only a sourceResolver's typeable identifiers are.
    const bytes = [0x44, ...u16le(13), ...u16le(1), 0x02]
    const rom = new ScriptRomBuilder().write(0x100, bytes).build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { resolver: RESOLVER })

    expect(script.blocks[0].statements[0].source).toBe('additem 0xd, 1')
  })

  it('sources entity ids by identifier when a sourceResolver supplies one', () => {
    const sourceResolver: ScriptLabelResolver = {
      item: (id) => (id === 13 ? 'ITEM_POTION' : null)
    }
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x44, ...u16le(13), ...u16le(1), 0x86, ...pointerTo(0x200), 0x02])
      .write(0x200, [...u16le(13), ...u16le(99), ...u16le(0)])
      .build()
    const script = renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), {
      resolver: RESOLVER,
      sourceResolver
    })
    const [additem, pokemart] = script.blocks[0].statements

    expect(additem.source).toBe('additem ITEM_POTION, 1')
    // Item 99 has no unique identifier — it stays numeric inside the same list.
    expect(pokemart.source).toBe('pokemart [ITEM_POTION 0x63]')
  })

  it('elides a long string rather than filling the view with it', () => {
    const long = [...Array(200).fill(0xbb), 0xff]
    const rom = new ScriptRomBuilder()
      .write(0x100, [0x67, ...pointerTo(0x400), 0x02])
      .write(0x400, long)
      .build()
    const out = formatScript(
      renderScript(rom, walkScriptGraph(rom, [entry(0x100)]), { textLimit: 20 })
    )

    expect(out).toContain('…')
    expect(out.length).toBeLessThan(200)
  })
})
