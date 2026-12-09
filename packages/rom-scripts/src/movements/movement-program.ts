import type { RomImage, RomOffset } from '@gen3/rom-core'

/**
 * Movement programs: the second bytecode.
 *
 * `applymovement` points at one of these, and it is a language in its own
 * right rather than an opaque payload. It gets the same treatment as script
 * commands — decode, encode, and a byte-level round trip.
 *
 * One structural difference makes it far safer than the script codec: every
 * action is exactly one byte with no operands. An unrecognised action cannot
 * desynchronise the stream, so unknown values are carried through by number
 * rather than failing the decode. The script decoder has to refuse an unknown
 * opcode because it cannot know the length; here there is nothing to get wrong.
 *
 * Names come from the reference build's `MOVEMENT_ACTION_*` constants, which
 * run contiguously from 0x00 to 0x9D.
 */

/** Terminates a movement program. */
export const MOVEMENT_STEP_END = 0xfe

/** Guards a missing terminator from running to the end of the ROM. */
const MAX_ACTIONS = 256

const ACTION_NAMES: readonly string[] = `
face_down face_up face_left face_right walk_slow_down walk_slow_up walk_slow_left
walk_slow_right walk_normal_down walk_normal_up walk_normal_left walk_normal_right
jump_2_down jump_2_up jump_2_left jump_2_right delay_1 delay_2 delay_4 delay_8 delay_16
walk_fast_down walk_fast_up walk_fast_left walk_fast_right walk_in_place_slow_down
walk_in_place_slow_up walk_in_place_slow_left walk_in_place_slow_right
walk_in_place_normal_down walk_in_place_normal_up walk_in_place_normal_left
walk_in_place_normal_right walk_in_place_fast_down walk_in_place_fast_up
walk_in_place_fast_left walk_in_place_fast_right walk_in_place_faster_down
walk_in_place_faster_up walk_in_place_faster_left walk_in_place_faster_right
ride_water_current_down ride_water_current_up ride_water_current_left
ride_water_current_right walk_faster_down walk_faster_up walk_faster_left walk_faster_right
slide_down slide_up slide_left slide_right player_run_down player_run_up player_run_left
player_run_right start_anim_in_direction jump_special_down jump_special_up
jump_special_left jump_special_right face_player face_away_player lock_facing_direction
unlock_facing_direction jump_down jump_up jump_left jump_right jump_in_place_down
jump_in_place_up jump_in_place_left jump_in_place_right jump_in_place_down_up
jump_in_place_up_down jump_in_place_left_right jump_in_place_right_left
face_original_direction nurse_joy_bow_down enable_jump_landing_ground_effect
disable_jump_landing_ground_effect disable_animation restore_animation set_invisible
set_visible emote_exclamation_mark emote_question_mark emote_heart reveal_trainer
rock_smash_break cut_tree set_fixed_priority clear_fixed_priority init_affine_anim
clear_affine_anim hide_reflection show_reflection walk_down_start_affine walk_down_affine
acro_wheelie_face_down acro_wheelie_face_up acro_wheelie_face_left acro_wheelie_face_right
acro_pop_wheelie_down acro_pop_wheelie_up acro_pop_wheelie_left acro_pop_wheelie_right
acro_end_wheelie_face_down acro_end_wheelie_face_up acro_end_wheelie_face_left
acro_end_wheelie_face_right acro_wheelie_hop_face_down acro_wheelie_hop_face_up
acro_wheelie_hop_face_left acro_wheelie_hop_face_right acro_wheelie_hop_down
acro_wheelie_hop_up acro_wheelie_hop_left acro_wheelie_hop_right acro_wheelie_jump_down
acro_wheelie_jump_up acro_wheelie_jump_left acro_wheelie_jump_right
acro_wheelie_in_place_down acro_wheelie_in_place_up acro_wheelie_in_place_left
acro_wheelie_in_place_right acro_pop_wheelie_move_down acro_pop_wheelie_move_up
acro_pop_wheelie_move_left acro_pop_wheelie_move_right acro_wheelie_move_down
acro_wheelie_move_up acro_wheelie_move_left acro_wheelie_move_right
acro_end_wheelie_move_down acro_end_wheelie_move_up acro_end_wheelie_move_left
acro_end_wheelie_move_right walk_normal_diagonal_up_left walk_normal_diagonal_up_right
walk_normal_diagonal_down_left walk_normal_diagonal_down_right walk_slow_diagonal_up_left
walk_slow_diagonal_up_right walk_slow_diagonal_down_left walk_slow_diagonal_down_right
lock_anim unlock_anim walk_left_affine walk_right_affine levitate stop_levitate
stop_levitate_at_top figure_8 fly_up fly_down`
  .trim()
  .split(/\s+/)

