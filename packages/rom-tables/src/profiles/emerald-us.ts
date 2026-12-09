import { EMERALD_US_IDENTITY } from '@gen3/rom-profiles'
import { EMERALD_US_OFFSET_ANCHORS } from './emerald-us-anchors'
import { EMERALD_US_SONG_SYMBOLS } from './emerald-us-songs'
import type { EntityTableDefinition, TableProfileDefinition } from '../index'

const species: EntityTableDefinition = {
  editorId: 'species',
  entityCount: 412,
  labelField: 'name',
  sources: [
    {
      id: 'names',
      symbol: 'gSpeciesNames',
      romOffset: 0x0031_85c8,
      referenceSites: [
        0x00_0144, 0x01_644c, 0x01_7be4, 0x01_7f28, 0x01_7f7c, 0x03_8790, 0x03_884c, 0x03_88e4
      ],
      byteLength: 0x11b4,
      entryStride: 11,
      entryCount: 412
    },
    {
      id: 'info',
      symbol: 'gSpeciesInfo',
      romOffset: 0x0032_03cc,
      referenceSites: [
        0x00_01bc, 0x01_7d7c, 0x03_a270, 0x03_abb8, 0x03_ae44, 0x04_77f8, 0x04_a4ec, 0x04_cac0
      ],
      byteLength: 0x2d10,
      entryStride: 28,
      entryCount: 412
    }
  ],
  fields: [
    { key: 'speciesId', label: 'Species ID', kind: 'index' },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'names',
      offset: 0,
      length: 11,
      codec: 'gen3-western'
    },
    { key: 'hp', label: 'HP', kind: 'u8', sourceId: 'info', offset: 0x00 },
    { key: 'attack', label: 'Attack', kind: 'u8', sourceId: 'info', offset: 0x01 },
    { key: 'defense', label: 'Defense', kind: 'u8', sourceId: 'info', offset: 0x02 },
    { key: 'speed', label: 'Speed', kind: 'u8', sourceId: 'info', offset: 0x03 },
    {
      key: 'specialAttack',
      label: 'Special Attack',
      kind: 'u8',
      sourceId: 'info',
      offset: 0x04
    },
    {
      key: 'specialDefense',
      label: 'Special Defense',
      kind: 'u8',
      sourceId: 'info',
      offset: 0x05
    },
    { key: 'type1', label: 'Primary type', kind: 'u8', sourceId: 'info', offset: 0x06 },
    { key: 'type2', label: 'Secondary type', kind: 'u8', sourceId: 'info', offset: 0x07 },
    { key: 'catchRate', label: 'Catch rate', kind: 'u8', sourceId: 'info', offset: 0x08 },
    { key: 'expYield', label: 'Experience yield', kind: 'u8', sourceId: 'info', offset: 0x09 },
    {
      key: 'evYieldHp',
      label: 'HP EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x0003,
      shift: 0
    },
    {
      key: 'evYieldAttack',
      label: 'Attack EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x000c,
      shift: 2
    },
    {
      key: 'evYieldDefense',
      label: 'Defense EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x0030,
      shift: 4
    },
    {
      key: 'evYieldSpeed',
      label: 'Speed EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x00c0,
      shift: 6
    },
    {
      key: 'evYieldSpecialAttack',
      label: 'Special Attack EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x0300,
      shift: 8
    },
    {
      key: 'evYieldSpecialDefense',
      label: 'Special Defense EV yield',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x0a,
      storage: 'u16le',
      mask: 0x0c00,
      shift: 10
    },
    {
      key: 'commonItem',
      label: 'Common held item',
      kind: 'u16le',
      sourceId: 'info',
      offset: 0x0c
    },
    {
      key: 'rareItem',
      label: 'Rare held item',
      kind: 'u16le',
      sourceId: 'info',
      offset: 0x0e
    },
    {
      key: 'genderRatio',
      label: 'Gender ratio',
      kind: 'u8',
      sourceId: 'info',
      offset: 0x10
    },
    { key: 'eggCycles', label: 'Egg cycles', kind: 'u8', sourceId: 'info', offset: 0x11 },
    { key: 'friendship', label: 'Friendship', kind: 'u8', sourceId: 'info', offset: 0x12 },
    {
      key: 'growthRate',
      label: 'Growth rate',
      kind: 'u8',
      sourceId: 'info',
      offset: 0x13
    },
    { key: 'eggGroup1', label: 'Egg group 1', kind: 'u8', sourceId: 'info', offset: 0x14 },
    { key: 'eggGroup2', label: 'Egg group 2', kind: 'u8', sourceId: 'info', offset: 0x15 },
    { key: 'ability1', label: 'Ability 1', kind: 'u8', sourceId: 'info', offset: 0x16 },
    { key: 'ability2', label: 'Ability 2', kind: 'u8', sourceId: 'info', offset: 0x17 },
    {
      key: 'safariZoneFleeRate',
      label: 'Safari Zone flee rate',
      kind: 'u8',
      sourceId: 'info',
      offset: 0x18
    },
    {
      key: 'bodyColor',
      label: 'Body color',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x19,
      storage: 'u8',
      mask: 0x7f,
      shift: 0
    },
    {
      key: 'noFlip',
      label: 'Do not flip sprite',
      kind: 'bitfield',
      sourceId: 'info',
      offset: 0x19,
      storage: 'u8',
      mask: 0x80,
      shift: 7
    }
  ],
  probes: [
    {
      id: 'species-bulbasaur-name',
      description: 'Species 1 decodes as BULBASAUR',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'BULBASAUR'
    },
    {
      id: 'species-bulbasaur-hp',
      description: 'Bulbasaur has base HP 45',
      entityIndex: 1,
      fieldKey: 'hp',
      expected: 45
    },
    {
      id: 'species-bulbasaur-special-attack',
      description: 'Bulbasaur has base Special Attack 65',
      entityIndex: 1,
      fieldKey: 'specialAttack',
      expected: 65
    },
    {
      id: 'species-pikachu-name',
      description: 'Species 25 decodes as PIKACHU',
      entityIndex: 25,
      fieldKey: 'name',
      expected: 'PIKACHU'
    }
  ]
}

