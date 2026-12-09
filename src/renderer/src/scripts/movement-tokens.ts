/**
 * The `applymovement` toolbar's own button catalog — same shape and
 * purpose as `dialogue-tokens.ts`'s arrays, scoped to the practical
 * action set a person reaches for while scripting rather than all 158
 * real names. Every `token` here is something
 * `resolveMovementActionToken` already accepts — the eight aliases plus
 * exact `ACTION_NAMES` entries — so a click can never insert something
 * Preview would then refuse.
 *
 * Face and Walk are kept as visibly separate groups on purpose: the two
 * are easy to conflate by name alone (`right` moves the object one tile;
 * turning to look right without moving is a different action, `face_right`)
 * and a user hit exactly this mix-up before this toolbar existed.
 *
 * "Walk fast" uses the `run_*` aliases (= `walk_fast_*`, safe for any
 * object event); "Run" is `player_run_*`, the player avatar's own
 * running-shoes animation — see `MOVEMENT_ACTION_ALIASES`'s comment.
 *
 * Deliberately left out of the toolbar (the filtered dropdown below it
 * still offers every one of the 158 names + aliases by typing): the
 * exotic tail — `ride_water_current_*`, the affine/levitate family,
 * the whole acro-bike wheelie block (0x5E+), `nurse_joy_bow_down`,
 * `reveal_trainer`, `rock_smash_break` / `cut_tree`, `fly_up`/`fly_down`,
 * `figure_8`, the diagonal walks, and the animation/priority/reflection
 * toggles. Buttons are for the actions reached for constantly; the
 * typeahead already covers the rest.
 */
export interface MovementToolbarButton {
  readonly label: string
  readonly token: string
  readonly description: string
}

export interface MovementToolbarGroup {
  readonly label: string
  readonly buttons: readonly MovementToolbarButton[]
}

