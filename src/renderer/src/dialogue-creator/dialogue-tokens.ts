/**
 * The friendly catalog the dialogue editor's toolbar renders from — no
 * structural source to derive this from (same shape decision as the
 * script idiom catalog, `command-suggestions.ts`), so it's hand-authored.
 * Each token's `escape` is literal `{XX}`-style text, the exact syntax
 * `encodeGen3Text` already accepts; a toolbar button just inserts it at
 * the cursor, the same textual format a person could also type by hand.
 */
export interface DialogueToken {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly escape: string
}

export const LINE_BREAK_TOKENS: readonly DialogueToken[] = [
  {
    id: 'newline',
    label: 'New line',
    description: 'Moves to the next line immediately. No button press, no wait.',
    escape: '{FE}'
  },
  {
    id: 'scroll',
    label: 'Wait, then scroll',
    description: 'Waits for a button press, then scrolls the box up one line.',
    escape: '{FA}'
  },
  {
    id: 'clear',
    label: 'Wait, then clear',
    description: 'Waits for a button press, then clears the box back to the top.',
    escape: '{FB}'
  }
]

export const PLACEHOLDER_TOKENS: readonly DialogueToken[] = [
  {
    id: 'player',
    label: 'Player name',
    description: "The player's name, filled in from the save file when the message shows.",
    escape: '{FD}{01}'
  },
  {
    id: 'var1',
    label: 'Variable 1',
    description:
      'Whatever a script buffered into STR_VAR_1 beforehand (an item name, a number, ...).',
    escape: '{FD}{02}'
  },
  {
    id: 'var2',
    label: 'Variable 2',
    description: 'Whatever a script buffered into STR_VAR_2 beforehand.',
    escape: '{FD}{03}'
  },
  {
    id: 'var3',
    label: 'Variable 3',
    description: 'Whatever a script buffered into STR_VAR_3 beforehand.',
    escape: '{FD}{04}'
  }
]

export const PUNCTUATION_TOKENS: readonly DialogueToken[] = [
  {
    id: 'ellipsis',
    label: 'Ellipsis',
    description:
      'Inserts the single-character ellipsis glyph (…), not three separate periods. Typing [.] does the same thing.',
    escape: '…'
  }
]
