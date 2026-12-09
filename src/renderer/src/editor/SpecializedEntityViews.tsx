import type {
  ChangeSetPreview,
  EditorEntityResult,
  EntityPageResult,
  EvolutionSlot,
  FormChangeRow,
  LearnsetEntry
} from '@gen3/contracts'
import { useEffect, useState } from 'react'
import { RomAudioPlayer } from '@renderer/audio/RomAudioPlayer'
import { SongPlayer } from '@renderer/audio/SongPlayer'
import { VoicePalette } from '@renderer/audio/VoicePalette'
import { SongTimeline } from '@renderer/audio/SongTimeline'
import { SpeciesPicker } from '@renderer/species/SpeciesPicker'
import { FilterSelect } from '@renderer/overworld/FilterSelect'
import { requireStudioApi } from '@renderer/studio-api'
import { TrainerIdentityEditor } from '@renderer/trainers/TrainerIdentityEditor'
import { TrainerPartyEditor } from '@renderer/trainers/TrainerPartyEditor'

interface SpecializedEntityViewProps {
  readonly editorId: string
  readonly activeSectionId: string
  readonly entity: EditorEntityResult | null
  /** Needed by views that ask the main process to render audio on demand. */
  readonly sessionId: string | null
  /** Bumped by every applied change; invalidates cached ROM graphics. */
  readonly documentVersion: number
  /**
   * Raised by a view that owns unapplied work of its own, so the editor around
   * it can warn before that work is navigated away from.
   */
  readonly onDirtyChange?: (dirty: boolean) => void
}

export function SpecializedEntityView({
  editorId,
  activeSectionId,
  entity,
  sessionId,
  documentVersion,
  onDirtyChange
}: SpecializedEntityViewProps): React.JSX.Element | null {
  if (!entity) return null

  if (editorId === 'species' && activeSectionId === 'overview') {
    return <SpeciesOverview entity={entity} />
  }
  if (editorId === 'species' && activeSectionId === 'evolutions') {
    return <EvolutionOverview entity={entity} sessionId={sessionId} />
  }
  if (editorId === 'species' && activeSectionId === 'forms') {
    return <FormsOverview entity={entity} key={entity.id} sessionId={sessionId} />
  }
  if (editorId === 'species' && activeSectionId === 'pokedex') {
    return <PokedexOverview entity={entity} key={entity.id} sessionId={sessionId} />
  }
  if (editorId === 'items' && activeSectionId === 'description') {
    return <ItemDescriptionOverview entity={entity} key={entity.id} sessionId={sessionId} />
  }
  if (editorId === 'evolutions' && activeSectionId === 'overview') {
    return <EvolutionOverview entity={entity} sessionId={sessionId} />
  }
  if (editorId === 'songs' && activeSectionId === 'overview') {
    return <SongOverview entity={entity} onDirtyChange={onDirtyChange} sessionId={sessionId} />
  }
  if (editorId === 'items' && activeSectionId === 'overview') {
    return <ItemOverview entity={entity} />
  }
  if (editorId === 'trainers' && activeSectionId === 'overview') {
    return <TrainerOverview entity={entity} sessionId={sessionId} />
  }
  if (editorId === 'trainers' && activeSectionId === 'identity') {
    return (
      <TrainerIdentityEditor
        documentVersion={documentVersion}
        entity={entity}
        onDirtyChange={onDirtyChange}
        sessionId={sessionId}
      />
    )
  }
  // A party is not a set of fixed-width fields — changing it reallocates and
  // repoints — so the Party section is the editor itself rather than a form.
  if (editorId === 'trainers' && activeSectionId === 'party') {
    return (
      <TrainerPartyEditor
        documentVersion={documentVersion}
        entity={entity}
        onDirtyChange={onDirtyChange}
        sessionId={sessionId}
      />
    )
  }
  if ((editorId === 'species' || editorId === 'learnsets') && activeSectionId === 'compatibility') {
    return <CompatibilityOverview entity={entity} />
  }
  if (
    (editorId === 'species' && activeSectionId === 'level-up') ||
    (editorId === 'learnsets' && activeSectionId === 'level-up')
  ) {
    return <LevelUpOverview entity={entity} sessionId={sessionId} />
  }
  return null
}

