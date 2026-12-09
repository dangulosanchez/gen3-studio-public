import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyPartyWrite } from './party-write'
import { ProjectTrainerReader, partyConstant } from './project-trainers'

/**
 * The trainer adapter, against a project written by hand.
 *
 * A synthetic fixture that includes edge cases beyond the obvious
 * reason that these tests write: the interesting cases are the ones the real
 * files do not contain. Every trainer in `trainers.party` states its class in
 * title case and its species by name, so a project that spells one of them as
 * the constant — which `trainerproc` accepts and this reader has to treat as
 * the same value — would never be graded against the real thing.
 */

const roots: string[] = []

afterEach(() => {
  roots.length = 0
})

function write(root: string, relative: string, contents: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents, 'utf8')
}

function makeProject(party: string): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-project-trainers-'))
  roots.push(root)

  write(
    root,
    'include/constants/species.h',
    `enum {
    SPECIES_NONE = 0,
    SPECIES_SKARMORY = 227,
    SPECIES_METANG = 375,
};
`
  )
  write(
    root,
    'include/constants/moves.h',
    `enum {
    MOVE_NONE = 0,
    MOVE_TOXIC = 92,
    MOVE_LIGHT_SCREEN = 113,
};
`
  )
  write(
    root,
    'include/constants/items.h',
    `enum {
    ITEM_NONE = 0,
    ITEM_FULL_RESTORE = 32,
    ITEM_SITRUS_BERRY = 143,
};
`
  )
  // The vocabularies the `.party`-only fields are spelled in. `Ball` is its
  // own namespace and not the item table — `trainerproc` prints it through
  // `fprint_constant(f, "BALL", …)` — which is the one place a reasonable guess
  // writes something that stops the build.
  write(
    root,
    'include/constants/abilities.h',
    `enum {
    ABILITY_NONE = 0,
    ABILITY_KEEN_EYE = 51,
    ABILITY_STURDY = 5,
};
`
  )
  write(
    root,
    'include/constants/pokemon.h',
    `enum {
    TYPE_NONE = 0,
    TYPE_NORMAL = 1,
    TYPE_STEEL = 9,
};

#define NATURE_HARDY 0
#define NATURE_ADAMANT 3
#define NATURE_JOLLY 11
`
  )
  write(
    root,
    'include/constants/pokeball.h',
    `enum PokeBall
{
    BALL_STRANGE = 0,
    BALL_POKE = 1,
    BALL_ULTRA = 3,
    BALL_DUSK = 10,
};
`
  )
  write(
    root,
    'include/constants/trainers.h',
    `enum {
    TRAINER_PIC_HIKER,
    TRAINER_PIC_STEVEN,
};

enum TrainerClassID {
    TRAINER_CLASS_HIKER,
    TRAINER_CLASS_RIVAL,
    TRAINER_CLASS_COUNT,
};

#define TRAINER_ENCOUNTER_MUSIC_MALE 0
#define TRAINER_ENCOUNTER_MUSIC_FEMALE 1
`
  )
  write(
    root,
    'include/constants/battle_ai.h',
    `#define AI_FLAG(x) ((u64)1 << x)
#define AI_FLAG_CHECK_BAD_MOVE  AI_FLAG(0)
#define AI_FLAG_TRY_TO_FAINT    AI_FLAG(1)
#define AI_FLAG_RISKY           AI_FLAG(4)
#define AI_FLAG_BASIC_TRAINER   (AI_FLAG_CHECK_BAD_MOVE | AI_FLAG_TRY_TO_FAINT)
#define AI_FLAG_SMART_TRAINER   (AI_FLAG_BASIC_TRAINER | AI_FLAG_RISKY)
`
  )
  write(
    root,
    'src/battle_main.c',
    `const struct TrainerClass gTrainerClasses[TRAINER_CLASS_COUNT] =
{
    [TRAINER_CLASS_HIKER] = { _("HIKER"), 10, BALL_POKE },
    [TRAINER_CLASS_RIVAL] = { _("RIVAL"), 15, BALL_POKE },
};
`
  )
  write(
    root,
    'src/data/graphics/trainers.h',
    `const u32 gTrainerFrontPic_Steven[] = INCGFX_U32("graphics/trainers/front_pics/steven.png", ".4bpp.smol");
const u16 gTrainerPalette_Steven[] = INCGFX_U16("graphics/trainers/front_pics/steven.png", ".gbapal");

const struct TrainerSprite gTrainerSprites[] =
{
    [TRAINER_PIC_STEVEN] =
    {
        .frontPic = TRAINER_FRONT_PIC(gTrainerFrontPic_Steven, gTrainerPalette_Steven),
    },
};
`
  )

  write(root, 'src/data/trainers.party', party)
  write(root, 'src/data/trainers_frlg.party', '')
  write(root, 'src/data/battle_partners.party', '')
  write(root, 'src/data/debug_trainers.party', '')
  return root
}