const types: EntityTableDefinition = {
  editorId: 'types',
  entityCount: 18,
  labelField: 'name',
  sources: [
    {
      id: 'types',
      symbol: 'gTypeNames',
      romOffset: 0x0031_ae38,
      referenceSites: [0x0166f4, 0x016730, 0x059c24, 0x14f740, 0x1d2a30, 0x2f029c, 0x56ef20],
      byteLength: 0x7e,
      entryStride: 7,
      entryCount: 18
    }
  ],
  fields: [
    { key: 'typeId', label: 'Type ID', kind: 'index' },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'types',
      offset: 0,
      length: 7,
      codec: 'gen3-western'
    }
  ],
  probes: [
    {
      id: 'type-normal-name',
      description: 'Type 0 decodes as NORMAL',
      entityIndex: 0,
      fieldKey: 'name',
      expected: 'NORMAL'
    }
  ]
}

const abilities: EntityTableDefinition = {
  editorId: 'abilities',
  entityCount: 78,
  labelField: 'name',
  sources: [
    {
      id: 'names',
      symbol: 'gAbilityNames',
      romOffset: 0x0031_b6db,
      referenceSites: [0x0001c0, 0x14f0d4, 0x14f854, 0x1c3028],
      byteLength: 0x3f6,
      entryStride: 13,
      entryCount: 78
    }
  ],
  fields: [
    { key: 'abilityId', label: 'Ability ID', kind: 'index' },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'names',
      offset: 0,
      length: 13,
      codec: 'gen3-western'
    }
  ],
  probes: [
    {
      id: 'ability-stench-name',
      description: 'Ability 1 decodes as STENCH',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'STENCH'
    }
  ]
}

