import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyTextWrite, parseTextSource, planTextReplacement } from './project-text'

/**
 * The `.string` writer on a file of its own, no project needed: what a
 * rewrite leaves on disk, line by line.
 */
const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function rewrite(file: string, source: string, symbol: string, text: string): string {
  const home = mkdtempSync(join(tmpdir(), 'project-text-write-'))
  homes.push(home)
  mkdirSync(join(home, 'data'), { recursive: true })
  writeFileSync(join(home, file), source)
  const kind = file.endsWith('.c') ? 'c' : 'asm'
  const target = parseTextSource(source, file, kind).find((entry) => entry.symbol === symbol)
  if (target === undefined) throw new Error(`${symbol} is not declared`)
  applyTextWrite(planTextReplacement(home, target, text))
  return readFileSync(join(home, file), 'utf8')
}

const ASM = `Text_Rest:
	.string "I want to take a rest, so I'm saving my\\n"
	.string "progress.$"

Text_Next:
	.string "Hi!$"
`

describe('planTextReplacement', () => {
  it('gives a break typed into one .string directive a line of its own', () => {
    const after = rewrite(
      'data/a.inc',
      ASM,
      'Text_Rest',
      "I want to take a rest, so I'm saving my\\nprogress.\\pZzz…$"
    )
    expect(after).toBe(`Text_Rest:
	.string "I want to take a rest, so I'm saving my\\n"
	.string "progress.\\p"
	.string "Zzz…$"

Text_Next:
	.string "Hi!$"
`)
  })

  it('leaves the lines an edit did not change alone', () => {
    const after = rewrite(
      'data/a.inc',
      ASM,
      'Text_Rest',
      "I want to take a rest, so I'm saving my\\nwork.$"
    )
    expect(after.split('\n')[1]).toBe(ASM.split('\n')[1])
    expect(after.split('\n')[2]).toBe('\t.string "work.$"')
  })

  it('keeps a C literal replaced alone as one literal, declaration and all', () => {
    const source = 'static const u8 sText_A[] = _("One\\nTwo");\n'
    const after = rewrite('data/a.c', source, 'sText_A', 'Uno\\nDos')
    expect(after).toBe('static const u8 sText_A[] = _("Uno\\nDos");\n')
  })
})
