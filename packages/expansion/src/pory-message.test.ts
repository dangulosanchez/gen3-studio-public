import { describe, expect, it } from 'vitest'
import { autoStringValue, toAutoString } from '@gen3/rom-text'
import { findMessages, messagePreview, messageProblem, replaceMessage } from './pory-message'

/**
 * Finding the words in a script, and putting different ones back.
 *
 * The offsets are the load-bearing part: an edit that re-renders the statement
 * would reformat a file somebody wrote by hand, so every test here checks the
 * *whole file* after the write, not only the string.
 */
const FILE = `mapscripts TestTown_MapScripts {}

script TestTown_EventScript_Boy {
    lock
    faceplayer
    msgbox("I like shorts!\\nThey're comfy and easy to wear!", MSGBOX_DEFAULT)
    release
    end
}

script TestTown_EventScript_Sign {
    msgbox(TestTown_Text_Sign, MSGBOX_SIGN)
    end
}

script TestTown_EventScript_Youngster {
    trainerbattle_single(TRAINER_YOUNGSTER_BEN, "Let's battle!", "I lost!")
    end
}

text TestTown_Text_Sign {
    "Route 1 ← Example Town"
}
`

describe('the words a script shows', () => {
  it('finds a message written inline, and nothing else in the line', () => {
    const [message, ...rest] = findMessages(FILE, 'TestTown_EventScript_Boy')
    expect(rest).toEqual([])
    // Raw: the escape is what tells a new line from a scroll from a new box.
    expect(message.text).toBe("I like shorts!\\nThey're comfy and easy to wear!")
    expect(message.command).toBe('msgbox')
    expect(message.sharedAs).toBeNull()
    // `MSGBOX_DEFAULT` is an identifier, not words, and is never offered.
    expect(FILE.slice(message.start, message.end)).toBe(message.text)
  })

  it('follows a message to the text block that holds it, and says it is shared', () => {
    const [message] = findMessages(FILE, 'TestTown_EventScript_Sign')
    expect(message.text).toBe('Route 1 ← Example Town')
    expect(message.sharedAs).toBe('TestTown_Text_Sign')
    expect(FILE.slice(message.start, message.end)).toBe(message.text)
  })

  it('offers both of a trainer’s lines, not only the one a row quotes', () => {
    const messages = findMessages(FILE, 'TestTown_EventScript_Youngster')
    expect(messages.map((message) => message.text)).toEqual(["Let's battle!", 'I lost!'])
    // The trainer id sits between them and is not a message.
    expect(messages.every((message) => message.command === 'trainerbattle_single')).toBe(true)
  })

  it('reads a message wrapped over several lines as the one message it is', () => {
    // How the importer writes anything long, and how a person writes it by
    // hand. A reader that stopped at the first line quoted a third of what
    // somebody wrote and — far worse — offered to overwrite only that third,
    // leaving the rest of the string dangling after the new words.
    const wrapped = `script TestTown_EventScript_Long {
    msgbox("Have you seen the flowers near the\\n"
        "cave entrance? I planted those!\\l"
        "Nature's my canvas, you know?", MSGBOX_AUTOCLOSE)
    end
}
`
    const [message, ...rest] = findMessages(wrapped, 'TestTown_EventScript_Long')
    expect(rest).toEqual([])
    expect(message.text).toBe(
      "Have you seen the flowers near the\\ncave entrance? I planted those!\\lNature's my canvas, you know?"
    )

    const after = replaceMessage(wrapped, message, 'Short now.')
    expect(after).toBe(`script TestTown_EventScript_Long {
    msgbox("Short now.", MSGBOX_AUTOCLOSE)
    end
}
`)
  })

  it('replaces one message and retypes nothing else', () => {
    const [message] = findMessages(FILE, 'TestTown_EventScript_Boy')
    const after = replaceMessage(FILE, message, 'Nice weather.')

    expect(after).toContain('msgbox("Nice weather.", MSGBOX_DEFAULT)')
    // Every other line of the file is untouched, byte for byte.
    const changed = after.split('\n').filter((line, index) => line !== FILE.split('\n')[index])
    expect(changed).toEqual(['    msgbox("Nice weather.", MSGBOX_DEFAULT)'])
  })

  it('writes into the text block when that is where the words live', () => {
    const [message] = findMessages(FILE, 'TestTown_EventScript_Sign')
    const after = replaceMessage(FILE, message, 'Route 2 →')
    expect(after).toContain('    "Route 2 →"')
    expect(after).toContain('msgbox(TestTown_Text_Sign, MSGBOX_SIGN)')
  })

  it('says nothing for a script that shows nothing, and for one that is not there', () => {
    expect(findMessages(FILE, 'TestTown_EventScript_Missing')).toEqual([])
    expect(findMessages('script A {\n    setflag(FLAG_X)\n}\n', 'A')).toEqual([])
  })

  it('refuses what would not build, and allows what is merely ugly', () => {
    expect(messageProblem('A perfectly ordinary line.')).toBeNull()
    expect(messageProblem('Two boxes\\pand a scroll\\l.')).toBeNull()
    // A line with no breaks at all is the author's business, not this one's.
    expect(messageProblem('x'.repeat(200))).toBeNull()

    expect(messageProblem('He said "hi"')).toMatch(/double quote/u)
    expect(messageProblem('a\\tb')).toMatch(/\\n \(new line\)/u)
    expect(messageProblem('line\nline')).toMatch(/one line of source/u)
    expect(messageProblem('Done.$')).toMatch(/trailing \$/u)
  })

  it('previews the escapes as the breaks they draw', () => {
    expect(messagePreview('One\\ntwo\\pthree')).toBe('One\ntwo\n\nthree')
  })
})