const moves: EntityTableDefinition = {
  editorId: 'moves',
  entityCount: 355,
  labelField: 'name',
  sources: [
    {
      id: 'names',
      symbol: 'gMoveNames',
      romOffset: 0x0031_977c,
      referenceSites: [
        0x000148, 0x059b14, 0x079b54, 0x09b18c, 0x0d85f8, 0x0d8f34, 0x0d9a90, 0x0d9e50
      ],
      byteLength: 0x1207,
      entryStride: 13,
      entryCount: 355
    },
    {
      id: 'battle',
      symbol: 'gBattleMoves',
      romOffset: 0x0031_c898,
      referenceSites: [
        0x0001cc, 0x033ce8, 0x03a3f0, 0x03a738, 0x03d2a0, 0x03e3f4, 0x03e528, 0x03e678
      ],
      byteLength: 0x10a4,
      entryStride: 12,
      entryCount: 355
    }
  ],
  fields: [
    { key: 'moveId', label: 'Move ID', kind: 'index' },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'names',
      offset: 0,
      length: 13,
      codec: 'gen3-western'
    },
    { key: 'effect', label: 'Effect', kind: 'u8', sourceId: 'battle', offset: 0 },
    { key: 'power', label: 'Power', kind: 'u8', sourceId: 'battle', offset: 1 },
    { key: 'type', label: 'Type', kind: 'u8', sourceId: 'battle', offset: 2 },
    { key: 'accuracy', label: 'Accuracy', kind: 'u8', sourceId: 'battle', offset: 3 },
    { key: 'pp', label: 'PP', kind: 'u8', sourceId: 'battle', offset: 4 },
    {
      key: 'secondaryEffectChance',
      label: 'Secondary effect chance',
      kind: 'u8',
      sourceId: 'battle',
      offset: 5
    },
    { key: 'target', label: 'Target', kind: 'u8', sourceId: 'battle', offset: 6 },
    { key: 'priority', label: 'Priority', kind: 's8', sourceId: 'battle', offset: 7 },
    { key: 'flags', label: 'Flags', kind: 'u8', sourceId: 'battle', offset: 8 }
  ],
  probes: [
    {
      id: 'move-pound-name',
      description: 'Move 1 decodes as POUND',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'POUND'
    },
    {
      id: 'move-pound-power',
      description: 'Pound has base power 40',
      entityIndex: 1,
      fieldKey: 'power',
      expected: 40
    }
  ]
}

const items: EntityTableDefinition = {
  editorId: 'items',
  entityCount: 377,
  labelField: 'name',
  sources: [
    {
      id: 'items',
      symbol: 'gItems',
      romOffset: 0x0058_39a0,
      referenceSites: [
        0x0001c8, 0x0d7490, 0x0d74b4, 0x0d74d8, 0x0d74fc, 0x0d7520, 0x0d7544, 0x0d7568
      ],
      byteLength: 0x40cc,
      entryStride: 44,
      entryCount: 377
    }
  ],
  fields: [
    { key: 'itemId', label: 'Item ID', kind: 'u16le', sourceId: 'items', offset: 0x0e },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'items',
      offset: 0,
      length: 14,
      codec: 'gen3-western'
    },
    { key: 'price', label: 'Price', kind: 'u16le', sourceId: 'items', offset: 0x10 },
    { key: 'holdEffect', label: 'Held effect', kind: 'u8', sourceId: 'items', offset: 0x12 },
    {
      key: 'parameter',
      label: 'Effect parameter',
      kind: 'u8',
      sourceId: 'items',
      offset: 0x13
    },
    { key: 'importance', label: 'Importance', kind: 'u8', sourceId: 'items', offset: 0x18 },
    { key: 'registrability', label: 'Registrability', kind: 'u8', sourceId: 'items', offset: 0x19 },
    { key: 'pocket', label: 'Pocket', kind: 'u8', sourceId: 'items', offset: 0x1a },
    { key: 'itemType', label: 'Item type', kind: 'u8', sourceId: 'items', offset: 0x1b },
    {
      key: 'fieldUse',
      label: 'Field-use function',
      kind: 'u32le',
      sourceId: 'items',
      offset: 0x1c
    },
    { key: 'battleUsage', label: 'Battle usage', kind: 'u8', sourceId: 'items', offset: 0x20 },
    {
      key: 'battleUse',
      label: 'Battle-use function',
      kind: 'u32le',
      sourceId: 'items',
      offset: 0x24
    },
    { key: 'secondaryId', label: 'Secondary ID', kind: 'u8', sourceId: 'items', offset: 0x28 }
  ],
  probes: [
    {
      id: 'item-master-ball-name',
      description: 'Item 1 decodes as MASTER BALL',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'MASTER BALL'
    }
  ]
}

