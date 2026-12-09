import { describe, expect, it } from 'vitest'
import { classifyUndeclared, formatClassification } from './classify'
import type { PointerMatch } from './pointer-scan'
import type { Span } from './span'

const SPAN: Span = { start: 0x1000, length: 20 }

const match = (offset: number, intoSpan = 0): PointerMatch => ({
  offset,
  pointer: (0x08000000 + SPAN.start + intoSpan) >>> 0,
  targetOffset: SPAN.start + intoSpan,
  aligned: offset % 4 === 0
})

describe('classifyUndeclared', () => {
  it('dismisses an unaligned word that no script stores', () => {
    // The ARM core cannot load a pointer from an unaligned address, so this is
    // a byte pattern that happens to look like one.
    const result = classifyUndeclared(SPAN, [match(0x2001)])

    expect(result.dismissed).toHaveLength(1)
    expect(result.dismissed[0].verdict).toBe('unaligned-non-operand')
    expect(result.clear).toBe(true)
  })

  it('keeps an unaligned word that a script stores as a pointer operand', () => {
    // Script operands are byte-packed and the interpreter reads them itself, so
    // alignment says nothing about them. This is the single exception that
    // makes an unaligned scan worth running.
    const result = classifyUndeclared(SPAN, [match(0x2001)], {
      scriptOperandOffsets: new Set([0x2001])
    })

    expect(result.scriptOperands).toHaveLength(1)
    expect(result.dismissed).toHaveLength(0)
    expect(result.clear).toBe(false)
  })

  it('blocks on an aligned word nobody declared', () => {
    const result = classifyUndeclared(SPAN, [match(0x2000)])

    expect(result.unexplained).toHaveLength(1)
    expect(result.clear).toBe(false)
  })

  it('reports where in the span each referrer points', () => {
    // Diagnostic only. A pointer landing mid-structure looks like noise, but a
    // real one still needs rewriting when the structure moves, so this must
    // never dismiss on its own.
    const result = classifyUndeclared(SPAN, [match(0x2000, 7)])

    expect(result.all[0].intoSpan).toBe(7)
    expect(result.all[0].verdict).toBe('unexplained')
    expect(result.clear).toBe(false)
  })

  it('treats an undeclared script operand as worse than an unexplained word', () => {
    // Both block. The script one means a reference source the caller believed
    // complete is not, which is the more alarming of the two.
    const result = classifyUndeclared(SPAN, [match(0x2001), match(0x3000)], {
      scriptOperandOffsets: new Set([0x2001])
    })

    expect(result.scriptOperands).toHaveLength(1)
    expect(result.unexplained).toHaveLength(1)
    expect(formatClassification(SPAN, result)).toContain('BLOCKED')
  })

  it('is clear when every referrer is dismissible', () => {
    const result = classifyUndeclared(SPAN, [match(0x2001), match(0x2002), match(0x2003)])

    expect(result.dismissed).toHaveLength(3)
    expect(result.clear).toBe(true)
    expect(formatClassification(SPAN, result)).toContain('clear')
  })

  it('is clear when there is nothing to classify', () => {
    const result = classifyUndeclared(SPAN, [])

    expect(result.all).toHaveLength(0)
    expect(result.clear).toBe(true)
  })
})
