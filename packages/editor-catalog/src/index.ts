import type {
  CrudCapabilities,
  EditorDefinition,
  EditorFieldDefinition,
  EditorListColumn,
  EditorSectionDefinition
} from '@gen3/editor-core'

const fullCrud: CrudCapabilities = {
  create: true,
  read: true,
  update: true,
  delete: true,
  duplicate: true
}

const managedTable: CrudCapabilities = {
  create: true,
  read: true,
  update: true,
  delete: false,
  duplicate: true
}

/** Nothing here is editable yet: the audio stack reads and plays, never writes. */
const readOnlyTable: CrudCapabilities = {
  create: false,
  read: true,
  update: false,
  delete: false,
  duplicate: false
}

const inPlaceUpdateOnly: CrudCapabilities = {
  create: false,
  read: true,
  update: true,
  delete: false,
  duplicate: false
}

function text(
  key: string,
  label: string,
  options: Partial<EditorFieldDefinition> = {}
): EditorFieldDefinition {
  return { key, label, type: 'text', ...options }
}

function integer(key: string, label: string, minimum = 0, maximum = 0xffff): EditorFieldDefinition {
  return { key, label, type: 'integer', minimum, maximum }
}

function select(key: string, label: string, values: readonly string[]): EditorFieldDefinition {
  return {
    key,
    label,
    type: 'select',
    options: values.map((value) => ({ value, label: value }))
  }
}

function reference(
  key: string,
  label: string,
  referenceEditorId?: string,
  bounds: Pick<EditorFieldDefinition, 'minimum' | 'maximum'> = {}
): EditorFieldDefinition {
  return { key, label, type: 'reference', referenceEditorId, ...bounds }
}

function hex(key: string, label: string): EditorFieldDefinition {
  return { key, label, type: 'hex', placeholder: '0x000000' }
}

function image(key: string, label: string): EditorFieldDefinition {
  return { key, label, type: 'image', readOnly: true }
}

function audio(key: string, label: string): EditorFieldDefinition {
  return { key, label, type: 'audio', readOnly: true }
}

function section(
  id: string,
  label: string,
  fields: readonly EditorFieldDefinition[],
  description?: string
): EditorSectionDefinition {
  return { id, label, fields, description }
}

interface EditorBlueprint {
  readonly id: string
  readonly group: string
  readonly label: string
  readonly pluralLabel: string
  readonly description: string
  readonly identityField: string
  readonly sections: readonly EditorSectionDefinition[]
  readonly listColumns?: readonly EditorListColumn[]
  readonly capabilities?: CrudCapabilities
  readonly surface?: EditorDefinition['surface']
  readonly adapterStatus?: EditorDefinition['adapterStatus']
}

function defineEditor(blueprint: EditorBlueprint): EditorDefinition {
  return {
    ...blueprint,
    adapterStatus: blueprint.adapterStatus ?? 'blueprint',
    surface: blueprint.surface ?? 'form',
    capabilities: blueprint.capabilities ?? fullCrud,
    listColumns: blueprint.listColumns ?? [
      { fieldKey: blueprint.identityField, label: blueprint.label }
    ]
  }
}