const trainers: EntityTableDefinition = {
  editorId: 'trainers',
  entityCount: 855,
  labelField: 'name',
  sources: [
    {
      id: 'trainers',
      symbol: 'gTrainers',
      romOffset: 0x0031_0030,
      referenceSites: [
        0x03587c, 0x036320, 0x036480, 0x03658c, 0x036694, 0x038664, 0x038684, 0x0389fc
      ],
      byteLength: 0x8598,
      entryStride: 40,
      entryCount: 855
    }
  ],
  fields: [
    { key: 'trainerId', label: 'Trainer ID', kind: 'index' },
    { key: 'partyFlags', label: 'Party flags', kind: 'u8', sourceId: 'trainers', offset: 0x00 },
    { key: 'classId', label: 'Class ID', kind: 'u8', sourceId: 'trainers', offset: 0x01 },
    {
      key: 'encounterMusicId',
      label: 'Encounter music ID',
      kind: 'bitfield',
      sourceId: 'trainers',
      offset: 0x02,
      storage: 'u8',
      mask: 0x7f,
      shift: 0
    },
    {
      key: 'genderId',
      label: 'Gender ID',
      kind: 'bitfield',
      sourceId: 'trainers',
      offset: 0x02,
      storage: 'u8',
      mask: 0x80,
      shift: 7
    },
    { key: 'spriteId', label: 'Portrait ID', kind: 'u8', sourceId: 'trainers', offset: 0x03 },
    {
      key: 'name',
      label: 'Name',
      kind: 'fixed-text',
      sourceId: 'trainers',
      offset: 0x04,
      length: 11,
      codec: 'gen3-western'
    },
    { key: 'item1', label: 'Item 1', kind: 'u16le', sourceId: 'trainers', offset: 0x10 },
    { key: 'item2', label: 'Item 2', kind: 'u16le', sourceId: 'trainers', offset: 0x12 },
    { key: 'item3', label: 'Item 3', kind: 'u16le', sourceId: 'trainers', offset: 0x14 },
    { key: 'item4', label: 'Item 4', kind: 'u16le', sourceId: 'trainers', offset: 0x16 },
    {
      key: 'doubleBattle',
      label: 'Double battle',
      kind: 'bitfield',
      sourceId: 'trainers',
      offset: 0x18,
      storage: 'u8',
      mask: 0x01,
      shift: 0
    },
    { key: 'aiFlags', label: 'AI flags', kind: 'u32le', sourceId: 'trainers', offset: 0x1c },
    { key: 'partySize', label: 'Party size', kind: 'u8', sourceId: 'trainers', offset: 0x20 },
    {
      key: 'partyPointer',
      label: 'Party pointer',
      kind: 'u32le',
      sourceId: 'trainers',
      offset: 0x24
    }
  ],
  probes: [
    {
      id: 'trainer-sawyer-name',
      description: 'Trainer 1 decodes as SAWYER',
      entityIndex: 1,
      fieldKey: 'name',
      expected: 'SAWYER'
    },
    {
      id: 'trainer-sawyer-class',
      description: 'Sawyer uses trainer class 2',
      entityIndex: 1,
      fieldKey: 'classId',
      expected: 2
    }
  ]
}