const STEVEN = `=== TRAINER_STEVEN ===
Name: STEVEN
Class: Rival
Pic: Steven
Gender: Male
Music: Male
Items: Full Restore / Full Restore
Double Battle: No
AI: Basic Trainer / Risky

Skarmory @ Sitrus Berry
Level: 77
IVs: 31 HP / 30 Atk / 31 Def / 31 SpA / 31 SpD / 31 Spe
EVs: 252 HP / 252 Spe
Nature: Adamant
Ability: Keen Eye
Ball: Ultra
Shiny: Yes
- Toxic
- Light Screen

Metang
Level: 42
IVs: 0 HP / 0 Atk / 0 Def / 0 SpA / 0 SpD / 0 Spe
`

describe('trainerproc constant spelling', () => {
  it('agrees with fprint_constant on every shape the format allows', () => {
    expect(partyConstant('Full Restore', 'ITEM')).toBe('ITEM_FULL_RESTORE')
    expect(partyConstant('ITEM_FULL_RESTORE', 'ITEM')).toBe('ITEM_FULL_RESTORE')
    // Apostrophes vanish rather than becoming underscores, which is the one
    // rule a reasonable guess gets wrong: `Sr. and Jr.` and `Farfetch'd`.
    expect(partyConstant("Farfetch'd", 'SPECIES')).toBe('SPECIES_FARFETCHD')
    expect(partyConstant('Sr. And Jr.', 'TRAINER_CLASS')).toBe('TRAINER_CLASS_SR__AND_JR_')
    expect(partyConstant('', 'ITEM')).toBe('ITEM_NONE')
  })
})

