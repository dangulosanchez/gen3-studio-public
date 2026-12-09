/**
 * Source symbols and PNG paths from pret/pokeemerald master at
 * 9a83a2bbe8e097e62c00f1dbd56849766775d7b6 (verified 2026-08-13).
 *
 * This table identifies existing vanilla assets only. It grants no authority to
 * create IDs, widen graphics storage, or allocate palettes.
 */
export const POKEEMERALD_REFERENCE_COMMIT = '9a83a2bbe8e097e62c00f1dbd56849766775d7b6'

export interface EmeraldOverworldSourceAsset {
  readonly constant: string
  readonly graphicsInfoSymbol: string
  readonly pictureTableSymbol: string
  readonly pictureSymbol: string
  readonly imagePath: string
}

export interface EmeraldOverworldSourcePalette {
  readonly tag: number
  readonly slot: number
  readonly tagConstant: string
  readonly slotConstant: string
}

const STANDARD_HUMAN_SOURCE_PALETTE_GROUPS: readonly {
  readonly graphicsIds: readonly number[]
  readonly palette: EmeraldOverworldSourcePalette
}[] = [
  {
    graphicsIds: [
      9, 16, 17, 26, 35, 36, 38, 42, 49, 55, 69, 71, 72, 73, 83, 84, 85, 115, 122, 125, 128, 131,
      132, 135, 195, 219, 223, 229
    ],
    palette: {
      tag: 0x1103,
      slot: 2,
      tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_1',
      slotConstant: 'PALSLOT_NPC_1'
    }
  },
  {
    graphicsIds: [6, 8, 14, 18, 24, 25, 33, 34, 43, 50, 52, 66, 116, 119, 120, 121, 123, 127, 196],
    palette: {
      tag: 0x1104,
      slot: 3,
      tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_2',
      slotConstant: 'PALSLOT_NPC_2'
    }
  },
  {
    graphicsIds: [
      7, 10, 15, 19, 20, 23, 27, 28, 30, 31, 32, 44, 45, 46, 48, 64, 74, 124, 126, 189, 190, 225,
      227, 228, 234
    ],
    palette: {
      tag: 0x1105,
      slot: 4,
      tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_3',
      slotConstant: 'PALSLOT_NPC_3'
    }
  },
  {
    graphicsIds: [
      13, 21, 22, 29, 37, 39, 40, 47, 51, 65, 67, 68, 70, 75, 99, 110, 117, 118, 129, 130, 133, 134,
      139, 215, 218, 226
    ],
    palette: {
      tag: 0x1106,
      slot: 5,
      tagConstant: 'OBJ_EVENT_PAL_TAG_NPC_4',
      slotConstant: 'PALSLOT_NPC_4'
    }
  },
  {
    graphicsIds: [230, 231],
    palette: {
      tag: 0x111d,
      slot: 10,
      tagConstant: 'OBJ_EVENT_PAL_TAG_RED_LEAF',
      slotConstant: 'PALSLOT_NPC_SPECIAL'
    }
  },
  {
    graphicsIds: [235],
    palette: {
      tag: 0x1122,
      slot: 10,
      tagConstant: 'OBJ_EVENT_PAL_TAG_RS_BRENDAN',
      slotConstant: 'PALSLOT_NPC_SPECIAL'
    }
  },
  {
    graphicsIds: [236],
    palette: {
      tag: 0x1123,
      slot: 10,
      tagConstant: 'OBJ_EVENT_PAL_TAG_RS_MAY',
      slotConstant: 'PALSLOT_NPC_SPECIAL'
    }
  }
]

const STANDARD_HUMAN_SOURCE_PALETTES = new Map<number, EmeraldOverworldSourcePalette>(
  STANDARD_HUMAN_SOURCE_PALETTE_GROUPS.flatMap(({ graphicsIds, palette }) =>
    graphicsIds.map((graphicsId) => [graphicsId, palette] as const)
  )
)