const trades: EntityTableDefinition = {
  editorId: 'trades',
  entityCount: 4,
  labelField: 'nickname',
  sources: [
    {
      id: 'trades',
      symbol: 'sIngameTrades',
      romOffset: 0x0033_8ed0,
      referenceSites: [0x07bbb0, 0x07e774, 0x07e7d0, 0x07e944],
      byteLength: 0xf0,
      entryStride: 0x3c,
      entryCount: 4
    }
  ],
  fields: [
    { key: 'tradeId', label: 'Trade ID', kind: 'index' },
    {
      key: 'nickname',
      label: 'Nickname',
      kind: 'fixed-text',
      sourceId: 'trades',
      offset: 0,
      length: 11,
      codec: 'gen3-western'
    },
    {
      key: 'offeredSpecies',
      label: 'Offered species',
      kind: 'u16le',
      sourceId: 'trades',
      offset: 0x0c
    },
    { key: 'hpIv', label: 'HP IV', kind: 'u8', sourceId: 'trades', offset: 0x0e },
    { key: 'attackIv', label: 'Attack IV', kind: 'u8', sourceId: 'trades', offset: 0x0f },
    { key: 'defenseIv', label: 'Defense IV', kind: 'u8', sourceId: 'trades', offset: 0x10 },
    { key: 'speedIv', label: 'Speed IV', kind: 'u8', sourceId: 'trades', offset: 0x11 },
    {
      key: 'specialAttackIv',
      label: 'Special Attack IV',
      kind: 'u8',
      sourceId: 'trades',
      offset: 0x12
    },
    {
      key: 'specialDefenseIv',
      label: 'Special Defense IV',
      kind: 'u8',
      sourceId: 'trades',
      offset: 0x13
    },
    { key: 'abilitySlot', label: 'Ability slot', kind: 'u8', sourceId: 'trades', offset: 0x14 },
    { key: 'otId', label: 'OT ID', kind: 'u32le', sourceId: 'trades', offset: 0x18 },
    { key: 'cool', label: 'Cool', kind: 'u8', sourceId: 'trades', offset: 0x1c },
    { key: 'beauty', label: 'Beauty', kind: 'u8', sourceId: 'trades', offset: 0x1d },
    { key: 'cute', label: 'Cute', kind: 'u8', sourceId: 'trades', offset: 0x1e },
    { key: 'smart', label: 'Smart', kind: 'u8', sourceId: 'trades', offset: 0x1f },
    { key: 'tough', label: 'Tough', kind: 'u8', sourceId: 'trades', offset: 0x20 },
    { key: 'personality', label: 'Personality', kind: 'u32le', sourceId: 'trades', offset: 0x24 },
    { key: 'heldItem', label: 'Held item', kind: 'u16le', sourceId: 'trades', offset: 0x28 },
    { key: 'mailNumber', label: 'Mail number', kind: 's8', sourceId: 'trades', offset: 0x2a },
    {
      key: 'otName',
      label: 'OT name',
      kind: 'fixed-text',
      sourceId: 'trades',
      offset: 0x2b,
      length: 8,
      codec: 'gen3-western'
    },
    { key: 'otGender', label: 'OT gender', kind: 'u8', sourceId: 'trades', offset: 0x33 },
    { key: 'sheen', label: 'Sheen', kind: 'u8', sourceId: 'trades', offset: 0x34 },
    {
      key: 'requestedSpecies',
      label: 'Requested species',
      kind: 'u16le',
      sourceId: 'trades',
      offset: 0x36
    }
  ],
  probes: [
    {
      id: 'trade-dots-name',
      description: 'The first in-game trade offers DOTS',
      entityIndex: 0,
      fieldKey: 'nickname',
      expected: 'DOTS'
    }
  ]
}

const cries: EntityTableDefinition = {
  editorId: 'cries',
  entityCount: 388,
  labelField: 'cryId',
  sources: [
    {
      id: 'cries',
      symbol: 'gCryTable',
      romOffset: 0x0069_dcf4,
      referenceSites: [0x0a35ec],
      byteLength: 0x1230,
      entryStride: 12,
      entryCount: 388
    }
  ],
  fields: [
    { key: 'cryId', label: 'Cry ID', kind: 'index' },
    { key: 'toneType', label: 'Tone type', kind: 'u8', sourceId: 'cries', offset: 0 },
    { key: 'key', label: 'Key', kind: 'u8', sourceId: 'cries', offset: 1 },
    { key: 'sampleLength', label: 'Length', kind: 'u8', sourceId: 'cries', offset: 2 },
    { key: 'panSweep', label: 'Pan/sweep', kind: 'u8', sourceId: 'cries', offset: 3 },
    { key: 'sample', label: 'Wave pointer', kind: 'u32le', sourceId: 'cries', offset: 4 },
    { key: 'attack', label: 'Attack', kind: 'u8', sourceId: 'cries', offset: 8 },
    { key: 'decay', label: 'Decay', kind: 'u8', sourceId: 'cries', offset: 9 },
    { key: 'sustain', label: 'Sustain', kind: 'u8', sourceId: 'cries', offset: 10 },
    { key: 'release', label: 'Release', kind: 'u8', sourceId: 'cries', offset: 11 }
  ],
  probes: []
}

