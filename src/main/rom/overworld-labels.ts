/**
 * Friendly names for Emerald's `OBJ_EVENT_GFX_*` constants, indexed by the
 * byte stored in an ObjectEventTemplate.
 *
 * The names are presentation metadata from the matching decompilation; the ROM
 * stores only the number. A modified profile can still be browsed honestly:
 * ids beyond this reference catalogue fall back to `Graphics N`.
 */
const EMERALD_OBJECT_LABELS = `Brendan Normal
Brendan Mach Bike
Brendan Surfing
Brendan Field Move
Quinty Plump
Ninja Boy
Twin
Boy 1
Girl 1
Boy 2
Girl 2
Little Boy
Little Girl
Boy 3
Girl 3
Rich Boy
Woman 1
Fat Man
Pokéfan F
Man 1
Woman 2
Expert M
Expert F
Man 2
Woman 3
Pokéfan M
Woman 4
Cook
Link Receptionist
Old Man
Old Woman
Camper
Picnicker
Man 3
Woman 5
Youngster
Bug Catcher
Psychic M
School Kid M
Maniac
Hex Maniac
Rayquaza Still
Swimmer M
Swimmer F
Black Belt
Beauty
Scientist 1
Lass
Gentleman
Sailor
Fisherman
Running Triathlete M
Running Triathlete F
Tuber F
Tuber M
Hiker
Cycling Triathlete M
Cycling Triathlete F
Nurse
Item Ball
Berry Tree
Berry Tree Early Stages
Berry Tree Late Stages
Brendan Acro Bike
Prof. Birch
Man 4
Man 5
Reporter M
Reporter F
Bard
Anabel
Tucker
Greta
Spenser
Noland
Lucy
Unused Natu Doll
Unused Magnemite Doll
Unused Squirtle Doll
Unused Wooper Doll
Unused Pikachu Doll
Unused Porygon2 Doll
Cuttable Tree
Mart Employee
Rooftop Sale Woman
Teala
Breakable Rock
Pushable Boulder
Mr. Briney's Boat
May Normal
May Mach Bike
May Acro Bike
May Surfing
May Field Move
Truck
Vigoroth Carrying Box
Vigoroth Facing Away
Birch's Bag
Zigzagoon 1
Artist
Rival Brendan Normal
Rival Brendan Mach Bike
Rival Brendan Acro Bike
Rival Brendan Surfing
Rival Brendan Field Move
Rival May Normal
Rival May Mach Bike
Rival May Acro Bike
Rival May Surfing
Rival May Field Move
Cameraman
Brendan Underwater
May Underwater
Moving Box
Cable Car
Scientist 2
Devon Employee
Aqua Member M
Aqua Member F
Magma Member M
Magma Member F
Sidney
Phoebe
Glacia
Drake
Roxanne
Brawly
Wattson
Flannery
Norman
Winona
Liza
Tate
Wallace
Steven
Wally
Little Boy 3
Brendan Fishing
May Fishing
Hot Springs Old Woman
S.S. Tidal
Submarine Shadow
Pichu Doll
Pikachu Doll
Marill Doll
Togepi Doll
Cyndaquil Doll
Chikorita Doll
Totodile Doll
Jigglypuff Doll
Meowth Doll
Clefairy Doll
Ditto Doll
Smoochum Doll
Treecko Doll
Torchic Doll
Mudkip Doll
Duskull Doll
Wynaut Doll
Baltoy Doll
Kecleon Doll
Azurill Doll
Skitty Doll
Swablu Doll
Gulpin Doll
Lotad Doll
Seedot Doll
Pika Cushion
Round Cushion
Kiss Cushion
Zigzag Cushion
Spin Cushion
Diamond Cushion
Ball Cushion
Grass Cushion
Fire Cushion
Water Cushion
Big Snorlax Doll
Big Rhydon Doll
Big Lapras Doll
Big Venusaur Doll
Big Charizard Doll
Big Blastoise Doll
Big Wailmer Doll
Big Regirock Doll
Big Regice Doll
Big Registeel Doll
Latias
Latios
Game Boy Kid
Contest Judge
Brendan Watering
May Watering
Brendan Decorating
May Decorating
Archie
Maxie
Kyogre Front
Groudon Front
Fossil
Regirock
Regice
Registeel
Skitty
Kecleon
Kyogre Asleep
Groudon Asleep
Rayquaza
Zigzagoon 2
Pikachu
Azumarill
Wingull
Kecleon Bridge Shadow
Tuber M Swimming
Azurill
Mom
Link Brendan
Link May
Juan
Scott
Poochyena
Kyogre Side
Groudon Side
Mystery Gift Man
Trick House Statue
Kirlia
Dusclops
Union Room Nurse
Sudowoodo
Mew
Red
Leaf
Deoxys
Deoxys Triangle
Brandon
Link RS Brendan
Link RS May
Lugia
Ho-Oh`.split('\n')

export function emeraldOverworldLabel(graphicsId: number): string {
  return EMERALD_OBJECT_LABELS[graphicsId] ?? `Graphics ${graphicsId}`
}

export const EMERALD_OBJECT_GRAPHICS_LABEL_COUNT = EMERALD_OBJECT_LABELS.length
