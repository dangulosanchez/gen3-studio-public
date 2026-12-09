import { describe, expect, it } from 'vitest'
import { getEditorFields } from '@gen3/editor-core'
import { EDITOR_CATALOG, findEditorDefinition, groupEditorDefinitions } from './index'

describe('editor catalog', () => {
  it('assigns every editor and field a stable unique identifier', () => {
    expect(new Set(EDITOR_CATALOG.map((editor) => editor.id)).size).toBe(EDITOR_CATALOG.length)

    for (const editor of EDITOR_CATALOG) {
      const fieldKeys = getEditorFields(editor).map((field) => field.key)
      expect(new Set(fieldKeys).size, editor.id).toBe(fieldKeys.length)
      expect(fieldKeys, editor.id).toContain(editor.identityField)
    }
  })

  it('resolves every declared editor relationship within the catalog', () => {
    const declaredReferences = EDITOR_CATALOG.flatMap((editor) =>
      getEditorFields(editor)
        .map((field) => field.referenceEditorId)
        .filter((id): id is string => Boolean(id))
    )

    for (const editorId of declaredReferences) {
      expect(findEditorDefinition(editorId), editorId).toBeDefined()
    }
  })

  it('provides the major editor families needed by reusable workflows', () => {
    expect([...groupEditorDefinitions().keys()]).toEqual([
      'World Events',
      'Scripts',
      'Battles',
      'Pokémon',
      'Audio',
      'Game Data',
      'System'
    ])
    expect(EDITOR_CATALOG).toHaveLength(24)
  })

  it('advertises update-only capabilities for the live in-place table editors', () => {
    for (const editorId of [
      'species',
      'trainers',
      'cries',
      'items',
      'moves',
      'abilities',
      'types',
      'trades'
    ]) {
      expect(findEditorDefinition(editorId)).toMatchObject({
        adapterStatus: 'live',
        capabilities: {
          create: false,
          read: true,
          update: true,
          delete: false,
          duplicate: false
        }
      })
    }
  })
})