export const EDITOR_CATALOG: readonly EditorDefinition[] = [
  defineEditor({
    id: 'people',
    group: 'World Events',
    label: 'Person event',
    pluralLabel: 'People',
    description: 'NPC placement, movement, trainer behavior, and script linkage.',
    identityField: 'localId',
    listColumns: [
      { fieldKey: 'localId', label: 'Local ID', width: 76 },
      { fieldKey: 'sprite', label: 'Sprite' },
      { fieldKey: 'script', label: 'Script' }
    ],
    sections: [
      section('identity', 'Identity', [
        integer('localId', 'Local ID', 0, 0xff),
        reference('sprite', 'Object graphics'),
        select('facing', 'Initial facing', ['Down', 'Up', 'Left', 'Right'])
      ]),
      section('placement', 'Placement', [
        integer('x', 'X', 0, 0xffff),
        integer('y', 'Y', 0, 0xffff),
        integer('elevation', 'Elevation', 0, 0xf),
        integer('movementRadiusX', 'Movement radius X', 0, 0xf),
        integer('movementRadiusY', 'Movement radius Y', 0, 0xf)
      ]),
      section('behavior', 'Behavior', [
        reference('movement', 'Movement', 'movements'),
        select('trainerType', 'Trainer type', ['None', 'Normal', 'See all directions']),
        integer('sightRange', 'Sight range', 0, 0xff),
        reference('script', 'Script', 'scripts')
      ])
    ]
  }),
  defineEditor({
    id: 'warps',
    group: 'World Events',
    label: 'Warp',
    pluralLabel: 'Warps',
    description: 'Map transitions and their source and destination event identities.',
    identityField: 'localId',
    sections: [
      section('source', 'Source', [
        integer('localId', 'Local ID', 0, 0xff),
        integer('x', 'X', 0, 0xffff),
        integer('y', 'Y', 0, 0xffff),
        integer('elevation', 'Elevation', 0, 0xf)
      ]),
      section('destination', 'Destination', [
        reference('destinationMap', 'Map'),
        integer('destinationWarp', 'Warp ID', 0, 0xff)
      ])
    ]
  }),
  defineEditor({
    id: 'triggers',
    group: 'World Events',
    label: 'Trigger',
    pluralLabel: 'Triggers',
    description: 'Coordinate events guarded by variables, values, and scripts.',
    identityField: 'localId',
    sections: [
      section('placement', 'Placement', [
        integer('localId', 'Local ID', 0, 0xff),
        integer('x', 'X', 0, 0xffff),
        integer('y', 'Y', 0, 0xffff),
        integer('elevation', 'Elevation', 0, 0xf)
      ]),
      section('condition', 'Condition and action', [
        hex('variable', 'Variable'),
        integer('value', 'Value', 0, 0xffff),
        reference('script', 'Script', 'scripts')
      ])
    ]
  }),
  defineEditor({
    id: 'scripts',
    group: 'Scripts',
    label: 'Script',
    pluralLabel: 'Scripts',
    description: 'Commands, control flow, symbols, references, and compiled location.',
    identityField: 'name',
    listColumns: [
      { fieldKey: 'name', label: 'Name' },
      { fieldKey: 'kind', label: 'Kind', width: 110 },
      { fieldKey: 'address', label: 'Address', width: 110 }
    ],
    sections: [
      section('identity', 'Identity', [
        text('name', 'Name', { required: true }),
        select('kind', 'Kind', ['Person', 'Map', 'Trigger', 'Trainer', 'Utility']),
        hex('address', 'Compiled address')
      ]),
      section('source', 'Source', [
        {
          key: 'source',
          label: 'Script source',
          type: 'multiline',
          required: true,
          description: 'Structured script source.'
        }
      ])
    ]
  }),
  defineEditor({
    id: 'text',
    group: 'Scripts',
    label: 'Text resource',
    pluralLabel: 'Text',
    description: 'Named text blocks with encoding, references, and allocation provenance.',
    identityField: 'label',
    listColumns: [
      { fieldKey: 'label', label: 'Label' },
      { fieldKey: 'encoding', label: 'Encoding', width: 100 },
      { fieldKey: 'address', label: 'Address', width: 110 }
    ],
    sections: [
      section('identity', 'Identity', [
        text('label', 'Label', { required: true }),
        select('encoding', 'Encoding', ['Gen III Western', 'Raw bytes']),
        hex('address', 'Address')
      ]),
      section('content', 'Content', [
        { key: 'value', label: 'Text', type: 'multiline', required: true }
      ])
    ]
  }),
  defineEditor({
    id: 'movements',
    group: 'Scripts',
    label: 'Movement',
    pluralLabel: 'Movements',
    description: 'Reusable movement sequences referenced by scripts and people.',
    identityField: 'name',
    sections: [
      section('identity', 'Identity', [
        text('name', 'Name', { required: true }),
        hex('address', 'Address')
      ]),
      section('steps', 'Steps', [
        {
          key: 'steps',
          label: 'Movement steps',
          type: 'reference-list',
          required: true
        }
      ])
    ]
  }),
  defineEditor({
    id: 'trainers',
    group: 'Battles',
    label: 'Trainer',
    pluralLabel: 'Trainers',
    description: 'Trainer details, party, battle settings, items, AI, and rewards.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    listColumns: [
      { fieldKey: 'name', label: 'Name' },
      { fieldKey: 'class', label: 'Class' },
      { fieldKey: 'partySize', label: 'Party', width: 70 }
    ],
    sections: [
      section('overview', 'Overview', [
        text('trainerOverview', 'Trainer overview', { readOnly: true })
      ]),
      // Every writable field of the record, in one section. The specialized
      // editor takes this section over; these declarations are what it falls
      // back to before an entity is selected, so they stay complete. Nothing
      // writable is listed twice — two sections editing one field would mean
      // two drafts of it, and whichever applied last would win silently.
      section(
        'identity',
        'Identity',
        [
          text('name', 'Name', { required: true, maximumLength: 10 }),
          reference('classId', 'Trainer class', undefined, { minimum: 0, maximum: 0xff }),
          integer('spriteId', 'Portrait ID', 0, 0xff),
          reference('encounterMusicId', 'Encounter music', undefined, {
            minimum: 0,
            maximum: 0x7f
          }),
          integer('genderId', 'Gender', 0, 1),
          hex('aiFlags', 'AI flags'),
          { key: 'doubleBattle', label: 'Double battle', type: 'boolean' },
          reference('item1', 'Battle item 1', 'items', { minimum: 0, maximum: 0xffff }),
          reference('item2', 'Battle item 2', 'items', { minimum: 0, maximum: 0xffff }),
          reference('item3', 'Battle item 3', 'items', { minimum: 0, maximum: 0xffff }),
          reference('item4', 'Battle item 4', 'items', { minimum: 0, maximum: 0xffff })
        ],
        'Name, class, portrait, music, gender, AI, and the four items this trainer ' +
          'uses on itself mid-battle. All fixed-width writes into the row that ' +
          'already exists.'
      ),
      section(
        'party',
        'Party',
        [{ key: 'party', label: 'Party members', type: 'reference-list', required: true }],
        'Add and remove Pokémon, set species, level, IV, held items, and moves. ' +
          'A party changes size, so it is allocated and repointed rather than written ' +
          'in place — it has its own prepare-and-apply review.'
      ),
      // Where the record resolves to and where its party lives. Nothing here is
      // written: `partySize`, `partyFlags`, and `partyPointer` are allocation
      // and layout selectors, which is why they are outside the write policy,
      // and the rest are derived.
      section(
        'record',
        'Record',
        [
          integer('trainerId', 'Trainer ID', 0, 0xffff),
          text('class', 'Resolved class', { readOnly: true }),
          text('gender', 'Resolved gender', { readOnly: true }),
          text('encounterMusic', 'Resolved encounter music', { readOnly: true }),
          text('battleMusic', 'Battle music (from class)', { readOnly: true }),
          image('sprite', 'Front portrait'),
          { key: 'trainerItems', label: 'Battle items', type: 'reference-list', readOnly: true },
          integer('money', 'Reward money', 0, 0xffff),
          integer('partySize', 'Party size', 1, 6),
          text('partyFormat', 'Party record format', { readOnly: true }),
          integer('partyFlags', 'Party flags', 0, 0xff),
          hex('partyPointer', 'Party pointer')
        ],
        'Read-only. The party pointer, size, and format are chosen by the party ' +
          'editor rather than typed here.'
      )
    ]
  }),
  defineEditor({
    id: 'encounters',
    group: 'Battles',
    label: 'Encounter table',
    pluralLabel: 'Encounters',
    description: 'Map encounter rates and weighted species slots by encounter method.',
    identityField: 'map',
    listColumns: [
      { fieldKey: 'map', label: 'Map' },
      { fieldKey: 'method', label: 'Method' },
      { fieldKey: 'rate', label: 'Rate', width: 70 }
    ],
    sections: [
      section('identity', 'Association', [
        reference('map', 'Map'),
        select('method', 'Method', ['Grass', 'Surf', 'Rock Smash', 'Fishing']),
        integer('rate', 'Encounter rate', 0, 0xff)
      ]),
      section('slots', 'Weighted slots', [
        { key: 'slots', label: 'Encounter slots', type: 'reference-list', required: true }
      ])
    ]
  }),
  defineEditor({
    id: 'species',
    group: 'Pokémon',
    label: 'Species',
    pluralLabel: 'Species',
    description:
      'Species stats, abilities, breeding, moves, evolutions, graphics, and Pokédex data.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    listColumns: [
      { fieldKey: 'nationalDex', label: 'Dex', width: 65 },
      { fieldKey: 'name', label: 'Species' },
      { fieldKey: 'type1', label: 'Type 1' },
      { fieldKey: 'type2', label: 'Type 2' }
    ],
    sections: [
      section(
        'overview',
        'Overview',
        [text('overviewDashboard', 'Species overview', { readOnly: true })],
        'The identity, sprite, typing, abilities, stats, and essential balancing values at a glance.'
      ),
      section('identity', 'Identity and typing', [
        integer('speciesId', 'Species ID', 0, 0xffff),
        integer('nationalDex', 'National Dex', 0, 0xffff),
        text('name', 'Name', { required: true, maximumLength: 10 }),
        reference('type1Id', 'Primary type', 'types', { minimum: 0, maximum: 17 }),
        reference('type2Id', 'Secondary type', 'types', { minimum: 0, maximum: 17 }),
        reference('bodyColorId', 'Body color', undefined, { minimum: 0, maximum: 9 }),
        { key: 'noFlip', label: 'Do not flip sprite', type: 'boolean' }
      ]),
      section('stats', 'Base stats', [
        integer('hp', 'HP', 1, 0xff),
        integer('attack', 'Attack', 1, 0xff),
        integer('defense', 'Defense', 1, 0xff),
        integer('speed', 'Speed', 1, 0xff),
        integer('specialAttack', 'Special Attack', 1, 0xff),
        integer('specialDefense', 'Special Defense', 1, 0xff)
      ]),
      section('yields', 'Yields and held items', [
        integer('catchRate', 'Catch rate', 0, 0xff),
        integer('expYield', 'Experience yield', 0, 0xff),
        integer('evYieldHp', 'HP EV yield', 0, 3),
        integer('evYieldAttack', 'Attack EV yield', 0, 3),
        integer('evYieldDefense', 'Defense EV yield', 0, 3),
        integer('evYieldSpeed', 'Speed EV yield', 0, 3),
        integer('evYieldSpecialAttack', 'Special Attack EV yield', 0, 3),
        integer('evYieldSpecialDefense', 'Special Defense EV yield', 0, 3),
        reference('commonItemId', 'Common held item', 'items', { minimum: 0, maximum: 0xffff }),
        reference('rareItemId', 'Rare held item', 'items', { minimum: 0, maximum: 0xffff })
      ]),
      section('biology', 'Abilities, growth, and breeding', [
        reference('ability1Id', 'Ability 1', 'abilities', { minimum: 0, maximum: 0xff }),
        reference('ability2Id', 'Ability 2', 'abilities', { minimum: 0, maximum: 0xff }),
        reference('growthRateId', 'Growth rate', undefined, { minimum: 0, maximum: 5 }),
        integer('genderRatio', 'Gender ratio', 0, 0xff),
        integer('eggCycles', 'Egg cycles', 0, 0xff),
        integer('friendship', 'Base friendship', 0, 0xff),
        reference('eggGroup1Id', 'Egg group 1', undefined, { minimum: 0, maximum: 15 }),
        reference('eggGroup2Id', 'Egg group 2', undefined, { minimum: 0, maximum: 15 }),
        integer('safariZoneFleeRate', 'Safari Zone flee rate', 0, 0xff)
      ]),
      section('evolutions', 'Evolutions', [
        { key: 'evolutionRules', label: 'Evolution slots', type: 'reference-list' }
      ]),
      // Rows only: the card itself is a specialized view
      // (`SpecializedEntityViews.tsx`), the same way `evolutions` and
      // `level-up` are. Mega Evolution, Gigantamax and every other form
      // change are a pokeemerald-expansion feature with no ROM counterpart,
      // so this section reads nothing on a ROM session — the card says so.
      section('forms', 'Forms', []),
      section('level-up', 'Level-up learnset', [
        { key: 'levelUpMoves', label: 'Level and move entries', type: 'reference-list' }
      ]),
      section('compatibility', 'TM, HM, and tutor compatibility', [
        { key: 'machineMoves', label: 'Compatible TM/HM moves', type: 'reference-list' },
        { key: 'tutorMoves', label: 'Compatible tutor moves', type: 'reference-list' }
      ]),
      section('pokedex', 'Pokédex', [
        text('category', 'Category', { maximumLength: 12 }),
        { key: 'description', label: 'Description', type: 'multiline' },
        integer('height', 'Height · decimeters', 0, 0xffff),
        integer('weight', 'Weight · hectograms', 0, 0xffff),
        integer('pokemonScale', 'Pokémon scale', 0, 0xffff),
        integer('pokemonOffset', 'Pokémon offset', 0, 0xffff),
        integer('trainerScale', 'Trainer scale', 0, 0xffff),
        integer('trainerOffset', 'Trainer offset', 0, 0xffff)
      ]),
      section(
        'sprites',
        'Graphics',
        [
          image('frontSprite', 'Front · normal'),
          image('backSprite', 'Back · normal'),
          image('frontShinySprite', 'Front · shiny'),
          image('backShinySprite', 'Back · shiny')
        ],
        '64×64 tiled 4bpp graphics and BGR555 palettes decoded directly from the loaded ROM.'
      ),
      section(
        'cry',
        'Cry',
        [
          audio('cry', 'Cry'),
          audio('cryReversed', 'Cry · reversed'),
          text('crySampleRate', 'Sample rate'),
          text('cryDuration', 'Duration')
        ],
        'Decoded from the ROM’s own cry table. Species with no cry of their own report none.'
      )
    ]
  }),
  defineEditor({
    id: 'evolutions',
    group: 'Pokémon',
    label: 'Evolution',
    pluralLabel: 'Evolutions',
    description: 'Evolution method, parameter, target species, and slot ordering.',
    identityField: 'sourceSpecies',
    surface: 'table',
    capabilities: managedTable,
    sections: [
      section('overview', 'Evolution family', [
        text('evolutionFamily', 'Evolution family', { readOnly: true })
      ]),
      section('rules', 'Raw slots', [
        reference('sourceSpecies', 'Source species', 'species'),
        { key: 'evolutionRules', label: 'Evolution slots', type: 'reference-list' }
      ])
    ]
  }),
  defineEditor({
    id: 'learnsets',
    group: 'Pokémon',
    label: 'Learnset',
    pluralLabel: 'Learnsets',
    description: 'Level-up moves plus machine and tutor compatibility.',
    identityField: 'species',
    capabilities: managedTable,
    sections: [
      section('species', 'Species', [reference('species', 'Species', 'species')]),
      section('level-up', 'Level-up moves', [
        { key: 'levelUpMoves', label: 'Level and move entries', type: 'reference-list' }
      ]),
      section('compatibility', 'Compatibility', [
        { key: 'machineMoves', label: 'TM/HM moves', type: 'reference-list' },
        { key: 'tutorMoves', label: 'Tutor moves', type: 'reference-list' }
      ])
    ]
  }),
  defineEditor({
    id: 'pokedex',
    group: 'Pokémon',
    label: 'Pokédex entry',
    pluralLabel: 'Pokédex',
    description: 'Category, descriptions, measurements, and display scale metadata.',
    identityField: 'species',
    capabilities: managedTable,
    sections: [
      section('identity', 'Entry', [
        reference('species', 'Species', 'species'),
        text('category', 'Category', { maximumLength: 12 }),
        { key: 'description', label: 'Description', type: 'multiline', required: true }
      ]),
      section('measurements', 'Measurements', [
        integer('height', 'Height', 0, 0xffff),
        integer('weight', 'Weight', 0, 0xffff),
        integer('pokemonScale', 'Pokémon scale', 0, 0xffff),
        integer('trainerScale', 'Trainer scale', 0, 0xffff)
      ])
    ]
  }),
  defineEditor({
    id: 'pokemon-assets',
    group: 'Pokémon',
    label: 'Pokémon asset set',
    pluralLabel: 'Sprites and palettes',
    description: 'Front/back sprites, icons, footprints, palettes, and animation references.',
    identityField: 'species',
    capabilities: managedTable,
    sections: [
      section('species', 'Species', [reference('species', 'Species', 'species')]),
      section('graphics', 'Graphics', [
        image('frontSprite', 'Front sprite'),
        image('backSprite', 'Back sprite'),
        image('frontShinySprite', 'Front sprite · shiny'),
        image('backShinySprite', 'Back sprite · shiny'),
        reference('icon', 'Party icon'),
        reference('footprint', 'Footprint')
      ]),
      section('palettes', 'Palettes and animation', [
        reference('normalPalette', 'Normal palette'),
        reference('shinyPalette', 'Shiny palette'),
        reference('animation', 'Animation')
      ])
    ]
  }),
  defineEditor({
    id: 'songs',
    group: 'Audio',
    label: 'Song',
    pluralLabel: 'Songs',
    description:
      'Every slot in the song table: music, sound effects, fanfares, and the reserved entries.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: readOnlyTable,
    listColumns: [
      { fieldKey: 'songId', label: 'ID', width: 70 },
      { fieldKey: 'name', label: 'Song' },
      { fieldKey: 'category', label: 'Kind', width: 120 }
    ],
    sections: [
      section('overview', 'Playback', [
        text('name', 'Name', { readOnly: true }),
        text('symbol', 'Symbol', { readOnly: true }),
        text('category', 'Kind', { readOnly: true })
      ]),
      section('structure', 'Structure', [
        integer('songId', 'Song ID', 0, 0xffff),
        integer('trackCount', 'Tracks', 0, 0xff),
        integer('blockCount', 'Blocks', 0, 0xff),
        integer('priority', 'Priority', 0, 0xff),
        integer('reverb', 'Reverb', 0, 0xff),
        integer('tempo', 'Tempo · BPM', 0, 0xffff),
        integer('noteCount', 'Notes per loop', 0, 0xffff),
        integer('voicesUsed', 'Distinct voices', 0, 0xff),
        text('voicegroup', 'Voicegroup', { readOnly: true }),
        integer('musicPlayer', 'Music player', 0, 0xff)
      ])
    ]
  }),
  defineEditor({
    id: 'cries',
    group: 'Pokémon',
    label: 'Cry',
    pluralLabel: 'Cries',
    description: 'Species cry association, audio data, and playback parameters.',
    identityField: 'cryId',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    sections: [
      section('association', 'Association', [
        reference('species', 'Species', 'species'),
        integer('cryId', 'Cry ID', 0, 0xffff)
      ]),
      section('playback', 'Playback', [
        audio('cry', 'Cry'),
        audio('cryReversed', 'Cry · reversed'),
        text('crySampleRate', 'Sample rate'),
        text('cryDuration', 'Duration')
      ]),
      section('audio', 'Tone and sample', [
        reference('sample', 'Sample'),
        integer('toneType', 'Tone type', 0, 0xff),
        integer('key', 'Key', 0, 0xff),
        integer('sampleLength', 'Sample length', 0, 0xff),
        integer('panSweep', 'Pan / sweep', 0, 0xff),
        integer('attack', 'Attack', 0, 0xff),
        integer('decay', 'Decay', 0, 0xff),
        integer('sustain', 'Sustain', 0, 0xff),
        integer('release', 'Release', 0, 0xff)
      ])
    ]
  }),
  defineEditor({
    id: 'items',
    group: 'Game Data',
    label: 'Item',
    pluralLabel: 'Items',
    description: 'Item identity, descriptions, economy, pocket, held effect, and use behavior.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    listColumns: [
      { fieldKey: 'itemId', label: 'ID', width: 65 },
      { fieldKey: 'name', label: 'Item' },
      { fieldKey: 'pocket', label: 'Pocket' },
      { fieldKey: 'price', label: 'Price', width: 80 }
    ],
    sections: [
      section('overview', 'Overview', [text('itemOverview', 'Item overview', { readOnly: true })]),
      section('identity', 'Identity', [
        integer('itemId', 'Item ID', 0, 0xffff),
        text('name', 'Name', { required: true, maximumLength: 13 }),
        image('icon', 'Icon')
      ]),
      section('description', 'Description', [
        { key: 'description', label: 'Description', type: 'multiline' }
      ]),
      section('inventory', 'Inventory', [
        integer('pocket', 'Pocket', 0, 0xff),
        integer('price', 'Price', 0, 0xffff),
        integer('importance', 'Importance', 0, 0xff),
        integer('registrability', 'Registrability', 0, 0xff),
        integer('itemType', 'Item type', 0, 0xff),
        integer('secondaryId', 'Secondary ID', 0, 0xff)
      ]),
      section('behavior', 'Behavior', [
        integer('holdEffect', 'Held effect', 0, 0xff),
        integer('parameter', 'Effect parameter', 0, 0xff),
        integer('battleUsage', 'Battle usage', 0, 0xff),
        reference('fieldUse', 'Field-use function'),
        reference('battleUse', 'Battle-use function')
      ])
    ]
  }),
  defineEditor({
    id: 'moves',
    group: 'Game Data',
    label: 'Move',
    pluralLabel: 'Moves',
    description: 'Move battle parameters, effect, targeting, description, and animation.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    listColumns: [
      { fieldKey: 'moveId', label: 'ID', width: 65 },
      { fieldKey: 'name', label: 'Move' },
      { fieldKey: 'type', label: 'Type' },
      { fieldKey: 'power', label: 'Power', width: 70 }
    ],
    sections: [
      section('identity', 'Identity', [
        integer('moveId', 'Move ID', 0, 0xffff),
        text('name', 'Name', { required: true, maximumLength: 12 }),
        reference('description', 'Description', 'text'),
        reference('type', 'Type', 'types', { minimum: 0, maximum: 17 })
      ]),
      section('battle', 'Battle parameters', [
        integer('power', 'Power', 0, 0xff),
        integer('accuracy', 'Accuracy', 0, 0xff),
        integer('pp', 'PP', 0, 0xff),
        integer('priority', 'Priority', -7, 7),
        reference('effect', 'Effect', undefined, { minimum: 0, maximum: 0xff }),
        integer('secondaryEffectChance', 'Secondary effect chance', 0, 0xff),
        integer('target', 'Target flags', 0, 0xff),
        integer('flags', 'Move flags', 0, 0xff)
      ]),
      section('presentation', 'Presentation', [reference('animation', 'Animation')])
    ]
  }),
  defineEditor({
    id: 'abilities',
    group: 'Game Data',
    label: 'Ability',
    pluralLabel: 'Abilities',
    description: 'Ability identity, description, and engine behavior association.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    sections: [
      section('identity', 'Identity', [
        integer('abilityId', 'Ability ID', 0, 0xffff),
        text('name', 'Name', { required: true, maximumLength: 12 }),
        reference('description', 'Description', 'text')
      ]),
      section('behavior', 'Behavior', [reference('behavior', 'Behavior symbol')])
    ]
  }),
  defineEditor({
    id: 'types',
    group: 'Game Data',
    label: 'Type',
    pluralLabel: 'Types',
    description:
      'Type identity, Gen III damage class, presentation, and effectiveness relationships.',
    identityField: 'name',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    sections: [
      section('identity', 'Identity', [
        integer('typeId', 'Type ID', 0, 0xff),
        text('name', 'Name', { required: true, maximumLength: 6 }),
        select('damageClass', 'Gen III damage class', ['Physical', 'Special'])
      ]),
      section('effectiveness', 'Effectiveness', [
        { key: 'matchups', label: 'Type matchups', type: 'reference-list' }
      ]),
      section('presentation', 'Presentation', [
        image('icon', 'Summary-screen graphic'),
        reference('palette', 'Palette')
      ])
    ]
  }),
  defineEditor({
    id: 'trades',
    group: 'Game Data',
    label: 'In-game trade',
    pluralLabel: 'Trades',
    description: 'Requested and offered species plus the received Pokémon metadata.',
    identityField: 'nickname',
    adapterStatus: 'live',
    capabilities: inPlaceUpdateOnly,
    sections: [
      section('exchange', 'Exchange', [
        reference('requestedSpecies', 'Requested species', 'species', {
          minimum: 0,
          maximum: 0xffff
        }),
        reference('offeredSpecies', 'Offered species', 'species', {
          minimum: 0,
          maximum: 0xffff
        }),
        text('nickname', 'Nickname', { required: true, maximumLength: 10 }),
        reference('heldItem', 'Held item', 'items', { minimum: 0, maximum: 0xffff })
      ]),
      section('ownership', 'Ownership', [
        text('otName', 'OT name', { required: true, maximumLength: 7 }),
        integer('otId', 'OT ID', 0, 0xffffffff),
        integer('otGender', 'OT gender', 0, 1),
        integer('abilitySlot', 'Ability slot', 0, 1),
        integer('personality', 'Personality', 0, 0xffffffff),
        integer('mailNumber', 'Mail number', -1, 0x7f),
        integer('sheen', 'Sheen', 0, 0xff)
      ]),
      section('stats', 'Individual values', [
        integer('hpIv', 'HP IV', 0, 31),
        integer('attackIv', 'Attack IV', 0, 31),
        integer('defenseIv', 'Defense IV', 0, 31),
        integer('speedIv', 'Speed IV', 0, 31),
        integer('specialAttackIv', 'Special Attack IV', 0, 31),
        integer('specialDefenseIv', 'Special Defense IV', 0, 31)
      ]),
      section('contest', 'Contest conditions', [
        integer('cool', 'Cool', 0, 0xff),
        integer('beauty', 'Beauty', 0, 0xff),
        integer('cute', 'Cute', 0, 0xff),
        integer('smart', 'Smart', 0, 0xff),
        integer('tough', 'Tough', 0, 0xff)
      ])
    ]
  }),
  defineEditor({
    id: 'migration-jobs',
    group: 'System',
    label: 'Migration job',
    pluralLabel: 'ROM migrations',
    description: 'Copy related game data between ROMs.',
    identityField: 'name',
    surface: 'specialized',
    listColumns: [
      { fieldKey: 'name', label: 'Migration' },
      { fieldKey: 'domain', label: 'Domain' },
      { fieldKey: 'status', label: 'Status' }
    ],
    sections: [
      section('identity', 'Migration', [
        text('name', 'Name', { required: true }),
        select('domain', 'Domain', [
          'Species',
          'Movesets',
          'Evolutions',
          'Wild encounters',
          'Trades',
          'Sprites and palettes'
        ]),
        select('status', 'Status', ['Draft', 'Compared', 'Ready', 'Applied'])
      ]),
      section('roms', 'Source and target', [
        text('sourceRom', 'Source ROM', { required: true }),
        text('targetRom', 'Target ROM', { required: true }),
        integer('startingIndex', 'Starting index', 0, 0xffff),
        select('resolution', 'Conflict resolution', [
          'Require exact semantic match',
          'Use explicit mapping',
          'Allocate missing records'
        ])
      ]),
      section('mapping', 'Semantic mapping', [
        { key: 'mappings', label: 'Source → target mappings', type: 'reference-list' },
        { key: 'diagnostics', label: 'Comparison diagnostics', type: 'multiline' }
      ])
    ]
  }),
  defineEditor({
    id: 'rom-regions',
    group: 'System',
    label: 'ROM region',
    pluralLabel: 'Raw ROM regions',
    description: 'Inspect and edit a bounded range of ROM bytes.',
    identityField: 'label',
    surface: 'specialized',
    sections: [
      section('range', 'Bounded range', [
        text('label', 'Label', { required: true }),
        hex('start', 'Start offset'),
        integer('length', 'Length', 1, 0x100000),
        select('displayMode', 'Display mode', ['Hex + ASCII', 'Hex', 'Gen III text', 'Pointers'])
      ]),
      section('data', 'Bytes', [
        { key: 'bytes', label: 'Hex bytes', type: 'multiline', required: true },
        { key: 'annotations', label: 'Symbols and references', type: 'reference-list' }
      ])
    ]
  }),
  defineEditor({
    id: 'symbols',
    group: 'System',
    label: 'Symbol',
    pluralLabel: 'Symbols',
    description: 'Named addresses and their provenance, kind, and confidence.',
    identityField: 'name',
    surface: 'table',
    capabilities: managedTable,
    sections: [
      section('symbol', 'Symbol', [
        text('name', 'Name', { required: true }),
        hex('address', 'Address'),
        select('kind', 'Kind', ['Data', 'Code', 'Pointer', 'Table', 'Text', 'Unknown']),
        text('source', 'Source'),
        select('confidence', 'Confidence', ['Verified', 'Corroborated', 'Unverified', 'Disputed'])
      ])
    ]
  }),
  defineEditor({
    id: 'allocations',
    group: 'System',
    label: 'Allocation',
    pluralLabel: 'Allocations',
    description: 'Known occupied, reserved, relocated, and free ROM regions.',
    identityField: 'label',
    surface: 'table',
    sections: [
      section('range', 'Range', [
        text('label', 'Label', { required: true }),
        hex('start', 'Start'),
        integer('length', 'Length', 1, 0xffffffff),
        integer('alignment', 'Alignment', 1, 0x1000)
      ]),
      section('ownership', 'Ownership', [
        select('status', 'Status', ['Occupied', 'Reserved', 'Relocated', 'Free']),
        text('owner', 'Owner'),
        text('purpose', 'Purpose')
      ])
    ]
  })
]

export function findEditorDefinition(id: string): EditorDefinition | undefined {
  return EDITOR_CATALOG.find((definition) => definition.id === id)
}

export function groupEditorDefinitions(): ReadonlyMap<string, readonly EditorDefinition[]> {
  const groups = new Map<string, EditorDefinition[]>()
  for (const definition of EDITOR_CATALOG) {
    const group = groups.get(definition.group) ?? []
    group.push(definition)
    groups.set(definition.group, group)
  }
  return groups
}
