import type { TableAnchor } from '@gen3/rom-profiles'

/**
 * `gBattleAnimBackgroundTable`: 27 `{image, palette, tilemap}` LZ77 pointer
 * triples, one per named battle-animation background layer (`BG_COSMIC`,
 * `BG_GHOST`, `BG_THUNDER`, ...). A move's animation script picks one with
 * `fadetobg BG_X`.
 *
 * Evidence (pokeemerald reference build, commit matching ROM hash
 * `f3ae088181bf583e55daf962a92bb46f4f1d07b7`, the same reference build cited
 * by `docs/research/emerald-us-map-roots.md`):
 *
 * - Symbol address from `arm-none-eabi-nm pokeemerald.elf`:
 *   `08525d54 R gBattleAnimBackgroundTable`.
 * - Both reference sites are literal-pool words inside `LoadMoveBg`
 *   (`src/battle_anim.c:1185`), found by disassembling the function
 *   (`objdump -d`) and confirmed independently by scanning the raw
 *   `pokeemerald.gba` for the little-endian byte pattern `54 5d 52 08` — only
 *   these two occurrences exist in the whole ROM.
 * - Shape from `struct BattleAnimBackground` (`include/battle_anim.h:29`):
 *   three `u32` pointers, 12-byte stride. Entry count 27 is a compile-time
 *   enum (`BG_NONE`..`BG_SOLAR_BEAM_CONTESTS`,
 *   `include/constants/battle_anim.h:328-354`), not hack-expandable.
 * - Cross-checked entry 16 (`BG_COSMIC`) against the raw ROM: the table bytes
 *   at `0x525d54 + 16*12` decode to `0x8d92b28 / 0x8d92b00 / 0x8d92d88`,
 *   exactly matching `gBattleAnimBgImage_Cosmic` /
 *   `gBattleAnimBgPalette_Cosmic` / `gBattleAnimBgTilemap_Cosmic`'s real
 *   symbol addresses. All 27 entries decode to plausible pointers in the
 *   `0x08c0_0000`-`0x08d9_0000` graphics region.
 */
export interface BattleAnimBackgroundTableAnchor extends TableAnchor {
  readonly entryStride: number
  readonly entryCount: number
}

export const BATTLE_ANIM_BACKGROUND_TABLE: BattleAnimBackgroundTableAnchor = {
  symbol: 'gBattleAnimBackgroundTable',
  baselineAddress: 0x08525d54,
  referenceSites: [0x000a5038, 0x000a5084],
  entryStride: 12,
  entryCount: 27
}

/**
 * The GBA regular-background tilemap `LoadMoveBg` decompresses into is always
 * 32 tiles wide; height varies per background (`entries / 32`). Measured
 * directly from the decomp's own uncompressed `.bin` sources, which are
 * exactly what the LZ77 stream round-trips back to at runtime.
 */
export const BATTLE_BACKGROUND_TILEMAP_WIDTH = 32

export interface BattleBackgroundLabel {
  readonly id: number
  readonly symbol: string
  readonly label: string
  /** Empty when this entry is only reached by the generic fallback animation. */
  readonly usedByMoves: readonly string[]
}

/**
 * Reference-schema descriptive metadata, not ROM-read data: the `BG_*`
 * symbol names from `include/constants/battle_anim.h`, and which moves
 * `fadetobg`/`fadetobgfromset` to each one, found by scanning
 * `data/battle_anim_scripts.s` for `fadetobg(fromset)? BG_X` inside each
 * `Move_<NAME>:` block. `Move_COUNT` is pret's generic fallback script, not a
 * real move, so the `BG_SKY*`/`BG_SOLAR_BEAM*` entries it alone reaches are
 * left with no move names rather than a fabricated one — note that despite
 * its name, `BG_SOLAR_BEAM_*` is not what Solar Beam's own script
 * (`Move_SOLAR_BEAM`) actually uses.
 */
