import { describe, expect, it } from 'vitest'
import type { ScriptArgument, ScriptStatement, ScriptView } from '@gen3/contracts'
import { collectStateReferences, debugScript, findTrainerIds } from './script-debugger-model'

const statement = (
  mnemonic: string,
  args: ScriptView['blocks'][number]['statements'][number]['args'] = []
): ScriptStatement => ({
  id: mnemonic,
  mnemonic,
  args,
  idiom: null,
  commandCount: 1,
  source: mnemonic
})
const arg = (
  key: string,
  value: number,
  domain: string,
  blockLabel: string | null = null
): ScriptArgument => ({
  key,
  value,
  domain,
  blockLabel,
  text: domain === 'variable' ? `VAR_0x${value.toString(16)}` : String(value),
  resolved: false,
  commandOffset: 0,
  operandKey: key
})
const view: ScriptView = {
  status: 'ready',
  reason: '',
  entryLabel: 'start',
  issues: [],
  coverage: {
    level: 'known-roots',
    pendingStdCalls: 0,
    unresolvableBranches: 0,
    decodeFailures: 0
  },
  blocks: [
    {
      label: 'start',
      address: 100,
      byteLength: 10,
      knownInbound: 1,
      statements: [
        statement('goto_if_eq', [
          arg('left', 0x4001, 'variable'),
          arg('right', 3, 'literal'),
          arg('destination', 0, 'script', 'win')
        ])
      ]
    },
    {
      label: 'lose',
      address: 110,
      byteLength: 10,
      knownInbound: 1,
      statements: [statement('end')]
    },
    {
      label: 'win',
      address: 200,
      byteLength: 4,
      knownInbound: 1,
      statements: [statement('trainerbattle', [arg('trainer', 42, 'trainer')]), statement('end')]
    }
  ]
}

describe('script debugger model', () => {
  it('takes a proven comparison and excludes fallthrough', () => {
    const result = debugScript(view, { flags: {}, variables: { 0x4001: 3 } })
    expect(result.blocks.find((block) => block.label === 'win')?.certainty).toBe('taken')
    expect(result.blocks.find((block) => block.label === 'lose')?.certainty).toBe('unreached')
  })

  it('keeps both paths possible when a variable is unknown', () => {
    const result = debugScript(view, { flags: {}, variables: {} })
    expect(result.blocks.filter((block) => block.certainty === 'possible')).toHaveLength(2)
    expect(result.missingFacts[0]).toContain('Supply')
  })

  it('tracks state mutations and trainer references', () => {
    const mutated: ScriptView = {
      ...view,
      blocks: [
        {
          ...view.blocks[0],
          statements: [statement('setflag', [arg('flag', 9, 'flag')]), statement('end')]
        }
      ]
    }
    expect(debugScript(mutated, { flags: {}, variables: {} }).blocks[0].stateAfter.flags[9]).toBe(
      true
    )
    expect(findTrainerIds(view)).toEqual([42])
    expect(collectStateReferences(view).variables).toEqual([{ id: 0x4001, label: 'VAR_0x4001' }])
  })

  it('treats a conditional call as a returning side trip', () => {
    const called: ScriptView = {
      ...view,
      blocks: [
        {
          ...view.blocks[0],
          statements: [
            statement('call_if_set', [
              arg('flag', 7, 'flag'),
              arg('destination', 0, 'script', 'win')
            ])
          ]
        },
        view.blocks[1],
        view.blocks[2]
      ]
    }
    const result = debugScript(called, { flags: { 7: true }, variables: {} })
    expect(result.edges.find((edge) => edge.kind === 'call')?.certainty).toBe('taken')
    expect(result.blocks.find((block) => block.label === 'lose')?.certainty).toBe('taken')
  })
})