function SpeciesOverview({ entity }: { readonly entity: EditorEntityResult }): React.JSX.Element {
  const stats = [
    ['HP', numberValue(entity, 'hp')],
    ['Attack', numberValue(entity, 'attack')],
    ['Defense', numberValue(entity, 'defense')],
    ['Sp. Attack', numberValue(entity, 'specialAttack')],
    ['Sp. Defense', numberValue(entity, 'specialDefense')],
    ['Speed', numberValue(entity, 'speed')]
  ] as const
  const total = stats.reduce((sum, [, value]) => sum + value, 0)

  return (
    <div className="species-overview editor-specialized-view">
      <section className="species-profile-card">
        <div className="species-overview-media">
          <RomGraphic
            className="species-overview-sprite"
            label={`${stringValue(entity, 'name')} front sprite`}
            value={stringValue(entity, 'frontSprite')}
          />
          <span className="species-overview-cry">
            <RomAudioPlayer
              label={`${stringValue(entity, 'name')} cry`}
              value={stringValue(entity, 'cry')}
            />
            <span className="species-overview-cry-label">Cry</span>
          </span>
        </div>
        <div className="species-profile-copy">
          <span className="overview-kicker">
            National #{String(numberValue(entity, 'nationalDex')).padStart(3, '0')} ·{' '}
            {stringValue(entity, 'category') || 'Uncategorized'} Pokémon
          </span>
          <h2>{stringValue(entity, 'name')}</h2>
          <div className="type-graphic-row">
            <TypeGraphic
              fallback={cleanReference(stringValue(entity, 'type1'))}
              value={stringValue(entity, 'type1Icon')}
            />
            {numberValue(entity, 'type2Id') !== numberValue(entity, 'type1Id') && (
              <TypeGraphic
                fallback={cleanReference(stringValue(entity, 'type2'))}
                value={stringValue(entity, 'type2Icon')}
              />
            )}
          </div>
          <div className="ability-summary">
            <OverviewDatum
              label="Ability 1"
              value={cleanReference(stringValue(entity, 'ability1'))}
            />
            <OverviewDatum
              label="Ability 2"
              value={cleanReference(stringValue(entity, 'ability2'))}
            />
          </div>
        </div>
      </section>

      <section className="species-stat-card">
        <header>
          <div>
            <span className="overview-kicker">Base stats</span>
            <h3>{total} total</h3>
          </div>
          <small>0–255 per stat</small>
        </header>
        <div className="stat-breakdown">
          {stats.map(([label, value]) => (
            <div className="stat-breakdown-row" key={label}>
              <span>{label}</span>
              <div className="stat-track">
                <i style={{ width: `${Math.max(3, (value / 255) * 100)}%` }} />
              </div>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
      </section>

      <section className="species-facts-card">
        <OverviewDatum label="Catch rate" value={String(numberValue(entity, 'catchRate'))} />
        <OverviewDatum label="EXP yield" value={String(numberValue(entity, 'expYield'))} />
        <OverviewDatum label="Growth" value={stringValue(entity, 'growthRate')} />
        <OverviewDatum label="Friendship" value={String(numberValue(entity, 'friendship'))} />
        <OverviewDatum label="Egg cycles" value={String(numberValue(entity, 'eggCycles'))} />
        <OverviewDatum
          label="Egg groups"
          value={`${stringValue(entity, 'eggGroup1')} · ${stringValue(entity, 'eggGroup2')}`}
        />
        <OverviewDatum
          label="Common item"
          value={cleanReference(stringValue(entity, 'commonItem'))}
        />
        <OverviewDatum label="Rare item" value={cleanReference(stringValue(entity, 'rareItem'))} />
      </section>

      <section className="species-dex-card">
        <span className="overview-kicker">Pokédex entry</span>
        <p>{stringValue(entity, 'description') || 'No Pokédex description is mapped.'}</p>
        <div>
          <span>Height {formatMeasurement(numberValue(entity, 'height'), 10)} m</span>
          <span>Weight {formatMeasurement(numberValue(entity, 'weight'), 10)} kg</span>
        </div>
      </section>
    </div>
  )
}

function EvolutionOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  const paths = evolutionPaths(entity)
  const current = {
    name: cleanReference(stringValue(entity, 'sourceSpecies')),
    sprite: stringValue(entity, 'frontSprite'),
    method: '',
    condition: '',
    slot: 0
  }
  const speciesId = numberValue(entity, 'speciesId')

  const [methodLabels, setMethodLabels] = useState<readonly string[]>([])
  const [slots, setSlots] = useState<readonly EvolutionSlot[] | null>(null)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!sessionId) return
    let live = true
    void (async () => {
      if (!live) return
      setError('')
      setMessage('')
      setStaged(null)
      try {
        const result = await requireStudioApi().readEvolutionSlots(sessionId, speciesId)
        if (live) {
          setSlots(result.slots)
          setMethodLabels(result.methodLabels)
        }
      } catch (cause) {
        if (live) {
          setSlots(null)
          setError(
            cause instanceof Error ? cause.message : 'The evolution slots could not be read.'
          )
        }
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, speciesId])

  const dirty = staged !== null

  const updateSlot = (index: number, next: EvolutionSlot): void => {
    if (!slots) return
    setSlots(slots.map((slot, position) => (position === index ? next : slot)))
    setStaged(null)
    setMessage('')
  }

  const previewEvolutions = async (): Promise<void> => {
    if (!sessionId || !slots) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setStaged(
        await requireStudioApi().previewEvolutionEdit({
          sessionId,
          species: speciesId,
          slots: [...slots]
        })
      )
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'The evolution slots could not be prepared.'
      )
    } finally {
      setBusy(false)
    }
  }

  const applyEvolutions = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      const refreshed = await requireStudioApi().readEvolutionSlots(sessionId, speciesId)
      setSlots(refreshed.slots)
      setStaged(null)
      setMessage('Evolution slots applied.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The evolution slots could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="evolution-overview editor-specialized-view">
      <header className="evolution-chain-header">
        <RomGraphic
          className="evolution-focus-sprite"
          label={current.name}
          value={current.sprite}
        />
        <div>
          <span className="overview-kicker">Evolution family</span>
          <h2>{current.name}</h2>
          <p>
            {numberValue(entity, 'evolutionFamilySpeciesCount')} species ·{' '}
            {numberValue(entity, 'evolutionFamilyRelationshipCount')} relationships · {paths.length}{' '}
            complete path{paths.length === 1 ? '' : 's'}
          </p>
        </div>
      </header>

      <section className="evolution-chain-panel">
        <header>
          <div>
            <span className="overview-kicker">Evolution paths</span>
          </div>
          <small>The selected species is highlighted</small>
        </header>
        <div className="evolution-path-list">
          {paths.map((path, pathIndex) => (
            <article className="evolution-chain-path" key={`path:${pathIndex}`}>
              {path.nodes.map((node, nodeIndex) => {
                const step = path.steps[nodeIndex]
                return (
                  <div className="evolution-chain-segment" key={`${pathIndex}:${node.speciesId}`}>
                    <EvolutionChainNode node={node} />
                    {step && <EvolutionChainStep step={step} />}
                  </div>
                )
              })}
            </article>
          ))}
        </div>
      </section>

      <section className="evolution-edit-scope">
        <header>
          <div>
            <span className="overview-kicker">Editable evolutions</span>
            <h3>{current.name}</h3>
          </div>
        </header>
        <div className="level-up-timeline level-up-editor">
          {(slots ?? []).map((slot, index) => (
            <div
              className="level-up-entry level-up-entry-editable evolution-slot-editable"
              key={index}
            >
              <span className="evolution-slot-number">Slot {index + 1}</span>
              <select
                aria-label={`slot ${index + 1} method`}
                onChange={(event) =>
                  updateSlot(index, { ...slot, method: Number(event.target.value) })
                }
                value={slot.method}
              >
                {methodLabels.map((label, id) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                aria-label={`slot ${index + 1} parameter`}
                min={0}
                onChange={(event) =>
                  updateSlot(index, {
                    ...slot,
                    parameter: Math.max(0, Math.min(0xffff, Number(event.target.value) || 0))
                  })
                }
                type="number"
                value={slot.parameter}
              />
              <SpeciesPicker
                ariaLabel={`slot ${index + 1} target species`}
                emptyLabel="None"
                onChange={(target) => updateSlot(index, { ...slot, target: target.id })}
                onNone={() => updateSlot(index, { ...slot, target: 0 })}
                sessionId={sessionId}
                value={slot.target}
              />
            </div>
          ))}
        </div>
        <div className="level-up-editor-actions">
          <button disabled={!slots || busy} onClick={() => void previewEvolutions()} type="button">
            Preview changes
          </button>
          <button disabled={!dirty || busy} onClick={() => void applyEvolutions()} type="button">
            Apply
          </button>
        </div>
        {error ? <p className="level-up-editor-error">{error}</p> : null}
        {message ? <p className="level-up-editor-message">{message}</p> : null}
      </section>
    </div>
  )
}

/**
 * The Forms card — an id table and a change table a ROM has no counterpart
 * for at all, so unlike every other card in this file, `readSpeciesForms`
 * throws outright on a ROM session rather than answering with an empty
 * table. Rows follow `LevelUpOverview`'s shape exactly: local editable state,
 * `Preview changes` stages a `previewSpeciesFormsEdit`, `Apply` calls
 * `applyChangeSet` and re-reads. `formSpeciesSymbol`/`formChangeSymbol` being
 * null is a different state from either table reading empty — a species that
 * plainly declares `sVenusaurFormSpeciesIdTable[] = { FORM_SPECIES_END }` has
 * a table with nothing in it, and a species that names neither field has no
 * table to add a row to. Only the second gets the "Add" button.
 */
function FormsOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  const speciesId = numberValue(entity, 'speciesId')

  const [speciesCatalogue, setSpeciesCatalogue] = useState<EntityPageResult['items']>([])
  const [methodOptions, setMethodOptions] = useState<readonly string[]>([])
  const [formSpeciesSymbol, setFormSpeciesSymbol] = useState<string | null>(null)
  const [formChangeSymbol, setFormChangeSymbol] = useState<string | null>(null)
  const [formSpecies, setFormSpecies] = useState<readonly number[] | null>(null)
  const [formChanges, setFormChanges] = useState<readonly FormChangeRow[] | null>(null)
  const [sharedWith, setSharedWith] = useState<readonly string[]>([])
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!sessionId) return
    let live = true
    void fetchAllEntityPages(sessionId, 'species').then((items) => {
      if (live) setSpeciesCatalogue(items)
    })
    return () => {
      live = false
    }
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) return
    let live = true
    // No `setLoading(true)` here: `FormsOverview` is keyed by the species
    // entity's id one level up, so a species change already remounts this
    // component fresh — `loading`'s `useState(true)` initial value is that
    // reset. Setting it again here would just be a second, synchronous
    // render for the same effect.
    void (async () => {
      if (!live) return
      setError('')
      setMessage('')
      setStaged(null)
      try {
        const result = await requireStudioApi().readSpeciesForms(sessionId, speciesId)
        if (!live) return
        setFormSpeciesSymbol(result.formSpeciesSymbol)
        setFormSpecies(result.formSpecies)
        setFormChangeSymbol(result.formChangeSymbol)
        setFormChanges(result.formChanges)
        setMethodOptions(result.methodOptions)
        setSharedWith(result.sharedWith)
      } catch (cause) {
        if (live) {
          setFormSpeciesSymbol(null)
          setFormSpecies(null)
          setFormChangeSymbol(null)
          setFormChanges(null)
          setError(cause instanceof Error ? cause.message : 'Forms could not be read.')
        }
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, speciesId])

  const speciesOptions = entityOptionsOf(speciesCatalogue)
  const dirty = staged !== null
  const hasTables = formSpeciesSymbol !== null || formChangeSymbol !== null
  // "Add" seeds `formSpecies` locally, ahead of either table existing on
  // disk — the editor shows once either is true, and the empty state only
  // when neither is, so the two never render together.
  const showEditor = hasTables || formSpecies !== null

  const updateFormSpecies = (index: number, value: number): void => {
    if (!formSpecies) return
    setFormSpecies(formSpecies.map((current, position) => (position === index ? value : current)))
    setStaged(null)
    setMessage('')
  }

  const removeFormSpecies = (index: number): void => {
    if (!formSpecies) return
    setFormSpecies(formSpecies.filter((_, position) => position !== index))
    setStaged(null)
    setMessage('')
  }

  const addFormSpecies = (): void => {
    if (!formSpecies) return
    setFormSpecies([...formSpecies, speciesOptions[0]?.value ?? speciesId])
    setStaged(null)
    setMessage('')
  }

  const updateFormChange = (index: number, next: FormChangeRow): void => {
    if (!formChanges) return
    setFormChanges(formChanges.map((row, position) => (position === index ? next : row)))
    setStaged(null)
    setMessage('')
  }

  const removeFormChange = (index: number): void => {
    if (!formChanges) return
    setFormChanges(formChanges.filter((_, position) => position !== index))
    setStaged(null)
    setMessage('')
  }

  const addFormChange = (): void => {
    if (!formChanges) return
    setFormChanges([
      ...formChanges,
      { method: methodOptions[0] ?? 'FORM_CHANGE_FAINT', targetSpecies: speciesId }
    ])
    setStaged(null)
    setMessage('')
  }

  /** Seeds both arrays so there is something for Preview to stage a creation from. */
  const addTables = (): void => {
    setFormSpecies([speciesId])
    setFormChanges([])
    setMessage('')
  }

  const preview = async (): Promise<void> => {
    if (!sessionId || !formSpecies || !formChanges) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setStaged(
        await requireStudioApi().previewSpeciesFormsEdit({
          sessionId,
          species: speciesId,
          formSpecies: [...formSpecies],
          formChanges: [...formChanges]
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Forms could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      const refreshed = await requireStudioApi().readSpeciesForms(sessionId, speciesId)
      setFormSpeciesSymbol(refreshed.formSpeciesSymbol)
      setFormSpecies(refreshed.formSpecies)
      setFormChangeSymbol(refreshed.formChangeSymbol)
      setFormChanges(refreshed.formChanges)
      setSharedWith(refreshed.sharedWith)
      setStaged(null)
      setMessage('Forms applied.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Forms could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="forms-overview editor-specialized-view">
      <header>
        <div>
          <span className="overview-kicker">Forms</span>
          <h2>{cleanReference(stringValue(entity, 'species') || stringValue(entity, 'name'))}</h2>
        </div>
        <strong>{formSpecies?.length ?? 0} forms</strong>
      </header>

      {sharedWith.length > 0 ? (
        <div className="level-up-shared-warning">
          <p>
            This species&rsquo; form tables are also named by {sharedWith.join(', ')}. Editing
            them changes those species&rsquo; forms too.
          </p>
        </div>
      ) : null}

      {loading ? (
        <p className="crud-command-note">Reading…</p>
      ) : !showEditor ? (
        <div className="specialized-empty">
          <p>This species declares no form tables yet.</p>
          <button disabled={busy} onClick={addTables} type="button">
            Add
          </button>
        </div>
      ) : null}

      {!loading && showEditor ? (
        <>
          <section className="evolution-edit-scope">
            <header>
              <div>
                <span className="overview-kicker">Form species</span>
              </div>
            </header>
            <div className="level-up-timeline level-up-editor">
              {(formSpecies ?? []).map((value, index) => (
                <div className="level-up-entry level-up-entry-editable" key={index}>
                  <span className="evolution-slot-number">Form {index + 1}</span>
                  <SpeciesPicker
                    ariaLabel={`form ${index + 1} species`}
                    onChange={(next) => updateFormSpecies(index, next.id)}
                    sessionId={sessionId}
                    value={value}
                  />
                  <button
                    aria-label={`remove form ${index + 1}`}
                    disabled={busy}
                    onClick={() => removeFormSpecies(index)}
                    type="button"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <div className="level-up-editor-actions">
              <button disabled={!formSpecies || busy} onClick={addFormSpecies} type="button">
                Add form
              </button>
            </div>
          </section>

          <section className="evolution-edit-scope">
            <header>
              <div>
                <span className="overview-kicker">Form changes</span>
              </div>
            </header>
            <div className="level-up-timeline level-up-editor">
              {(formChanges ?? []).map((row, index) => (
                <div className="level-up-entry level-up-entry-editable form-change-entry" key={index}>
                  <select
                    aria-label={`change ${index + 1} method`}
                    onChange={(event) =>
                      updateFormChange(index, { ...row, method: event.target.value })
                    }
                    value={row.method}
                  >
                    {!methodOptions.includes(row.method) && (
                      <option value={row.method}>{row.method}</option>
                    )}
                    {methodOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                  <SpeciesPicker
                    ariaLabel={`change ${index + 1} target species`}
                    onChange={(target) =>
                      updateFormChange(index, { ...row, targetSpecies: target.id })
                    }
                    sessionId={sessionId}
                    value={row.targetSpecies}
                  />
                  <input
                    aria-label={`change ${index + 1} parameter 1`}
                    onChange={(event) =>
                      updateFormChange(index, {
                        ...row,
                        param1: event.target.value === '' ? undefined : event.target.value
                      })
                    }
                    placeholder="param1"
                    type="text"
                    value={row.param1 === undefined ? '' : String(row.param1)}
                  />
                  <input
                    aria-label={`change ${index + 1} parameter 2`}
                    onChange={(event) =>
                      updateFormChange(index, {
                        ...row,
                        param2: event.target.value === '' ? undefined : event.target.value
                      })
                    }
                    placeholder="param2"
                    type="text"
                    value={row.param2 === undefined ? '' : String(row.param2)}
                  />
                  <button
                    aria-label={`remove change ${index + 1}`}
                    disabled={busy}
                    onClick={() => removeFormChange(index)}
                    type="button"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <div className="level-up-editor-actions">
              <button disabled={!formChanges || busy} onClick={addFormChange} type="button">
                Add change
              </button>
            </div>
          </section>

          <div className="level-up-editor-actions">
            <button
              disabled={!formSpecies || !formChanges || busy}
              onClick={() => void preview()}
              type="button"
            >
              Preview changes
            </button>
            <button disabled={!dirty || busy} onClick={() => void apply()} type="button">
              Apply
            </button>
          </div>
        </>
      ) : null}

      {error ? <p className="level-up-editor-error">{error}</p> : null}
      {message ? <p className="level-up-editor-message">{message}</p> : null}
    </div>
  )
}

function EvolutionChainNode({
  node,
  compact = false
}: {
  readonly node: EvolutionPathNode
  readonly compact?: boolean
}): React.JSX.Element {
  return (
    <div
      className={`evolution-chain-node${node.current ? ' evolution-chain-node--current' : ''}${compact ? ' evolution-chain-node--compact' : ''}`}
    >
      <RomGraphic className="evolution-node-sprite" label={node.name} value={node.sprite} />
      <strong>{node.name}</strong>
      {node.current && <small>Selected</small>}
    </div>
  )
}

function EvolutionChainStep({ step }: { readonly step: EvolutionPathStep }): React.JSX.Element {
  return (
    <div
      className={`evolution-chain-step${step.editable ? ' evolution-chain-step--editable' : ''}`}
    >
      <span>→</span>
      <strong>{step.condition}</strong>
      <small>{step.method}</small>
      {step.editable && <em>Current slot {step.slot}</em>}
    </div>
  )
}

function PokedexOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  const speciesId = numberValue(entity, 'speciesId')
  const [text, setText] = useState(stringValue(entity, 'description'))
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const editText = (next: string): void => {
    setText(next)
    setStaged(null)
    setMessage('')
  }

  const preview = async (): Promise<void> => {
    if (!sessionId) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setStaged(
        await requireStudioApi().previewPokedexDescriptionEdit({
          sessionId,
          species: speciesId,
          text
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The description could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
      setMessage('Description applied.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The description could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pokedex-overview editor-specialized-view">
      <header>
        <div>
          <span className="overview-kicker">Pokédex entry</span>
          <h2>{cleanReference(stringValue(entity, 'species') || stringValue(entity, 'name'))}</h2>
        </div>
      </header>
      <section className="species-facts-card">
        <OverviewDatum label="Category" value={stringValue(entity, 'category') || '—'} />
        <OverviewDatum
          label="Height"
          value={`${formatMeasurement(numberValue(entity, 'height'), 10)} m`}
        />
        <OverviewDatum
          label="Weight"
          value={`${formatMeasurement(numberValue(entity, 'weight'), 10)} kg`}
        />
      </section>
      <label className="description-editor">
        <span className="field-label">Description</span>
        <textarea onChange={(event) => editText(event.target.value)} rows={4} value={text} />
      </label>
      <div className="level-up-editor-actions">
        <button disabled={busy} onClick={() => void preview()} type="button">
          Preview changes
        </button>
        <button disabled={!staged || busy} onClick={() => void apply()} type="button">
          Apply
        </button>
      </div>
      {error ? <p className="level-up-editor-error">{error}</p> : null}
      {message ? <p className="level-up-editor-message">{message}</p> : null}
    </div>
  )
}

function ItemOverview({ entity }: { readonly entity: EditorEntityResult }): React.JSX.Element {
  return (
    <div className="item-overview editor-specialized-view">
      <section className="item-hero-card">
        <RomGraphic
          className="item-overview-icon"
          label={stringValue(entity, 'name')}
          value={stringValue(entity, 'icon')}
        />
        <div>
          <span className="overview-kicker">Item #{numberValue(entity, 'itemId')}</span>
          <h2>{stringValue(entity, 'name')}</h2>
          <p>{stringValue(entity, 'description') || 'No item description is mapped.'}</p>
        </div>
      </section>
      <section className="item-facts-card">
        <OverviewDatum label="Pocket" value={stringValue(entity, 'pocketName')} />
        <OverviewDatum label="Price" value={`₽ ${numberValue(entity, 'price').toLocaleString()}`} />
        <OverviewDatum label="Held effect" value={String(numberValue(entity, 'holdEffect'))} />
        <OverviewDatum label="Effect parameter" value={String(numberValue(entity, 'parameter'))} />
        <OverviewDatum label="Importance" value={String(numberValue(entity, 'importance'))} />
        <OverviewDatum label="Item type" value={String(numberValue(entity, 'itemType'))} />
      </section>
    </div>
  )
}

function ItemDescriptionOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  const itemId = numberValue(entity, 'itemId')
  const [text, setText] = useState(stringValue(entity, 'description'))
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const editText = (next: string): void => {
    setText(next)
    setStaged(null)
    setMessage('')
  }

  const preview = async (): Promise<void> => {
    if (!sessionId) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setStaged(
        await requireStudioApi().previewItemDescriptionEdit({ sessionId, item: itemId, text })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The description could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
      setMessage('Description applied.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The description could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="item-description-overview editor-specialized-view">
      <header>
        <div>
          <span className="overview-kicker">Item #{itemId}</span>
          <h2>{stringValue(entity, 'name')}</h2>
        </div>
      </header>
      <label className="description-editor">
        <span className="field-label">Description</span>
        <textarea onChange={(event) => editText(event.target.value)} rows={4} value={text} />
      </label>
      <div className="level-up-editor-actions">
        <button disabled={busy} onClick={() => void preview()} type="button">
          Preview changes
        </button>
        <button disabled={!staged || busy} onClick={() => void apply()} type="button">
          Apply
        </button>
      </div>
      {error ? <p className="level-up-editor-error">{error}</p> : null}
      {message ? <p className="level-up-editor-message">{message}</p> : null}
    </div>
  )
}

/**
 * One slot of the song table, with its audio.
 *
 * The reserved slots are shown rather than hidden: a table with holes in it is
 * the truth, and seeing which ids are unusable is useful when picking one.
 */
function Fact({
  label,
  value
}: {
  readonly label: string
  readonly value: string
}): React.JSX.Element {
  return (
    <div className="field-blueprint">
      <span className="field-label">{label}</span>
      <span className="input-preview">{value}</span>
    </div>
  )
}

function SongOverview({
  entity,
  sessionId,
  onDirtyChange
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
  readonly onDirtyChange?: (dirty: boolean) => void
}): React.JSX.Element {
  const songId = numberValue(entity, 'songAudioId')
  const category = stringValue(entity, 'category')
  const playable = songId >= 0
  /** Invalidates the simple player and instrument browser after score edits. */
  const [scoreRevision, setScoreRevision] = useState(0)

  return (
    <div className="song-overview editor-specialized-view">
      <section className="song-overview-card">
        <span className="overview-kicker">
          Song #{numberValue(entity, 'songId')} · {category}
        </span>
        <h2>{stringValue(entity, 'name')}</h2>
        <code className="song-overview-symbol">{stringValue(entity, 'symbol') || '—'}</code>
        {stringValue(entity, 'projectMusicReason') && (
          <p className="map-note">{stringValue(entity, 'projectMusicReason')}</p>
        )}

        {playable ? (
          <SongPlayer
            caption={category === 'Sound effect' ? 'effect' : 'song'}
            key={`player-${songId}-${scoreRevision}`}
            seconds={category === 'Music' ? 30 : 6}
            sessionId={sessionId}
            songId={songId}
          />
        ) : (
          <p className="map-note">
            {stringValue(entity, 'projectMusicReason')
              ? 'The source song is listed; playback needs a matching project build.'
              : 'This slot is reserved — its header declares no tracks, so the engine can never play it.'}
          </p>
        )}
      </section>

      {playable ? (
        <SongTimeline
          sourceDraft={entity.values.projectMusicEditable === true}
          readOnlyReason={
            entity.values.projectMusicEditable === true
              ? undefined
              : stringValue(entity, 'projectMusicReason') || undefined
          }
          onContentChange={() => setScoreRevision((revision) => revision + 1)}
          onDraftStateChange={onDirtyChange}
          sessionId={sessionId}
          songId={songId}
        />
      ) : null}
      {playable ? (
        <VoicePalette
          key={`voices-${songId}-${scoreRevision}`}
          sessionId={sessionId}
          songId={songId}
        />
      ) : null}

      {playable ? (
        <section className="song-overview-stats field-grid">
          <Fact label="Tracks" value={String(numberValue(entity, 'trackCount'))} />
          <Fact label="Tempo" value={`${numberValue(entity, 'tempo')} BPM`} />
          <Fact label="Notes per loop" value={String(numberValue(entity, 'noteCount'))} />
          <Fact label="Distinct voices" value={String(numberValue(entity, 'voicesUsed'))} />
          <Fact label="Loop length" value={`${numberValue(entity, 'loopBeats')} beats`} />
          <Fact label="Voicegroup" value={stringValue(entity, 'voicegroup') || '—'} />
        </section>
      ) : null}
    </div>
  )
}

export function TrainerOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  // Clamped to a real party: the reader only resolves six, so a record whose
  // size byte says more would otherwise render blank cards for the rest.
  const party = Array.from(
    { length: Math.min(6, numberValue(entity, 'partySize')) },
    (_, offset) => {
      const slot = offset + 1
      return {
        slot,
        species: cleanReference(stringValue(entity, `party${slot}Species`)),
        sprite: stringValue(entity, `party${slot}Sprite`),
        level: numberValue(entity, `party${slot}Level`),
        iv: numberValue(entity, `party${slot}Iv`),
        heldItem: cleanReference(stringValue(entity, `party${slot}HeldItem`)),
        moves: listValue(entity, `party${slot}Moves`).map(cleanReference)
      }
    }
  )
  const inventory = listValue(entity, 'trainerItems').map(cleanReference)
  // -1 is the reader's "this profile has not mapped a song" marker.
  const encounterSongId = numberValue(entity, 'encounterMusicSongId')
  const battleSongId = numberValue(entity, 'battleMusicSongId')

  return (
    <div className="trainer-overview editor-specialized-view">
      <section className="trainer-hero-card">
        <RomGraphic
          className="trainer-overview-portrait"
          label={`${stringValue(entity, 'name')} front portrait`}
          value={stringValue(entity, 'sprite')}
        />
        <div className="trainer-hero-copy">
          <span className="overview-kicker">
            Trainer #{numberValue(entity, 'trainerId')} ·{' '}
            {cleanReference(stringValue(entity, 'class'))}
          </span>
          <h2>{stringValue(entity, 'name') || 'Unnamed trainer'}</h2>
          <div className="trainer-badge-row">
            <span>{stringValue(entity, 'gender')}</span>
            <span>{booleanValue(entity, 'doubleBattle') ? 'Double battle' : 'Single battle'}</span>
            <span>{numberValue(entity, 'partySize')} Pokémon</span>
          </div>
          <div className="trainer-summary-facts">
            <OverviewDatum label="Party format" value={stringValue(entity, 'partyFormat')} />
            <OverviewDatum
              label="Base payout"
              value={`₽ ${numberValue(entity, 'money').toLocaleString()}`}
            />
            <OverviewDatum label="Encounter music" value={stringValue(entity, 'encounterMusic')} />
            <OverviewDatum label="AI flags" value={formatHex(numberValue(entity, 'aiFlags'))} />
          </div>
        </div>
      </section>

      <section className="trainer-music">
        <div className="trainer-music-slot">
          <span className="field-label">Encounter music</span>
          <p className="input-preview">{stringValue(entity, 'encounterMusic') || 'Unknown'}</p>
          <SongPlayer
            caption="encounter theme"
            seconds={12}
            sessionId={sessionId}
            songId={encounterSongId >= 0 ? encounterSongId : null}
          />
        </div>

        <div className="trainer-music-slot">
          <span className="field-label">Battle music</span>
          <p className="input-preview">{stringValue(entity, 'battleMusic') || 'Unknown'}</p>
          <p className="song-player-detail">
            Chosen by trainer class, not stored on the trainer — change the class to change this.
          </p>
          <SongPlayer
            caption="battle theme"
            seconds={20}
            sessionId={sessionId}
            songId={battleSongId >= 0 ? battleSongId : null}
          />
        </div>
      </section>

      <section className="trainer-party-section">
        <header>
          <div>
            <span className="overview-kicker">Party</span>
            <small>Edit this in the Party section.</small>
          </div>
          <small>{stringValue(entity, 'partyFormat')}</small>
        </header>
        {party.length === 0 ? (
          <div className="specialized-empty">This trainer has no mapped party.</div>
        ) : (
          <div className="trainer-party-grid">
            {party.map((member) => (
              <article className="trainer-party-card" key={member.slot}>
                <div className="trainer-party-heading">
                  <RomGraphic
                    className="trainer-party-sprite"
                    label={member.species}
                    value={member.sprite}
                  />
                  <div>
                    <span>Slot {member.slot}</span>
                    <h4>{member.species}</h4>
                    <strong>Lv. {member.level}</strong>
                  </div>
                </div>
                <div className="trainer-party-metadata">
                  <span>IV {member.iv}</span>
                  <span>{member.heldItem === '—' ? 'No held item' : member.heldItem}</span>
                </div>
                <div className="trainer-move-list">
                  {member.moves.length > 0 ? (
                    member.moves.map((move, index) => (
                      <span key={`${member.slot}:${index}:${move}`}>{move}</span>
                    ))
                  ) : (
                    <i>Default level-up moves</i>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="trainer-inventory-section">
        <div>
          <span className="overview-kicker">Battle inventory</span>
          <h3>{inventory.length} usable items</h3>
        </div>
        <div className="trainer-inventory-list">
          {inventory.length > 0 ? (
            inventory.map((item, index) => <span key={`${index}:${item}`}>{item}</span>)
          ) : (
            <i>No trainer items</i>
          )}
        </div>
      </section>
    </div>
  )
}

function CompatibilityOverview({
  entity
}: {
  readonly entity: EditorEntityResult
}): React.JSX.Element {
  const machines = listValue(entity, 'machineMoves')
  const tutors = listValue(entity, 'tutorMoves')
  return (
    <div className="compatibility-overview editor-specialized-view">
      <MoveCollection label="TM / HM compatibility" moves={machines} />
      <MoveCollection label="Move tutor compatibility" moves={tutors} />
    </div>
  )
}

/**
 * The number a picker option stands for — the same rule `trainer-options.ts`
 * already states, which this copy was written before and never caught up with.
 *
 * A ROM summary's id is `editorId:index`, which is the number. A project
 * summary's id names a constant, so `Number('moves:MOVE_TACKLE'.split(':')[1])`
 * is `NaN` and every option in the list matches nothing: the learnset card came
 * up with fifteen rows and fifteen empty move boxes.
 */
function moveIdOf(summary: EntityPageResult['items'][number]): number {
  return summary.numericId ?? Number(summary.id.split(':')[1])
}

function moveOptionsOf(
  items: EntityPageResult['items']
): readonly { value: number; label: string; keywords: string }[] {
  return items
    .map((item) => {
      const value = moveIdOf(item)
      return { value, label: `${item.label} · #${value}`, keywords: `${item.description ?? ''}` }
    })
    .filter((option) => option.value > 0)
}

function entityOptionsOf(
  items: EntityPageResult['items'],
  zeroLabel?: string
): readonly { value: number; label: string; keywords: string }[] {
  const mapped = items.map((item) => {
    const value = moveIdOf(item)
    return {
      value,
      label: value === 0 && zeroLabel ? zeroLabel : `${item.label} · #${value}`,
      keywords: `${item.description ?? ''} ${value}`
    }
  })
  if (!zeroLabel || mapped.some((option) => option.value === 0)) return mapped
  return [{ value: 0, label: zeroLabel, keywords: 'none' }, ...mapped]
}

async function fetchAllEntityPages(
  sessionId: string,
  editorId: string
): Promise<EntityPageResult['items']> {
  const collected: EntityPageResult['items'] = []
  let offset = 0
  let total = 1
  while (offset < total) {
    const page = await requireStudioApi().listEditorEntities(sessionId, editorId, {
      search: '',
      offset,
      limit: 400
    })
    collected.push(...page.items)
    total = page.total
    if (page.items.length === 0) break
    offset += page.items.length
  }
  return collected
}

function LevelUpOverview({
  entity,
  sessionId
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
}): React.JSX.Element {
  const speciesId = numberValue(entity, 'speciesId')
  const [moveCatalogue, setMoveCatalogue] = useState<EntityPageResult['items']>([])
  const [entries, setEntries] = useState<readonly LearnsetEntry[] | null>(null)
  const [sharedWith, setSharedWith] = useState<
    readonly { readonly id: string; readonly describedBy: string }[]
  >([])
  const [acceptShared, setAcceptShared] = useState(false)
  const [staged, setStaged] = useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!sessionId) return
    let live = true
    void fetchAllEntityPages(sessionId, 'moves').then((items) => {
      if (live) setMoveCatalogue(items)
    })
    return () => {
      live = false
    }
  }, [sessionId])

  useEffect(() => {
    if (!sessionId) return
    let live = true
    void (async () => {
      if (!live) return
      setError('')
      setMessage('')
      setStaged(null)
      setAcceptShared(false)
      try {
        const result = await requireStudioApi().readLearnsetEntries(sessionId, speciesId)
        if (live) {
          setEntries(result.entries)
          setSharedWith(result.sharedWith)
        }
      } catch (cause) {
        if (live) {
          setEntries(null)
          setError(cause instanceof Error ? cause.message : 'The learnset could not be read.')
        }
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, speciesId])

  const moveOptions = moveOptionsOf(moveCatalogue)
  const shared = sharedWith.filter((consumer) => consumer.id !== String(speciesId))
  const dirty = staged !== null

  const updateEntry = (index: number, next: LearnsetEntry): void => {
    if (!entries) return
    setEntries(entries.map((entry, position) => (position === index ? next : entry)))
    setStaged(null)
    setMessage('')
  }

  const removeEntry = (index: number): void => {
    if (!entries) return
    setEntries(entries.filter((_, position) => position !== index))
    setStaged(null)
    setMessage('')
  }

  const addEntry = (): void => {
    if (!entries || entries.length >= 63) return
    const defaultMove = moveOptions[0]?.value ?? 1
    const lastLevel = entries.at(-1)?.level ?? 1
    setEntries([...entries, { level: Math.min(lastLevel, 100), move: defaultMove }])
    setStaged(null)
    setMessage('')
  }

  const preview = async (): Promise<void> => {
    if (!sessionId || !entries) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const sorted = [...entries].sort((a, b) => a.level - b.level)
      setStaged(
        await requireStudioApi().previewLearnsetEdit({
          sessionId,
          species: speciesId,
          entries: sorted,
          acceptShared
        })
      )
      setEntries(sorted)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The learnset could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      const refreshed = await requireStudioApi().readLearnsetEntries(sessionId, speciesId)
      setEntries(refreshed.entries)
      setSharedWith(refreshed.sharedWith)
      setStaged(null)
      setMessage('Learnset applied.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The learnset could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  const detach = async (): Promise<void> => {
    if (!sessionId) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const detachPreview = await requireStudioApi().previewLearnsetDetach({
        sessionId,
        species: speciesId
      })
      await requireStudioApi().applyChangeSet(sessionId, detachPreview.id)
      const refreshed = await requireStudioApi().readLearnsetEntries(sessionId, speciesId)
      setEntries(refreshed.entries)
      setSharedWith(refreshed.sharedWith)
      setAcceptShared(false)
      setStaged(null)
      setMessage('Detached — this species now has its own copy of the learnset.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The learnset could not be detached.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="level-up-overview editor-specialized-view">
      <header>
        <div>
          <span className="overview-kicker">Level-up learnset</span>
          <h2>{cleanReference(stringValue(entity, 'species') || stringValue(entity, 'name'))}</h2>
        </div>
        <strong>{entries?.length ?? 0} moves</strong>
      </header>

      {shared.length > 0 ? (
        <div className="level-up-shared-warning">
          <p>
            This learnset is shared by {shared.map((consumer) => consumer.describedBy).join(', ')}.
            Editing it changes their level-up moves too — unless this species gets its own copy
            first.
          </p>
          <div className="level-up-shared-warning-actions">
            <label>
              <input
                checked={acceptShared}
                onChange={(event) => setAcceptShared(event.target.checked)}
                type="checkbox"
              />
              Edit the shared learnset for all of them
            </label>
            <button disabled={busy} onClick={() => void detach()} type="button">
              Detach — give this species its own copy
            </button>
          </div>
        </div>
      ) : null}

      <div className="level-up-timeline level-up-editor">
        {(entries ?? []).map((entry, index) => (
          <div className="level-up-entry level-up-entry-editable" key={index}>
            <input
              aria-label={`move ${index + 1} level`}
              max={100}
              min={0}
              onChange={(event) =>
                updateEntry(index, {
                  ...entry,
                  level: Math.max(0, Math.min(100, Number(event.target.value) || 0))
                })
              }
              type="number"
              value={entry.level}
            />
            <FilterSelect
              ariaLabel={`move ${index + 1} move`}
              onChange={(move) => updateEntry(index, { ...entry, move })}
              options={moveOptions}
              placeholder="Filter moves…"
              value={entry.move}
            />
            <button
              aria-label={`remove move ${index + 1}`}
              disabled={busy}
              onClick={() => removeEntry(index)}
              type="button"
            >
              Remove
            </button>
          </div>
        ))}
      </div>

      <div className="level-up-editor-actions">
        <button
          disabled={!entries || entries.length >= 63 || busy}
          onClick={addEntry}
          type="button"
        >
          Add move
        </button>
        <button
          disabled={!entries || busy || (shared.length > 0 && !acceptShared)}
          onClick={() => void preview()}
          type="button"
        >
          Preview changes
        </button>
        <button disabled={!dirty || busy} onClick={() => void apply()} type="button">
          Apply
        </button>
      </div>
      {error ? <p className="level-up-editor-error">{error}</p> : null}
      {message ? <p className="level-up-editor-message">{message}</p> : null}
    </div>
  )
}

function MoveCollection({
  label,
  moves
}: {
  readonly label: string
  readonly moves: readonly string[]
}): React.JSX.Element {
  return (
    <section className="move-collection">
      <header>
        <span>{label}</span>
        <strong>{moves.length}</strong>
      </header>
      <div className="move-chip-grid">
        {moves.length > 0 ? (
          moves.map((move, index) => {
            const [source, ...rest] = move.split(' · ')
            return (
              <span className="move-chip" key={`${index}:${move}`}>
                <small>{source}</small>
                <strong>{cleanReference(rest.join(' · '))}</strong>
              </span>
            )
          })
        ) : (
          <div className="specialized-empty">No compatible moves.</div>
        )}
      </div>
    </section>
  )
}

function OverviewDatum({
  label,
  value
}: {
  readonly label: string
  readonly value: string
}): React.JSX.Element {
  return (
    <div className="overview-datum">
      <span>{label}</span>
      <strong>{value || '—'}</strong>
    </div>
  )
}

function TypeGraphic({
  value,
  fallback
}: {
  readonly value: string
  readonly fallback: string
}): React.JSX.Element {
  return value.startsWith('data:image/') ? (
    <span className="type-graphic">
      <img alt={`${fallback} type`} src={value} />
    </span>
  ) : (
    <span className="type-graphic type-graphic--fallback">{fallback}</span>
  )
}

function RomGraphic({
  value,
  label,
  className
}: {
  readonly value: string
  readonly label: string
  readonly className: string
}): React.JSX.Element {
  return (
    <span className={`rom-graphic ${className}`}>
      {value.startsWith('data:image/') ? <img alt={label} src={value} /> : <i>No graphic</i>}
    </span>
  )
}

interface EvolutionPathNode {
  readonly speciesId: number
  readonly name: string
  readonly sprite: string
  readonly current: boolean
}

interface EvolutionPathStep {
  readonly slot: number
  readonly method: string
  readonly condition: string
  readonly editable: boolean
}

interface EvolutionPathView {
  readonly nodes: readonly EvolutionPathNode[]
  readonly steps: readonly EvolutionPathStep[]
}

function evolutionPaths(entity: EditorEntityResult): readonly EvolutionPathView[] {
  return Array.from({ length: numberValue(entity, 'evolutionPathCount') }, (_, pathOffset) => {
    const pathIndex = pathOffset + 1
    const nodeCount = numberValue(entity, `evolutionPath${pathIndex}NodeCount`)
    return {
      nodes: Array.from({ length: nodeCount }, (_, nodeOffset) => {
        const nodeIndex = nodeOffset + 1
        const prefix = `evolutionPath${pathIndex}Node${nodeIndex}`
        return {
          speciesId: numberValue(entity, `${prefix}SpeciesId`),
          name: cleanReference(stringValue(entity, `${prefix}Name`)),
          sprite: stringValue(entity, `${prefix}Sprite`),
          current: booleanValue(entity, `${prefix}Current`)
        }
      }),
      steps: Array.from({ length: Math.max(0, nodeCount - 1) }, (_, stepOffset) => {
        const stepIndex = stepOffset + 1
        const prefix = `evolutionPath${pathIndex}Step${stepIndex}`
        return {
          slot: numberValue(entity, `${prefix}Slot`),
          method: stringValue(entity, `${prefix}Method`),
          condition: stringValue(entity, `${prefix}Condition`),
          editable: booleanValue(entity, `${prefix}Editable`)
        }
      })
    }
  })
}

function stringValue(entity: EditorEntityResult, key: string): string {
  const value = entity.values[key]
  return typeof value === 'string' ? value : ''
}

function numberValue(entity: EditorEntityResult, key: string): number {
  const value = entity.values[key]
  return typeof value === 'number' ? value : 0
}

function booleanValue(entity: EditorEntityResult, key: string): boolean {
  return entity.values[key] === true
}

function listValue(entity: EditorEntityResult, key: string): readonly string[] {
  const value = entity.values[key]
  return Array.isArray(value) ? value : []
}

function cleanReference(value: string): string {
  return value.replace(/^#\d+\s*·\s*/u, '') || '—'
}

function formatMeasurement(value: number, divisor: number): string {
  return (value / divisor).toFixed(1)
}

function formatHex(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(8, '0')}`
}