const songs: EntityTableDefinition = {
  editorId: 'songs',
  entityCount: 610,
  // Songs carry no text in the ROM; the reader supplies names from the profile's
  // symbol list, so the base table labels by id.
  labelField: 'songId',
  sources: [
    {
      id: 'songs',
      symbol: 'gSongTable',
      romOffset: 0x006b_49f0,
      referenceSites: [0x2e0158, 0x2e018c, 0x2e01d8, 0x2e022c, 0x2e0260],
      byteLength: 610 * 8,
      entryStride: 8,
      entryCount: 610
    }
  ],
  fields: [
    { key: 'songId', label: 'Song ID', kind: 'index' },
    { key: 'header', label: 'Header pointer', kind: 'u32le', sourceId: 'songs', offset: 0 },
    { key: 'musicPlayer', label: 'Music player', kind: 'u16le', sourceId: 'songs', offset: 4 },
    { key: 'secondaryPlayer', label: 'Second player', kind: 'u16le', sourceId: 'songs', offset: 6 }
  ],
  probes: []
}

function speciesView(editorId: string): EntityTableDefinition {
  return { ...species, editorId }
}

export const EMERALD_US_TABLE_PROFILE: TableProfileDefinition = {
  identity: EMERALD_US_IDENTITY,
  anchors: EMERALD_US_OFFSET_ANCHORS,
  // The three embedded multiboot programs, from the reference build's map
  // (gMultiBootProgram_*_Start/_End). Whole GBA programs sent to a linked
  // console; their words are addresses on the receiving side, so an aligned
  // word in one that equals a host ROM address is a coincidence, never a
  // reference. Verified in vanilla: 0x9A6B00 inside the Berry fix decodes as
  // a pointer into trainer portrait #0's compressed stream.
  opaqueBlobs: [
    {
      symbol: 'gMultiBootProgram_EReader',
      romOffset: 0x009a_3470,
      byteLength: 0x30e0,
      leadingBytesHex: '6aec5721837c83508382839383478381'
    },
    {
      symbol: 'gMultiBootProgram_BerryGlitchFix',
      romOffset: 0x009a_6550,
      byteLength: 0x3bf4,
      leadingBytesHex: '3e0000ea24ffae51699aa2213d84820a'
    },
    {
      symbol: 'gMultiBootProgram_PokemonColosseum',
      romOffset: 0x009a_a144,
      byteLength: 0x2_8000,
      leadingBytesHex: '2e0000ea24ffae51699aa2213d84820a'
    }
  ],
  tables: {
    songs,
    species,
    evolutions: speciesView('evolutions'),
    learnsets: speciesView('learnsets'),
    pokedex: speciesView('pokedex'),
    'pokemon-assets': speciesView('pokemon-assets'),
    types,
    abilities,
    moves,
    items,
    trainers,
    trades,
    cries
  },
  songDetails: {
    tableOffset: 0x006b_49f0,
    slotCount: 610,
    symbols: EMERALD_US_SONG_SYMBOLS,
    soundModeOffset: 0x002e_0104
  },
  cryDetails: {
    editorIds: ['cries'],
    tableOffset: 0x0069_dcf4,
    reverseTableOffset: 0x0069_ef24,
    speciesToCryIdOffset: 0x0031_f61c,
    firstIndirectSpecies: 277,
    lastDirectSpecies: 251,
    speciesNamesOffset: 0x0031_85c8,
    speciesNameStride: 11,
    vanillaSpeciesCount: 412
  },
  speciesDetails: {
    editorIds: ['species', 'evolutions', 'learnsets', 'pokedex', 'pokemon-assets'],
    nationalDex: { romOffset: 0x0031_dc82, entryCount: 411 },
    lookups: {
      types: { romOffset: 0x0031_ae38, entryCount: 18, entryStride: 7, textLength: 7 },
      abilities: { romOffset: 0x0031_b6db, entryCount: 78, entryStride: 13, textLength: 13 },
      items: { romOffset: 0x0058_39a0, entryCount: 377, entryStride: 44, textLength: 14 },
      moves: { romOffset: 0x0031_977c, entryCount: 355, entryStride: 13, textLength: 13 }
    },
    valueLabels: {
      growthRates: ['Medium Fast', 'Erratic', 'Fluctuating', 'Medium Slow', 'Fast', 'Slow'],
      eggGroups: [
        'None',
        'Monster',
        'Water 1',
        'Bug',
        'Flying',
        'Field',
        'Fairy',
        'Grass',
        'Human-Like',
        'Water 3',
        'Mineral',
        'Amorphous',
        'Water 2',
        'Ditto',
        'Dragon',
        'No Eggs Discovered'
      ],
      bodyColors: [
        'Red',
        'Blue',
        'Yellow',
        'Green',
        'Black',
        'Brown',
        'Purple',
        'Gray',
        'White',
        'Pink'
      ],
      evolutionMethods: [
        'None',
        'Friendship',
        'Friendship (day)',
        'Friendship (night)',
        'Level',
        'Trade',
        'Trade holding item',
        'Use item',
        'Level: Attack > Defense',
        'Level: Attack = Defense',
        'Level: Attack < Defense',
        'Level: Silcoon personality',
        'Level: Cascoon personality',
        'Level: Ninjask branch',
        'Level: Shedinja branch',
        'Beauty'
      ]
    },
    evolutions: {
      romOffset: 0x0032_531c,
      speciesStride: 40,
      slotCount: 5,
      slotStride: 8
    },
    levelUpMovePointersOffset: 0x0032_937c,
    machines: {
      learnsetsOffset: 0x0031_e898,
      learnsetStride: 8,
      movesOffset: 0x0061_6040,
      moveCount: 58
    },
    tutors: {
      learnsetsOffset: 0x0061_5048,
      learnsetStride: 4,
      movesOffset: 0x0061_500c,
      moveCount: 30
    },
    pokedex: { romOffset: 0x0056_b5b0, entryCount: 387, entryStride: 32 },
    sprites: {
      // Symbols, so these cannot be swapped for a similar-looking table again:
      //   0x30A18C gMonFrontPicTable   (NOT 0x301418 gMonStillFrontPicTable,
      //            which also holds valid front sprites in vanilla but is not
      //            maintained by hacks that relocate their graphics)
      //   0x3028B8 gMonBackPicTable
      //   0x303678 gMonPaletteTable
      //   0x304438 gMonShinyPaletteTable
      frontTableOffset: 0x0030_a18c,
      backTableOffset: 0x0030_28b8,
      normalPaletteTableOffset: 0x0030_3678,
      shinyPaletteTableOffset: 0x0030_4438,
      tableStride: 8,
      width: 64,
      height: 64
    },
    // Symbols: 0x57BCA8 gMonIconTable, 0x57C388 gMonIconPaletteIndices,
    //          0x57C540 gMonIconPaletteTable (6 entries; the party screen
    //          loads the first three, and vanilla assigns 215/94/131 species
    //          to palettes 0/1/2 — none to 3-5).
    // 440 entries: 412 species plus the 28 extra Unown forms. Measured from
    // the ROM: the indices array starts exactly where the pointer table ends.
    icons: {
      tableOffset: 0x0057_bca8,
      entryCount: 440,
      paletteIndicesOffset: 0x0057_c388,
      paletteTableOffset: 0x0057_c540,
      paletteCount: 3,
      width: 32,
      height: 64
    }
  },
  itemDetails: {
    iconTableOffset: 0x0061_4410,
    iconTableStride: 8,
    iconWidth: 24,
    iconHeight: 24,
    descriptionPointerOffset: 0x14,
    pocketLabels: ['None', 'Items', 'Poké Balls', 'TMs and HMs', 'Berries', 'Key Items']
  },
  trainerDetails: {
    classNames: {
      romOffset: 0x0030_fcd4,
      entryCount: 66,
      entryStride: 13,
      textLength: 13
    },
    lookups: {
      species: { romOffset: 0x0031_85c8, entryCount: 412, entryStride: 11, textLength: 11 },
      items: { romOffset: 0x0058_39a0, entryCount: 377, entryStride: 44, textLength: 14 },
      moves: { romOffset: 0x0031_977c, entryCount: 355, entryStride: 13, textLength: 13 }
    },
    portraits: {
      graphicsTableOffset: 0x0030_5654,
      paletteTableOffset: 0x0030_593c,
      tableStride: 8,
      width: 64,
      height: 64
    },
    speciesSprites: {
      frontTableOffset: 0x0030_a18c,
      normalPaletteTableOffset: 0x0030_3678,
      tableStride: 8,
      width: 64,
      height: 64
    },
    partyFlags: { customMovesMask: 0x01, heldItemMask: 0x02 },
    // battle_ai.h. Bits 10-28 are unused in vanilla and deliberately absent:
    // the editor keeps the raw value editable for a hack that defines its own.
    aiFlagLabels: [
      { bit: 0, label: 'Check bad move' },
      { bit: 1, label: 'Try to faint' },
      { bit: 2, label: 'Check viability' },
      { bit: 3, label: 'Set up first turn' },
      { bit: 4, label: 'Risky' },
      { bit: 5, label: 'Prefer power extremes' },
      { bit: 6, label: 'Prefer Baton Pass' },
      // Not the trainer's own doubleBattle flag, which sits a few fields away
      // in the same panel: this selects the AI's double-battle tactics.
      { bit: 7, label: 'Double-battle tactics' },
      { bit: 8, label: 'HP aware' },
      { bit: 9, label: 'Try Sunny Day first' },
      { bit: 29, label: 'Roaming' },
      { bit: 30, label: 'Safari' },
      { bit: 31, label: 'First battle' }
    ],
    encounterMusicLabels: [
      'Standard male theme',
      'Standard female theme',
      'Girl theme',
      'Suspicious theme',
      'Intense theme',
      'Cool Trainer theme',
      'Team Aqua theme',
      'Team Magma theme',
      'Swimmer theme',
      'Twins theme',
      'Elite Four theme',
      'Hiker theme',
      'Interviewer theme',
      'Rich Trainer theme'
    ],
    /**
     * Song id per encounter-music id, in `TRAINER_ENCOUNTER_MUSIC_*` order.
     *
     * The engine resolves this in code — a switch in `PlayTrainerEncounterMusic`
     * — not through a ROM table, so these are read off the decompilation and
     * matched to `gSongTable` by symbol. A hack that repoints songs keeps
     * working; one that rewrites that switch does not.
     */
    encounterMusicSongIds: [380, 407, 379, 423, 416, 417, 419, 441, 385, 449, 450, 451, 453, 397],
    /**
     * Battle themes, transcribed from `GetBattleBGM` in pokeemerald's pokemon.c.
     *
     * Keyed by `TRAINER_CLASS_*` value. Like the encounter mapping this lives in
     * code rather than a ROM table, so it describes the vanilla engine: a hack
     * that rewrites that function is not covered.
     */
    battleMusic: {
      fallback: { songId: 476, label: 'Trainer battle' },
      byClassId: {
        0x03: { songId: 475, label: 'Team Aqua / Magma' }, // TEAM_AQUA
        0x09: { songId: 475, label: 'Team Aqua / Magma' }, // TEAM_MAGMA
        0x0b: { songId: 475, label: 'Team Aqua / Magma' }, // AQUA_ADMIN
        0x31: { songId: 475, label: 'Team Aqua / Magma' }, // MAGMA_ADMIN
        0x0d: { songId: 483, label: 'Aqua / Magma leader' }, // AQUA_LEADER
        0x35: { songId: 483, label: 'Aqua / Magma leader' }, // MAGMA_LEADER
        0x1f: { songId: 482, label: 'Elite Four' }, // ELITE_FOUR
        0x20: { songId: 477, label: 'Gym Leader' }, // LEADER
        0x26: { songId: 478, label: 'Champion' }, // CHAMPION
        0x32: { songId: 481, label: 'Rival' }, // RIVAL
        0x3a: { songId: 471, label: 'Frontier Brain' }, // SALON_MAIDEN
        0x3b: { songId: 471, label: 'Frontier Brain' }, // DOME_ACE
        0x3c: { songId: 471, label: 'Frontier Brain' }, // PALACE_MAVEN
        0x3d: { songId: 471, label: 'Frontier Brain' }, // ARENA_TYCOON
        0x3e: { songId: 471, label: 'Frontier Brain' }, // FACTORY_HEAD
        0x3f: { songId: 471, label: 'Frontier Brain' }, // PIKE_QUEEN
        0x40: { songId: 471, label: 'Frontier Brain' } // PYRAMID_KING
      },
      // Wally is a rival by class but battles to the ordinary trainer theme.
      nameExceptions: [{ classId: 0x32, name: 'WALLY', songId: 476, label: 'Trainer battle' }]
    },
    moneyTableOffset: 0x0031_aeb8,
    moneyTableMaximumEntries: 128
  },
  typeGraphics: {
    graphicsOffset: 0x00d9_71b0,
    palettesOffset: 0x00d9_7b84,
    typeCount: 18,
    width: 32,
    height: 16,
    frameByteLength: 0x100,
    paletteIndices: [0, 0, 1, 1, 0, 0, 2, 1, 0, 2, 0, 1, 2, 0, 1, 1, 2, 0]
  }
}
