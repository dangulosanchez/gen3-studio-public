import type { ScriptBlockSpec } from '@gen3/contracts'

/**
 * A small bank of real, working starting points for the Script Creator.
 *
 * Every one of these is a genuine, valid script — checked against
 * `packages/rom-scripts/src/commands/definitions.ts` and
 * `packages/rom-scripts/src/registries/std-scripts.ts` (never a remembered
 * std-script index; `MSGBOX_YESNO` is `5`, not the `6` a lot of old
 * community documentation gives — that's `MSGBOX_AUTOCLOSE`) directly
 * rather than remembered, so an example can never be the first thing a
 * person hits a refusal on. Most are one unlabeled block; "Count to 5",
 * "Greet once", and "Ask yes or no" are two apiece, joined by a real
 * `goto_if`/`goto_if_set`/`goto_if_eq` — proving the multi-block capability
 * the same way every other entry here proves a single-block one. "Count to
 * 5" writes its branch the raw way (`compare_var_to_value` then
 * `goto_if`); "Greet once" and "Ask yes or no" write the same shape of
 * thing as the one-line idiom sugar that collapses it. The talk-to-an-NPC
 * examples ("Say hello," "Greet once," "Ask yes or no") all open with
 * `lock`/`faceplayer` and close with `release` — the real preamble and
 * postamble a person triggering this from an object event would need, not
 * just the bare `msgbox` in isolation.
 */
export interface ExampleScript {
  readonly title: string
  readonly description: string
  readonly blocks: readonly ScriptBlockSpec[]
}

export const EXAMPLE_SCRIPTS: readonly ExampleScript[] = [
  {
    title: 'Set a flag',
    description: 'The smallest possible script: one flag, then stop.',
    blocks: [
      {
        commands: [
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Give an item',
    description: 'additem takes the item ID and quantity directly, no setup needed.',
    blocks: [
      {
        commands: [
          { mnemonic: 'additem', operands: [13, 1] }, // POTION x1
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Adjust a variable',
    description: 'Increments one variable by 1: a counter, a step in a quest, anything.',
    blocks: [
      {
        commands: [
          { mnemonic: 'addvar', operands: [0x8010, 1] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Heal the party',
    description: 'special HealPlayerParty: the same call a Pokémon Center counter runs.',
    blocks: [
      {
        commands: [
          { mnemonic: 'special', operands: [0] }, // HealPlayerParty
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Say hello',
    description:
      'lock/faceplayer stop the player and turn the NPC to face them; msgbox writes the dialogue for you (type the text, not loadword/callstd); release lets the player move again.',
    blocks: [
      {
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          { mnemonic: 'msgbox', operands: [4], text: 'Hello there!' }, // MSGBOX_DEFAULT
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Count to 5',
    description: 'Two blocks and a real loop: goto_if references the second block by name.',
    blocks: [
      {
        label: 'start',
        commands: [
          { mnemonic: 'setvar', operands: [0x8010, 0] },
          { mnemonic: 'goto', operands: [0], labelRef: 'loop' }
        ]
      },
      {
        label: 'loop',
        commands: [
          { mnemonic: 'addvar', operands: [0x8010, 1] },
          { mnemonic: 'compare_var_to_value', operands: [0x8010, 5] },
          { mnemonic: 'goto_if', operands: [5, 0], labelRef: 'loop' }, // NotEqual; 0 is a placeholder for the label
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Greet once',
    description:
      'goto_if_set skips the whole scene once the flag is already set: one line instead of checkflag + goto_if.',
    blocks: [
      {
        label: 'start',
        commands: [
          { mnemonic: 'goto_if_set', operands: [0x900, 0], labelRef: 'done' },
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          { mnemonic: 'msgbox', operands: [4], text: 'Nice to meet you!' }, // MSGBOX_DEFAULT
          { mnemonic: 'setflag', operands: [0x900] },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'return', operands: [] }
        ]
      },
      {
        label: 'done',
        commands: [{ mnemonic: 'return', operands: [] }]
      }
    ]
  },
  {
    title: 'Ask yes or no',
    description:
      'goto_if_eq branches on VAR_RESULT (0x800D), the variable a MSGBOX_YESNO prompt writes 1 or 0 into: one line instead of compare_var_to_value + goto_if.',
    blocks: [
      {
        label: 'start',
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          { mnemonic: 'msgbox', operands: [5], text: 'Want a Potion?' }, // MSGBOX_YESNO
          { mnemonic: 'goto_if_eq', operands: [0x800d, 1, 0], labelRef: 'yes' },
          { mnemonic: 'msgbox', operands: [4], text: 'Okay, never mind.' }, // MSGBOX_DEFAULT
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'return', operands: [] }
        ]
      },
      {
        label: 'yes',
        commands: [
          { mnemonic: 'giveitem', operands: [13, 1] }, // POTION x1
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Blocked path',
    description:
      'A one-way ledge or locked door: msgbox\'s "[.]" renders as the single-character ellipsis, and applymovement takes a bracketed action list — `right` here is shorthand for walk_normal_right.',
    blocks: [
      {
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'msgbox', operands: [4], text: 'Hmmm[.] Can’t go there yet.' }, // MSGBOX_DEFAULT
          { mnemonic: 'applymovement', operands: [0xff], movements: ['right'] }, // 0xFF targets the player
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'return', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Challenge a trainer',
    description:
      'trainerbattle_single takes the trainer id and two lines of dialogue — no lock/faceplayer/release, unlike a talking NPC; the trainer-battle system handles facing and movement itself. The msgbox right after only ever shows once the trainer is already defeated, since a battle that actually happens never returns to this line — matching the real shape trainer scripts use.',
    blocks: [
      {
        commands: [
          {
            mnemonic: 'trainerbattle_single',
            operands: [1],
            texts: ['Ready for a fight?', 'Argh, you got me!']
          },
          { mnemonic: 'msgbox', operands: [6], text: 'Come back anytime!' }, // MSGBOX_AUTOCLOSE
          { mnemonic: 'end', operands: [] }
        ]
      }
    ]
  },
  {
    title: 'Wild battle',
    description:
      "The classic disguised-POKéMON encounter (a VOLTORB posing as an item ball): announce it, play its cry, then setwildbattle stages the species/level/held item and dowildbattle runs the fight. The script resumes after the battle either way — a defeated wild POKéMON doesn't end the script, so what follows dowildbattle runs back in the overworld.",
    blocks: [
      {
        commands: [
          { mnemonic: 'lock', operands: [] },
          { mnemonic: 'faceplayer', operands: [] },
          { mnemonic: 'msgbox', operands: [6], text: 'Zzzt! A wild VOLTORB!' }, // MSGBOX_AUTOCLOSE
          { mnemonic: 'playmoncry', operands: [100, 2] }, // VOLTORB, cry mode 2
          { mnemonic: 'delay', operands: [40] },
          { mnemonic: 'waitmoncry', operands: [] },
          { mnemonic: 'setwildbattle', operands: [100, 25, 0] }, // VOLTORB, level 25, no held item
          { mnemonic: 'dowildbattle', operands: [] },
          { mnemonic: 'release', operands: [] },
          { mnemonic: 'end', operands: [] }
        ]
      }
    ]
  }
]