export const MOVEMENT_TOOLBAR_GROUPS: readonly MovementToolbarGroup[] = [
  {
    label: 'Face',
    buttons: [
      { label: '↑', token: 'face_up', description: 'Turn to face up, without moving' },
      { label: '↓', token: 'face_down', description: 'Turn to face down, without moving' },
      { label: '←', token: 'face_left', description: 'Turn to face left, without moving' },
      { label: '→', token: 'face_right', description: 'Turn to face right, without moving' },
      { label: 'Player', token: 'face_player', description: 'Turn to face the player' },
      {
        label: 'Away',
        token: 'face_away_player',
        description: 'Turn to face away from the player'
      },
      {
        label: 'Orig',
        token: 'face_original_direction',
        description: 'Turn back to the direction the object originally faced'
      }
    ]
  },
  {
    label: 'Walk',
    buttons: [
      { label: '↑', token: 'up', description: 'Walk one tile up, at normal speed' },
      { label: '↓', token: 'down', description: 'Walk one tile down, at normal speed' },
      { label: '←', token: 'left', description: 'Walk one tile left, at normal speed' },
      { label: '→', token: 'right', description: 'Walk one tile right, at normal speed' }
    ]
  },
  {
    label: 'Walk slow',
    buttons: [
      { label: '↑', token: 'walk_slow_up', description: 'Walk one tile up, at slow speed' },
      { label: '↓', token: 'walk_slow_down', description: 'Walk one tile down, at slow speed' },
      { label: '←', token: 'walk_slow_left', description: 'Walk one tile left, at slow speed' },
      { label: '→', token: 'walk_slow_right', description: 'Walk one tile right, at slow speed' }
    ]
  },
  {
    label: 'Walk fast',
    buttons: [
      { label: '↑', token: 'run_up', description: 'Walk one tile up, at running speed' },
      { label: '↓', token: 'run_down', description: 'Walk one tile down, at running speed' },
      { label: '←', token: 'run_left', description: 'Walk one tile left, at running speed' },
      { label: '→', token: 'run_right', description: 'Walk one tile right, at running speed' }
    ]
  },
  {
    label: 'Walk faster',
    buttons: [
      {
        label: '↑',
        token: 'walk_faster_up',
        description: 'Walk one tile up, at the fastest walking speed'
      },
      {
        label: '↓',
        token: 'walk_faster_down',
        description: 'Walk one tile down, at the fastest walking speed'
      },
      {
        label: '←',
        token: 'walk_faster_left',
        description: 'Walk one tile left, at the fastest walking speed'
      },
      {
        label: '→',
        token: 'walk_faster_right',
        description: 'Walk one tile right, at the fastest walking speed'
      }
    ]
  },
  {
    label: 'Run',
    buttons: [
      {
        label: '↑',
        token: 'player_run_up',
        description: 'Run one tile up with the player’s running-shoes animation'
      },
      {
        label: '↓',
        token: 'player_run_down',
        description: 'Run one tile down with the player’s running-shoes animation'
      },
      {
        label: '←',
        token: 'player_run_left',
        description: 'Run one tile left with the player’s running-shoes animation'
      },
      {
        label: '→',
        token: 'player_run_right',
        description: 'Run one tile right with the player’s running-shoes animation'
      }
    ]
  },
  {
    label: 'Slide',
    buttons: [
      {
        label: '↑',
        token: 'slide_up',
        description: 'Slide one tile up, without a stepping animation'
      },
      {
        label: '↓',
        token: 'slide_down',
        description: 'Slide one tile down, without a stepping animation'
      },
      {
        label: '←',
        token: 'slide_left',
        description: 'Slide one tile left, without a stepping animation'
      },
      {
        label: '→',
        token: 'slide_right',
        description: 'Slide one tile right, without a stepping animation'
      }
    ]
  },
  {
    label: 'In place slow',
    buttons: [
      {
        label: '↑',
        token: 'walk_in_place_slow_up',
        description: 'Step in place facing up, at slow speed'
      },
      {
        label: '↓',
        token: 'walk_in_place_slow_down',
        description: 'Step in place facing down, at slow speed'
      },
      {
        label: '←',
        token: 'walk_in_place_slow_left',
        description: 'Step in place facing left, at slow speed'
      },
      {
        label: '→',
        token: 'walk_in_place_slow_right',
        description: 'Step in place facing right, at slow speed'
      }
    ]
  },
  {
    label: 'In place',
    buttons: [
      {
        label: '↑',
        token: 'walk_in_place_normal_up',
        description: 'Step in place facing up, at normal speed'
      },
      {
        label: '↓',
        token: 'walk_in_place_normal_down',
        description: 'Step in place facing down, at normal speed'
      },
      {
        label: '←',
        token: 'walk_in_place_normal_left',
        description: 'Step in place facing left, at normal speed'
      },
      {
        label: '→',
        token: 'walk_in_place_normal_right',
        description: 'Step in place facing right, at normal speed'
      }
    ]
  },
  {
    label: 'In place fast',
    buttons: [
      {
        label: '↑',
        token: 'walk_in_place_fast_up',
        description: 'Step in place facing up, at running speed'
      },
      {
        label: '↓',
        token: 'walk_in_place_fast_down',
        description: 'Step in place facing down, at running speed'
      },
      {
        label: '←',
        token: 'walk_in_place_fast_left',
        description: 'Step in place facing left, at running speed'
      },
      {
        label: '→',
        token: 'walk_in_place_fast_right',
        description: 'Step in place facing right, at running speed'
      }
    ]
  },
  {
    label: 'In place faster',
    buttons: [
      {
        label: '↑',
        token: 'walk_in_place_faster_up',
        description: 'Step in place facing up, at the fastest speed'
      },
      {
        label: '↓',
        token: 'walk_in_place_faster_down',
        description: 'Step in place facing down, at the fastest speed'
      },
      {
        label: '←',
        token: 'walk_in_place_faster_left',
        description: 'Step in place facing left, at the fastest speed'
      },
      {
        label: '→',
        token: 'walk_in_place_faster_right',
        description: 'Step in place facing right, at the fastest speed'
      }
    ]
  },
  {
    label: 'Jump',
    buttons: [
      { label: '↑', token: 'jump_up', description: 'Hop one tile up, ledge-style' },
      { label: '↓', token: 'jump_down', description: 'Hop one tile down, ledge-style' },
      { label: '←', token: 'jump_left', description: 'Hop one tile left, ledge-style' },
      { label: '→', token: 'jump_right', description: 'Hop one tile right, ledge-style' }
    ]
  },
  {
    label: 'Jump 2',
    buttons: [
      { label: '↑', token: 'jump_2_up', description: 'Leap two tiles up, ledge-style' },
      { label: '↓', token: 'jump_2_down', description: 'Leap two tiles down, ledge-style' },
      { label: '←', token: 'jump_2_left', description: 'Leap two tiles left, ledge-style' },
      { label: '→', token: 'jump_2_right', description: 'Leap two tiles right, ledge-style' }
    ]
  },
  {
    label: 'Jump in place',
    buttons: [
      { label: '↑', token: 'jump_in_place_up', description: 'Hop in place, facing up' },
      { label: '↓', token: 'jump_in_place_down', description: 'Hop in place, facing down' },
      { label: '←', token: 'jump_in_place_left', description: 'Hop in place, facing left' },
      { label: '→', token: 'jump_in_place_right', description: 'Hop in place, facing right' },
      {
        label: '↑↓',
        token: 'jump_in_place_up_down',
        description: 'Hop in place, turning from facing up to down'
      },
      {
        label: '↓↑',
        token: 'jump_in_place_down_up',
        description: 'Hop in place, turning from facing down to up'
      },
      {
        label: '←→',
        token: 'jump_in_place_left_right',
        description: 'Hop in place, turning from facing left to right'
      },
      {
        label: '→←',
        token: 'jump_in_place_right_left',
        description: 'Hop in place, turning from facing right to left'
      }
    ]
  },
  {
    label: 'Jump special',
    buttons: [
      {
        label: '↑',
        token: 'jump_special_up',
        description: 'Jump one tile up with the scripted-event jump arc'
      },
      {
        label: '↓',
        token: 'jump_special_down',
        description: 'Jump one tile down with the scripted-event jump arc'
      },
      {
        label: '←',
        token: 'jump_special_left',
        description: 'Jump one tile left with the scripted-event jump arc'
      },
      {
        label: '→',
        token: 'jump_special_right',
        description: 'Jump one tile right with the scripted-event jump arc'
      }
    ]
  },
  {
    label: 'Wait',
    buttons: [
      { label: '1', token: 'delay_1', description: 'Pause for 1 frame, no movement' },
      { label: '2', token: 'delay_2', description: 'Pause for 2 frames, no movement' },
      { label: '4', token: 'delay_4', description: 'Pause for 4 frames, no movement' },
      { label: '8', token: 'delay_8', description: 'Pause for 8 frames, no movement' },
      { label: '16', token: 'delay_16', description: 'Pause for 16 frames, no movement' }
    ]
  },
  {
    label: 'Emote',
    buttons: [
      {
        label: '!',
        token: 'emote_exclamation_mark',
        description: 'Show the surprise “!” bubble over the object'
      },
      {
        label: '?',
        token: 'emote_question_mark',
        description: 'Show the confusion “?” bubble over the object'
      },
      { label: '❤', token: 'emote_heart', description: 'Show the heart bubble over the object' }
    ]
  },
  {
    label: 'Visibility',
    buttons: [
      {
        label: 'Hide',
        token: 'set_invisible',
        description: 'Make the object invisible until shown again'
      },
      { label: 'Show', token: 'set_visible', description: 'Make a hidden object visible again' }
    ]
  },
  {
    label: 'Facing lock',
    buttons: [
      {
        label: 'Lock',
        token: 'lock_facing_direction',
        description: 'Freeze the object’s facing so later moves cannot turn it'
      },
      {
        label: 'Unlock',
        token: 'unlock_facing_direction',
        description: 'Let the object turn with its movement again'
      }
    ]
  }
]