describe('reading a project trainer', () => {
  it('gives the trainer view the keys it reads, resolved from the file', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')
    const entity = reader.readEntityById('trainers:0')

    expect(entity.values.name).toBe('STEVEN')
    // The class *name*, from `gTrainerClasses`, not the `.party` label — the
    // ROM shows the compiled name and the two need not match.
    expect(entity.values.class).toBe('RIVAL')
    expect(entity.values.classId).toBe(1)
    expect(entity.values.spriteId).toBe(1)
    expect(entity.values.gender).toBe('Male')
    expect(entity.values.genderId).toBe(0)
    expect(entity.values.encounterMusic).toBe('Male')
    expect(entity.values.partySize).toBe(2)
    expect(entity.values.partyFormat).toBe('expansion-party')
    // Custom moves and a held item, both derived from what the file states.
    expect(entity.values.partyFlags).toBe(0x03)
    expect(entity.values.trainerItems).toEqual(['Full Restore', 'Full Restore'])
    expect(entity.values.item1).toBe(32)
    expect(entity.values.item3).toBe(0)
    // `GetTrainerMoneyToGive`: four times the last member's level times the
    // class's money column.
    expect(entity.values.money).toBe(4 * 42 * 15)
  })

  it('resolves each party slot into both the name and the id the editor needs', () => {
    const root = makeProject(STEVEN)
    const entity = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')

    expect(entity.values.party1Species).toBe('Skarmory')
    expect(entity.values.party1SpeciesId).toBe(227)
    expect(entity.values.party1Level).toBe(77)
    expect(entity.values.party1HeldItem).toBe('Sitrus Berry')
    expect(entity.values.party1HeldItemId).toBe(143)
    expect(entity.values.party1Moves).toEqual(['Toxic', 'Light Screen'])
    expect(entity.values.party1Move1Id).toBe(92)
    expect(entity.values.party1Move2Id).toBe(113)
    expect(entity.values.party1Move3Id).toBe(0)

    expect(entity.values.party2Species).toBe('Metang')
    expect(entity.values.party2SpeciesId).toBe(375)
    expect(entity.values.party2Level).toBe(42)
    // No moves listed is the engine's level-up set, not a failed read.
    expect(entity.values.party2Moves).toEqual([])
  })

  it('carries the fields a .party file has and a compiled party record does not', () => {
    const root = makeProject(STEVEN)
    const entity = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')

    expect(entity.values.party1Nature).toBe('Adamant')
    expect(entity.values.party1Ability).toBe('Keen Eye')
    expect(entity.values.party1Ball).toBe('Ultra')
    expect(entity.values.party1Shiny).toBe(true)
    // The spreads cross as the author wrote them, stat order included: there is
    // no single number that means a six-stat spread.
    expect(entity.values.party1Ivs).toBe('31 HP / 30 Atk / 31 Def / 31 SpA / 31 SpD / 31 Spe')
    expect(entity.values.party1Evs).toBe('252 HP / 252 Spe')
    expect(entity.values.party2Evs).toBe('')
    expect(entity.values.party1Nickname).toBe('')
  })

  it('reads the AI word from names and the level from the file pragma', () => {
    const root = makeProject(`#pragma trainerproc level 5\n\n${STEVEN}\nPikachu\n`)
    const entity = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')

    // `Basic Trainer` is two bits or-ed together, not a bit of its own, and a
    // reader that only knew the single-bit form would report this trainer as
    // having no AI at all. Plus `Risky`, which is bit 4.
    expect(entity.values.aiFlags).toBe(0b1_0011)
    // The third Pokémon states no level, so it takes the pragma's five rather
    // than trainerproc's built-in hundred.
    expect(entity.values.party3Level).toBe(5)
  })

  it('lists every trainer with the class beside the name', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')

    expect(reader.availability().entityCount).toBe(1)
    const page = reader.list({ search: '', offset: 0, limit: 10 })
    expect(page.total).toBe(1)
    expect(page.items[0]).toEqual({ id: 'trainers:0', label: 'STEVEN', description: '#0 · RIVAL' })
    // Search sees the class, because a file full of GRUNTs is only separable
    // by it.
    expect(reader.list({ search: 'rival', offset: 0, limit: 10 }).total).toBe(1)
    expect(reader.list({ search: 'hiker', offset: 0, limit: 10 }).total).toBe(0)
  })

  it('refuses an entity id from another editor, and one that is not there', () => {
    const reader = new ProjectTrainerReader(makeProject(STEVEN), 'trainers')
    expect(() => reader.readEntityById('species:SPECIES_METANG')).toThrow(/another editor/)
    expect(() => reader.readEntityById('trainers:9')).toThrow(/declares no trainer/)
  })
})

