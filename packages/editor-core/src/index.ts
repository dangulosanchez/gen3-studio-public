export type EditorValue = string | number | boolean | null | readonly string[]

export type EditorFieldType =
  | 'text'
  | 'multiline'
  | 'integer'
  | 'boolean'
  | 'select'
  | 'reference'
  | 'reference-list'
  | 'hex'
  | 'image'
  | 'audio'

export interface EditorOption {
  readonly value: string | number
  readonly label: string
}

export interface EditorFieldDefinition {
  readonly key: string
  readonly label: string
  readonly type: EditorFieldType
  readonly description?: string
  readonly placeholder?: string
  readonly required?: boolean
  readonly readOnly?: boolean
  readonly minimum?: number
  readonly maximum?: number
  readonly maximumLength?: number
  readonly defaultValue?: EditorValue
  readonly options?: readonly EditorOption[]
  readonly referenceEditorId?: string
}

export interface EditorSectionDefinition {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly fields: readonly EditorFieldDefinition[]
}

export interface EditorListColumn {
  readonly fieldKey: string
  readonly label: string
  readonly width?: number
}

export interface CrudCapabilities {
  readonly create: boolean
  readonly read: boolean
  readonly update: boolean
  readonly delete: boolean
  readonly duplicate: boolean
}

export type EditorSurface = 'form' | 'table' | 'specialized'
export type AdapterStatus = 'blueprint' | 'adapter-ready' | 'live'

export interface EditorDefinition {
  readonly id: string
  readonly group: string
  readonly label: string
  readonly pluralLabel: string
  readonly description: string
  readonly surface: EditorSurface
  readonly adapterStatus: AdapterStatus
  readonly identityField: string
  readonly capabilities: CrudCapabilities
  readonly listColumns: readonly EditorListColumn[]
  readonly sections: readonly EditorSectionDefinition[]
}

export interface EditorEntity {
  readonly id: string
  readonly revision: string
  readonly values: Readonly<Record<string, EditorValue>>
}

export interface EditorEntitySummary {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly badges?: readonly string[]
  /**
   * The game's own number for this entry, when the id does not carry it.
   *
   * A ROM reader's id is `editorId:index`, and a picker that needs a species
   * or item number can read it off the string. A project's id names the
   * constant instead -- `items:ITEM_POTION` -- and its position in items.h
   * is not its value (Potion is declared 30th and is 28). The reader that
   * resolves the constant states the number here; a picker prefers it.
   */
  readonly numericId?: number
}

export interface EntityQuery {
  readonly search: string
  readonly offset: number
  readonly limit: number
}

export interface EntityPage {
  readonly items: readonly EditorEntitySummary[]
  readonly total: number
}

export interface EditorDraft {
  readonly mode: 'create' | 'edit'
  readonly entityId: string | null
  readonly baseRevision: string | null
  readonly originalValues: Readonly<Record<string, EditorValue>>
  readonly values: Readonly<Record<string, EditorValue>>
}

export interface FieldValidationError {
  readonly fieldKey: string
  readonly message: string
}

export interface FieldChange {
  readonly before: EditorValue
  readonly after: EditorValue
}

export interface CreateEntityCommand {
  readonly kind: 'create'
  readonly editorId: string
  readonly values: Readonly<Record<string, EditorValue>>
}

export interface UpdateEntityCommand {
  readonly kind: 'update'
  readonly editorId: string
  readonly entityId: string
  readonly baseRevision: string
  readonly changes: Readonly<Record<string, FieldChange>>
}

export interface DuplicateEntityCommand {
  readonly kind: 'duplicate'
  readonly editorId: string
  readonly sourceEntityId: string
  readonly sourceRevision: string
  readonly overrides: Readonly<Record<string, EditorValue>>
}

export interface DeleteEntityCommand {
  readonly kind: 'delete'
  readonly editorId: string
  readonly entityId: string
  readonly baseRevision: string
}

export type CrudCommand =
  CreateEntityCommand | UpdateEntityCommand | DuplicateEntityCommand | DeleteEntityCommand

export class InvalidEditorDraftError extends Error {
  readonly errors: readonly FieldValidationError[]

  constructor(errors: readonly FieldValidationError[]) {
    super('The editor draft contains validation errors')
    this.name = 'InvalidEditorDraftError'
    this.errors = errors
  }
}

export class UnsupportedEditorMutationError extends Error {
  constructor(editorId: string, mutation: keyof CrudCapabilities) {
    super(`Editor ${editorId} does not support ${mutation}`)
    this.name = 'UnsupportedEditorMutationError'
  }
}

export function createEditorDraft(
  definition: EditorDefinition,
  entity?: EditorEntity
): EditorDraft {
  if (entity) {
    return {
      mode: 'edit',
      entityId: entity.id,
      baseRevision: entity.revision,
      originalValues: cloneValues(entity.values),
      values: cloneValues(entity.values)
    }
  }

  const values = Object.fromEntries(
    getEditorFields(definition).map((field) => [field.key, cloneValue(defaultValueFor(field))])
  )

  return {
    mode: 'create',
    entityId: null,
    baseRevision: null,
    originalValues: cloneValues(values),
    values
  }
}

export function updateDraftField(
  draft: EditorDraft,
  fieldKey: string,
  value: EditorValue
): EditorDraft {
  return {
    ...draft,
    values: {
      ...draft.values,
      [fieldKey]: cloneValue(value)
    }
  }
}

export function resetEditorDraft(draft: EditorDraft): EditorDraft {
  return {
    ...draft,
    values: cloneValues(draft.originalValues)
  }
}

