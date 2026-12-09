import { describe, expect, it } from 'vitest'
import { highlightScriptLine, type HighlightSpan } from './script-highlight'

/** The invariant everything else depends on: spans reassemble the line exactly. */
function reassemble(spans: readonly HighlightSpan[]): string {
  return spans.map((span) => span.text).join('')
}

describe('highlightScriptLine', () => {
  it('reassembles every line exactly — the layer must align glyph-for-glyph', () => {
    const lines = [
      '',
      '   ',
      'lock',
      '  msgbox "Hello, \\"you\\"!", MSGBOX_NPC  ',
      "giveitem ITEM_POTION, 1 ' the reward",
      'applymovement 0xff, [walk_normal_right up]',
      "' whole-line comment",
      'start:',
      '#org @start',
      '#dynamic 0xF00000',
      'msgbox "unterminated dialogue',
      'goto_if_set FLAG_BADGE01_GET, done'
    ]
    for (const line of lines) {
      expect(reassemble([...highlightScriptLine(line)])).toBe(line)
    }
  })

  it('colors a command line into mnemonic, name, number, and punctuation', () => {
    expect(highlightScriptLine('giveitem ITEM_POTION, 1')).toEqual([
      { text: 'giveitem', kind: 'mnemonic' },
      { text: ' ', kind: 'plain' },
      { text: 'ITEM_POTION', kind: 'name' },
      { text: ', ', kind: 'plain' },
      { text: '1', kind: 'number' }
    ])
  })

  it('keeps quoted dialogue one span, apostrophes and escapes included', () => {
    const spans = highlightScriptLine('msgbox "Can\'t stop, \\"kid\\".", 6')
    expect(spans.find((span) => span.kind === 'text')?.text).toBe('"Can\'t stop, \\"kid\\"."')
    expect(spans.some((span) => span.kind === 'comment')).toBe(false)
  })

  it('colors a trailing comment but never one inside quotes', () => {
    const spans = highlightScriptLine("release ' done here")
    expect(spans).toEqual([
      { text: 'release', kind: 'mnemonic' },
      { text: ' ', kind: 'plain' },
      { text: "' done here", kind: 'comment' }
    ])
  })

  it('labels, #org labels, and #dynamic each get their own kind', () => {
    expect(highlightScriptLine('start:')).toEqual([{ text: 'start:', kind: 'label' }])
    expect(highlightScriptLine('#org @start')).toEqual([{ text: '#org @start', kind: 'label' }])
    expect(highlightScriptLine('#dynamic 0xF00000')).toEqual([
      { text: '#dynamic 0xF00000', kind: 'directive' }
    ])
  })

  it('hex and decimal are numbers; identifiers and @refs are names', () => {
    const spans = highlightScriptLine('goto_if_eq 0x8000, 3, @done')
    expect(spans.filter((span) => span.kind === 'number').map((s) => s.text)).toEqual([
      '0x8000',
      '3'
    ])
    expect(spans.filter((span) => span.kind === 'name').map((s) => s.text)).toEqual(['@done'])
  })

  it('movement bracket tokens read as names, brackets as punctuation', () => {
    const spans = highlightScriptLine('applymovement 0xff, [right up]')
    expect(spans.filter((span) => span.kind === 'name').map((s) => s.text)).toEqual(['right', 'up'])
  })
})
