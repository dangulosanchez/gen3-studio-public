import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ENGINE_CONFIG_DIR,
  classifyEngineConfigValue,
  planEngineConfigEdit,
  readEngineConfigHeader
} from './engine-config'

/**
 * A synthetic fixture header. The interesting cases are the
 * ones a real header may or may not contain today: no comment at all, a
 * negative number, and the `caps.h` quirk where a `//` comment swallows a
 * second `#define` typed on the same physical line. Every one of these is
 * measured in the real hack's `include/config/` — see the module comment.
 */

const roots: string[] = []

afterEach(() => {
  roots.length = 0
})

function makeProject(battleH: string): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-engine-config-'))
  roots.push(root)
  const path = join(root, ENGINE_CONFIG_DIR, 'battle.h')
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, battleH, 'utf8')
  return root
}

const FIXTURE = `#ifndef GUARD_CONFIG_BATTLE_H
#define GUARD_CONFIG_BATTLE_H

// Calculation settings
#define B_CRIT_CHANCE               GEN_LATEST // Chances of landing a critical hit.
#define SLOW_MOVEMENT_ON_STAIRS     FALSE       // If enabled, moves slower on stairs.
#define B_CONFUSION_TURNS           5           // How many turns confusion lasts.
#define B_FLAG_NO_WHITEOUT          FLAG_NO_WHITEOUT // A flag name, not a literal.
#define B_POOL_SETTING_FIXED_SEED   0x1D4127    // A hex literal.
#define NUM_BEEPS_GEN_3             -1          // A negative literal.
#define B_EV_CAP_TYPE                   EV_CAP_NONE   // choose the type of EV cap to apply#define B_EV_CAP_VARIABLE               12 // inert, inside the comment above
#define B_EV_CAP_VARIABLE               8 // event variable used to derive EV cap

#endif // GUARD_CONFIG_BATTLE_H
`

describe('classifyEngineConfigValue', () => {
  it('reads GEN_1 through GEN_9 and GEN_LATEST as a generation', () => {
    expect(classifyEngineConfigValue('GEN_LATEST')).toBe('generation')
    expect(classifyEngineConfigValue('GEN_1')).toBe('generation')
    expect(classifyEngineConfigValue('GEN_9')).toBe('generation')
  })

  it('does not read a generation-shaped name that is not one of the ten', () => {
    // GEN_COUNT and GEN_CHAMPIONS exist in the real headers; neither is a
    // value a generation picker's options could produce.
    expect(classifyEngineConfigValue('GEN_COUNT')).toBe('expression')
    expect(classifyEngineConfigValue('GEN_CHAMPIONS')).toBe('expression')
    expect(classifyEngineConfigValue('GEN_10')).toBe('expression')
  })

  it('reads TRUE and FALSE as boolean', () => {
    expect(classifyEngineConfigValue('TRUE')).toBe('boolean')
    expect(classifyEngineConfigValue('FALSE')).toBe('boolean')
  })

  it('reads a decimal, negative or hex literal as a number', () => {
    expect(classifyEngineConfigValue('5')).toBe('number')
    expect(classifyEngineConfigValue('-1')).toBe('number')
    expect(classifyEngineConfigValue('0x1D4127')).toBe('number')
  })

  it('reads a flag name, an expression or an arithmetic sum as an expression', () => {
    expect(classifyEngineConfigValue('FLAG_NO_WHITEOUT')).toBe('expression')
    expect(classifyEngineConfigValue('(R_BUTTON)')).toBe('expression')
    expect(classifyEngineConfigValue('GEN_COUNT + 1')).toBe('expression')
  })
})

describe('readEngineConfigHeader', () => {
  it('parses all three editable kinds plus the expression rows, skipping the guard', () => {
    const root = makeProject(FIXTURE)
    const result = readEngineConfigHeader(root, 'battle.h')

    expect(result.header).toBe('battle.h')
    expect(result.title).toBe('Battle')

    const byName = new Map(result.rows.map((row) => [row.name, row]))
    expect(byName.has('GUARD_CONFIG_BATTLE_H')).toBe(false)

    expect(byName.get('B_CRIT_CHANCE')).toMatchObject({
      value: 'GEN_LATEST',
      valueKind: 'generation',
      comment: 'Chances of landing a critical hit.'
    })
    expect(byName.get('SLOW_MOVEMENT_ON_STAIRS')).toMatchObject({
      value: 'FALSE',
      valueKind: 'boolean'
    })
    expect(byName.get('B_CONFUSION_TURNS')).toMatchObject({
      value: '5',
      valueKind: 'number'
    })
    expect(byName.get('NUM_BEEPS_GEN_3')).toMatchObject({
      value: '-1',
      valueKind: 'number'
    })
    expect(byName.get('B_POOL_SETTING_FIXED_SEED')).toMatchObject({
      value: '0x1D4127',
      valueKind: 'number'
    })
    expect(byName.get('B_FLAG_NO_WHITEOUT')).toMatchObject({
      value: 'FLAG_NO_WHITEOUT',
      valueKind: 'expression'
    })
  })

  it('reads the caps.h quirk as one row, not two', () => {
    // The first B_EV_CAP_VARIABLE text lives inside the `//` comment on the
    // B_EV_CAP_TYPE line — the compiler never sees it as a definition, and
    // neither should this reader. Only the real, later line counts.
    const root = makeProject(FIXTURE)
    const result = readEngineConfigHeader(root, 'battle.h')
    const evCapVariableRows = result.rows.filter((row) => row.name === 'B_EV_CAP_VARIABLE')

    expect(evCapVariableRows).toHaveLength(1)
    expect(evCapVariableRows[0].value).toBe('8')

    const evCapType = result.rows.find((row) => row.name === 'B_EV_CAP_TYPE')
    expect(evCapType?.comment).toContain('#define B_EV_CAP_VARIABLE')
  })
})

