import { BgEventKind } from './events'
import type { BgEvent, CoordEvent, ObjectEventTemplate, WarpEvent } from './events'
import { prepareRecordWrites, type FieldDefinition } from './record-write'

export type EventFieldDefinition = FieldDefinition

/**
 * Fields that can be written without moving anything.
 *
 * Pointers are deliberately absent. A script address is a reference, and
 * repointing one belongs to the reference graph rather than to a field edit.
 * The background event kind is absent for the same reason in reverse: it
 * selects how the following four bytes are interpreted, so changing it
 * reinterprets data rather than editing it.
 */
export const OBJECT_EVENT_FIELDS: readonly EventFieldDefinition[] = [
  {
    key: 'localId',
    label: 'Local ID',
    offset: 0,
    encoding: 'u8',
    minimum: 1,
    maximum: 0xff,
    note: 'Scripts address this object by its local ID.'
  },
  { key: 'graphicsId', label: 'Graphics', offset: 1, encoding: 'u8', minimum: 0, maximum: 0xff },
  { key: 'x', label: 'X', offset: 4, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'y', label: 'Y', offset: 6, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'elevation', label: 'Elevation', offset: 8, encoding: 'u8', minimum: 0, maximum: 15 },
  { key: 'movementType', label: 'Movement', offset: 9, encoding: 'u8', minimum: 0, maximum: 0xff },
  {
    key: 'movementRangeX',
    label: 'Range X',
    offset: 10,
    encoding: 'nibbleLow',
    minimum: 0,
    maximum: 15
  },
  {
    key: 'movementRangeY',
    label: 'Range Y',
    offset: 10,
    encoding: 'nibbleHigh',
    minimum: 0,
    maximum: 15
  },
  {
    key: 'trainerType',
    label: 'Trainer type',
    offset: 12,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff
  },
  {
    key: 'trainerRangeOrBerryTreeId',
    label: 'Sight range / berry tree',
    offset: 14,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff
  },
  {
    key: 'flagId',
    label: 'Visibility flag',
    offset: 20,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff,
    note: 'Zero means the object is always shown.'
  }
]

export const WARP_EVENT_FIELDS: readonly EventFieldDefinition[] = [
  { key: 'x', label: 'X', offset: 0, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'y', label: 'Y', offset: 2, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'elevation', label: 'Elevation', offset: 4, encoding: 'u8', minimum: 0, maximum: 15 },
  {
    key: 'destinationWarpId',
    label: 'Destination warp',
    offset: 5,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff
  },
  {
    key: 'destinationNumber',
    label: 'Destination map',
    offset: 6,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff
  },
  {
    key: 'destinationGroup',
    label: 'Destination group',
    offset: 7,
    encoding: 'u8',
    minimum: 0,
    maximum: 0xff
  }
]

export const COORD_EVENT_FIELDS: readonly EventFieldDefinition[] = [
  { key: 'x', label: 'X', offset: 0, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'y', label: 'Y', offset: 2, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'elevation', label: 'Elevation', offset: 4, encoding: 'u8', minimum: 0, maximum: 15 },
  {
    key: 'triggerVariable',
    label: 'Variable',
    offset: 6,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff
  },
  {
    key: 'comparisonValue',
    label: 'Equals',
    offset: 8,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff
  }
]

/**
 * A weather trigger: a coord event with no script.
 *
 * `coord_weather_event` stores the weather where a trigger keeps its variable
 * and leaves the script null, and the engine reads it that way: a null script
 * means "set this weather", never "run nothing". The value is a
 * `COORD_EVENT_WEATHER_*` id — its own numbering, not the map header's.
 */
export const COORD_WEATHER_EVENT_FIELDS: readonly EventFieldDefinition[] = [
  ...COORD_EVENT_FIELDS.slice(0, 3),
  {
    key: 'coordWeather',
    label: 'Weather',
    offset: 6,
    encoding: 'u16',
    minimum: 0,
    maximum: 0xffff
  }
]

const BG_COMMON_FIELDS: readonly EventFieldDefinition[] = [
  { key: 'x', label: 'X', offset: 0, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'y', label: 'Y', offset: 2, encoding: 's16', minimum: 0, maximum: 0x7fff },
  { key: 'elevation', label: 'Elevation', offset: 4, encoding: 'u8', minimum: 0, maximum: 15 }
]

/**
 * Background event fields depend on the kind byte.
 *
 * A script event's payload is a pointer and so is not editable here; a hidden
 * item's is two numbers and a secret base's is one.
 */
export function bgEventFields(kind: number): readonly EventFieldDefinition[] {
  if (kind === BgEventKind.HiddenItem) {
    return [
      ...BG_COMMON_FIELDS,
      { key: 'itemId', label: 'Item', offset: 8, encoding: 'u16', minimum: 0, maximum: 0xffff },
      {
        key: 'hiddenItemId',
        label: 'Hidden item ID',
        offset: 10,
        encoding: 'u16',
        minimum: 0,
        maximum: 0xffff
      }
    ]
  }
  if (kind === BgEventKind.SecretBase) {
    return [
      ...BG_COMMON_FIELDS,
      {
        key: 'secretBaseId',
        label: 'Secret base',
        offset: 8,
        encoding: 'u32',
        minimum: 0,
        maximum: 0xffffffff
      }
    ]
  }
  return BG_COMMON_FIELDS
}

export type EditableEvent = ObjectEventTemplate | WarpEvent | CoordEvent | BgEvent

/** Events are fixed-width records, so they use the shared preparer. */
export const prepareEventWrites = prepareRecordWrites

export type EventFieldChange = { readonly field: FieldDefinition; readonly value: number }