const SOURCE_ASSETS: Readonly<Record<number, readonly [string, string, string, string, string]>> = {
  0: [
    'OBJ_EVENT_GFX_BRENDAN_NORMAL',
    'gObjectEventGraphicsInfo_BrendanNormal',
    'sPicTable_BrendanNormal',
    'gObjectEventPic_BrendanNormal',
    'graphics/object_events/pics/people/brendan/walking.png'
  ],
  1: [
    'OBJ_EVENT_GFX_BRENDAN_MACH_BIKE',
    'gObjectEventGraphicsInfo_BrendanMachBike',
    'sPicTable_BrendanMachBike',
    'gObjectEventPic_BrendanMachBike',
    'graphics/object_events/pics/people/brendan/mach_bike.png'
  ],
  2: [
    'OBJ_EVENT_GFX_BRENDAN_SURFING',
    'gObjectEventGraphicsInfo_BrendanSurfing',
    'sPicTable_BrendanSurfing',
    'gObjectEventPic_BrendanSurfing',
    'graphics/object_events/pics/people/brendan/surfing.png'
  ],
  3: [
    'OBJ_EVENT_GFX_BRENDAN_FIELD_MOVE',
    'gObjectEventGraphicsInfo_BrendanFieldMove',
    'sPicTable_BrendanFieldMove',
    'gObjectEventPic_BrendanFieldMove',
    'graphics/object_events/pics/people/brendan/field_move.png'
  ],
  4: [
    'OBJ_EVENT_GFX_QUINTY_PLUMP',
    'gObjectEventGraphicsInfo_QuintyPlump',
    'sPicTable_QuintyPlump',
    'gObjectEventPic_QuintyPlump',
    'graphics/object_events/pics/people/quinty_plump.png'
  ],
  5: [
    'OBJ_EVENT_GFX_NINJA_BOY',
    'gObjectEventGraphicsInfo_NinjaBoy',
    'sPicTable_NinjaBoy',
    'gObjectEventPic_NinjaBoy',
    'graphics/object_events/pics/people/ninja_boy.png'
  ],
  6: [
    'OBJ_EVENT_GFX_TWIN',
    'gObjectEventGraphicsInfo_Twin',
    'sPicTable_Twin',
    'gObjectEventPic_Twin',
    'graphics/object_events/pics/people/twin.png'
  ],
  7: [
    'OBJ_EVENT_GFX_BOY_1',
    'gObjectEventGraphicsInfo_Boy1',
    'sPicTable_Boy1',
    'gObjectEventPic_Boy1',
    'graphics/object_events/pics/people/boy_1.png'
  ],
  8: [
    'OBJ_EVENT_GFX_GIRL_1',
    'gObjectEventGraphicsInfo_Girl1',
    'sPicTable_Girl1',
    'gObjectEventPic_Girl1',
    'graphics/object_events/pics/people/girl_1.png'
  ],
  9: [
    'OBJ_EVENT_GFX_BOY_2',
    'gObjectEventGraphicsInfo_Boy2',
    'sPicTable_Boy2',
    'gObjectEventPic_Boy2',
    'graphics/object_events/pics/people/boy_2.png'
  ],
  10: [
    'OBJ_EVENT_GFX_GIRL_2',
    'gObjectEventGraphicsInfo_Girl2',
    'sPicTable_Girl2',
    'gObjectEventPic_Girl2',
    'graphics/object_events/pics/people/girl_2.png'
  ],
  11: [
    'OBJ_EVENT_GFX_LITTLE_BOY',
    'gObjectEventGraphicsInfo_LittleBoy',
    'sPicTable_LittleBoy',
    'gObjectEventPic_LittleBoy',
    'graphics/object_events/pics/people/little_boy.png'
  ],
  12: [
    'OBJ_EVENT_GFX_LITTLE_GIRL',
    'gObjectEventGraphicsInfo_LittleGirl',
    'sPicTable_LittleGirl',
    'gObjectEventPic_LittleGirl',
    'graphics/object_events/pics/people/little_girl.png'
  ],
  13: [
    'OBJ_EVENT_GFX_BOY_3',
    'gObjectEventGraphicsInfo_Boy3',
    'sPicTable_Boy3',
    'gObjectEventPic_Boy3',
    'graphics/object_events/pics/people/boy_3.png'
  ],
  14: [
    'OBJ_EVENT_GFX_GIRL_3',
    'gObjectEventGraphicsInfo_Girl3',
    'sPicTable_Girl3',
    'gObjectEventPic_Girl3',
    'graphics/object_events/pics/people/girl_3.png'
  ],
  15: [
    'OBJ_EVENT_GFX_RICH_BOY',
    'gObjectEventGraphicsInfo_RichBoy',
    'sPicTable_RichBoy',
    'gObjectEventPic_RichBoy',
    'graphics/object_events/pics/people/rich_boy.png'
  ],
  16: [
    'OBJ_EVENT_GFX_WOMAN_1',
    'gObjectEventGraphicsInfo_Woman1',
    'sPicTable_Woman1',
    'gObjectEventPic_Woman1',
    'graphics/object_events/pics/people/woman_1.png'
  ],
  17: [
    'OBJ_EVENT_GFX_FAT_MAN',
    'gObjectEventGraphicsInfo_FatMan',
    'sPicTable_FatMan',
    'gObjectEventPic_FatMan',
    'graphics/object_events/pics/people/fat_man.png'
  ],
  18: [
    'OBJ_EVENT_GFX_POKEFAN_F',
    'gObjectEventGraphicsInfo_PokefanF',
    'sPicTable_PokefanF',
    'gObjectEventPic_PokefanF',
    'graphics/object_events/pics/people/pokefan_f.png'
  ],
  19: [
    'OBJ_EVENT_GFX_MAN_1',
    'gObjectEventGraphicsInfo_Man1',
    'sPicTable_Man1',
    'gObjectEventPic_Man1',
    'graphics/object_events/pics/people/man_1.png'
  ],
  20: [
    'OBJ_EVENT_GFX_WOMAN_2',
    'gObjectEventGraphicsInfo_Woman2',
    'sPicTable_Woman2',
    'gObjectEventPic_Woman2',
    'graphics/object_events/pics/people/woman_2.png'
  ],
  21: [
    'OBJ_EVENT_GFX_EXPERT_M',
    'gObjectEventGraphicsInfo_ExpertM',
    'sPicTable_ExpertM',
    'gObjectEventPic_ExpertM',
    'graphics/object_events/pics/people/expert_m.png'
  ],
  22: [
    'OBJ_EVENT_GFX_EXPERT_F',
    'gObjectEventGraphicsInfo_ExpertF',
    'sPicTable_ExpertF',
    'gObjectEventPic_ExpertF',
    'graphics/object_events/pics/people/expert_f.png'
  ],
  23: [
    'OBJ_EVENT_GFX_MAN_2',
    'gObjectEventGraphicsInfo_Man2',
    'sPicTable_Man2',
    'gObjectEventPic_Man2',
    'graphics/object_events/pics/people/man_2.png'
  ],
  24: [
    'OBJ_EVENT_GFX_WOMAN_3',
    'gObjectEventGraphicsInfo_Woman3',
    'sPicTable_Woman3',
    'gObjectEventPic_Woman3',
    'graphics/object_events/pics/people/woman_3.png'
  ],
  25: [
    'OBJ_EVENT_GFX_POKEFAN_M',
    'gObjectEventGraphicsInfo_PokefanM',
    'sPicTable_PokefanM',
    'gObjectEventPic_PokefanM',
    'graphics/object_events/pics/people/pokefan_m.png'
  ],
  26: [
    'OBJ_EVENT_GFX_WOMAN_4',
    'gObjectEventGraphicsInfo_Woman4',
    'sPicTable_Woman4',
    'gObjectEventPic_Woman4',
    'graphics/object_events/pics/people/woman_4.png'
  ],
  27: [
    'OBJ_EVENT_GFX_COOK',
    'gObjectEventGraphicsInfo_Cook',
    'sPicTable_Cook',
    'gObjectEventPic_Cook',
    'graphics/object_events/pics/people/cook.png'
  ],
  28: [
    'OBJ_EVENT_GFX_LINK_RECEPTIONIST',
    'gObjectEventGraphicsInfo_LinkReceptionist',
    'sPicTable_LinkReceptionist',
    'gObjectEventPic_LinkReceptionist',
    'graphics/object_events/pics/people/link_receptionist.png'
  ],
  29: [
    'OBJ_EVENT_GFX_OLD_MAN',
    'gObjectEventGraphicsInfo_OldMan',
    'sPicTable_OldMan',
    'gObjectEventPic_OldMan',
    'graphics/object_events/pics/people/old_man.png'
  ],
  30: [
    'OBJ_EVENT_GFX_OLD_WOMAN',
    'gObjectEventGraphicsInfo_OldWoman',
    'sPicTable_OldWoman',
    'gObjectEventPic_OldWoman',
    'graphics/object_events/pics/people/old_woman.png'
  ],
  31: [
    'OBJ_EVENT_GFX_CAMPER',
    'gObjectEventGraphicsInfo_Camper',
    'sPicTable_Camper',
    'gObjectEventPic_Camper',
    'graphics/object_events/pics/people/camper.png'
  ],
  32: [
    'OBJ_EVENT_GFX_PICNICKER',
    'gObjectEventGraphicsInfo_Picnicker',
    'sPicTable_Picnicker',
    'gObjectEventPic_Picnicker',
    'graphics/object_events/pics/people/picnicker.png'
  ],
  33: [
    'OBJ_EVENT_GFX_MAN_3',
    'gObjectEventGraphicsInfo_Man3',
    'sPicTable_Man3',
    'gObjectEventPic_Man3',
    'graphics/object_events/pics/people/man_3.png'
  ],
  34: [
    'OBJ_EVENT_GFX_WOMAN_5',
    'gObjectEventGraphicsInfo_Woman5',
    'sPicTable_Woman5',
    'gObjectEventPic_Woman5',
    'graphics/object_events/pics/people/woman_5.png'
  ],
  35: [
    'OBJ_EVENT_GFX_YOUNGSTER',
    'gObjectEventGraphicsInfo_Youngster',
    'sPicTable_Youngster',
    'gObjectEventPic_Youngster',
    'graphics/object_events/pics/people/youngster.png'
  ],
  36: [
    'OBJ_EVENT_GFX_BUG_CATCHER',
    'gObjectEventGraphicsInfo_BugCatcher',
    'sPicTable_BugCatcher',
    'gObjectEventPic_BugCatcher',
    'graphics/object_events/pics/people/bug_catcher.png'
  ],
  37: [
    'OBJ_EVENT_GFX_PSYCHIC_M',
    'gObjectEventGraphicsInfo_PsychicM',
    'sPicTable_PsychicM',
    'gObjectEventPic_PsychicM',
    'graphics/object_events/pics/people/psychic_m.png'
  ],
  38: [
    'OBJ_EVENT_GFX_SCHOOL_KID_M',
    'gObjectEventGraphicsInfo_SchoolKidM',
    'sPicTable_SchoolKidM',
    'gObjectEventPic_SchoolKidM',
    'graphics/object_events/pics/people/school_kid_m.png'
  ],
  39: [
    'OBJ_EVENT_GFX_MANIAC',
    'gObjectEventGraphicsInfo_Maniac',
    'sPicTable_Maniac',
    'gObjectEventPic_Maniac',
    'graphics/object_events/pics/people/maniac.png'
  ],
  40: [
    'OBJ_EVENT_GFX_HEX_MANIAC',
    'gObjectEventGraphicsInfo_HexManiac',
    'sPicTable_HexManiac',
    'gObjectEventPic_HexManiac',
    'graphics/object_events/pics/people/hex_maniac.png'
  ],
  42: [
    'OBJ_EVENT_GFX_SWIMMER_M',
    'gObjectEventGraphicsInfo_SwimmerM',
    'sPicTable_SwimmerM',
    'gObjectEventPic_SwimmerM',
    'graphics/object_events/pics/people/swimmer_m.png'
  ],
  43: [
    'OBJ_EVENT_GFX_SWIMMER_F',
    'gObjectEventGraphicsInfo_SwimmerF',
    'sPicTable_SwimmerF',
    'gObjectEventPic_SwimmerF',
    'graphics/object_events/pics/people/swimmer_f.png'
  ],
  44: [
    'OBJ_EVENT_GFX_BLACK_BELT',
    'gObjectEventGraphicsInfo_BlackBelt',
    'sPicTable_BlackBelt',
    'gObjectEventPic_BlackBelt',
    'graphics/object_events/pics/people/black_belt.png'
  ],
  45: [
    'OBJ_EVENT_GFX_BEAUTY',
    'gObjectEventGraphicsInfo_Beauty',
    'sPicTable_Beauty',
    'gObjectEventPic_Beauty',
    'graphics/object_events/pics/people/beauty.png'
  ],
  46: [
    'OBJ_EVENT_GFX_SCIENTIST_1',
    'gObjectEventGraphicsInfo_Scientist1',
    'sPicTable_Scientist1',
    'gObjectEventPic_Scientist1',
    'graphics/object_events/pics/people/scientist_1.png'
  ],
  47: [
    'OBJ_EVENT_GFX_LASS',
    'gObjectEventGraphicsInfo_Lass',
    'sPicTable_Lass',
    'gObjectEventPic_Lass',
    'graphics/object_events/pics/people/lass.png'
  ],
  48: [
    'OBJ_EVENT_GFX_GENTLEMAN',
    'gObjectEventGraphicsInfo_Gentleman',
    'sPicTable_Gentleman',
    'gObjectEventPic_Gentleman',
    'graphics/object_events/pics/people/gentleman.png'
  ],
  49: [
    'OBJ_EVENT_GFX_SAILOR',
    'gObjectEventGraphicsInfo_Sailor',
    'sPicTable_Sailor',
    'gObjectEventPic_Sailor',
    'graphics/object_events/pics/people/sailor.png'
  ],
  50: [
    'OBJ_EVENT_GFX_FISHERMAN',
    'gObjectEventGraphicsInfo_Fisherman',
    'sPicTable_Fisherman',
    'gObjectEventPic_Fisherman',
    'graphics/object_events/pics/people/fisherman.png'
  ],
  51: [
    'OBJ_EVENT_GFX_RUNNING_TRIATHLETE_M',
    'gObjectEventGraphicsInfo_RunningTriathleteM',
    'sPicTable_RunningTriathleteM',
    'gObjectEventPic_RunningTriathleteM',
    'graphics/object_events/pics/people/running_triathlete_m.png'
  ],
  52: [
    'OBJ_EVENT_GFX_RUNNING_TRIATHLETE_F',
    'gObjectEventGraphicsInfo_RunningTriathleteF',
    'sPicTable_RunningTriathleteF',
    'gObjectEventPic_RunningTriathleteF',
    'graphics/object_events/pics/people/running_triathlete_f.png'
  ],
  53: [
    'OBJ_EVENT_GFX_TUBER_F',
    'gObjectEventGraphicsInfo_TuberF',
    'sPicTable_TuberF',
    'gObjectEventPic_TuberF',
    'graphics/object_events/pics/people/tuber_f.png'
  ],
  54: [
    'OBJ_EVENT_GFX_TUBER_M',
    'gObjectEventGraphicsInfo_TuberM',
    'sPicTable_TuberM',
    'gObjectEventPic_TuberM',
    'graphics/object_events/pics/people/tuber_m.png'
  ],
  55: [
    'OBJ_EVENT_GFX_HIKER',
    'gObjectEventGraphicsInfo_Hiker',
    'sPicTable_Hiker',
    'gObjectEventPic_Hiker',
    'graphics/object_events/pics/people/hiker.png'
  ],
  56: [
    'OBJ_EVENT_GFX_CYCLING_TRIATHLETE_M',
    'gObjectEventGraphicsInfo_CyclingTriathleteM',
    'sPicTable_CyclingTriathleteM',
    'gObjectEventPic_CyclingTriathleteM',
    'graphics/object_events/pics/people/cycling_triathlete_m.png'
  ],
  57: [
    'OBJ_EVENT_GFX_CYCLING_TRIATHLETE_F',
    'gObjectEventGraphicsInfo_CyclingTriathleteF',
    'sPicTable_CyclingTriathleteF',
    'gObjectEventPic_CyclingTriathleteF',
    'graphics/object_events/pics/people/cycling_triathlete_f.png'
  ],
  58: [
    'OBJ_EVENT_GFX_NURSE',
    'gObjectEventGraphicsInfo_Nurse',
    'sPicTable_Nurse',
    'gObjectEventPic_Nurse',
    'graphics/object_events/pics/people/nurse.png'
  ],
  63: [
    'OBJ_EVENT_GFX_BRENDAN_ACRO_BIKE',
    'gObjectEventGraphicsInfo_BrendanAcroBike',
    'sPicTable_BrendanAcroBike',
    'gObjectEventPic_BrendanAcroBike',
    'graphics/object_events/pics/people/brendan/acro_bike.png'
  ],
  64: [
    'OBJ_EVENT_GFX_PROF_BIRCH',
    'gObjectEventGraphicsInfo_ProfBirch',
    'sPicTable_ProfBirch',
    'gObjectEventPic_ProfBirch',
    'graphics/object_events/pics/people/prof_birch.png'
  ],
  65: [
    'OBJ_EVENT_GFX_MAN_4',
    'gObjectEventGraphicsInfo_Man4',
    'sPicTable_Man4',
    'gObjectEventPic_Man4',
    'graphics/object_events/pics/people/man_4.png'
  ],
  66: [
    'OBJ_EVENT_GFX_MAN_5',
    'gObjectEventGraphicsInfo_Man5',
    'sPicTable_Man5',
    'gObjectEventPic_Man5',
    'graphics/object_events/pics/people/man_5.png'
  ],
  67: [
    'OBJ_EVENT_GFX_REPORTER_M',
    'gObjectEventGraphicsInfo_ReporterM',
    'sPicTable_ReporterM',
    'gObjectEventPic_ReporterM',
    'graphics/object_events/pics/people/reporter_m.png'
  ],
  68: [
    'OBJ_EVENT_GFX_REPORTER_F',
    'gObjectEventGraphicsInfo_ReporterF',
    'sPicTable_ReporterF',
    'gObjectEventPic_ReporterF',
    'graphics/object_events/pics/people/reporter_f.png'
  ],
  69: [
    'OBJ_EVENT_GFX_BARD',
    'gObjectEventGraphicsInfo_Bard',
    'sPicTable_MauvilleOldMan1',
    'gObjectEventPic_MauvilleOldMan1',
    'graphics/object_events/pics/people/mauville_old_man_1.png'
  ],
  70: [
    'OBJ_EVENT_GFX_ANABEL',
    'gObjectEventGraphicsInfo_Anabel',
    'sPicTable_Anabel',
    'gObjectEventPic_Anabel',
    'graphics/object_events/pics/people/frontier_brains/anabel.png'
  ],
  71: [
    'OBJ_EVENT_GFX_TUCKER',
    'gObjectEventGraphicsInfo_Tucker',
    'sPicTable_Tucker',
    'gObjectEventPic_Tucker',
    'graphics/object_events/pics/people/frontier_brains/tucker.png'
  ],
  72: [
    'OBJ_EVENT_GFX_GRETA',
    'gObjectEventGraphicsInfo_Greta',
    'sPicTable_Greta',
    'gObjectEventPic_Greta',
    'graphics/object_events/pics/people/frontier_brains/greta.png'
  ],
  73: [
    'OBJ_EVENT_GFX_SPENSER',
    'gObjectEventGraphicsInfo_Spenser',
    'sPicTable_Spenser',
    'gObjectEventPic_Spenser',
    'graphics/object_events/pics/people/frontier_brains/spenser.png'
  ],
  74: [
    'OBJ_EVENT_GFX_NOLAND',
    'gObjectEventGraphicsInfo_Noland',
    'sPicTable_Noland',
    'gObjectEventPic_Noland',
    'graphics/object_events/pics/people/frontier_brains/noland.png'
  ],
  75: [
    'OBJ_EVENT_GFX_LUCY',
    'gObjectEventGraphicsInfo_Lucy',
    'sPicTable_Lucy',
    'gObjectEventPic_Lucy',
    'graphics/object_events/pics/people/frontier_brains/lucy.png'
  ],
  82: [
    'OBJ_EVENT_GFX_CUTTABLE_TREE',
    'gObjectEventGraphicsInfo_CuttableTree',
    'sPicTable_CuttableTree',
    'gObjectEventPic_CuttableTree',
    'graphics/object_events/pics/misc/cuttable_tree.png'
  ],
  83: [
    'OBJ_EVENT_GFX_MART_EMPLOYEE',
    'gObjectEventGraphicsInfo_MartEmployee',
    'sPicTable_MartEmployee',
    'gObjectEventPic_MartEmployee',
    'graphics/object_events/pics/people/mart_employee.png'
  ],
  84: [
    'OBJ_EVENT_GFX_ROOFTOP_SALE_WOMAN',
    'gObjectEventGraphicsInfo_RooftopSaleWoman',
    'sPicTable_RooftopSaleWoman',
    'gObjectEventPic_RooftopSaleWoman',
    'graphics/object_events/pics/people/rooftop_sale_woman.png'
  ],
  85: [
    'OBJ_EVENT_GFX_TEALA',
    'gObjectEventGraphicsInfo_Teala',
    'sPicTable_Teala',
    'gObjectEventPic_Teala',
    'graphics/object_events/pics/people/teala.png'
  ],
  86: [
    'OBJ_EVENT_GFX_BREAKABLE_ROCK',
    'gObjectEventGraphicsInfo_BreakableRock',
    'sPicTable_BreakableRock',
    'gObjectEventPic_BreakableRock',
    'graphics/object_events/pics/misc/breakable_rock.png'
  ],
  88: [
    'OBJ_EVENT_GFX_MR_BRINEYS_BOAT',
    'gObjectEventGraphicsInfo_MrBrineysBoat',
    'sPicTable_MrBrineysBoat',
    'gObjectEventPic_MrBrineysBoat',
    'graphics/object_events/pics/misc/mr_brineys_boat.png'
  ],
  89: [
    'OBJ_EVENT_GFX_MAY_NORMAL',
    'gObjectEventGraphicsInfo_MayNormal',
    'sPicTable_MayNormal',
    'gObjectEventPic_MayNormal',
    'graphics/object_events/pics/people/may/walking.png'
  ],
  90: [
    'OBJ_EVENT_GFX_MAY_MACH_BIKE',
    'gObjectEventGraphicsInfo_MayMachBike',
    'sPicTable_MayMachBike',
    'gObjectEventPic_MayMachBike',
    'graphics/object_events/pics/people/may/mach_bike.png'
  ],
  91: [
    'OBJ_EVENT_GFX_MAY_ACRO_BIKE',
    'gObjectEventGraphicsInfo_MayAcroBike',
    'sPicTable_MayAcroBike',
    'gObjectEventPic_MayAcroBike',
    'graphics/object_events/pics/people/may/acro_bike.png'
  ],
  92: [
    'OBJ_EVENT_GFX_MAY_SURFING',
    'gObjectEventGraphicsInfo_MaySurfing',
    'sPicTable_MaySurfing',
    'gObjectEventPic_MaySurfing',
    'graphics/object_events/pics/people/may/surfing.png'
  ],
  93: [
    'OBJ_EVENT_GFX_MAY_FIELD_MOVE',
    'gObjectEventGraphicsInfo_MayFieldMove',
    'sPicTable_MayFieldMove',
    'gObjectEventPic_MayFieldMove',
    'graphics/object_events/pics/people/may/field_move.png'
  ],
  95: [
    'OBJ_EVENT_GFX_VIGOROTH_CARRYING_BOX',
    'gObjectEventGraphicsInfo_VigorothCarryingBox',
    'sPicTable_VigorothCarryingBox',
    'gObjectEventPic_Vigoroth',
    'graphics/object_events/pics/pokemon/vigoroth.png'
  ],
  96: [
    'OBJ_EVENT_GFX_VIGOROTH_FACING_AWAY',
    'gObjectEventGraphicsInfo_VigorothFacingAway',
    'sPicTable_VigorothFacingAway',
    'gObjectEventPic_Vigoroth',
    'graphics/object_events/pics/pokemon/vigoroth.png'
  ],
  98: [
    'OBJ_EVENT_GFX_ZIGZAGOON_1',
    'gObjectEventGraphicsInfo_EnemyZigzagoon',
    'sPicTable_EnemyZigzagoon',
    'gObjectEventPic_EnemyZigzagoon',
    'graphics/object_events/pics/pokemon/enemy_zigzagoon.png'
  ],
  99: [
    'OBJ_EVENT_GFX_ARTIST',
    'gObjectEventGraphicsInfo_Artist',
    'sPicTable_Artist',
    'gObjectEventPic_Artist',
    'graphics/object_events/pics/people/artist.png'
  ],
  100: [
    'OBJ_EVENT_GFX_RIVAL_BRENDAN_NORMAL',
    'gObjectEventGraphicsInfo_RivalBrendanNormal',
    'sPicTable_BrendanNormal',
    'gObjectEventPic_BrendanNormal',
    'graphics/object_events/pics/people/brendan/walking.png'
  ],
  101: [
    'OBJ_EVENT_GFX_RIVAL_BRENDAN_MACH_BIKE',
    'gObjectEventGraphicsInfo_RivalBrendanMachBike',
    'sPicTable_BrendanMachBike',
    'gObjectEventPic_BrendanMachBike',
    'graphics/object_events/pics/people/brendan/mach_bike.png'
  ],
  102: [
    'OBJ_EVENT_GFX_RIVAL_BRENDAN_ACRO_BIKE',
    'gObjectEventGraphicsInfo_RivalBrendanAcroBike',
    'sPicTable_BrendanAcroBike',
    'gObjectEventPic_BrendanAcroBike',
    'graphics/object_events/pics/people/brendan/acro_bike.png'
  ],
  103: [
    'OBJ_EVENT_GFX_RIVAL_BRENDAN_SURFING',
    'gObjectEventGraphicsInfo_RivalBrendanSurfing',
    'sPicTable_BrendanSurfing',
    'gObjectEventPic_BrendanSurfing',
    'graphics/object_events/pics/people/brendan/surfing.png'
  ],
  104: [
    'OBJ_EVENT_GFX_RIVAL_BRENDAN_FIELD_MOVE',
    'gObjectEventGraphicsInfo_RivalBrendanFieldMove',
    'sPicTable_BrendanFieldMove',
    'gObjectEventPic_BrendanFieldMove',
    'graphics/object_events/pics/people/brendan/field_move.png'
  ],
  105: [
    'OBJ_EVENT_GFX_RIVAL_MAY_NORMAL',
    'gObjectEventGraphicsInfo_RivalMayNormal',
    'sPicTable_MayNormal',
    'gObjectEventPic_MayNormal',
    'graphics/object_events/pics/people/may/walking.png'
  ],
  106: [
    'OBJ_EVENT_GFX_RIVAL_MAY_MACH_BIKE',
    'gObjectEventGraphicsInfo_RivalMayMachBike',
    'sPicTable_MayMachBike',
    'gObjectEventPic_MayMachBike',
    'graphics/object_events/pics/people/may/mach_bike.png'
  ],
  107: [
    'OBJ_EVENT_GFX_RIVAL_MAY_ACRO_BIKE',
    'gObjectEventGraphicsInfo_RivalMayAcroBike',
    'sPicTable_MayAcroBike',
    'gObjectEventPic_MayAcroBike',
    'graphics/object_events/pics/people/may/acro_bike.png'
  ],
  108: [
    'OBJ_EVENT_GFX_RIVAL_MAY_SURFING',
    'gObjectEventGraphicsInfo_RivalMaySurfing',
    'sPicTable_MaySurfing',
    'gObjectEventPic_MaySurfing',
    'graphics/object_events/pics/people/may/surfing.png'
  ],
  109: [
    'OBJ_EVENT_GFX_RIVAL_MAY_FIELD_MOVE',
    'gObjectEventGraphicsInfo_RivalMayFieldMove',
    'sPicTable_MayFieldMove',
    'gObjectEventPic_MayFieldMove',
    'graphics/object_events/pics/people/may/field_move.png'
  ],
  110: [
    'OBJ_EVENT_GFX_CAMERAMAN',
    'gObjectEventGraphicsInfo_Cameraman',
    'sPicTable_Cameraman',
    'gObjectEventPic_Cameraman',
    'graphics/object_events/pics/people/cameraman.png'
  ],
  111: [
    'OBJ_EVENT_GFX_BRENDAN_UNDERWATER',
    'gObjectEventGraphicsInfo_BrendanUnderwater',
    'sPicTable_BrendanUnderwater',
    'gObjectEventPic_BrendanUnderwater',
    'graphics/object_events/pics/people/brendan/underwater.png'
  ],
  112: [
    'OBJ_EVENT_GFX_MAY_UNDERWATER',
    'gObjectEventGraphicsInfo_MayUnderwater',
    'sPicTable_MayUnderwater',
    'gObjectEventPic_MayUnderwater',
    'graphics/object_events/pics/people/may/underwater.png'
  ],
  115: [
    'OBJ_EVENT_GFX_SCIENTIST_2',
    'gObjectEventGraphicsInfo_Scientist2',
    'sPicTable_Scientist2',
    'gObjectEventPic_Scientist2',
    'graphics/object_events/pics/people/scientist_2.png'
  ],
  116: [
    'OBJ_EVENT_GFX_DEVON_EMPLOYEE',
    'gObjectEventGraphicsInfo_DevonEmployee',
    'sPicTable_DevonEmployee',
    'gObjectEventPic_DevonEmployee',
    'graphics/object_events/pics/people/devon_employee.png'
  ],
  117: [
    'OBJ_EVENT_GFX_AQUA_MEMBER_M',
    'gObjectEventGraphicsInfo_AquaMemberM',
    'sPicTable_AquaMemberM',
    'gObjectEventPic_AquaMemberM',
    'graphics/object_events/pics/people/team_aqua/aqua_member_m.png'
  ],
  118: [
    'OBJ_EVENT_GFX_AQUA_MEMBER_F',
    'gObjectEventGraphicsInfo_AquaMemberF',
    'sPicTable_AquaMemberF',
    'gObjectEventPic_AquaMemberF',
    'graphics/object_events/pics/people/team_aqua/aqua_member_f.png'
  ],
  119: [
    'OBJ_EVENT_GFX_MAGMA_MEMBER_M',
    'gObjectEventGraphicsInfo_MagmaMemberM',
    'sPicTable_MagmaMemberM',
    'gObjectEventPic_MagmaMemberM',
    'graphics/object_events/pics/people/team_magma/magma_member_m.png'
  ],
  120: [
    'OBJ_EVENT_GFX_MAGMA_MEMBER_F',
    'gObjectEventGraphicsInfo_MagmaMemberF',
    'sPicTable_MagmaMemberF',
    'gObjectEventPic_MagmaMemberF',
    'graphics/object_events/pics/people/team_magma/magma_member_f.png'
  ],
  121: [
    'OBJ_EVENT_GFX_SIDNEY',
    'gObjectEventGraphicsInfo_Sidney',
    'sPicTable_Sidney',
    'gObjectEventPic_Sidney',
    'graphics/object_events/pics/people/elite_four/sidney.png'
  ],
  122: [
    'OBJ_EVENT_GFX_PHOEBE',
    'gObjectEventGraphicsInfo_Phoebe',
    'sPicTable_Phoebe',
    'gObjectEventPic_Phoebe',
    'graphics/object_events/pics/people/elite_four/phoebe.png'
  ],
  123: [
    'OBJ_EVENT_GFX_GLACIA',
    'gObjectEventGraphicsInfo_Glacia',
    'sPicTable_Glacia',
    'gObjectEventPic_Glacia',
    'graphics/object_events/pics/people/elite_four/glacia.png'
  ],
  124: [
    'OBJ_EVENT_GFX_DRAKE',
    'gObjectEventGraphicsInfo_Drake',
    'sPicTable_Drake',
    'gObjectEventPic_Drake',
    'graphics/object_events/pics/people/elite_four/drake.png'
  ],
  125: [
    'OBJ_EVENT_GFX_ROXANNE',
    'gObjectEventGraphicsInfo_Roxanne',
    'sPicTable_Roxanne',
    'gObjectEventPic_Roxanne',
    'graphics/object_events/pics/people/gym_leaders/roxanne.png'
  ],
  126: [
    'OBJ_EVENT_GFX_BRAWLY',
    'gObjectEventGraphicsInfo_Brawly',
    'sPicTable_Brawly',
    'gObjectEventPic_Brawly',
    'graphics/object_events/pics/people/gym_leaders/brawly.png'
  ],
  127: [
    'OBJ_EVENT_GFX_WATTSON',
    'gObjectEventGraphicsInfo_Wattson',
    'sPicTable_Wattson',
    'gObjectEventPic_Wattson',
    'graphics/object_events/pics/people/gym_leaders/wattson.png'
  ],
  128: [
    'OBJ_EVENT_GFX_FLANNERY',
    'gObjectEventGraphicsInfo_Flannery',
    'sPicTable_Flannery',
    'gObjectEventPic_Flannery',
    'graphics/object_events/pics/people/gym_leaders/flannery.png'
  ],
  129: [
    'OBJ_EVENT_GFX_NORMAN',
    'gObjectEventGraphicsInfo_Norman',
    'sPicTable_Norman',
    'gObjectEventPic_Norman',
    'graphics/object_events/pics/people/gym_leaders/norman.png'
  ],
  130: [
    'OBJ_EVENT_GFX_WINONA',
    'gObjectEventGraphicsInfo_Winona',
    'sPicTable_Winona',
    'gObjectEventPic_Winona',
    'graphics/object_events/pics/people/gym_leaders/winona.png'
  ],
  131: [
    'OBJ_EVENT_GFX_LIZA',
    'gObjectEventGraphicsInfo_Liza',
    'sPicTable_Liza',
    'gObjectEventPic_Liza',
    'graphics/object_events/pics/people/gym_leaders/liza.png'
  ],
  132: [
    'OBJ_EVENT_GFX_TATE',
    'gObjectEventGraphicsInfo_Tate',
    'sPicTable_Tate',
    'gObjectEventPic_Tate',
    'graphics/object_events/pics/people/gym_leaders/tate.png'
  ],
  133: [
    'OBJ_EVENT_GFX_WALLACE',
    'gObjectEventGraphicsInfo_Wallace',
    'sPicTable_Wallace',
    'gObjectEventPic_Wallace',
    'graphics/object_events/pics/people/wallace.png'
  ],
  134: [
    'OBJ_EVENT_GFX_STEVEN',
    'gObjectEventGraphicsInfo_Steven',
    'sPicTable_Steven',
    'gObjectEventPic_Steven',
    'graphics/object_events/pics/people/steven.png'
  ],
  135: [
    'OBJ_EVENT_GFX_WALLY',
    'gObjectEventGraphicsInfo_Wally',
    'sPicTable_Wally',
    'gObjectEventPic_Wally',
    'graphics/object_events/pics/people/wally.png'
  ],
  136: [
    'OBJ_EVENT_GFX_LITTLE_BOY_3',
    'gObjectEventGraphicsInfo_RubySapphireLittleBoy',
    'sPicTable_RubySapphireLittleBoy',
    'gObjectEventPic_RubySapphireLittleBoy',
    'graphics/object_events/pics/people/rs_little_boy.png'
  ],
  137: [
    'OBJ_EVENT_GFX_BRENDAN_FISHING',
    'gObjectEventGraphicsInfo_BrendanFishing',
    'sPicTable_BrendanFishing',
    'gObjectEventPic_BrendanFishing',
    'graphics/object_events/pics/people/brendan/fishing.png'
  ],
  138: [
    'OBJ_EVENT_GFX_MAY_FISHING',
    'gObjectEventGraphicsInfo_MayFishing',
    'sPicTable_MayFishing',
    'gObjectEventPic_MayFishing',
    'graphics/object_events/pics/people/may/fishing.png'
  ],
  139: [
    'OBJ_EVENT_GFX_HOT_SPRINGS_OLD_WOMAN',
    'gObjectEventGraphicsInfo_HotSpringsOldWoman',
    'sPicTable_HotSpringsOldWoman',
    'gObjectEventPic_HotSpringsOldWoman',
    'graphics/object_events/pics/people/hot_springs_old_woman.png'
  ],
  187: [
    'OBJ_EVENT_GFX_LATIAS',
    'gObjectEventGraphicsInfo_Latias',
    'sPicTable_LatiasLatios',
    'gObjectEventPic_LatiasLatios',
    'graphics/object_events/pics/pokemon/latias_latios.png'
  ],
  188: [
    'OBJ_EVENT_GFX_LATIOS',
    'gObjectEventGraphicsInfo_Latios',
    'sPicTable_LatiasLatios',
    'gObjectEventPic_LatiasLatios',
    'graphics/object_events/pics/pokemon/latias_latios.png'
  ],
  189: [
    'OBJ_EVENT_GFX_GAMEBOY_KID',
    'gObjectEventGraphicsInfo_GameboyKid',
    'sPicTable_GameboyKid',
    'gObjectEventPic_GameboyKid',
    'graphics/object_events/pics/people/gameboy_kid.png'
  ],
  190: [
    'OBJ_EVENT_GFX_CONTEST_JUDGE',
    'gObjectEventGraphicsInfo_ContestJudge',
    'sPicTable_ContestJudge',
    'gObjectEventPic_ContestJudge',
    'graphics/object_events/pics/people/contest_judge.png'
  ],
  191: [
    'OBJ_EVENT_GFX_BRENDAN_WATERING',
    'gObjectEventGraphicsInfo_BrendanWatering',
    'sPicTable_BrendanWatering',
    'gObjectEventPic_BrendanWatering',
    'graphics/object_events/pics/people/brendan/watering.png'
  ],
  192: [
    'OBJ_EVENT_GFX_MAY_WATERING',
    'gObjectEventGraphicsInfo_MayWatering',
    'sPicTable_MayWatering',
    'gObjectEventPic_MayWatering',
    'graphics/object_events/pics/people/may/watering.png'
  ],
  195: [
    'OBJ_EVENT_GFX_ARCHIE',
    'gObjectEventGraphicsInfo_Archie',
    'sPicTable_Archie',
    'gObjectEventPic_Archie',
    'graphics/object_events/pics/people/team_aqua/archie.png'
  ],
  196: [
    'OBJ_EVENT_GFX_MAXIE',
    'gObjectEventGraphicsInfo_Maxie',
    'sPicTable_Maxie',
    'gObjectEventPic_Maxie',
    'graphics/object_events/pics/people/team_magma/maxie.png'
  ],
  197: [
    'OBJ_EVENT_GFX_KYOGRE_FRONT',
    'gObjectEventGraphicsInfo_KyogreFront',
    'sPicTable_KyogreFront',
    'gObjectEventPic_Kyogre',
    'graphics/object_events/pics/pokemon/kyogre.png'
  ],
  198: [
    'OBJ_EVENT_GFX_GROUDON_FRONT',
    'gObjectEventGraphicsInfo_GroudonFront',
    'sPicTable_GroudonFront',
    'gObjectEventPic_Groudon',
    'graphics/object_events/pics/pokemon/groudon.png'
  ],
  203: [
    'OBJ_EVENT_GFX_SKITTY',
    'gObjectEventGraphicsInfo_Skitty',
    'sPicTable_Skitty',
    'gObjectEventPic_Skitty',
    'graphics/object_events/pics/pokemon/skitty.png'
  ],
  204: [
    'OBJ_EVENT_GFX_KECLEON',
    'gObjectEventGraphicsInfo_Kecleon',
    'sPicTable_Kecleon',
    'gObjectEventPic_Kecleon',
    'graphics/object_events/pics/pokemon/kecleon.png'
  ],
  205: [
    'OBJ_EVENT_GFX_KYOGRE_ASLEEP',
    'gObjectEventGraphicsInfo_KyogreAsleep',
    'sPicTable_KyogreFront',
    'gObjectEventPic_Kyogre',
    'graphics/object_events/pics/pokemon/kyogre.png'
  ],
  206: [
    'OBJ_EVENT_GFX_GROUDON_ASLEEP',
    'gObjectEventGraphicsInfo_GroudonAsleep',
    'sPicTable_GroudonFront',
    'gObjectEventPic_Groudon',
    'graphics/object_events/pics/pokemon/groudon.png'
  ],
  207: [
    'OBJ_EVENT_GFX_RAYQUAZA',
    'gObjectEventGraphicsInfo_Rayquaza',
    'sPicTable_Rayquaza',
    'gObjectEventPic_Rayquaza',
    'graphics/object_events/pics/pokemon/rayquaza.png'
  ],
  208: [
    'OBJ_EVENT_GFX_ZIGZAGOON_2',
    'gObjectEventGraphicsInfo_Zigzagoon',
    'sPicTable_Zigzagoon',
    'gObjectEventPic_Zigzagoon',
    'graphics/object_events/pics/pokemon/zigzagoon.png'
  ],
  209: [
    'OBJ_EVENT_GFX_PIKACHU',
    'gObjectEventGraphicsInfo_Pikachu',
    'sPicTable_Pikachu',
    'gObjectEventPic_Pikachu',
    'graphics/object_events/pics/pokemon/pikachu.png'
  ],
  210: [
    'OBJ_EVENT_GFX_AZUMARILL',
    'gObjectEventGraphicsInfo_Azumarill',
    'sPicTable_Azumarill',
    'gObjectEventPic_Azumarill',
    'graphics/object_events/pics/pokemon/azumarill.png'
  ],
  211: [
    'OBJ_EVENT_GFX_WINGULL',
    'gObjectEventGraphicsInfo_Wingull',
    'sPicTable_Wingull',
    'gObjectEventPic_Wingull',
    'graphics/object_events/pics/pokemon/wingull.png'
  ],
  212: [
    'OBJ_EVENT_GFX_KECLEON_BRIDGE_SHADOW',
    'gObjectEventGraphicsInfo_KecleonBridgeShadow',
    'sPicTable_Kecleon',
    'gObjectEventPic_Kecleon',
    'graphics/object_events/pics/pokemon/kecleon.png'
  ],
  213: [
    'OBJ_EVENT_GFX_TUBER_M_SWIMMING',
    'gObjectEventGraphicsInfo_TuberMSwimming',
    'sPicTable_TuberMSwimming',
    'gObjectEventPic_TuberMSwimming',
    'graphics/object_events/pics/people/tuber_m_swimming.png'
  ],
  214: [
    'OBJ_EVENT_GFX_AZURILL',
    'gObjectEventGraphicsInfo_Azurill',
    'sPicTable_Azurill',
    'gObjectEventPic_Azurill',
    'graphics/object_events/pics/pokemon/azurill.png'
  ],
  215: [
    'OBJ_EVENT_GFX_MOM',
    'gObjectEventGraphicsInfo_Mom',
    'sPicTable_Mom',
    'gObjectEventPic_Mom',
    'graphics/object_events/pics/people/mom.png'
  ],
  216: [
    'OBJ_EVENT_GFX_LINK_BRENDAN',
    'gObjectEventGraphicsInfo_LinkBrendan',
    'sPicTable_BrendanNormal',
    'gObjectEventPic_BrendanNormal',
    'graphics/object_events/pics/people/brendan/walking.png'
  ],
  217: [
    'OBJ_EVENT_GFX_LINK_MAY',
    'gObjectEventGraphicsInfo_LinkMay',
    'sPicTable_MayNormal',
    'gObjectEventPic_MayNormal',
    'graphics/object_events/pics/people/may/walking.png'
  ],
  218: [
    'OBJ_EVENT_GFX_JUAN',
    'gObjectEventGraphicsInfo_Juan',
    'sPicTable_Juan',
    'gObjectEventPic_Juan',
    'graphics/object_events/pics/people/gym_leaders/juan.png'
  ],
  219: [
    'OBJ_EVENT_GFX_SCOTT',
    'gObjectEventGraphicsInfo_Scott',
    'sPicTable_Scott',
    'gObjectEventPic_Scott',
    'graphics/object_events/pics/people/scott.png'
  ],
  220: [
    'OBJ_EVENT_GFX_POOCHYENA',
    'gObjectEventGraphicsInfo_Poochyena',
    'sPicTable_Poochyena',
    'gObjectEventPic_Poochyena',
    'graphics/object_events/pics/pokemon/poochyena.png'
  ],
  221: [
    'OBJ_EVENT_GFX_KYOGRE_SIDE',
    'gObjectEventGraphicsInfo_KyogreSide',
    'sPicTable_KyogreSide',
    'gObjectEventPic_Kyogre',
    'graphics/object_events/pics/pokemon/kyogre.png'
  ],
  222: [
    'OBJ_EVENT_GFX_GROUDON_SIDE',
    'gObjectEventGraphicsInfo_GroudonSide',
    'sPicTable_GroudonSide',
    'gObjectEventPic_Groudon',
    'graphics/object_events/pics/pokemon/groudon.png'
  ],
  223: [
    'OBJ_EVENT_GFX_MYSTERY_GIFT_MAN',
    'gObjectEventGraphicsInfo_MysteryEventDeliveryman',
    'sPicTable_MysteryEventDeliveryman',
    'gObjectEventPic_MysteryEventDeliveryman',
    'graphics/object_events/pics/people/mystery_event_deliveryman.png'
  ],
  225: [
    'OBJ_EVENT_GFX_KIRLIA',
    'gObjectEventGraphicsInfo_Kirlia',
    'sPicTable_Kirlia',
    'gObjectEventPic_Kirlia',
    'graphics/object_events/pics/pokemon/kirlia.png'
  ],
  226: [
    'OBJ_EVENT_GFX_DUSCLOPS',
    'gObjectEventGraphicsInfo_Dusclops',
    'sPicTable_Dusclops',
    'gObjectEventPic_Dusclops',
    'graphics/object_events/pics/pokemon/dusclops.png'
  ],
  227: [
    'OBJ_EVENT_GFX_UNION_ROOM_NURSE',
    'gObjectEventGraphicsInfo_UnionRoomAttendant',
    'sPicTable_UnionRoomAttendant',
    'gObjectEventPic_UnionRoomAttendant',
    'graphics/object_events/pics/people/union_room_attendant.png'
  ],
  228: [
    'OBJ_EVENT_GFX_SUDOWOODO',
    'gObjectEventGraphicsInfo_Sudowoodo',
    'sPicTable_Sudowoodo',
    'gObjectEventPic_Sudowoodo',
    'graphics/object_events/pics/pokemon/sudowoodo.png'
  ],
  229: [
    'OBJ_EVENT_GFX_MEW',
    'gObjectEventGraphicsInfo_Mew',
    'sPicTable_Mew',
    'gObjectEventPic_Mew',
    'graphics/object_events/pics/pokemon/mew.png'
  ],
  230: [
    'OBJ_EVENT_GFX_RED',
    'gObjectEventGraphicsInfo_Red',
    'sPicTable_Red',
    'gObjectEventPic_Red',
    'graphics/object_events/pics/people/red.png'
  ],
  231: [
    'OBJ_EVENT_GFX_LEAF',
    'gObjectEventGraphicsInfo_Leaf',
    'sPicTable_Leaf',
    'gObjectEventPic_Leaf',
    'graphics/object_events/pics/people/leaf.png'
  ],
  232: [
    'OBJ_EVENT_GFX_DEOXYS',
    'gObjectEventGraphicsInfo_Deoxys',
    'sPicTable_Deoxys',
    'gObjectEventPic_Deoxys',
    'graphics/object_events/pics/pokemon/deoxys.png'
  ],
  234: [
    'OBJ_EVENT_GFX_BRANDON',
    'gObjectEventGraphicsInfo_Brandon',
    'sPicTable_Brandon',
    'gObjectEventPic_Brandon',
    'graphics/object_events/pics/people/frontier_brains/brandon.png'
  ],
  235: [
    'OBJ_EVENT_GFX_LINK_RS_BRENDAN',
    'gObjectEventGraphicsInfo_RubySapphireBrendan',
    'sPicTable_RubySapphireBrendan',
    'gObjectEventPic_RubySapphireBrendanNormal',
    'graphics/object_events/pics/people/ruby_sapphire_brendan/walking.png'
  ],
  236: [
    'OBJ_EVENT_GFX_LINK_RS_MAY',
    'gObjectEventGraphicsInfo_RubySapphireMay',
    'sPicTable_RubySapphireMay',
    'gObjectEventPic_RubySapphireMayNormal',
    'graphics/object_events/pics/people/ruby_sapphire_may/walking.png'
  ],
  237: [
    'OBJ_EVENT_GFX_LUGIA',
    'gObjectEventGraphicsInfo_Lugia',
    'sPicTable_Lugia',
    'gObjectEventPic_Lugia',
    'graphics/object_events/pics/pokemon/lugia.png'
  ],
  238: [
    'OBJ_EVENT_GFX_HOOH',
    'gObjectEventGraphicsInfo_HoOh',
    'sPicTable_HoOh',
    'gObjectEventPic_HoOh',
    'graphics/object_events/pics/pokemon/ho_oh.png'
  ]
}

export function emeraldOverworldSourceAsset(
  graphicsId: number
): EmeraldOverworldSourceAsset | null {
  const source = SOURCE_ASSETS[graphicsId]
  if (!source) return null
  return {
    constant: source[0],
    graphicsInfoSymbol: source[1],
    pictureTableSymbol: source[2],
    pictureSymbol: source[3],
    imagePath: source[4]
  }
}

/** Palette assignment in the pinned vanilla descriptor, independent of a mutated session ROM. */
export function emeraldOverworldSourcePalette(
  graphicsId: number
): EmeraldOverworldSourcePalette | null {
  return STANDARD_HUMAN_SOURCE_PALETTES.get(graphicsId) ?? null
}
