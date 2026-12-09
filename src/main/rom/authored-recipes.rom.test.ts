import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { RomPointerScan, surveyFreeSpace } from '@gen3/rom-alloc'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import {
  recogniseScriptArchetype,
  renderScript,
  resolveStdScripts,
  walkScriptGraph,
  type ScriptCommand,
  type ScriptGraph
} from '@gen3/rom-scripts'
import {
  AuthoredRecipeError,
  planAuthoredRecipe,
  spareFlags,
  type AuthoredRecipeContext
} from './authored-recipes'
import { censusSymbols } from './flag-usage'
import { collectClaimedSpans } from './claimed-spans'
import { collectMapScriptRoots } from './script-roots'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Authoring an event's behaviour, against a real ROM.
 *
 * The claim being tested is not "bytes were written". It is that the bytes
 * **read back as the thing that was asked for**, through the ordinary decoder
 * and the ordinary recogniser — the same two things the events list uses. A
 * script that assembles and does not decode is worse than no script.
 */
describe.skipIf(!romPath)('authoring what an event does', () => {
  /**
   * Built once, not per test.
   *
   * The flag census walks every script in the game, which is seconds of work;
   * paying it before each of ten tests made the whole suite slow enough to push
   * an unrelated 30-second test over its timeout. `applyChangeSet` returns a
   * new image rather than mutating, so one base ROM is safe to share.
   */
  let rom: RomImage
  let context: AuthoredRecipeContext

  /** Littleroot Town, whose first person is an ordinary talking NPC. */
  const LITTLEROOT = { group: 0, number: 9 }

  function corpusOf(image: RomImage): ScriptGraph {
    return walkScriptGraph(image, collectMapScriptRoots(image, EMERALD_US_MAP_PROFILE), {
      maxBlocks: 65536,
      stdScripts: resolveStdScripts(image)
    })
  }

  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const claims = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims
    const pointerScan = RomPointerScan.of(rom)
    context = {
      survey: surveyFreeSpace(rom, { claims, fillByte: 0xff, pointerScan }),
      corpus: corpusOf(rom)
    }
  })

  /** Everything the new script says, read back the way the viewer reads it. */
  function dialogueOf(image: RomImage, pointer: number): string {
    const graph = walkScriptGraph(image, [{ pointer, source: { kind: 'object-event' } }], {
      stdScripts: resolveStdScripts(image)
    })
    const rendered = renderScript(image, graph, { textLimit: 0 })
    return rendered.blocks
      .flatMap((block) => block.statements)
      .flatMap((statement) => statement.args)
      .filter((argument) => argument.domain === 'text')
      .map((argument) => argument.text)
      .join(' | ')
  }

  function archetypeOf(image: RomImage, pointer: number): string {
    const graph = walkScriptGraph(image, [{ pointer, source: { kind: 'object-event' } }], {
      stdScripts: resolveStdScripts(image)
    })
    const commands: ScriptCommand[] = []
    for (const block of graph.blocks.values()) commands.push(...block.commands)
    return recogniseScriptArchetype(commands)?.label ?? 'unrecognised'
  }

  describe('a person who says something', () => {
    it('writes a script that decodes, says the words, and reads as a conversation', () => {
      const planned = planAuthoredRecipe(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'says-something',
          values: { text: 'The sea is loud today.' }
        },
        context
      )

      const applied = applyChangeSet(rom, planned.changeSet)
      const after = readMapEvents(
        applied,
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
      ).objects[0]!

      expect(after.script).toBe(planned.scriptPointer)
      expect(dialogueOf(applied, after.script)).toContain('The sea is loud today.')
      expect(archetypeOf(applied, after.script)).toBe('Conversation')
      // No flag is spent by a line of dialogue, and spending one would be a
      // silent tax on the scarcest resource in the ROM.
      expect(planned.flagId).toBeNull()
    })

    it('refuses an empty message rather than writing an empty box', () => {
      expect(() =>
        planAuthoredRecipe(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: LITTLEROOT, index: 0, recipeId: 'says-something', values: { text: '   ' } },
          context
        )
      ).toThrow(/is empty/u)
    })
  })

  describe('a person who says something once', () => {
    it('branches on a flag and reads as happening once', () => {
      const planned = planAuthoredRecipe(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'says-something-once',
          values: { text: 'Take this, and be careful.', repeatText: 'Be careful out there.' }
        },
        context
      )

      const applied = applyChangeSet(rom, planned.changeSet)
      const after = readMapEvents(
        applied,
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
      ).objects[0]!

      // Both halves of the branch must be reachable and both texts present, or
      // the second block was written and never linked.
      const said = dialogueOf(applied, after.script)
      expect(said).toContain('Take this, and be careful.')
      expect(said).toContain('Be careful out there.')
      expect(archetypeOf(applied, after.script)).toBe('Happens once')
    })

    it('spends a flag the ROM itself declares unused, and says which', () => {
      const planned = planAuthoredRecipe(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'says-something-once',
          values: { text: 'One.', repeatText: 'Two.' }
        },
        context
      )

      expect(planned.flagId).not.toBeNull()
      expect(planned.flagName).toMatch(/^FLAG_UNUSED/u)

      // The grade is the entire safety argument: "no reference found" is not
      // the same as unused, because flags are also read from compiled code.
      const census = censusSymbols(rom, EMERALD_US_MAP_PROFILE, context.corpus)
      const record = census.flags.find((flag) => flag.id === planned.flagId)!
      expect(record.grade).toBe('declared-unused')
      expect(record.uses).toEqual([])
    })

    it('does not hand the same flag to two events', () => {
      // The failure this exists to prevent: two NPCs sharing a flag means
      // talking to one silences the other, hours later, in somebody's save.
      let image = rom
      const first = planAuthoredRecipe(
        image,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'says-something-once',
          values: { text: 'A.', repeatText: 'B.' }
        },
        context
      )
      image = applyChangeSet(image, first.changeSet)

      const claims = collectClaimedSpans(image, {
        mapProfile: EMERALD_US_MAP_PROFILE,
        tableProfile: EMERALD_US_TABLE_PROFILE
      }).claims
      const pointerScan = RomPointerScan.of(image)
      const second = planAuthoredRecipe(
        image,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 1,
          recipeId: 'says-something-once',
          values: { text: 'C.', repeatText: 'D.' }
        },
        {
          survey: surveyFreeSpace(image, { claims, fillByte: 0xff, pointerScan }),
          corpus: corpusOf(image)
        }
      )

      expect(second.flagId).not.toBe(first.flagId)
    })

    it('reports how many equally-strong flags are left', () => {
      const planned = planAuthoredRecipe(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'says-something-once',
          values: { text: 'A.', repeatText: 'B.' }
        },
        context
      )

      const spare = spareFlags(censusSymbols(rom, EMERALD_US_MAP_PROFILE, context.corpus))
      expect(planned.flagsRemaining).toBe(spare.length - 1)
      // Scarcity is real and worth showing, not a formality.
      expect(planned.flagsRemaining).toBeGreaterThan(50)
    })
  })

  describe('a person who gives an item', () => {
    it('writes a giveitem the recogniser sees as giving an item', () => {
      const POTION = 13
      const planned = planAuthoredRecipe(
        rom,
        EMERALD_US_MAP_PROFILE,
        {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'gives-an-item-once',
          values: {
            text: 'You look like you need this.',
            itemId: POTION,
            quantity: 1,
            repeatText: 'Use it well.'
          }
        },
        context
      )

      const applied = applyChangeSet(rom, planned.changeSet)
      const after = readMapEvents(
        applied,
        readMapIndex(applied, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
      ).objects[0]!

      expect(archetypeOf(applied, after.script)).toBe('Gives an item')
      expect(dialogueOf(applied, after.script)).toContain('You look like you need this.')
      expect(planned.flagId).not.toBeNull()
    })

    it('refuses a quantity that is not a number', () => {
      expect(() =>
        planAuthoredRecipe(
          rom,
          EMERALD_US_MAP_PROFILE,
          {
            key: LITTLEROOT,
            index: 0,
            recipeId: 'gives-an-item-once',
            values: { text: 'Here.', itemId: 13, quantity: 'lots', repeatText: 'Bye.' }
          },
          context
        )
      ).toThrow(/whole number/u)
    })
  })

  describe('what it refuses', () => {
    it('refuses a recipe that does not exist', () => {
      expect(() =>
        planAuthoredRecipe(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: LITTLEROOT, index: 0, recipeId: 'summons-a-dragon', values: {} },
          context
        )
      ).toThrow(AuthoredRecipeError)
    })

    it('refuses a person who is not there', () => {
      expect(() =>
        planAuthoredRecipe(
          rom,
          EMERALD_US_MAP_PROFILE,
          { key: LITTLEROOT, index: 99, recipeId: 'says-something', values: { text: 'Hi.' } },
          context
        )
      ).toThrow(AuthoredRecipeError)
    })
  })
})
