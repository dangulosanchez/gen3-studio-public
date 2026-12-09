/**
 * Which animation a ROM tileset runs, as the name the project gives it.
 *
 * A `Tileset` in a ROM ends with a pointer to the function that animates it —
 * water, flowers, lava, the machinery in a gym. In a project that field is a
 * symbol: `.callback = InitTilesetAnim_Mauville`. Importing a tileset without
 * translating it writes `NULL`, and the result is a map that looks entirely
 * correct in a screenshot and is dead in motion. That is a bad failure because
 * nothing reports it — the build succeeds and the water simply stops.
 *
 * There is no way to derive one from the other, so this is a table. The
 * addresses came from the reference decomp's linker map, which is worth stating
 * because that build is byte-identical to retail: these are the real addresses
 * of the real functions in an unmodified Emerald, not a guess at where they
 * might be. A hack that left the animation code alone — nearly all of them do,
 * since it is engine code and there is no reason to move it — still has them
 * here.
 *
 * ROM pointers to Thumb code carry the low bit set, so lookups mask it off.
 *
 * A callback this table does not know is written as `NULL` with a note naming
 * the address. That is the honest answer: the tileset runs *something*, and
 * inventing a name for it would be worse than saying the animation did not come
 * across.
 */

const CALLBACKS = new Map<number, string>([
  [0x080a0b20, 'InitTilesetAnim_General'],
  [0x080a0b48, 'InitTilesetAnim_Building'],
  [0x080a0c6c, 'InitTilesetAnim_Petalburg'],
  [0x080a0c94, 'InitTilesetAnim_Rustboro'],
  [0x080a0cc0, 'InitTilesetAnim_Dewford'],
  [0x080a0cec, 'InitTilesetAnim_Slateport'],
  [0x080a0d18, 'InitTilesetAnim_Mauville'],
  [0x080a0d48, 'InitTilesetAnim_Lavaridge'],
  [0x080a0d74, 'InitTilesetAnim_Fallarbor'],
  [0x080a0d9c, 'InitTilesetAnim_Fortree'],
  [0x080a0dc4, 'InitTilesetAnim_Lilycove'],
  [0x080a0dec, 'InitTilesetAnim_Mossdeep'],
  [0x080a0e14, 'InitTilesetAnim_EverGrande'],
  [0x080a0e40, 'InitTilesetAnim_Pacifidlog'],
  [0x080a0e70, 'InitTilesetAnim_Sootopolis'],
  [0x080a0e9c, 'InitTilesetAnim_BattleFrontierOutsideWest'],
  [0x080a0ec8, 'InitTilesetAnim_BattleFrontierOutsideEast'],
  [0x080a0ef4, 'InitTilesetAnim_Underwater'],
  [0x080a0f18, 'InitTilesetAnim_SootopolisGym'],
  [0x080a0f3c, 'InitTilesetAnim_Cave'],
  [0x080a0f68, 'InitTilesetAnim_EliteFour'],
  [0x080a0f8c, 'InitTilesetAnim_MauvilleGym'],
  [0x080a0fb8, 'InitTilesetAnim_BikeShop'],
  [0x080a0fe4, 'InitTilesetAnim_BattlePyramid'],
  [0x080a1010, 'InitTilesetAnim_BattleDome']
])

/** Emerald US only — the addresses are that image's, and no other's. */
export function tilesetAnimationSymbol(callback: number): string | null {
  if (callback === 0) return null
  return CALLBACKS.get(callback & ~1) ?? null
}

/** How many animations this table can name, for a test that would notice it emptying. */
export const KNOWN_TILESET_ANIMATIONS = CALLBACKS.size
