import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  EditorAvailability,
  EditorEntityResult,
  EntityPageResult,
  StudioApi
} from '@gen3/contracts'
import type {
  EditorDefinition,
  EditorDraft,
  EditorFieldDefinition,
  EditorSectionDefinition,
  EditorValue
} from '@gen3/editor-core'
import {
  buildSaveCommand,
  createEditorDraft,
  getDirtyFieldKeys,
  InvalidEditorDraftError,
  resetEditorDraft,
  updateDraftField
} from '@gen3/editor-core'
import { SpecializedEntityView } from './SpecializedEntityViews'
import { RomAudioPlayer } from '@renderer/audio/RomAudioPlayer'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { useRevealWhenSelected } from '../shell/reveal'

interface CrudEditorWorkspaceProps {
  readonly definition: EditorDefinition
  readonly documentVersion: number
  readonly hasRom: boolean
  readonly hasUnsavedChanges: boolean
  /** Seeds the search box, e.g. when another workspace jumps to one record by id. */
  readonly initialSearch?: string
  readonly onDraftStateChange: (dirty: boolean, label: string, planIds?: string[]) => void
  readonly sessionId: string | null
}

export function CrudEditorWorkspace({
  definition,
  documentVersion,
  hasRom,
  hasUnsavedChanges,
  initialSearch,
  onDraftStateChange,
  sessionId
}: CrudEditorWorkspaceProps): React.JSX.Element {
  // Where you were in this editor survives a trip to another tab: the search,
  // the section tab and (per document) the open record. A jump from another
  // workspace still wins, because it names what you asked to see.
  const [search, setSearch] = useSessionState(`crud.search:${definition.id}`, initialSearch ?? '')
  const [activeSectionId, setActiveSectionId] = useSessionState(
    `crud.section:${definition.id}`,
    definition.sections[0]?.id ?? ''
  )
  const [rememberedEntityId, setRememberedEntityId] = useSessionState<string | null>(
    `crud.entity:${sessionId ?? ''}:${definition.id}`,
    null
  )
  const [availability, setAvailability] = useState<EditorAvailability | null>(null)
  const [page, setPage] = useState<EntityPageResult>({ items: [], total: 0 })
  const [selectedEntity, setSelectedEntity] = useState<EditorEntityResult | null>(null)
  const [draft, setDraft] = useState<EditorDraft | null>(null)
  const draftGeneration = useRef(0)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [mutationBusy, setMutationBusy] = useState(false)
  const [mutationMessage, setMutationMessage] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const activeSection = useMemo(
    () =>
      definition.sections.find((section) => section.id === activeSectionId) ??
      definition.sections[0],
    [activeSectionId, definition.sections]
  )
  const runtimeReady = availability?.status === 'ready'
  const writableFieldCount = availability?.writableFields.length ?? 0
  const mutationEnabled =
    hasRom && runtimeReady && writableFieldCount > 0 && definition.capabilities.update
  const dirtyFieldKeys = draft ? getDirtyFieldKeys(draft) : []
  const selectedEntityId = selectedEntity?.id
  // A specialized view can hold work the field form knows nothing about — the
  // trainer party editor does — and that still counts as unsaved.
  const [viewDirty, setViewDirty] = useState(false)

  useEffect(() => {
    const identity = selectedEntity?.values[definition.identityField]
    const suffix =
      typeof identity === 'string' || typeof identity === 'number' ? ` for ${identity}` : ''
    onDraftStateChange(
      dirtyFieldKeys.length > 0 || viewDirty,
      `${definition.label}${suffix}`,
      !viewDirty && preview?.canApply && dirtyFieldKeys.length > 0 ? [preview.id] : []
    )
  }, [
    definition.identityField,
    definition.label,
    dirtyFieldKeys.length,
    draft,
    preview,
    onDraftStateChange,
    selectedEntity,
    viewDirty
  ])

  useEffect(
    () => () => onDraftStateChange(false, definition.label),
    [definition.label, onDraftStateChange]
  )

  useEffect(() => {
    if (initialSearch !== undefined) setSearch(initialSearch)
  }, [initialSearch, setSearch])

  // Reopen the record that was open when this editor was last left. Read
  // quietly: a record that has gone since (a hack changed underneath) just
  // leaves the editor as a fresh one would be, rather than raising an error.
  useEffect(() => {
    if (!sessionId || !runtimeReady || selectedEntityId || !rememberedEntityId) return undefined
    let canceled = false
    void requireStudioApi()
      .readEditorEntity(sessionId, definition.id, rememberedEntityId)
      .then((entity) => {
        if (canceled) return
        setSelectedEntity(entity)
        draftGeneration.current++
        setDraft(createEditorDraft(definition, entity))
      })
      .catch(() => {
        if (!canceled) setRememberedEntityId(null)
      })
    return () => {
      canceled = true
    }
  }, [
    definition,
    rememberedEntityId,
    runtimeReady,
    selectedEntityId,
    sessionId,
    setRememberedEntityId
  ])

  useEffect(() => {
    let canceled = false
    if (!sessionId) return () => undefined

    void Promise.resolve()
      .then(() => requireStudioApi().getEditorAvailability(sessionId, definition.id))
      .then((result) => {
        if (!canceled) setAvailability(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setLoadError(cause instanceof Error ? cause.message : 'Editor availability failed.')
        }
      })
      .finally(() => {
        if (!canceled) setLoading(false)
      })

    return () => {
      canceled = true
    }
  }, [definition.id, sessionId])

  useEffect(() => {
    let canceled = false
    if (!sessionId || availability?.status !== 'ready') return () => undefined

    const timeout = window.setTimeout(() => {
      setLoading(true)
      void Promise.resolve()
        .then(() =>
          listAllEditorEntities(
            requireStudioApi(),
            sessionId,
            definition.id,
            search,
            availability.entityCount
          )
        )
        .then((result) => {
          if (!canceled) setPage(result)
        })
        .catch((cause: unknown) => {
          if (!canceled) {
            setLoadError(cause instanceof Error ? cause.message : 'Entity listing failed.')
          }
        })
        .finally(() => {
          if (!canceled) setLoading(false)
        })
    }, 120)

    return () => {
      canceled = true
      window.clearTimeout(timeout)
    }
  }, [
    availability?.entityCount,
    availability?.status,
    definition.id,
    documentVersion,
    search,
    sessionId
  ])

  useEffect(() => {
    if (!sessionId || !selectedEntityId || documentVersion === 0) return () => undefined

    let canceled = false
    void requireStudioApi()
      .readEditorEntity(sessionId, definition.id, selectedEntityId)
      .then((entity) => {
        if (canceled) return
        setSelectedEntity(entity)
        draftGeneration.current++
        setDraft(createEditorDraft(definition, entity))
        setPreview(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setLoadError(
            cause instanceof Error ? cause.message : 'The entity could not be refreshed.'
          )
        }
      })

    return () => {
      canceled = true
    }
  }, [definition, documentVersion, selectedEntityId, sessionId])

  const selectEntity = async (entityId: string): Promise<void> => {
    if (!sessionId) return
    if (entityId === selectedEntity?.id) return
    if (
      dirtyFieldKeys.length > 0 &&
      !window.confirm('Discard the unapplied changes and open another record?')
    ) {
      return
    }
    setLoading(true)
    setLoadError(null)
    try {
      const entity = await requireStudioApi().readEditorEntity(sessionId, definition.id, entityId)
      setSelectedEntity(entity)
      setRememberedEntityId(entity.id)
      draftGeneration.current++
      setDraft(createEditorDraft(definition, entity))
      setPreview(null)
      setMutationMessage(null)
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : 'The entity could not be read.')
    } finally {
      setLoading(false)
    }
  }

  const updateField = (fieldKey: string, value: EditorValue): void => {
    draftGeneration.current++
    setDraft((current) => (current ? updateDraftField(current, fieldKey, value) : current))
    setPreview(null)
    setMutationMessage(null)
  }

  const resetDraft = (): void => {
    draftGeneration.current++
    setDraft((current) => (current ? resetEditorDraft(current) : current))
    setPreview(null)
    setMutationMessage(null)
  }

  const previewDraft = async (): Promise<void> => {
    if (!sessionId || !draft) return
    const generation = draftGeneration.current
    setMutationBusy(true)
    setMutationMessage(null)
    try {
      const command = buildSaveCommand(definition, draft)
      if (!command || command.kind !== 'update') {
        setMutationMessage('There are no changes to review.')
        return
      }
      const result = await requireStudioApi().previewEditorUpdate(sessionId, command)
      if (generation !== draftGeneration.current) {
        setMutationMessage('The draft changed while preparing the review. Review Changes again.')
        return
      }
      setPreview(result)
    } catch (cause) {
      setMutationMessage(formatMutationError(cause))
    } finally {
      setMutationBusy(false)
    }
  }

  const saveDocument = async (): Promise<void> => {
    if (!sessionId) return
    setMutationBusy(true)
    setMutationMessage(null)
    try {
      const saved = await requireStudioApi().saveRom(sessionId)
      if (saved) {
        setMutationMessage(`Saved as ${saved.fileName}.`)
      } else {
        setMutationMessage('Save canceled. Changes remain in this session.')
      }
    } catch (cause) {
      setMutationMessage(formatMutationError(cause))
    } finally {
      setMutationBusy(false)
    }
  }

  const applyPreview = async (): Promise<void> => {
    if (!sessionId || !preview?.canApply || !selectedEntity) return
    setMutationBusy(true)
    setMutationMessage(null)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      const entity = await requireStudioApi().readEditorEntity(
        sessionId,
        definition.id,
        selectedEntity.id
      )
      setSelectedEntity(entity)
      setPage((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.id === entity.id
            ? {
                ...item,
                label: formatEntityLabel(entity.values[definition.identityField], item.label)
              }
            : item
        )
      }))
      draftGeneration.current++
      setDraft(createEditorDraft(definition, entity))
      setPreview(null)
      setMutationMessage('Changes applied.')
    } catch (cause) {
      setMutationMessage(formatMutationError(cause))
    } finally {
      setMutationBusy(false)
    }
  }

  if (!hasRom) {
    return (
      <div className="crud-workspace crud-workspace--empty">
        <div className="entity-empty-state">
          <div className="empty-glyph">◇</div>
          <p>Open a ROM or a project to view {definition.pluralLabel.toLowerCase()}.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="crud-workspace">
      <div className="crud-breadcrumb">
        {definition.group} / {definition.pluralLabel}
      </div>

      <header className="crud-header">
        <div>
          <h1>{definition.pluralLabel}</h1>
          <p>{definition.description}</p>
        </div>
      </header>

      <div className="crud-columns">
        <EntityListBlueprint
          definition={definition}
          search={search}
          setSearch={setSearch}
          availability={availability}
          page={page}
          selectedEntityId={selectedEntity?.id ?? null}
          loading={loading}
          selectEntity={selectEntity}
        />
        <EditorFormBlueprint
          sessionId={sessionId}
          definition={definition}
          activeSection={activeSection}
          activeSectionId={activeSectionId}
          setActiveSectionId={setActiveSectionId}
          mutationEnabled={mutationEnabled}
          selectedEntity={selectedEntity}
          draft={draft}
          dirtyFieldKeys={dirtyFieldKeys}
          preview={preview}
          mutationBusy={mutationBusy}
          mutationMessage={mutationMessage}
          hasUnsavedAppliedChanges={hasUnsavedChanges}
          updateField={updateField}
          documentVersion={documentVersion}
          onViewDirtyChange={setViewDirty}
          writableFields={availability?.writableFields ?? []}
          resetDraft={resetDraft}
          previewDraft={previewDraft}
          applyPreview={applyPreview}
          saveDocument={saveDocument}
        />
      </div>

      {loadError ? <div className="error-card error-card--compact">{loadError}</div> : null}
    </div>
  )
}

