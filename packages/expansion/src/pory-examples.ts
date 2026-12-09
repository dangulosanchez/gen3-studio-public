/**
 * Starting points for a project's scripts, in poryscript.
 *
 * The decomp counterparts of the Script Creator's example bank
 * (`src/renderer/src/scripts/example-scripts.ts`), one for one, plus two the
 * ROM bank has no room for: a map-scripts table and a shop, the thing the
 * binary Shops panel could never write into a project.
 *
 * Every constant here is one the project declares, and every example is
 * compiled by the project's own `tools/poryscript` in
 * `pory-examples.decomp.test.ts` — so an example can never be the first thing
 * a person hits a compiler error on. `{{MAP}}` is replaced with the map's
 * directory name when one is inserted, which is how the decomp names labels.
 *
 * Two constants are deliberately temporary: `FLAG_TEMP_1` and `VAR_TEMP_1`
 * are cleared when the player leaves the map, which is right for a demo and
 * wrong for anything that must be remembered. The examples say so where it
 * matters. Persistent IDs require an audit of definitions, symbolic and numeric
 * references, target-specific tables and reserved ranges; an UNUSED name alone
 * does not establish that a slot is free.
 */
export interface PoryExample {
  readonly title: string
  readonly description: string
  /** Poryscript with `{{MAP}}` where the map's name goes. */
  readonly text: string
}

export function renderPoryExample(example: PoryExample, mapName: string): string {
  return example.text.replace(/\{\{MAP\}\}/gu, mapName)
}

export const PORY_EXAMPLES: readonly PoryExample[] = [
  {
    title: 'Set a flag',
    description: 'The smallest possible script: one flag, then stop.',
    text: `script {{MAP}}_EventScript_SetFlag {
    # FLAG_TEMP_1 is cleared on leaving the map. For persistent progress,
    # audit a named flag's definition, symbolic and numeric references,
    # target-specific tables and reserved ranges before allocating it.
    setflag(FLAG_TEMP_1)
    return
}
`
  },
  {
    title: 'Give an item',
    description:
      'giveitem presents the gift and its fanfare on success. Check VAR_RESULT immediately before recording a one-time reward.',
    text: `script {{MAP}}_EventScript_GiveItem {
    lock
    faceplayer
    giveitem(ITEM_POTION, 1)
    if (var(VAR_RESULT) == 1) {
        # Set an audited one-time reward flag here, after successful delivery.
    } else {
        msgbox("There is no room in your Bag.")
    }
    release
    end
}
`
  },
  {
    title: 'Adjust a variable',
    description: 'Increments one variable by 1: a counter, a step in a quest, anything.',
    text: `script {{MAP}}_EventScript_Count {
    addvar(VAR_TEMP_1, 1)
    return
}
`
  },
  {
    title: 'Heal the party',
    description: 'Play and wait for the healing fanfare, then heal the party.',
    text: `script {{MAP}}_EventScript_Heal {
    playfanfare(MUS_HEAL)
    waitfanfare
    special(HealPlayerParty)
    return
}
`
  },
  {
    title: 'Say hello',
    description:
      'lock/faceplayer stop the player and turn the NPC to face them; msgbox takes the text inline; release lets the player move again.',
    text: `script {{MAP}}_EventScript_Hello {
    lock
    faceplayer
    msgbox("Hello there!")
    release
    end
}
`
  },
  {
    title: 'Count to 5',
    description: 'A real loop. Poryscript writes the compare and the branch for you.',
    text: `script {{MAP}}_EventScript_CountToFive {
    setvar(VAR_TEMP_1, 0)
    while (var(VAR_TEMP_1) != 5) {
        addvar(VAR_TEMP_1, 1)
    }
    return
}
`
  },
  {
    title: 'Greet once',
    description: 'An if on a flag skips the whole scene once it is set — no labels, no goto.',
    text: `script {{MAP}}_EventScript_GreetOnce {
    if (!flag(FLAG_TEMP_1)) {
        lock
        faceplayer
        msgbox("Nice to meet you!")
        setflag(FLAG_TEMP_1)
        release
    }
    end
}
`
  },
  {
    title: 'Ask yes or no',
    description:
      'MSGBOX_YESNO writes 1 or 0 into VAR_RESULT; the if/else branches on it. giveitem is the macro that shows the "obtained" message.',
    text: `script {{MAP}}_EventScript_AskYesNo {
    lock
    faceplayer
    msgbox("Want a Potion?", MSGBOX_YESNO)
    if (var(VAR_RESULT) == 1) {
        giveitem(ITEM_POTION)
        if (var(VAR_RESULT) == 0) {
            msgbox("There is no room in your Bag.")
        }
    } else {
        msgbox("Okay, never mind.")
    }
    release
    end
}
`
  },
  {
    title: 'Blocked path',
    description:
      'Choose the trigger and author any retreat movement from the actual approach tiles, collision and elevation before adding it.',
    text: `script {{MAP}}_EventScript_Blocked {
    lockall
    msgbox("Hmmm… Can't go there yet.")
    # Optional retreat: author a movement from the allowed approach tiles.
    # Add applymovement(LOCALID_PLAYER, your movement label) and
    # waitmovement(LOCALID_PLAYER) only after checking every step.
    releaseall
    end
}
`
  },
  {
    title: 'Challenge a trainer',
    description:
      'trainerbattle_single takes the trainer and two lines of dialogue — no lock/faceplayer/release; the battle system handles facing itself. The msgbox after it only shows once the trainer is already defeated.',
    text: `script {{MAP}}_EventScript_Trainer {
    trainerbattle_single(TRAINER_CALVIN_1, "Ready for a fight?", "Argh, you got me!")
    msgbox("Come back anytime!", MSGBOX_AUTOCLOSE)
    end
}
`
  },
  {
    title: 'Wild battle',
    description:
      'The disguised-Pokémon encounter: announce it, play its cry, then setwildbattle stages the species and level and dowildbattle runs the fight. The script resumes afterwards either way.',
    text: `script {{MAP}}_EventScript_WildBattle {
    lock
    faceplayer
    msgbox("Zzzt! A wild VOLTORB!", MSGBOX_AUTOCLOSE)
    playmoncry(SPECIES_VOLTORB, CRY_MODE_NORMAL)
    delay(40)
    waitmoncry
    setwildbattle(SPECIES_VOLTORB, 25)
    dowildbattle
    release
    end
}
`
  },
  {
    title: 'Shop',
    description:
      'A mart clerk: the two lines every clerk says are shared text the project already has, and the stock is a mart block — one item per line.',
    text: `script {{MAP}}_EventScript_Clerk {
    lock
    faceplayer
    message(gText_HowMayIServeYou)
    waitmessage
    pokemart({{MAP}}_Pokemart_Items)
    msgbox(gText_PleaseComeAgain)
    release
    end
}

mart {{MAP}}_Pokemart_Items {
    ITEM_POKE_BALL
    ITEM_POTION
    ITEM_ANTIDOTE
}
`
  },
  {
    title: 'Map scripts',
    description:
      'The map-scripts table: what runs when the map loads or is entered. A map has exactly one; replace the empty one rather than adding a second.',
    text: `mapscripts {{MAP}}_MapScripts {
    MAP_SCRIPT_ON_TRANSITION {
        setvar(VAR_TEMP_1, 0)
    }
}
`
  }
]
