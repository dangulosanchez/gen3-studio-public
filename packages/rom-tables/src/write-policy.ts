import type { EntityTableDefinition, TableFieldDefinition } from './index'

export interface InPlaceWriteFieldPolicy {
  /** Field exposed by the editor contract. */
  readonly fieldKey: string
  /** Underlying declarative table field. Defaults to `fieldKey`. */
  readonly tableFieldKey?: string
  readonly minimum?: number
  readonly maximum?: number
}

const direct = (...fieldKeys: readonly string[]): readonly InPlaceWriteFieldPolicy[] =>
  fieldKeys.map((fieldKey) => ({ fieldKey }))

const bounded = (
  fieldKey: string,
  minimum: number,
  maximum: number,
  tableFieldKey?: string
): InPlaceWriteFieldPolicy => ({ fieldKey, tableFieldKey, minimum, maximum })

/**
 * Operations whose encoded byte width never changes.
 *
 * This is an eligibility inventory, not write authorization. The main process
 * still requires a resolved table, unanimous pointer anchors, entity and field
 * preconditions, and a decode-after-write round trip for the open ROM.
 * Pointer values, allocation sizes, and record-layout selectors are omitted
 * even when they happen to occupy a fixed-width integer field.
 */
const IN_PLACE_WRITE_POLICIES: Readonly<Record<string, readonly InPlaceWriteFieldPolicy[]>> = {
  species: [
    ...direct(
      'name',
      'catchRate',
      'expYield',
      'genderRatio',
      'eggCycles',
      'friendship',
      'safariZoneFleeRate'
    ),
    ...['hp', 'attack', 'defense', 'speed', 'specialAttack', 'specialDefense'].map((fieldKey) =>
      bounded(fieldKey, 1, 0xff)
    ),
    ...[
      'evYieldHp',
      'evYieldAttack',
      'evYieldDefense',
      'evYieldSpeed',
      'evYieldSpecialAttack',
      'evYieldSpecialDefense'
    ].map((fieldKey) => bounded(fieldKey, 0, 3)),
    bounded('noFlip', 0, 1),
    bounded('type1Id', 0, 17, 'type1'),
    bounded('type2Id', 0, 17, 'type2'),
    { fieldKey: 'commonItemId', tableFieldKey: 'commonItem' },
    { fieldKey: 'rareItemId', tableFieldKey: 'rareItem' },
    bounded('growthRateId', 0, 5, 'growthRate'),
    bounded('eggGroup1Id', 0, 15, 'eggGroup1'),
    bounded('eggGroup2Id', 0, 15, 'eggGroup2'),
    { fieldKey: 'ability1Id', tableFieldKey: 'ability1' },
    { fieldKey: 'ability2Id', tableFieldKey: 'ability2' },
    bounded('bodyColorId', 0, 9, 'bodyColor')
  ],
  types: direct('name'),
  abilities: direct('name'),
  moves: [
    ...direct(
      'name',
      'effect',
      'power',
      'accuracy',
      'pp',
      'secondaryEffectChance',
      'target',
      'flags'
    ),
    bounded('type', 0, 17),
    bounded('priority', -7, 7)
  ],
  items: direct(
    'name',
    'price',
    'holdEffect',
    'parameter',
    'importance',
    'registrability',
    'pocket',
    'itemType',
    'battleUsage',
    'secondaryId'
  ),
  trainers: [
    ...direct(
      'name',
      'classId',
      'encounterMusicId',
      'spriteId',
      'item1',
      'item2',
      'item3',
      'item4',
      'aiFlags'
    ),
    bounded('genderId', 0, 1),
    bounded('doubleBattle', 0, 1)
  ],
  trades: [
    ...direct(
      'nickname',
      'offeredSpecies',
      'otId',
      'cool',
      'beauty',
      'cute',
      'smart',
      'tough',
      'personality',
      'heldItem',
      'otName',
      'sheen',
      'requestedSpecies'
    ),
    ...['hpIv', 'attackIv', 'defenseIv', 'speedIv', 'specialAttackIv', 'specialDefenseIv'].map(
      (fieldKey) => bounded(fieldKey, 0, 31)
    ),
    bounded('abilitySlot', 0, 1),
    bounded('otGender', 0, 1),
    bounded('mailNumber', -1, 0x7f)
  ],
  cries: direct('toneType', 'key', 'panSweep', 'attack', 'decay', 'sustain', 'release')
}

export function inPlaceWritePoliciesFor(
  definition: EntityTableDefinition
): readonly InPlaceWriteFieldPolicy[] {
  const fields = new Map(definition.fields.map((field) => [field.key, field]))
  return (IN_PLACE_WRITE_POLICIES[definition.editorId] ?? []).filter((policy) => {
    const field = fields.get(policy.tableFieldKey ?? policy.fieldKey)
    return field !== undefined && field.kind !== 'index'
  })
}

export function tableFieldForWritePolicy(
  definition: EntityTableDefinition,
  policy: InPlaceWriteFieldPolicy
): Exclude<TableFieldDefinition, { readonly kind: 'index' }> {
  const fieldKey = policy.tableFieldKey ?? policy.fieldKey
  const field = definition.fields.find((candidate) => candidate.key === fieldKey)
  if (!field || field.kind === 'index') {
    throw new Error(`Write policy field ${fieldKey} is not encoded by ${definition.editorId}`)
  }
  return field
}