/** One record in the list; kept in sight while it is the open one. */
function EntityRow({
  entity,
  selected,
  onSelect
}: {
  readonly entity: EntityPageResult['items'][number]
  readonly selected: boolean
  readonly onSelect: () => void
}): React.JSX.Element {
  const ref = useRevealWhenSelected<HTMLButtonElement>(selected)
  return (
    <button
      className={selected ? 'entity-row entity-row--selected' : 'entity-row'}
      onClick={onSelect}
      ref={ref}
    >
      <strong>{entity.label || '—'}</strong>
      <span>{entity.description}</span>
    </button>
  )
}

function EntityListBlueprint({
  definition,
  search,
  setSearch,
  availability,
  page,
  selectedEntityId,
  loading,
  selectEntity
}: {
  readonly definition: EditorDefinition
  readonly search: string
  readonly setSearch: (value: string) => void
  readonly availability: EditorAvailability | null
  readonly page: EntityPageResult
  readonly selectedEntityId: string | null
  readonly loading: boolean
  readonly selectEntity: (entityId: string) => Promise<void>
}): React.JSX.Element {
  return (
    <aside className="entity-list-panel">
      <div className="entity-list-toolbar">
        <label className="entity-search">
          <span>⌕</span>
          <input
            aria-label={`Search ${definition.pluralLabel}`}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${definition.pluralLabel.toLowerCase()}…`}
            value={search}
          />
        </label>
      </div>

      <div className="entity-table-head">
        {definition.listColumns.map((column) => (
          <span key={column.fieldKey}>{column.label}</span>
        ))}
      </div>

      {page.items.length > 0 ? (
        <div className="entity-rows">
          {page.items.map((entity) => (
            <EntityRow
              entity={entity}
              key={entity.id}
              onSelect={() => void selectEntity(entity.id)}
              selected={entity.id === selectedEntityId}
            />
          ))}
        </div>
      ) : (
        <div className="entity-empty-state">
          <span className="empty-glyph">◇</span>
          <strong>{loading ? 'Loading…' : emptyStateTitle(availability)}</strong>
          <p>{emptyStateDescription(availability)}</p>
          {search && availability?.status === 'ready' && (
            <small>No entities match “{search}”.</small>
          )}
        </div>
      )}

      <div className="entity-list-footer">
        <span>{page.total} entities</span>
        <span>
          {page.items.length === page.total
            ? 'All shown · scroll to browse'
            : `${page.items.length} loaded`}
        </span>
      </div>
    </aside>
  )
}

function EditorFormBlueprint({
  sessionId,
  definition,
  activeSection,
  activeSectionId,
  setActiveSectionId,
  mutationEnabled,
  selectedEntity,
  draft,
  dirtyFieldKeys,
  preview,
  mutationBusy,
  mutationMessage,
  hasUnsavedAppliedChanges,
  updateField,
  writableFields,
  documentVersion,
  onViewDirtyChange,
  resetDraft,
  previewDraft,
  applyPreview,
  saveDocument
}: {
  readonly sessionId: string | null
  readonly definition: EditorDefinition
  readonly activeSection: EditorSectionDefinition | undefined
  readonly activeSectionId: string
  readonly setActiveSectionId: (id: string) => void
  readonly mutationEnabled: boolean
  readonly selectedEntity: EditorEntityResult | null
  readonly draft: EditorDraft | null
  readonly dirtyFieldKeys: readonly string[]
  readonly preview: ChangeSetPreview | null
  readonly mutationBusy: boolean
  readonly mutationMessage: string | null
  readonly hasUnsavedAppliedChanges: boolean
  readonly updateField: (fieldKey: string, value: EditorValue) => void
  readonly writableFields: readonly string[]
  readonly documentVersion: number
  readonly onViewDirtyChange: (dirty: boolean) => void
  readonly resetDraft: () => void
  readonly previewDraft: () => Promise<void>
  readonly applyPreview: () => Promise<void>
  readonly saveDocument: () => Promise<void>
}): React.JSX.Element {
  const activeSectionTabRef = useRef<HTMLButtonElement>(null)
  const identityValue = selectedEntity?.values[definition.identityField]
  const entityLabel =
    typeof identityValue === 'string' || typeof identityValue === 'number'
      ? String(identityValue)
      : null
  const writableFieldCount = writableFields.length
  const specializedView = SpecializedEntityView({
    activeSectionId,
    editorId: definition.id,
    entity: selectedEntity,
    sessionId,
    documentVersion,
    onDirtyChange: onViewDirtyChange
  })

  useEffect(() => {
    activeSectionTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeSectionId, definition.id])

  return (
    <section className="entity-editor-panel">
      <header className="entity-editor-header">
        <div>
          <span>
            {selectedEntity
              ? writableFieldCount > 0
                ? `${writableFieldCount} editable ${writableFieldCount === 1 ? 'field' : 'fields'}`
                : 'Read-only'
              : definition.label}
          </span>
          <strong>{entityLabel ?? 'Select an entry from the list'}</strong>
        </div>
      </header>

      <nav className="editor-section-tabs" aria-label={`${definition.label} sections`}>
        {definition.sections.map((section) => (
          <button
            className={
              section.id === activeSectionId ? 'section-tab section-tab--active' : 'section-tab'
            }
            key={section.id}
            onClick={() => setActiveSectionId(section.id)}
            ref={section.id === activeSectionId ? activeSectionTabRef : undefined}
          >
            {section.label}
            <small>{section.fields.length}</small>
          </button>
        ))}
      </nav>

      <div className="editor-form-scroll">
        {/* Nothing selected renders only this line — not every field's blank,
            disabled control beneath it. The tabs above still show what
            sections this table has; there is nothing under them to draw
            until an entity is. */}
        {!selectedEntity ? (
          <div className="entity-empty-state">Select an entry from the list.</div>
        ) : (
          specializedView ??
          (activeSection ? (
            <section className="editor-form-section">
              <div className="editor-form-heading">
                <div>
                  <h2>{activeSection.label}</h2>
                  {activeSection.description && <p>{activeSection.description}</p>}
                </div>
                <span>{activeSection.fields.length} fields</span>
              </div>
              <div className="field-grid">
                {activeSection.fields.map((field) => (
                  <FieldBlueprint
                    editable={
                      mutationEnabled && writableFields.includes(field.key) && !field.readOnly
                    }
                    field={field}
                    key={field.key}
                    onChange={(value) => updateField(field.key, value)}
                    value={draft?.values[field.key] ?? selectedEntity?.values[field.key]}
                  />
                ))}
              </div>
            </section>
          ) : (
            <div className="entity-empty-state">No fields are available.</div>
          ))
        )}
      </div>

      {preview && (
        <section className="changeset-preview" aria-label="Changes to apply">
          <div className="changeset-preview__heading">
            <div>
              <span>Changes to apply</span>
              <strong>{preview.title}</strong>
            </div>
            <span>
              {preview.files && preview.files.length > 0
                ? `${preview.files.length} ${preview.files.length === 1 ? 'file' : 'files'}`
                : `${preview.changedByteCount} ${preview.changedByteCount === 1 ? 'byte' : 'bytes'}`}
            </span>
          </div>
          {/* The same card for both backends: a ROM edit is bytes at an
              offset, a project edit is a file. The contract carries one or the
              other; the card had only ever read patches, so a project preview
              showed "0 bytes" over an empty list. */}
          <div className="changeset-preview__patches">
            {preview.files && preview.files.length > 0
              ? preview.files.map((file) => (
                  <div className="changeset-preview__file" key={file.path}>
                    <code title={file.path}>{file.path}</code>
                    <span>{file.summary}</span>
                    <code>
                      {file.byteDelta === 0
                        ? 'same size'
                        : `${file.byteDelta > 0 ? '+' : ''}${file.byteDelta} bytes`}
                    </code>
                  </div>
                ))
              : preview.patches.map((patch) => (
                  <div key={`${patch.offset}:${patch.reason}`}>
                    <code>0x{patch.offset.toString(16).toUpperCase()}</code>
                    <span>{patch.reason}</span>
                    <code>
                      {patch.beforeHex} → {patch.afterHex}
                    </code>
                  </div>
                ))}
          </div>
          {preview.blockedReason && <p>{preview.blockedReason}</p>}
        </section>
      )}

      <footer className="entity-editor-footer">
        <span>
          {mutationMessage ??
            (dirtyFieldKeys.length > 0
              ? `${dirtyFieldKeys.length} unsaved ${dirtyFieldKeys.length === 1 ? 'change' : 'changes'}`
              : 'No changes')}
        </span>
        <div>
          {hasUnsavedAppliedChanges && (
            <button
              className="button button--quiet"
              disabled={mutationBusy}
              onClick={() => void saveDocument()}
            >
              Save
            </button>
          )}
          <button
            className="button button--quiet"
            disabled={mutationBusy || dirtyFieldKeys.length === 0}
            onClick={resetDraft}
          >
            Reset
          </button>
          {preview ? (
            <button
              className="button button--primary"
              disabled={mutationBusy || !preview.canApply}
              onClick={() => void applyPreview()}
            >
              {mutationBusy ? 'Applying…' : 'Apply to Session'}
            </button>
          ) : (
            <button
              className="button button--primary"
              disabled={!mutationEnabled || mutationBusy || dirtyFieldKeys.length === 0}
              onClick={() => void previewDraft()}
            >
              {mutationBusy ? 'Preparing…' : 'Review Changes'}
            </button>
          )}
        </div>
      </footer>
    </section>
  )
}

function FieldBlueprint({
  field,
  value,
  editable,
  onChange
}: {
  readonly field: EditorFieldDefinition
  readonly value: EditorValue | undefined
  readonly editable: boolean
  readonly onChange: (value: EditorValue) => void
}): React.JSX.Element {
  return (
    <label className={`field-blueprint field-blueprint--${field.type}`}>
      <span className="field-label">
        {field.label}
        {field.required && <em>Required</em>}
      </span>
      <FieldControl editable={editable} field={field} onChange={onChange} value={value} />
      {(field.description || formatFieldMetadata(field)) && (
        <small>{field.description ?? formatFieldMetadata(field)}</small>
      )}
    </label>
  )
}

function FieldControl({
  field,
  value,
  editable,
  onChange
}: {
  readonly field: EditorFieldDefinition
  readonly value: EditorValue | undefined
  readonly editable: boolean
  readonly onChange: (value: EditorValue) => void
}): React.JSX.Element {
  if (field.type === 'image') {
    return typeof value === 'string' && value.startsWith('data:image/') ? (
      <span className="sprite-preview">
        <span className="sprite-checkerboard">
          <img alt={field.label} src={value} />
        </span>
      </span>
    ) : (
      <span className="sprite-preview sprite-preview--empty">No graphic</span>
    )
  }

  if (field.type === 'audio') {
    return (
      <RomAudioPlayer
        className="field-audio"
        label={field.label}
        value={typeof value === 'string' ? value : ''}
      />
    )
  }

  if (field.type === 'boolean') {
    return (
      <span className="boolean-preview">
        <input
          checked={Boolean(value)}
          disabled={!editable}
          onChange={(event) => onChange(event.currentTarget.checked)}
          type="checkbox"
        />
        {value === undefined ? 'Not loaded' : value ? 'Enabled' : 'Disabled'}
      </span>
    )
  }

  if (field.type === 'multiline') {
    return (
      <textarea
        disabled={!editable}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={field.placeholder ?? `Enter ${field.label.toLowerCase()}…`}
        value={typeof value === 'string' ? value : ''}
      />
    )
  }

  if (field.type === 'select') {
    const optionValue = value === undefined || value === null ? '' : String(value)
    const hasOption = field.options?.some((option) => String(option.value) === optionValue)
    return (
      <select
        disabled={!editable}
        onChange={(event) => {
          const selected = field.options?.find(
            (option) => String(option.value) === event.currentTarget.value
          )
          onChange(selected?.value ?? event.currentTarget.value)
        }}
        value={optionValue}
      >
        {optionValue && !hasOption && <option value={optionValue}>Raw value {optionValue}</option>}
        <option value="">Select {field.label.toLowerCase()}…</option>
        {field.options?.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    )
  }

  if (field.type === 'reference-list') {
    const entries = Array.isArray(value) ? value : []
    return (
      <span className="reference-list-preview reference-list-preview--readonly">
        <span className="reference-list-entries">
          {entries.length > 0 ? (
            entries.map((entry, index) => <span key={`${index}:${entry}`}>{entry}</span>)
          ) : (
            <i>No linked entries</i>
          )}
        </span>
      </span>
    )
  }

  // Numeric by the field's type -- unless the value is a string, which is how
  // a project states a field as an expression the build evaluates:
  // `PERCENT_FEMALE(12.5)` on genderRatio. The reader refuses that for edit
  // and hands the source text through; a number input cannot display it and
  // showed an empty box. A text input shows the expression as it is written.
  const numeric =
    typeof value !== 'string' &&
    (field.type === 'integer' || (field.type === 'reference' && typeof value === 'number'))

  return (
    <span className="input-preview">
      <input
        disabled={!editable}
        max={field.maximum}
        min={field.minimum}
        onChange={(event) => {
          onChange(
            numeric
              ? event.currentTarget.value === ''
                ? ''
                : event.currentTarget.valueAsNumber
              : event.currentTarget.value
          )
        }}
        placeholder={field.placeholder ?? placeholderFor(field)}
        title={
          !numeric && field.type === 'integer' && typeof value === 'string'
            ? 'Written in the source as an expression the build evaluates; not a number to edit here'
            : undefined
        }
        type={numeric ? 'number' : 'text'}
        value={formatControlValue(field, value)}
      />
    </span>
  )
}

function formatControlValue(field: EditorFieldDefinition, value: EditorValue | undefined): string {
  if (field.type === 'hex' && typeof value === 'number') {
    return `0x${value.toString(16).toUpperCase()}`
  }
  return formatFieldValue(value)
}

function formatMutationError(cause: unknown): string {
  if (cause instanceof InvalidEditorDraftError) {
    return cause.errors.map((error) => error.message).join(' · ')
  }
  return cause instanceof Error ? cause.message : 'The changes could not be prepared.'
}

function emptyStateTitle(availability: EditorAvailability | null): string {
  if (availability?.status === 'probe-failed') return 'Table unavailable'
  if (availability?.status === 'unavailable') return 'Editor unavailable'
  if (availability?.status === 'ready') return 'No matches'
  return 'No data'
}

function emptyStateDescription(availability: EditorAvailability | null): string {
  return availability?.reason ?? 'No records are available.'
}

function placeholderFor(field: EditorFieldDefinition): string {
  if (field.type === 'integer') return '0'
  if (field.type === 'reference') return `Select ${field.label.toLowerCase()}`
  return `Enter ${field.label.toLowerCase()}…`
}

function formatFieldMetadata(field: EditorFieldDefinition): string {
  const details: string[] = []
  if (field.minimum !== undefined || field.maximum !== undefined) {
    details.push(`${field.minimum ?? '−∞'}…${field.maximum ?? '∞'}`)
  }
  if (field.maximumLength !== undefined) details.push(`max ${field.maximumLength} chars`)
  return details.join(' · ')
}

function formatFieldValue(value: EditorValue | undefined): string {
  if (value === undefined || value === null) return ''
  return Array.isArray(value) ? value.join(', ') : String(value)
}

function formatEntityLabel(value: EditorValue | undefined, fallback: string): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback
}

/**
 * Loads every matching entity for the scrollable list.
 *
 * The first request uses the adapter's known count. If a runtime extent
 * strategy discovers more records than availability originally reported, the
 * loop continues until the server's total has been drained. Pagination remains
 * an implementation detail and never hides records from the user.
 */
async function listAllEditorEntities(
  api: StudioApi,
  sessionId: string,
  editorId: string,
  search: string,
  expectedCount: number
): Promise<EntityPageResult> {
  const items: EntityPageResult['items'][number][] = []
  let total = expectedCount

  do {
    const result = await api.listEditorEntities(sessionId, editorId, {
      search,
      offset: items.length,
      limit: Math.max(1, total - items.length)
    })

    items.push(...result.items)
    total = result.total

    if (result.items.length === 0) break
  } while (items.length < total)

  return { items, total }
}