describe('how the build turns the words into lines', () => {
  const FORMS = `script T_Formatted {
    msgbox(format("A long line the build will wrap for me.", "1_latin_frlg", 180), MSGBOX_DEFAULT)
    end
}

script T_Named {
    msgbox(format("Named arguments.", numLines=3, maxLineLength=100))
    end
}

script T_Block {
    msgbox(T_Text_Block)
    end
}

script T_Auto {
    msgbox("Hello there,
        how are you
        today my friend?

        New box here.


        And another
        ")
    end
}

text T_Text_Block {
    format("Kept in a block, wrapped by the build.")
}
`

  it('knows format() text and reads its arguments, not its font, as the words', () => {
    const [message] = findMessages(FORMS, 'T_Formatted')
    expect(message.text).toBe('A long line the build will wrap for me.')
    expect(message.form).toBe('format')
    expect(message.format).toEqual({
      fontId: '1_latin_frlg',
      maxLineLength: 180,
      numLines: null,
      cursorOverlapWidth: null
    })
  })

  it('reads named format() arguments', () => {
    const [message] = findMessages(FORMS, 'T_Named')
    expect(message.format).toMatchObject({ numLines: 3, maxLineLength: 100, fontId: null })
  })

  it('knows format() inside a text block', () => {
    const [message] = findMessages(FORMS, 'T_Block')
    expect(message).toMatchObject({ form: 'format', sharedAs: 'T_Text_Block' })
    expect(message.text).toBe('Kept in a block, wrapped by the build.')
  })

  it('reads a multi-line string the way poryscript 3.6.1 compiles it', () => {
    const [message] = findMessages(FORMS, 'T_Auto')
    expect(message.form).toBe('auto')
    // poryscript's own output for this string, .string lines joined.
    expect(message.text).toBe(
      'Hello there,\\nhow are you\\ltoday my friend?\\pNew box here.\\pAnd another'
    )
  })

  it('writes an escaped message back as a multi-line string when the lexer would read it back', () => {
    const value = 'Hello there,\\nhow are you\\ltoday?\\pNew box.'
    const written = toAutoString(value, '        ')
    expect(written).toBe('Hello there,\n        how are you\n        today?\n\n        New box.')
    expect(autoStringValue(written ?? '')).toBe(value)
  })

  it('refuses a multi-line form for breaks it cannot say', () => {
    // A box's first break is always \n in a multi-line string.
    expect(toAutoString('One\\lTwo', '    ')).toBeNull()
  })

  it('leaves plain text plain', () => {
    const [message] = findMessages(FILE, 'TestTown_EventScript_Boy')
    expect(message).toMatchObject({ form: 'plain', format: null })
  })
})
