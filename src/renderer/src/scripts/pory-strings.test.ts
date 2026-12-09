import { describe, expect, it } from 'vitest'
import { dialogueAt, poryStringRuns } from './pory-strings'

const caretIn = (source: string, marker: string): number => source.indexOf(marker)

describe('poryStringRuns', () => {
  it('skips comments and raw blocks', () => {
    const source = '# "not this"\n// "nor this"\nraw `"nor this"`\nmsgbox("this")'
    const runs = poryStringRuns(source)
    expect(runs.map((run) => source.slice(run.start, run.end))).toEqual(['this'])
  })

  it('does not end a string at an escaped quote', () => {
    const source = 'msgbox("say \\"hi\\" now")'
    const [run] = poryStringRuns(source)
    expect(source.slice(run.start, run.end)).toBe('say \\"hi\\" now')
  })
})

describe('dialogueAt', () => {
  it('finds the dialogue of the call the caret is inside, across continuation lines', () => {
    const source = [
      'script A {',
      '    msgbox("First line\\n"',
      '        "second line", MSGBOX_DEFAULT)',
      '    release',
      '}'
    ].join('\n')
    const caret = source.indexOf('second') + 2
    expect(dialogueAt(source, caret)?.text).toBe('First line\\nsecond line')
    expect(dialogueAt(source, source.indexOf('release'))).toBeNull()
    expect(dialogueAt(source, source.indexOf('MSGBOX'))).toBeNull()
  })

  it('survives a parenthesis inside the words', () => {
    const source = 'script S {\n    msgbox("(He looks tired.)\\nZzz…")\n}'
    const found = dialogueAt(source, caretIn(source, 'Zzz'))
    expect(found?.text).toBe('(He looks tired.)\\nZzz…')
    expect(found?.form).toBe('plain')
  })

  it('joins pieces continued across lines, as the lexer does', () => {
    const source =
      'msgbox("I like shorts!\\n"\n       # a comment between\n       "They\'re comfy!")'
    const found = dialogueAt(source, caretIn(source, 'comfy'))
    expect(found?.runs).toHaveLength(2)
    expect(found?.runIndex).toBe(1)
    expect(found?.text).toBe("I like shorts!\\nThey're comfy!")
    expect(found?.textBeforeCaret).toBe("I like shorts!\\nThey're ")
  })

  it('finds text in a text block', () => {
    const source = 'text T_Sign {\n    "Route 1"\n}'
    expect(dialogueAt(source, caretIn(source, '1'))?.text).toBe('Route 1')
  })

  it('knows format() and its arguments', () => {
    const source = 'msgbox(format("Long words here.", "1_latin_frlg", numLines=3))'
    const found = dialogueAt(source, caretIn(source, 'words'))
    expect(found?.form).toBe('format')
    expect(found?.format).toEqual({
      fontId: '1_latin_frlg',
      maxLineLength: null,
      numLines: 3,
      cursorOverlapWidth: null
    })
    // The font name is a string too, but not a continuation of the words.
    expect(found?.text).toBe('Long words here.')
  })

  it('reads a multi-line string the way it compiles', () => {
    const source = 'msgbox("Hello,\n        friend.\n\n        Bye.")'
    const found = dialogueAt(source, caretIn(source, 'Bye'))
    expect(found?.form).toBe('auto')
    expect(found?.text).toBe('Hello,\\nfriend.\\pBye.')
    expect(found?.textBeforeCaret).toBe('Hello,\\nfriend.\\p')
  })

  it('is null outside a string', () => {
    const source = 'msgbox("Hi", MSGBOX_DEFAULT)'
    expect(dialogueAt(source, caretIn(source, 'MSGBOX'))).toBeNull()
  })
})
