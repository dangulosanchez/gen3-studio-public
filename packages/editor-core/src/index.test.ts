import { describe, expect, it } from 'vitest'
import type { EditorDefinition, EditorEntity } from './index'
import {
  buildDeleteCommand,
  buildDuplicateCommand,
  buildSaveCommand,
  createEditorDraft,
  getDirtyFieldKeys,
  InvalidEditorDraftError,
  resetEditorDraft,
  UnsupportedEditorMutationError,
  updateDraftField,
  validateEditorDraft
} from './index'

const definition: EditorDefinition = {
  id: 'items',
  group: 'Content',
  label: 'Item',
  pluralLabel: 'Items',
  description: 'Fixture item editor',
  surface: 'form',
  adapterStatus: 'blueprint',
  identityField: 'name',
  capabilities: { create: true, read: true, update: true, delete: true, duplicate: true },
  listColumns: [
    { fieldKey: 'name', label: 'Name' },
    { fieldKey: 'price', label: 'Price' }
  ],
  sections: [
    {
      id: 'identity',
      label: 'Identity',
      fields: [
        { key: 'name', label: 'Name', type: 'text', required: true, maximumLength: 12 },
        { key: 'price', label: 'Price', type: 'integer', minimum: 0, maximum: 999_999 },
        { key: 'keyItem', label: 'Key item', type: 'boolean' }
      ]
    }
  ]
}

const entity: EditorEntity = {
  id: 'item:13',
  revision: 'sha256:fixture',
  values: { name: 'Potion', price: 300, keyItem: false }
}

describe('editor drafts', () => {
  it('tracks only semantic field changes and can reset them', () => {
    const draft = updateDraftField(createEditorDraft(definition, entity), 'price', 350)

    expect(getDirtyFieldKeys(draft)).toEqual(['price'])
    expect(buildSaveCommand(definition, draft)).toEqual({
      kind: 'update',
      editorId: 'items',
      entityId: 'item:13',
      baseRevision: 'sha256:fixture',
      changes: { price: { before: 300, after: 350 } }
    })
    expect(getDirtyFieldKeys(resetEditorDraft(draft))).toEqual([])
  })

  it('validates required, length, and numeric range constraints', () => {
    let draft = createEditorDraft(definition)
    draft = updateDraftField(draft, 'name', 'An item name that is too long')
    draft = updateDraftField(draft, 'price', -1)

    expect(validateEditorDraft(definition, draft)).toEqual([
      { fieldKey: 'name', message: 'Name must be 12 characters or fewer' },
      { fieldKey: 'price', message: 'Price must be at least 0' }
    ])
  })

  it('refuses to create a command from an invalid draft', () => {
    expect(() => buildSaveCommand(definition, createEditorDraft(definition))).toThrow(
      InvalidEditorDraftError
    )
  })

  it('produces the same command vocabulary for editor and workflow mutations', () => {
    expect(buildDuplicateCommand(definition, entity, { name: 'Super Potion' })).toEqual({
      kind: 'duplicate',
      editorId: 'items',
      sourceEntityId: 'item:13',
      sourceRevision: 'sha256:fixture',
      overrides: { name: 'Super Potion' }
    })
    expect(buildDeleteCommand(definition, entity)).toEqual({
      kind: 'delete',
      editorId: 'items',
      entityId: 'item:13',
      baseRevision: 'sha256:fixture'
    })
  })

  it('enforces editor capabilities for workflow commands as well as UI actions', () => {
    const readOnlyDefinition: EditorDefinition = {
      ...definition,
      capabilities: { ...definition.capabilities, delete: false }
    }

    expect(() => buildDeleteCommand(readOnlyDefinition, entity)).toThrow(
      UnsupportedEditorMutationError
    )
  })
})