export function getDirtyFieldKeys(draft: EditorDraft): readonly string[] {
  const keys = new Set([...Object.keys(draft.originalValues), ...Object.keys(draft.values)])
  return [...keys].filter(
    (key) => !editorValuesEqual(draft.originalValues[key] ?? null, draft.values[key] ?? null)
  )
}

export function isEditorDraftDirty(draft: EditorDraft): boolean {
  return draft.mode === 'create' || getDirtyFieldKeys(draft).length > 0
}

export function validateEditorDraft(
  definition: EditorDefinition,
  draft: EditorDraft
): readonly FieldValidationError[] {
  const errors: FieldValidationError[] = []

  for (const field of getEditorFields(definition)) {
    const value = draft.values[field.key] ?? null

    // A value the draft did not touch is the document's own and needs no
    // permission to stay. A project states some integer fields as expressions
    // -- `PERCENT_FEMALE(12.5)` -- which the reader hands through as text and
    // refuses to edit; validating those as integers blocked every edit to any
    // other field of the same entry. A new entry has no document behind it,
    // so there every field is checked.
    if (
      draft.mode !== 'create' &&
      editorValuesEqual(draft.originalValues[field.key] ?? null, value)
    ) {
      continue
    }

    if (field.required && isEmpty(value)) {
      errors.push({ fieldKey: field.key, message: `${field.label} is required` })
      continue
    }

    if (isEmpty(value)) continue

    if (field.type === 'integer' && (!Number.isSafeInteger(value) || typeof value !== 'number')) {
      errors.push({ fieldKey: field.key, message: `${field.label} must be an integer` })
      continue
    }

    if (typeof value === 'number') {
      if (field.minimum !== undefined && value < field.minimum) {
        errors.push({
          fieldKey: field.key,
          message: `${field.label} must be at least ${field.minimum}`
        })
      }
      if (field.maximum !== undefined && value > field.maximum) {
        errors.push({
          fieldKey: field.key,
          message: `${field.label} must be at most ${field.maximum}`
        })
      }
    }

    if (
      typeof value === 'string' &&
      field.maximumLength !== undefined &&
      value.length > field.maximumLength
    ) {
      errors.push({
        fieldKey: field.key,
        message: `${field.label} must be ${field.maximumLength} characters or fewer`
      })
    }

    if (
      field.type === 'hex' &&
      !(
        (typeof value === 'string' && /^(?:0x)?[0-9a-f]+$/iu.test(value)) ||
        (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      )
    ) {
      errors.push({ fieldKey: field.key, message: `${field.label} must be hexadecimal` })
    }

    if (field.type === 'select' && field.options) {
      const allowed = field.options.some((option) => option.value === value)
      if (!allowed) errors.push({ fieldKey: field.key, message: `${field.label} is not valid` })
    }
  }

  return errors
}

export function buildSaveCommand(
  definition: EditorDefinition,
  draft: EditorDraft
): CreateEntityCommand | UpdateEntityCommand | null {
  const errors = validateEditorDraft(definition, draft)
  if (errors.length > 0) throw new InvalidEditorDraftError(errors)

  if (draft.mode === 'create') {
    assertCapability(definition, 'create')
    return {
      kind: 'create',
      editorId: definition.id,
      values: cloneValues(draft.values)
    }
  }

  if (!draft.entityId || !draft.baseRevision) {
    throw new Error('An edit draft must retain its entity identity and base revision')
  }

  assertCapability(definition, 'update')

  const changes = Object.fromEntries(
    getDirtyFieldKeys(draft).map((fieldKey) => [
      fieldKey,
      {
        before: cloneValue(draft.originalValues[fieldKey] ?? null),
        after: cloneValue(draft.values[fieldKey] ?? null)
      }
    ])
  )

  if (Object.keys(changes).length === 0) return null

  return {
    kind: 'update',
    editorId: definition.id,
    entityId: draft.entityId,
    baseRevision: draft.baseRevision,
    changes
  }
}

export function buildDuplicateCommand(
  definition: EditorDefinition,
  entity: EditorEntity,
  overrides: Readonly<Record<string, EditorValue>> = {}
): DuplicateEntityCommand {
  assertCapability(definition, 'duplicate')
  return {
    kind: 'duplicate',
    editorId: definition.id,
    sourceEntityId: entity.id,
    sourceRevision: entity.revision,
    overrides: cloneValues(overrides)
  }
}

export function buildDeleteCommand(
  definition: EditorDefinition,
  entity: EditorEntity
): DeleteEntityCommand {
  assertCapability(definition, 'delete')
  return {
    kind: 'delete',
    editorId: definition.id,
    entityId: entity.id,
    baseRevision: entity.revision
  }
}

export function getEditorFields(definition: EditorDefinition): readonly EditorFieldDefinition[] {
  return definition.sections.flatMap((section) => section.fields)
}

function defaultValueFor(field: EditorFieldDefinition): EditorValue {
  if (field.defaultValue !== undefined) return field.defaultValue
  if (field.type === 'boolean') return false
  if (field.type === 'integer') return 0
  if (field.type === 'reference-list') return []
  return ''
}

function assertCapability(definition: EditorDefinition, mutation: keyof CrudCapabilities): void {
  if (!definition.capabilities[mutation]) {
    throw new UnsupportedEditorMutationError(definition.id, mutation)
  }
}

function isEmpty(value: EditorValue): boolean {
  return (
    value === null ||
    (typeof value === 'string' && value.trim().length === 0) ||
    (Array.isArray(value) && value.length === 0)
  )
}

function editorValuesEqual(left: EditorValue, right: EditorValue): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }
  return left === right
}

function cloneValue(value: EditorValue): EditorValue {
  return Array.isArray(value) ? [...value] : value
}

function cloneValues(
  values: Readonly<Record<string, EditorValue>>
): Readonly<Record<string, EditorValue>> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, cloneValue(value)]))
}