export const BATTLE_BACKGROUND_LABELS: readonly BattleBackgroundLabel[] = [
  { id: 0, symbol: 'BG_NONE', label: 'None', usedByMoves: [] },
  {
    id: 1,
    symbol: 'BG_DARK',
    label: 'Dark',
    usedByMoves: ['Crunch', 'Faint Attack', 'Pursuit', 'Thief']
  },
  {
    id: 2,
    symbol: 'BG_GHOST',
    label: 'Ghost',
    usedByMoves: [
      'Confuse Ray',
      'Destiny Bond',
      'Grudge',
      'Nightmare',
      'Night Shade',
      'Shadow Ball',
      'Shadow Punch',
      'Spite'
    ]
  },
  { id: 3, symbol: 'BG_PSYCHIC', label: 'Psychic', usedByMoves: ['Luster Purge', 'Psycho Boost'] },
  {
    id: 4,
    symbol: 'BG_IMPACT_OPPONENT',
    label: 'Impact (opponent)',
    usedByMoves: ['Focus Punch', 'Hyper Fang']
  },
  {
    id: 5,
    symbol: 'BG_IMPACT_PLAYER',
    label: 'Impact (player)',
    usedByMoves: ['Focus Punch', 'Hyper Fang']
  },
  {
    id: 6,
    symbol: 'BG_IMPACT_CONTESTS',
    label: 'Impact (contest)',
    usedByMoves: ['Focus Punch', 'Hyper Fang']
  },
  { id: 7, symbol: 'BG_DRILL', label: 'Drill', usedByMoves: ['Horn Drill', 'Megahorn'] },
  {
    id: 8,
    symbol: 'BG_DRILL_CONTESTS',
    label: 'Drill (contest)',
    usedByMoves: ['Horn Drill', 'Megahorn']
  },
  {
    id: 9,
    symbol: 'BG_HIGHSPEED_OPPONENT',
    label: 'High speed (opponent)',
    usedByMoves: ['Blizzard', 'Extreme Speed', 'Mach Punch']
  },
  {
    id: 10,
    symbol: 'BG_HIGHSPEED_PLAYER',
    label: 'High speed (player)',
    usedByMoves: ['Blizzard', 'Extreme Speed', 'Mach Punch']
  },
  { id: 11, symbol: 'BG_THUNDER', label: 'Thunder', usedByMoves: ['Thunder'] },
  {
    id: 12,
    symbol: 'BG_GUILLOTINE_OPPONENT',
    label: 'Guillotine (opponent)',
    usedByMoves: ['Guillotine']
  },
  {
    id: 13,
    symbol: 'BG_GUILLOTINE_PLAYER',
    label: 'Guillotine (player)',
    usedByMoves: ['Guillotine']
  },
  {
    id: 14,
    symbol: 'BG_GUILLOTINE_CONTESTS',
    label: 'Guillotine (contest)',
    usedByMoves: ['Guillotine']
  },
  { id: 15, symbol: 'BG_ICE', label: 'Ice', usedByMoves: ['Ice Ball', 'Icy Wind', 'Sheer Cold'] },
  { id: 16, symbol: 'BG_COSMIC', label: 'Cosmic', usedByMoves: ['Cosmic Power', 'Meteor Mash'] },
  { id: 17, symbol: 'BG_IN_AIR', label: 'In air', usedByMoves: ['Seismic Toss', 'Sky Uppercut'] },
  { id: 18, symbol: 'BG_SKY', label: 'Sky', usedByMoves: [] },
  { id: 19, symbol: 'BG_SKY_CONTESTS', label: 'Sky (contest)', usedByMoves: [] },
  { id: 20, symbol: 'BG_AURORA', label: 'Aurora', usedByMoves: ['Aurora Beam'] },
  { id: 21, symbol: 'BG_FISSURE', label: 'Fissure', usedByMoves: ['Fissure'] },
  { id: 22, symbol: 'BG_BUG_OPPONENT', label: 'Bug (opponent)', usedByMoves: ['Silver Wind'] },
  { id: 23, symbol: 'BG_BUG_PLAYER', label: 'Bug (player)', usedByMoves: ['Silver Wind'] },
  { id: 24, symbol: 'BG_SOLAR_BEAM_OPPONENT', label: 'Solar Beam (opponent)', usedByMoves: [] },
  { id: 25, symbol: 'BG_SOLAR_BEAM_PLAYER', label: 'Solar Beam (player)', usedByMoves: [] },
  { id: 26, symbol: 'BG_SOLAR_BEAM_CONTESTS', label: 'Solar Beam (contest)', usedByMoves: [] }
]
