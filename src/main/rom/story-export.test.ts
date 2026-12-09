import { describe, expect, it } from 'vitest'
import { cleanStoryText, dialogueMarkdown } from './story-export'

describe('story dialogue formatting', () => {
  it('turns runtime substitutions and game line breaks into writing placeholders', () => {
    expect(cleanStoryText('"Mom: {FD}À! ¶ Take {FD}Á with you."')).toBe(
      'Mom: [PLAYER]!\nTake [STR_VAR_1] with you.'
    )
  })

  it('separates an authored speaker prefix from the speech', () => {
    expect(dialogueMarkdown('"Prof. Thorn: Please help!"')).toBe(
      '**Prof. Thorn:**\n\n> Please help!'
    )
  })

  it('keeps unlabelled lines as quoted dialogue', () => {
    expect(dialogueMarkdown('"Just another day…"')).toBe('**Dialogue:**\n\n> Just another day…')
  })
})