describe('writing a project trainer', () => {
  it("lands a level change as one line of the trainer's own block", () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')

    const plan = reader.planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [
        { iv: 31, level: 77, speciesId: 227, heldItemId: 143, moveIds: [92, 113, 0, 0] },
        { iv: 0, level: 43, speciesId: 375, heldItemId: 0, moveIds: [0, 0, 0, 0] }
      ]
    })

    expect(plan.unchanged).toBe(false)
    applyPartyWrite(plan)

    const after = readFileSync(join(root, 'src/data/trainers.party'), 'utf8')
    expect(after).toContain('Level: 43')
    // Only the one line moved: the untouched slot keeps its spelling, its
    // held item and its move names exactly as the author wrote them.
    expect(after).toContain('Skarmory @ Sitrus Berry')
    expect(after).toContain('- Light Screen')
    expect(after).toContain('IVs: 31 HP / 30 Atk / 31 Def / 31 SpA / 31 SpD / 31 Spe')
    expect(after.split('Level: 77').length).toBe(2)

    // And the reader now says so, because the snapshot is stamped by the file.
    const reread = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')
    expect(reread.values.party2Level).toBe(43)
  })

  it('writes an identity change through the trainer block, by constant', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')
    const entity = reader.readEntityById('trainers:0')

    const plan = reader.planEntityUpdate({
      entityId: 'trainers:0',
      baseRevision: entity.revision,
      changes: { genderId: { before: 0, after: 1 } }
    })
    applyPartyWrite(plan)
    expect(readFileSync(join(root, 'src/data/trainers.party'), 'utf8')).toContain('Gender: Female')
  })

  it('refuses a field the ROM computes rather than inventing a value for it', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')
    const entity = reader.readEntityById('trainers:0')

    expect(entity.values.partyPointer).toBe(0)
    expect(entity.values.battleMusic).toBe('')
    expect(() =>
      reader.planEntityUpdate({
        entityId: 'trainers:0',
        baseRevision: entity.revision,
        changes: { partyPointer: { before: 0, after: 0x800 } }
      })
    ).toThrow(/address inside a compiled ROM/)
    expect(() =>
      reader.planEntityUpdate({
        entityId: 'trainers:0',
        baseRevision: entity.revision,
        changes: { money: { before: 2520, after: 4000 } }
      })
    ).toThrow(/not stored on a trainer/)
  })

  it('refuses an id no constant in this project has', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')

    expect(() =>
      reader.planPartyEdit({
        trainerId: 0,
        hasCustomMoves: false,
        hasHeldItems: false,
        members: [{ iv: 0, level: 5, speciesId: 999, heldItemId: 0, moveIds: [0, 0, 0, 0] }]
      })
    ).toThrow(/No SPECIES_ constant/)
  })

  it('refuses a stale revision rather than writing over somebody else', () => {
    const root = makeProject(STEVEN)
    const reader = new ProjectTrainerReader(root, 'trainers')

    expect(() =>
      reader.planEntityUpdate({
        entityId: 'trainers:0',
        baseRevision: 'staleaaaaaaaaaaa',
        changes: { genderId: { before: 0, after: 1 } }
      })
    ).toThrow(/reload it before editing/)
  })
})

/**
 * The party request states everything the file does, and the write maps it.
 *
 * Every case below is graded on the **whole file** rather than on a substring.
 * The point of a line-by-line writer is that a change lands where it was asked
 * for and nowhere else, and `toContain` cannot see the four lines a
 * re-serialising writer would have quietly reflowed on the way past.
 */

/** A third Pokémon, so a removal has something after it that must not move. */
const STEVEN_TRIO = `${STEVEN}
Skarmory
Level: 30
IVs: 5 HP / 5 Atk / 5 Def / 5 SpA / 5 SpD / 5 Spe
- Toxic
`

const PARTY_PATH = 'src/data/trainers.party'

function partyLines(root: string): string[] {
  return readFileSync(join(root, PARTY_PATH), 'utf8').split('\n')
}

/** Slot 1 exactly as the fixture states it, so passing it changes nothing. */
const SLOT_1 = {
  iv: 31,
  level: 77,
  speciesId: 227,
  heldItemId: 143,
  moveIds: [92, 113, 0, 0],
  fileSlot: 1
} as const

/** Slot 2 the same: the level-42 Metang, which states nothing else. */
const SLOT_2 = {
  iv: 0,
  level: 42,
  speciesId: 375,
  heldItemId: 0,
  moveIds: [0, 0, 0, 0],
  fileSlot: 2
} as const

const SPREAD = { hp: 31, attack: 31, defense: 31, spAttack: 31, spDefense: 31, speed: 31 }

