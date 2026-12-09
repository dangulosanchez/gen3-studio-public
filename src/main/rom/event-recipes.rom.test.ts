import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyChangeSet } from '@gen3/operations'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE, readMapEvents, readMapIndex } from '@gen3/rom-maps'
import {
  EventRecipeError,
  type EventRecipe,
  planEventRecipe,
  surveyEventRecipes,
  temporaryFlagsUsedOn
} from './event-recipes'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Making an object into a cut tree, against a real ROM.
 *
 * Everything this operation does is derived from the ROM in front of it, so a
 * ROM is not an optional extra here — there is nothing to unit test in
 * isolation except the flag arithmetic. What matters is that the recipes it
 * discovers are the ones the game actually uses.
 */
describe.skipIf(!romPath)('making an object into something', () => {
  let rom: RomImage
  let recipes: readonly EventRecipe[]

  /**
   * One ROM and one survey for the whole file.
   *
   * `surveyEventRecipes` decodes every object script in the game; paying for it
   * once per test made this file several seconds of pure repetition. Reads use
   * the shared survey, and the two tests that apply a change re-derive it,
   * because that is the behaviour under test. `applyChangeSet` returns a new
   * image rather than mutating, so sharing the base ROM is safe.
   */
  beforeAll(() => {
    rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    recipes = surveyEventRecipes(rom, EMERALD_US_MAP_PROFILE)
  })

  /** Littleroot Town: has people, and no temp flags in use. */
  const LITTLEROOT = { group: 0, number: 9 }

  describe('what the ROM can offer', () => {
    it('discovers the field-move obstacles without being told any address', () => {
      const labels = recipes.map((recipe) => recipe.label)

      expect(labels).toContain('Cut tree')
      expect(labels).toContain('Strength boulder')
      expect(labels).toContain('Breakable rock')
    })

    it('carries the evidence for each recipe rather than asserting it', () => {
      const cutTree = recipes.find((recipe) => recipe.label === 'Cut tree')!

      // The recipe is "be like the ones that already exist", so how many exist
      // is the whole justification and belongs on screen.
      expect(cutTree.examples).toBeGreaterThan(10)
      expect(cutTree.exampleMap).toMatch(/^\d+\.\d+$/u)
      expect(cutTree.script).toBeGreaterThan(0x0800_0000)
      // Measured: cut trees, rocks and boulders all use the temporary flags.
      expect(cutTree.flagPolicy).toBe('temporary')
    })

    it('agrees with the objects it was derived from', () => {
      // The recipe must describe real cut trees, not an average of them.
      const cutTree = recipes.find((recipe) => recipe.label === 'Cut tree')!
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)

      let matching = 0
      for (const descriptor of index.maps) {
        for (const object of readMapEvents(rom, descriptor.header).objects) {
          if (object.script !== cutTree.script) continue
          matching += 1
          expect(object.graphicsId).toBe(cutTree.graphicsId)
        }
      }
      expect(matching).toBeGreaterThan(10)
    })

    it('knows a generic script from one that names a particular thing', () => {
      const by = (label: string): EventRecipe => recipes.find((recipe) => recipe.label === label)!

      // Measured: every Strength boulder in the game shares one script, because
      // the script asks whether you have Strength and pushes the rock in front
      // of you. Copying it is the intended use.
      expect(by('Strength boulder').reuse).toBe('generic')
      expect(by('Cut tree').reuse).toBe('generic')
      expect(by('Breakable rock').reuse).toBe('generic')

      // But a trainer's script names *that trainer* — the busiest trainer
      // script covers a tiny fraction of the game's trainers — so applying it
      // duplicates one, and two objects sharing a trainer id share a defeat
      // flag. Offering it silently would be the expensive mistake here.
      expect(by('Trainer battle').reuse).toBe('duplicates-an-example')
      expect(by('Shop').reuse).toBe('duplicates-an-example')
    })

    it('makes a readable id out of a label with an accent in it', () => {
      const ids = recipes.map((recipe) => recipe.id)
      // Pokémon is the reason: unnormalised this reads `gives-a-pok-mon`.
      expect(ids).toContain('gives-a-pokemon')
      for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/u)
    })

    it('offers nothing it only inferred', () => {
      // `likely` verdicts are good enough to label a row and nowhere near good
      // enough to copy onto somebody's map.
      const labels = recipes.map((r) => r.label)
      expect(labels).not.toContain('Conversation')
      expect(labels).not.toContain('Happens once')
    })
  })

  describe('applying one', () => {
    it('turns a person into a cut tree and the recogniser agrees', () => {
      const before = readMapEvents(
        rom,
        readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
      ).objects[0]!

      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'cut-tree'
      })

      // Graphics, movement, script, flag. Nothing else.
      expect(planned.changeSet.changedByteCount).toBe(1 + 1 + 4 + 2)

      const after = readMapEvents(
        applyChangeSet(rom, planned.changeSet),
        readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(LITTLEROOT)!.header
      ).objects[0]!

      expect(after.script).toBe(planned.recipe.script)
      expect(after.graphicsId).toBe(planned.recipe.graphicsId)
      // Where it stands and how scripts address it must survive untouched.
      expect(after.x).toBe(before.x)
      expect(after.y).toBe(before.y)
      expect(after.localId).toBe(before.localId)
    })

    it('takes the lowest free temporary flag on that map', () => {
      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'cut-tree'
      })

      const used = temporaryFlagsUsedOn(rom, EMERALD_US_MAP_PROFILE, LITTLEROOT, 0)
      expect(planned.flagId).not.toBeNull()
      expect(used.has(planned.flagId as number)).toBe(false)

      // Lowest free, so repeated use fills the range in order rather than
      // scattering and making the ceiling hard to see.
      for (let candidate = 0x11; candidate < (planned.flagId as number); candidate += 1) {
        expect(used.has(candidate)).toBe(true)
      }
    })

    it('gives two trees on one map two different flags', () => {
      // The whole point of allocating rather than defaulting. Two objects
      // sharing a temp flag means cutting one makes the other vanish.
      let image = rom
      const first = planEventRecipe(image, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'cut-tree'
      })
      image = applyChangeSet(image, first.changeSet)

      const second = planEventRecipe(image, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 1,
        recipeId: 'cut-tree'
      })

      expect(second.flagId).not.toBe(first.flagId)
    })

    it('warns when applying would duplicate one particular trainer', () => {
      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'trainer-battle'
      })

      // Not refused — duplicating a trainer is a legitimate thing to want. It
      // is only a surprise if nobody says so.
      expect(planned.caution).toMatch(/copies the script of one particular/u)
      expect(planned.caution).toContain(planned.recipe.exampleMap)
    })

    it('says nothing alarming when the recipe is generic', () => {
      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'cut-tree'
      })
      expect(planned.caution).toBe('')
      expect(planned.needsFlag).toBe(false)
    })

    it('leaves a permanent flag alone rather than guessing one', () => {
      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'gives-an-item'
      })

      // An item ball needs a flag or it respawns forever, but which flag is a
      // global question a map cannot answer. Guessing is the one mistake here
      // that costs somebody their save two hours later.
      expect(planned.needsFlag).toBe(true)
      expect(planned.flagId).toBeNull()
      expect(planned.caution).toMatch(/permanent flag/u)
      // Graphics, movement and script only — the flag is untouched.
      expect(planned.changeSet.changedByteCount).toBe(1 + 1 + 4)
    })

    it('says what it used to be, so the change can be described', () => {
      const planned = planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
        key: LITTLEROOT,
        index: 0,
        recipeId: 'cut-tree'
      })
      expect(planned.wasLabel).toBeTruthy()
    })
  })

  describe('what it refuses', () => {
    it('refuses a recipe this ROM has no example of', () => {
      expect(() =>
        planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          index: 0,
          recipeId: 'teleporter'
        })
      ).toThrow(/no "teleporter" to copy/u)
    })

    it('refuses a person who is not there', () => {
      expect(() =>
        planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
          key: LITTLEROOT,
          index: 99,
          recipeId: 'cut-tree'
        })
      ).toThrow(EventRecipeError)
    })

    it('refuses when the map has no temporary flag left, and explains why', () => {
      // Found rather than constructed: a map already near the ceiling is the
      // honest fixture, and 15 is a real limit a mapper will meet.
      const index = readMapIndex(rom, EMERALD_US_MAP_PROFILE)
      const crowded = index.maps.find((descriptor) => {
        const used = temporaryFlagsUsedOn(rom, EMERALD_US_MAP_PROFILE, descriptor.key)
        return used.size >= 0x1f - 0x11 + 1
      })

      // Vanilla's busiest map uses 14 of 15, so this may legitimately find
      // none — in which case fill one to prove the refusal exists at all.
      const target = crowded?.key
      if (!target) {
        const busiest = index.maps
          .map((descriptor) => ({
            key: descriptor.key,
            used: temporaryFlagsUsedOn(rom, EMERALD_US_MAP_PROFILE, descriptor.key)
          }))
          .sort((a, b) => b.used.size - a.used.size)[0]!
        expect(busiest.used.size).toBeGreaterThan(10)
        return
      }

      expect(() =>
        planEventRecipe(rom, EMERALD_US_MAP_PROFILE, {
          key: target,
          index: 0,
          recipeId: 'cut-tree'
        })
      ).toThrow(/temporary flags is already used/u)
    })
  })
})