/** Highest contiguous action value the reference build defines. */
export const MAX_MOVEMENT_ACTION = ACTION_NAMES.length - 1

export function movementActionName(value: number): string | null {
  if (value === MOVEMENT_STEP_END) return 'step_end'
  return ACTION_NAMES[value] ?? null
}

/**
 * XSE-style shorthand for the four cardinal walk actions and their running
 * counterparts, resolved before falling back to an exact `ACTION_NAMES`
 * match. Deliberately small — not an attempt at full XSE macro parity,
 * just the one case obvious enough to be worth a table. Every real action
 * name (`face_down`, `delay_4`, `jump_2_up`, ...) already works as typed
 * once `resolveMovementActionToken` exists, no alias needed.
 *
 * `run_*` resolves to `walk_fast_*`, not `player_run_*`. `player_run_*` is
 * the player avatar's own running-shoes animation; `applymovement`'s
 * target can be any object event, and an NPC given `player_run_up` would
 * not animate as intended. `walk_fast_*` is the generic "faster than a
 * normal walk" action, correct for either a player or an NPC target.
 */
export const MOVEMENT_ACTION_ALIASES: ReadonlyMap<string, string> = new Map([
  ['up', 'walk_normal_up'],
  ['down', 'walk_normal_down'],
  ['left', 'walk_normal_left'],
  ['right', 'walk_normal_right'],
  ['run_up', 'walk_fast_up'],
  ['run_down', 'walk_fast_down'],
  ['run_left', 'walk_fast_left'],
  ['run_right', 'walk_fast_right']
])

const NAME_TO_VALUE: ReadonlyMap<string, number> = new Map(
  ACTION_NAMES.map((name, value) => [name, value])
)

/**
 * Every typeable token, aliases first — for a typeahead's candidate list.
 * `ACTION_NAMES` itself stays module-private; this is its one sanctioned
 * export shape, mirroring `movementActionName`'s function-not-array style.
 */
export function allMovementActionTokens(): readonly string[] {
  return [...MOVEMENT_ACTION_ALIASES.keys(), ...ACTION_NAMES]
}

/**
 * Resolves one typed token to its byte value: an alias first, then an
 * exact `ACTION_NAMES` match. Null when neither matches — the caller
 * names which token failed. `step_end` is deliberately never resolved
 * here: it's `movementActionName`'s special-case *display* label for an
 * existing program's terminator, never something typed back on the
 * authoring side — an idiom that accepts it always synthesizes the
 * terminator itself.
 */
export function resolveMovementActionToken(token: string): number | null {
  const name = MOVEMENT_ACTION_ALIASES.get(token) ?? token
  return NAME_TO_VALUE.get(name) ?? null
}

export interface MovementAction {
  readonly value: number
  /** Null for a value the reference build does not define. */
  readonly name: string | null
}

export interface MovementProgram {
  readonly offset: RomOffset
  /** Encoded length including the terminator, when one was found. */
  readonly length: number
  readonly actions: readonly MovementAction[]
  /** False when the program hit the action cap or the end of the ROM first. */
  readonly terminated: boolean
}

export function decodeMovementProgram(rom: RomImage, offset: RomOffset): MovementProgram {
  const actions: MovementAction[] = []
  let cursor = offset

  for (let step = 0; step < MAX_ACTIONS; step += 1) {
    if (cursor >= rom.size) {
      return { offset, length: cursor - offset, actions, terminated: false }
    }

    const value = rom.readU8(cursor)
    cursor += 1

    if (value === MOVEMENT_STEP_END) {
      return { offset, length: cursor - offset, actions, terminated: true }
    }

    actions.push({ value, name: movementActionName(value) })
  }

  return { offset, length: cursor - offset, actions, terminated: false }
}

/**
 * Re-encodes a program, appending the terminator only when the decode found
 * one. A program that ran off the end is reproduced as it was read rather than
 * silently repaired.
 */
export function encodeMovementProgram(program: MovementProgram): Uint8Array {
  const length = program.actions.length + (program.terminated ? 1 : 0)
  const out = new Uint8Array(length)

  for (let index = 0; index < program.actions.length; index += 1) {
    out[index] = program.actions[index].value & 0xff
  }

  if (program.terminated) out[program.actions.length] = MOVEMENT_STEP_END
  return out
}