describe('editing what a .party file states and a compiled record cannot', () => {
  it('writes every source field, and nulls take the file back to the byte', () => {
    const root = makeProject(STEVEN)
    const before = readFileSync(join(root, PARTY_PATH), 'utf8')

    const set = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [
        SLOT_1,
        {
          ...SLOT_2,
          source: {
            nickname: 'Meta',
            gender: 'M',
            nature: 'Jolly',
            ability: 'Sturdy',
            ball: 'Dusk',
            happiness: 100,
            shiny: true,
            teraType: 'Steel',
            gigantamax: true,
            dynamaxLevel: 5
          }
        }
      ]
    })
    applyPartyWrite(set)

    // In the format's own key order, around the two lines that were already
    // there: `Level` and `IVs` keep their place and their text.
    expect(partyLines(root).slice(-12, -1)).toEqual([
      'Meta (Metang) (M)',
      // The bare spelling, because that is the one every nature line in this
      // project uses and the writer does not invent a second idiom.
      'Jolly Nature',
      'Level: 42',
      'Ability: Sturdy',
      'IVs: 0 HP / 0 Atk / 0 Def / 0 SpA / 0 SpD / 0 Spe',
      'Happiness: 100',
      'Shiny: Yes',
      'Ball: Dusk',
      'Dynamax Level: 5',
      'Gigantamax: Yes',
      'Tera Type: Steel'
    ])

    const cleared = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [
        SLOT_1,
        {
          ...SLOT_2,
          source: {
            nickname: null,
            gender: null,
            nature: null,
            ability: null,
            ball: null,
            happiness: null,
            shiny: null,
            teraType: null,
            gigantamax: null,
            dynamaxLevel: null
          }
        }
      ]
    })
    applyPartyWrite(cleared)

    // Null removes the line rather than writing a zero into it, so clearing
    // everything that was set gives back the file the tool found.
    expect(readFileSync(join(root, PARTY_PATH), 'utf8')).toBe(before)
  })

  it('reads the same fields back, and the spreads a second time as structure', () => {
    const root = makeProject(STEVEN)
    const entity = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')

    expect(entity.values.party1FileSlot).toBe(1)
    expect(entity.values.party1Gender).toBe('')
    expect(entity.values.party1TeraType).toBe('')
    // -1, not 0: this Pokémon states no happiness, and zero happiness is a
    // thing a trainer says on purpose.
    expect(entity.values.party1Happiness).toBe(-1)
    expect(entity.values.party1DynamaxLevel).toBe(-1)
    expect(entity.values.party1Gigantamax).toBe(false)
    expect(entity.values.party1IvSpread).toBe(
      '{"hp":31,"attack":30,"defense":31,"spAttack":31,"spDefense":31,"speed":31}'
    )
    // A stat the line does not mention is unstated rather than zero, and this
    // EV line states two of the six.
    expect(entity.values.party1EvSpread).toBe(
      '{"hp":252,"attack":null,"defense":null,"spAttack":null,"spDefense":null,"speed":252}'
    )
    // A Pokémon with no EV line at all answers with the same six keys rather
    // than with nothing, so a form has one shape to fill instead of two.
    expect(entity.values.party2EvSpread).toBe(
      '{"hp":null,"attack":null,"defense":null,"spAttack":null,"spDefense":null,"speed":null}'
    )
    expect(entity.values.battleType).toBe('')
    expect(entity.values.mugshot).toBe('')
    expect(entity.values.startingStatus).toBe('')
    expect(entity.values.difficulty).toBe('')
  })

  it('takes one stat off a spread and leaves the author their order and spacing', () => {
    const root = makeProject(STEVEN)
    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [{ ...SLOT_1, source: { ivs: { ...SPREAD, attack: null } } }, SLOT_2]
    })
    applyPartyWrite(plan)

    const lines = partyLines(root)
    // `30 Atk` is gone, the five that stayed are exactly as typed, and the
    // ` / ` the author put between them survives.
    expect(lines[12]).toBe('IVs: 31 HP / 31 Def / 31 SpA / 31 SpD / 31 Spe')
    expect(lines[13]).toBe('EVs: 252 HP / 252 Spe')
  })

  it('appends a member the file does not have, after the last one', () => {
    const root = makeProject(STEVEN)
    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [
        SLOT_1,
        SLOT_2,
        {
          iv: 31,
          level: 40,
          speciesId: 375,
          heldItemId: 0,
          moveIds: [92, 0, 0, 0],
          source: { nature: 'Adamant', evs: { ...SPREAD, hp: 252, attack: null } }
        }
      ]
    })
    applyPartyWrite(plan)

    // A member with no `fileSlot` is one the file does not have yet: the
    // format's blank separator, then the block, holding only what was stated.
    expect(partyLines(root).slice(-7)).toEqual([
      '',
      'SPECIES_METANG',
      'Adamant Nature',
      'Level: 40',
      'EVs: 252 HP / 31 Def / 31 SpA / 31 SpD / 31 Spe',
      '- MOVE_TOXIC',
      ''
    ])
  })

  it('removes a slot and leaves the survivor exactly as it was', () => {
    const root = makeProject(STEVEN)
    const before = partyLines(root)

    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [SLOT_1],
      removeSlots: [2]
    })
    applyPartyWrite(plan)

    // The Metang's three lines and the blank that separated it, and nothing
    // else: the first slot is byte-identical.
    expect(partyLines(root)).toEqual([...before.slice(0, 20), ''])
  })

  it('keeps a removal from rewriting the slot that follows it', () => {
    const root = makeProject(STEVEN_TRIO)
    const before = partyLines(root)

    // The list a person sees after deleting the second card: two members, the
    // second of which is the file's third. Aligned by position that member
    // would be compared against slot 2 — and slot 2 would be rewritten into a
    // copy of slot 3 on its way to being deleted.
    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [
        SLOT_1,
        { iv: 5, level: 31, speciesId: 227, heldItemId: 0, moveIds: [92, 0, 0, 0], fileSlot: 3 }
      ],
      removeSlots: [2]
    })
    applyPartyWrite(plan)

    // The second block deleted, one line of the third changed, and every other
    // line in the file byte-identical.
    expect(partyLines(root)).toEqual(
      before
        .filter((_, index) => index < 21 || index > 24)
        .map((line) => (line === 'Level: 30' ? 'Level: 31' : line))
    )
  })

  it('refuses to both change and remove one slot', () => {
    const root = makeProject(STEVEN)
    expect(() =>
      new ProjectTrainerReader(root, 'trainers').planPartyEdit({
        trainerId: 0,
        hasCustomMoves: true,
        hasHeldItems: true,
        members: [SLOT_1, SLOT_2],
        removeSlots: [2]
      })
    ).toThrow(/both changes and removes/)
  })

  it('writes a trainer-level line without touching the party below it', () => {
    const root = makeProject(STEVEN)
    const before = partyLines(root)

    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [SLOT_1, SLOT_2],
      trainer: { battleType: 'Doubles' }
    })
    applyPartyWrite(plan)

    // In the order the format writes its keys — after `Items`, ahead of
    // `Double Battle` — and it is the only line the file gained.
    const after = partyLines(root)
    expect(after[7]).toBe('Battle Type: Doubles')
    expect(after.filter((_, index) => index !== 7)).toEqual(before)

    const reread = new ProjectTrainerReader(root, 'trainers').readEntityById('trainers:0')
    expect(reread.values.battleType).toBe('Doubles')
  })

  it('changes one field and leaves every other line byte-identical', () => {
    const root = makeProject(STEVEN)
    const before = partyLines(root)

    const plan = new ProjectTrainerReader(root, 'trainers').planPartyEdit({
      trainerId: 0,
      hasCustomMoves: true,
      hasHeldItems: true,
      members: [{ ...SLOT_1, source: { happiness: 70 } }, SLOT_2]
    })
    applyPartyWrite(plan)

    // One line added, in key order, and not one other character moved: the
    // file keeps `Skarmory @ Sitrus Berry` rather than gaining two constants.
    const after = partyLines(root)
    expect(after[16]).toBe('Happiness: 70')
    expect(after.filter((_, index) => index !== 16)).toEqual(before)
  })

  it('refuses a name the project does not declare, instead of leaving it to the build', () => {
    const root = makeProject(STEVEN)
    expect(() =>
      new ProjectTrainerReader(root, 'trainers').planPartyEdit({
        trainerId: 0,
        hasCustomMoves: true,
        hasHeldItems: true,
        members: [{ ...SLOT_1, source: { ability: 'Kean Eye' } }, SLOT_2]
      })
    ).toThrow(/ABILITY_KEAN_EYE/)
  })

  it('writes nothing when the same values arrive in the other spelling', () => {
    const root = makeProject(STEVEN)
    expect(() =>
      new ProjectTrainerReader(root, 'trainers').planPartyEdit({
        trainerId: 0,
        hasCustomMoves: true,
        hasHeldItems: true,
        // A constant and a display name are one value to `trainerproc`, so
        // there is nothing to write to say so — and a `Ball` is spelled from
        // `enum PokeBall`, not from the item table.
        members: [
          {
            ...SLOT_1,
            source: {
              nature: 'NATURE_ADAMANT',
              ability: 'ABILITY_KEEN_EYE',
              ball: 'BALL_ULTRA',
              shiny: true,
              ivs: { ...SPREAD, attack: 30 }
            }
          },
          SLOT_2
        ],
        trainer: { battleType: null }
      })
    ).toThrow(/already reads that way/)
  })
})