describe('planEngineConfigEdit', () => {
  it('replaces only the value, preserving the comment and its column', () => {
    const root = makeProject(FIXTURE)
    const plan = planEngineConfigEdit(root, 'battle.h', 'B_CRIT_CHANCE', 'GEN_3')

    expect(plan.unchanged).toBe(false)
    const changedLine = diffLine(plan.before, plan.after)
    expect(changedLine.before).toBe(
      '#define B_CRIT_CHANCE               GEN_LATEST // Chances of landing a critical hit.'
    )
    expect(changedLine.after).toBe(
      '#define B_CRIT_CHANCE               GEN_3      // Chances of landing a critical hit.'
    )
    // Same length, same comment, same comment column — only the value moved.
    expect(changedLine.after.length).toBe(changedLine.before.length)
    expect(changedLine.after.indexOf('//')).toBe(changedLine.before.indexOf('//'))
  })

  it('lets the comment shift right rather than truncate a longer value', () => {
    const root = makeProject(FIXTURE)
    const plan = planEngineConfigEdit(root, 'battle.h', 'B_CONFUSION_TURNS', '123456')
    const changedLine = diffLine(plan.before, plan.after)
    expect(changedLine.after).toBe(
      '#define B_CONFUSION_TURNS           123456      // How many turns confusion lasts.'
    )
  })

  it('leaves every other line untouched', () => {
    const root = makeProject(FIXTURE)
    const plan = planEngineConfigEdit(root, 'battle.h', 'B_CRIT_CHANCE', 'GEN_3')
    const beforeLines = plan.before.split('\n')
    const afterLines = plan.after.split('\n')
    const changed = afterLines.filter((line, index) => line !== beforeLines[index])
    expect(changed).toHaveLength(1)
  })

  it('is a no-op plan when the value already reads that way', () => {
    const root = makeProject(FIXTURE)
    const plan = planEngineConfigEdit(root, 'battle.h', 'B_CRIT_CHANCE', 'GEN_LATEST')
    expect(plan.unchanged).toBe(true)
    expect(plan.after).toBe(plan.before)
  })

  it('refuses to edit a row whose value is an expression', () => {
    const root = makeProject(FIXTURE)
    expect(() => planEngineConfigEdit(root, 'battle.h', 'B_FLAG_NO_WHITEOUT', 'TRUE')).toThrow(
      /expression the build evaluates/
    )
  })

  it('refuses a new value that is not a generation, boolean or number', () => {
    const root = makeProject(FIXTURE)
    expect(() =>
      planEngineConfigEdit(root, 'battle.h', 'B_CRIT_CHANCE', 'FLAG_BADGE01_GET')
    ).toThrow(/cannot be set/)
  })

  it('refuses a name the header does not declare', () => {
    const root = makeProject(FIXTURE)
    expect(() => planEngineConfigEdit(root, 'battle.h', 'B_NOT_REAL', 'TRUE')).toThrow(
      /does not declare/
    )
  })

  it('applying the plan actually rewrites the file', () => {
    const root = makeProject(FIXTURE)
    const plan = planEngineConfigEdit(root, 'battle.h', 'B_CRIT_CHANCE', 'GEN_3')
    writeFileSync(plan.path, plan.after, 'utf8')
    const onDisk = readFileSync(plan.path, 'utf8')
    expect(onDisk).toContain('#define B_CRIT_CHANCE               GEN_3')
    expect(onDisk).toContain('Chances of landing a critical hit.')
  })
})

function diffLine(before: string, after: string): { before: string; after: string } {
  const beforeLines = before.split('\n')
  const afterLines = after.split('\n')
  const index = beforeLines.findIndex((line, i) => line !== afterLines[i])
  return { before: beforeLines[index], after: afterLines[index] }
}
