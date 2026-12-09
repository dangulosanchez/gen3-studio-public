import type {
  ChangeSetPreview,
  EditorEntityResult,
  EntityPageResult,
  ScriptTrainerReference,
  ScriptView,
  TrainerCreationOptions
} from '@gen3/contracts'
import React from 'react'
import { TrainerOverview } from '@renderer/editor/SpecializedEntityViews'
import { FilterSelect } from '@renderer/overworld/FilterSelect'
import { requireStudioApi } from '@renderer/studio-api'
import {
  EventSourcePicker,
  type EventScriptSource
} from '@renderer/script-debugger/EventSourcePicker'
import { EventContextPreview } from '@renderer/script-debugger/EventContextPreview'
import { DialogueTextEditor } from '@renderer/dialogue-creator/DialogueTextEditor'
import { dialogueProblem } from '@renderer/dialogue-creator/dialogue-problem'
import { TrainerIdentityEditor } from '@renderer/trainers/TrainerIdentityEditor'
import { TrainerPartyEditor } from '@renderer/trainers/TrainerPartyEditor'
import { mapLabel } from '../map/map-identity'

interface InstallerDraft {
  readonly introText: string
  readonly defeatText: string
  readonly afterText: string
  readonly sightRange: string
}

/**
 * A trainer that does not exist yet.
 *
 * A name and defaults, deliberately. Class, sprite, music, AI and the party all
 * have real editors on this same page — `TrainerIdentityEditor` and
 * `TrainerPartyEditor`, the ones the Trainers editor mounts — and they work on
 * a record that exists. A second set of fields here would be a worse copy of
 * both, so this form's whole job is to get the record made.
 */
interface NewTrainerDraft {
  readonly name: string
}

const freshNewTrainer = (): NewTrainerDraft => ({ name: '' })

/**
 * What a brand new trainer is before anyone edits it.
 *
 * Chosen from the project's own vocabulary at call time rather than hard-coded,
 * because a class this project does not spell this way fails the build.
 */
const defaultsFor = (
  options: TrainerCreationOptions | null
): {
  trainerClass: string
  pic: string
  gender?: string
  music?: string
  ai?: string
  species: string
} => {
  const pick = (values: readonly string[], wanted: string): string =>
    values.includes(wanted) ? wanted : (values[0] ?? wanted)
  return {
    trainerClass: pick(options?.classes ?? [], 'Youngster'),
    pic: pick(options?.pics ?? [], 'Youngster'),
    gender: options?.genders.includes('Male') ? 'Male' : undefined,
    music: options?.music.includes('Male') ? 'Male' : undefined,
    ai: options?.ai.includes('Basic Trainer') ? 'Basic Trainer' : undefined,
    species: pick(options?.species ?? [], 'Zigzagoon')
  }
}

/**
 * In the dialogue editor's `{XX}` form, broken where the box needs it. The
 * first and last used to be one unbroken line each — 228 and 244 pixels in a
 * 216-pixel box — so every trainer made from the defaults ran off the screen.
 */
const freshInstallerDraft = (): InstallerDraft => ({
  introText: "You look like a strong Trainer.{FE}Let's battle!",
  defeatText: 'That was a great battle!',
  afterText: "I'll keep training.{FE}Let's battle again sometime!",
  sightRange: '3'
})

/** Why one of the installer's three lines cannot be staged, or null. */
function installerDialogueProblem(label: string, text: string): string | null {
  if (text.trim() === '') return `${label} dialogue cannot be empty.`
  const problem = dialogueProblem(text)
  return problem === null ? null : `${label} dialogue: ${problem}`
}

function parseInteger(text: string, maximum: number): number | null {
  const trimmed = text.trim()
  if (!/^(?:0x[0-9a-f]+|\d+)$/iu.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null
}

export function TrainerWorkspace({
  sessionId,
  documentVersion,
  onDraftStateChange
}: {
  readonly sessionId: string | null
  readonly documentVersion: number
  readonly onDraftStateChange: (dirty: boolean, label: string) => void
}): React.JSX.Element {
  const [source, setSource] = React.useState<EventScriptSource | null>(null)
  const [scriptAnswer, setScriptAnswer] = React.useState<{
    readonly pointer: number
    readonly view: ScriptView | null
    readonly error: string
  } | null>(null)
  const [trainerId, setTrainerId] = React.useState(0)
  const [entityAnswer, setEntityAnswer] = React.useState<{
    readonly trainerId: number
    readonly entity: EditorEntityResult | null
    readonly error: string
  } | null>(null)
  const [trainerCatalogue, setTrainerCatalogue] = React.useState<EntityPageResult['items']>([])
  const [partyDirty, setPartyDirty] = React.useState(false)
  const [identityDirty, setIdentityDirty] = React.useState(false)
  const [installerDraft, setInstallerDraft] = React.useState<InstallerDraft>(freshInstallerDraft)
  const [installerTouched, setInstallerTouched] = React.useState(false)
  const [installerStaged, setInstallerStaged] = React.useState<ChangeSetPreview | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const sourceIdRef = React.useRef<string | null>(null)

  /**
   * What this document can offer when making a trainer.
   *
   * Loaded per session rather than per NPC: the vocabulary and the roster are
   * properties of the project, and re-reading `trainers.party` for every click
   * on a person would be the same answer each time.
   */
  const [creation, setCreation] = React.useState<TrainerCreationOptions | null>(null)
  const [mode, setMode] = React.useState<'new' | 'existing'>('new')
  const [newTrainer, setNewTrainer] = React.useState<NewTrainerDraft>(freshNewTrainer())

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    requireStudioApi()
      .readTrainerCreationOptions(sessionId)
      .then((options) => {
        if (!live) return
        setCreation(options)
        // A ROM cannot mint one, so it opens on the picker it does have.
        setMode(options.available ? 'new' : 'existing')
      })
      .catch(() => {
        if (live) setCreation(null)
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  const chooseSource = React.useCallback((next: EventScriptSource | null): void => {
    if (next?.id !== sourceIdRef.current) {
      sourceIdRef.current = next?.id ?? null
      setInstallerDraft(freshInstallerDraft())
      setInstallerTouched(false)
      setInstallerStaged(null)
      setTrainerId(0)
      setError('')
    }
    setSource(next)
  }, [])

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    void (async () => {
      try {
        const readAll = async (editorId: string): Promise<EntityPageResult['items']> => {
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
        // Only the installer's picker needs a list here. Species, item, and
        // move names belong to the editors that use them, which read their own.
        const trainers = await readAll('trainers')
        if (live) setTrainerCatalogue(trainers)
      } catch {
        if (live) setTrainerCatalogue([])
      }
    })()
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  /**
   * Which trainers this NPC already battles, asked of whichever document is
   * open.
   *
   * This replaced `findTrainerIds(view)`. That read a decoded ROM script, so on
   * a project it was always empty — which is why the page could not tell you
   * the person was already a trainer, and why identity, portrait, music, AI and
   * party never appeared. Those editors were always able to read a project;
   * nothing ever told them which record to open.
   */
  const [references, setReferences] = React.useState<{
    readonly key: string
    readonly found: readonly ScriptTrainerReference[]
  } | null>(null)

  const sourceKey = source?.event
    ? `${source.map.group}.${source.map.number}:${source.event.index}`
    : ''

  React.useEffect(() => {
    if (!sessionId || !source?.event || sourceKey === '') return
    let live = true
    requireStudioApi()
      .readScriptTrainers({
        sessionId,
        group: source.map.group,
        number: source.map.number,
        eventIndex: source.event.index
      })
      .then((found) => {
        if (!live) return
        setReferences({ key: sourceKey, found })
        // Open on the battle this person already runs, so the editors below
        // land on the right record without anyone choosing it.
        setTrainerId(found[0]?.id ?? 0)
      })
      .catch(() => {
        if (live) setReferences({ key: sourceKey, found: [] })
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId, source, sourceKey])

  React.useEffect(() => {
    if (!sessionId || !source) return
    // A project names its scripts instead of addressing them, and the decoder
    // reads ROM addresses. Asking it to decode address zero reported "could not
    // read script at 0x0" on every NPC in a project; the installer below does
    // not need the decode at all, because it reaches the event by map and index
    // and reads the script field as a name.
    // `chooseSource` has already reset the trainer id, so there is nothing to
    // set here — just do not ask the decoder for address zero.
    if (source.scriptLabel !== null) return
    let live = true
    requireStudioApi()
      .readScript(sessionId, source.pointer)
      .then((view) => {
        if (!live) return
        setScriptAnswer({ pointer: source.pointer, view, error: '' })
      })
      .catch((cause: unknown) => {
        if (live)
          setScriptAnswer({
            pointer: source.pointer,
            view: null,
            error: cause instanceof Error ? cause.message : String(cause)
          })
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId, source])

  React.useEffect(() => {
    if (!sessionId || trainerId === 0) return
    let live = true
    requireStudioApi()
      .readEditorEntity(sessionId, 'trainers', `trainers:${trainerId}`)
      .then((entity) => {
        if (!live) return
        setEntityAnswer({ trainerId, entity, error: '' })
      })
      .catch((cause: unknown) => {
        if (live)
          setEntityAnswer({
            trainerId,
            entity: null,
            error: cause instanceof Error ? cause.message : String(cause)
          })
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId, trainerId])

  const view =
    scriptAnswer !== null && scriptAnswer.pointer === source?.pointer ? scriptAnswer.view : null
  const found = references?.key === sourceKey ? references.found : []
  const trainerIds = found
    .map((reference) => reference.id)
    .filter((id): id is number => id !== null)
  const trainerStatement = view?.blocks
    .flatMap((block) => block.statements)
    .find((statement) =>
      statement.args.some(
        (argument) => argument.domain === 'trainer' && argument.value === trainerId
      )
    )
  const battleLines =
    trainerStatement?.args
      .filter((argument) => argument.domain === 'text')
      .map((argument) => argument.text.replace(/^"|"$/gu, '').replace(/ ¶ /gu, ' ')) ?? []
  const entity =
    trainerIds.includes(trainerId) && entityAnswer?.trainerId === trainerId
      ? entityAnswer.entity
      : null
  const hasInstallerDraft = installerTouched || installerStaged !== null
  React.useEffect(
    () => onDraftStateChange(identityDirty || partyDirty || hasInstallerDraft, 'trainer workspace'),
    [hasInstallerDraft, identityDirty, onDraftStateChange, partyDirty]
  )

  /**
   * Every trainer by the name a script has to use, not only the one shown in
   * battle.
   *
   * A display name is neither unique nor referenced by anything: rename a
   * trainer and nothing on screen still connects it to the `TRAINER_*` a map
   * must name. Where it already stands is on the row for the same reason — the
   * defeat flag comes from the id, so taking a record that is already somewhere
   * makes two NPCs share one flag, and nothing else in this app would say so.
   */
  const recordsById = React.useMemo(
    () =>
      new Map<number, TrainerCreationOptions['records'][number]>(
        (creation?.records ?? []).map((record) => [record.id, record])
      ),
    [creation]
  )
  const catalogueById = React.useMemo(
    () => new Map(trainerCatalogue.map((entry) => [Number(entry.id.split(':')[1]), entry])),
    [trainerCatalogue]
  )

  /**
   * One way of naming a trainer, used everywhere one is shown.
   *
   * The name leads because that is what a person looks one up by; the constant
   * follows because that is what a script has to write and a display name is
   * neither unique nor referenced by anything. `Trainer #674` — which is what
   * every one of these read on a project, since the label came from a decoded
   * ROM argument and a project has no decode — tells you nothing at all.
   */
  const trainerLabel = React.useCallback(
    (id: number): string => {
      const name = catalogueById.get(id)?.label
      const constant = recordsById.get(id)?.constant
      const parts = [name, constant, `#${id}`].filter((part) => part !== undefined && part !== '')
      return parts.join(' · ')
    },
    [catalogueById, recordsById]
  )

  /** Everything worth typing to find this trainer. */
  const trainerKeywords = React.useCallback(
    (id: number): string => {
      const entry = catalogueById.get(id)
      const record = recordsById.get(id)
      return [
        entry?.label ?? '',
        entry?.description ?? '',
        (entry?.badges ?? []).join(' '),
        record?.constant ?? '',
        record?.usedOn.join(' ') ?? '',
        record?.alsoIn.join(' ') ?? '',
        `trainer ${id}`
      ].join(' ')
    },
    [catalogueById, recordsById]
  )

  const trainerOptions = trainerCatalogue.map((trainer) => {
    const id = Number(trainer.id.split(':')[1])
    const record = recordsById.get(id)
    const claims = [
      ...(record?.usedOn ?? []),
      // Shown by file, because "battle_setup.c" is the answer to why a record
      // with no map is still spoken for.
      ...(record?.alsoIn ?? []).map((file) => file.split('/').pop() as string)
    ]
    return {
      value: id,
      label: `${trainerLabel(id)}${claims.length > 0 ? ` · used by ${claims.join(', ')}` : ' · unused'}`,
      keywords: trainerKeywords(id)
    }
  })
  const chosenRecord = recordsById.get(trainerId)

  /**
   * True when this person already battles the player.
   *
   * Two pieces of evidence, because either can be true alone: the object's
   * `trainer_type` is what makes the game challenge on sight, and a
   * `trainerbattle` in the script is what picks the party. An NPC with one and
   * not the other is a mistake worth seeing rather than papering over.
   */
  const alreadyTrainer = (() => {
    const field = source?.event?.fields.find((entry) => entry.key === 'trainerType')
    return (field !== undefined && field.value !== 0) || found.length > 0
  })()

  const updateInstaller = (changes: Partial<InstallerDraft>): void => {
    setInstallerDraft((current) => ({ ...current, ...changes }))
    setInstallerTouched(true)
    setInstallerStaged(null)
    setError('')
  }

  const previewInstaller = async (): Promise<void> => {
    if (!sessionId || !source?.event) return
    if (mode === 'existing' && trainerId === 0) {
      setError('Choose the existing trainer record this NPC should use.')
      return
    }
    const sightRange = parseInteger(installerDraft.sightRange, 15)
    if (sightRange === null || sightRange < 1) {
      setError('Sight range must be between 1 and 15 tiles.')
      return
    }
    const dialogue =
      installerDialogueProblem('Before-battle', installerDraft.introText) ??
      installerDialogueProblem('Defeat', installerDraft.defeatText) ??
      installerDialogueProblem('After-battle', installerDraft.afterText)
    if (dialogue !== null) {
      setError(dialogue)
      return
    }
    if (mode === 'new') {
      if (newTrainer.name.trim() === '') {
        setError('Give the trainer a name — it is what the player sees in battle.')
        return
      }
      const defaults = defaultsFor(creation)
      setBusy(true)
      setError('')
      try {
        setInstallerStaged(
          await requireStudioApi().previewTrainerCreateAndInstall({
            sessionId,
            group: source.map.group,
            number: source.map.number,
            eventIndex: source.event.index,
            expectedScriptPointer: source.pointer,
            trainerName: newTrainer.name.trim(),
            trainerClass: defaults.trainerClass,
            pic: defaults.pic,
            gender: defaults.gender,
            music: defaults.music,
            ai: defaults.ai,
            party: [{ species: defaults.species, level: 5 }],
            introText: installerDraft.introText,
            defeatText: installerDraft.defeatText,
            afterText: installerDraft.afterText,
            sightRange
          })
        )
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The trainer could not be prepared.')
      } finally {
        setBusy(false)
      }
      return
    }
    setBusy(true)
    setError('')
    try {
      setInstallerStaged(
        await requireStudioApi().previewTrainerEventLogicInstall({
          sessionId,
          group: source.map.group,
          number: source.map.number,
          eventIndex: source.event.index,
          expectedScriptPointer: source.pointer,
          trainerId,
          introText: installerDraft.introText,
          defeatText: installerDraft.defeatText,
          afterText: installerDraft.afterText,
          sightRange
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The trainer event could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const applyInstaller = async (): Promise<void> => {
    if (!sessionId || !source || !installerStaged) return
    setBusy(true)
    setError('')
    try {
      await requireStudioApi().applyChangeSet(sessionId, installerStaged.id)
      const render = await requireStudioApi().readMapRender(
        sessionId,
        source.map.group,
        source.map.number
      )
      const installed = render.events.find(
        (event) => event.kind === 'object' && event.index === source.event?.index
      )
      // `scriptKey`, not `script`: a project names the new script rather than
      // addressing it, so `script` is null there and this used to report every
      // successful project install as a failure.
      if (!installed?.scriptKey) {
        throw new Error('The change applied, but the installed script could not be read back.')
      }
      setInstallerStaged(null)
      setInstallerTouched(false)
      setSource({
        ...source,
        pointer: installed.script ?? 0,
        scriptLabel: installed.script === null ? installed.scriptKey : null,
        event: installed,
        render
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The trainer event could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="event-workbench trainer-workspace">
      <header className="event-workbench-hero">
        <div>
          <span className="overview-kicker">Character → battle</span>
          <h1>Trainer Workspace</h1>
        </div>
        <p>
          Start with the person standing on a map. Follow their actual trainerbattle reference into
          identity, portrait, music, AI, inventory, and party.
        </p>
      </header>
      <EventSourcePicker
        documentVersion={documentVersion}
        objectsOnly
        onChange={chooseSource}
        sessionId={sessionId}
      />
      {!source ? (
        <section className="workbench-welcome">
          <strong>Choose an NPC.</strong>
          <p>
            Pick any NPC, with a script or without one. Existing trainers open as one connected
            battle workspace; anyone else can be turned into a trainer with a safely allocated event
            recipe.
          </p>
        </section>
      ) : null}
      {source ? (
        <>
          <div className="trainer-context-row">
            <EventContextPreview source={source} />
            <section className="trainer-link-strip">
              <div>
                <span className="overview-kicker">Map character</span>
                <strong>{source.title}</strong>
                <small>
                  {mapLabel(source.map)} · ({source.event?.x}, {source.event?.y}) · graphics #
                  {source.event?.graphicsId ?? 'dynamic'}
                </small>
                {battleLines.length > 0 ? (
                  <div className="trainer-script-evidence">
                    <span>Battle-entry dialogue</span>
                    {battleLines.slice(0, 2).map((line, index) => (
                      <blockquote key={`${trainerId}:${index}`}>{line}</blockquote>
                    ))}
                  </div>
                ) : null}
              </div>
              <span className="trainer-link-arrow">→</span>
              <div>
                <span className="overview-kicker">Script linkage</span>
                {trainerIds.length ? (
                  <FilterSelect
                    ariaLabel="linked trainer"
                    onChange={setTrainerId}
                    options={trainerIds.map((id) => ({
                      value: id,
                      label: trainerLabel(id),
                      keywords: trainerKeywords(id)
                    }))}
                    value={trainerId}
                  />
                ) : (
                  <strong>{source.scriptLabel || 'No trainerbattle reference'}</strong>
                )}
                <small>
                  {found.length > 0
                    ? `This script runs ${found.length === 1 ? 'a battle' : `${found.length} battles`}; the record${found.length === 1 ? ' is' : 's are'} open below.`
                    : source.scriptLabel
                      ? 'This script runs no trainerbattle yet. Making one below edits the map’s ' +
                        'scripts.pory directly.'
                      : source.scriptLabel === ''
                        ? 'This NPC has no script yet. Making them a trainer below writes one ' +
                          'into the map’s scripts.pory.'
                        : trainerIds.length
                          ? `${trainerIds.length} explicit trainer ${trainerIds.length === 1 ? 'reference' : 'references'} found`
                          : 'This script does not currently make the NPC a trainer.'}
                </small>
              </div>
            </section>
          </div>
          {scriptAnswer?.pointer === source.pointer && scriptAnswer.error ? (
            <p className="workbench-error">{scriptAnswer.error}</p>
          ) : null}
          {/* On a ROM the decoded script is the evidence that this NPC has no
              battle yet, and that we understood what we would be replacing. A
              project has no decode and needs none: the installer reaches the
              event by map and index, and refuses there if the object is a
              clone, already carries trainer metadata, or the map has no
              scripts.pory. Requiring `view` here hid the whole installer on
              every project — the one thing that did work. */}
          {/* What this person's script already does, named the way a script has
              to name it. Shown beside the editors rather than instead of them:
              once the record is known the editors below are the answer, and
              this is the line that says which record and whether anyone else
              is using it. */}
          {found.length > 0 ? (
            <section className="trainer-linkage">
              <span className="overview-kicker">Already a trainer</span>
              <ul>
                {found.map((reference) => {
                  const shared =
                    reference.id === null ? [] : (recordsById.get(reference.id)?.usedOn ?? [])
                  return (
                    <li key={reference.constant ?? String(reference.id)}>
                      {reference.id !== null ? (
                        <>
                          <strong>{catalogueById.get(reference.id)?.label ?? ''}</strong>{' '}
                        </>
                      ) : null}
                      <code>{reference.constant ?? `trainer #${reference.id}`}</code>
                      {reference.constant && reference.id !== null ? ` · #${reference.id}` : ''}
                      {shared.length > 1 ? (
                        <strong className="workbench-error">
                          {` — also battled on ${shared.filter((map) => map !== source.map.name).join(', ')}. `}
                          They share one defeat flag, so beating either marks both.
                        </strong>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}
          {alreadyTrainer && found.length === 0 ? (
            <section className="trainer-linkage">
              <span className="overview-kicker">Check this one</span>
              <p>
                This object is marked as a trainer, so the game challenges the player on sight, but
                its script runs no <code>trainerbattle</code>. One without the other usually means a
                half-finished edit.
              </p>
            </section>
          ) : null}
          {trainerIds.length === 0 && !alreadyTrainer && (view || source.scriptLabel !== null) ? (
            <section className="trainer-installer">
              <header>
                <div>
                  <span className="overview-kicker">Safe Event Logic Composer</span>
                  <h2>Make this NPC a trainer</h2>
                </div>
                <p>
                  Choose an existing battle, write the three moments the player sees, then review
                  one forked script before it touches the ROM.
                </p>
              </header>
              <div className="trainer-installer-grid">
                <div className="trainer-installer-steps">
                  <label>
                    <b>1</b>
                    <span>
                      <strong>Battle to use</strong>
                      <small>
                        {creation?.available
                          ? `A new trainer takes id ${creation.nextId}; ${creation.headroom} ` +
                            `id${creation.headroom === 1 ? '' : 's'} left before the flag map moves.`
                          : (creation?.unavailableReason ??
                            'Search all trainer records by name, class, or number.')}
                      </small>
                    </span>
                    <div className="trainer-mode-tabs" role="tablist">
                      {(
                        [
                          ['new', 'Make a new trainer'],
                          ['existing', 'Use an existing one']
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          aria-selected={mode === value}
                          className={
                            mode === value ? 'map-view-tab map-view-tab--active' : 'map-view-tab'
                          }
                          disabled={value === 'new' && !creation?.available}
                          key={value}
                          onClick={() => {
                            setMode(value)
                            setInstallerStaged(null)
                            setInstallerTouched(true)
                            setError('')
                          }}
                          role="tab"
                          type="button"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </label>

                  {mode === 'existing' ? (
                    <label>
                      <b>2</b>
                      <span>
                        <strong>Which record</strong>
                        <small>
                          Rows say the name a script must use, and where that record already stands.
                          Taking one that is already somewhere makes both NPCs share a defeat flag.
                        </small>
                      </span>
                      <FilterSelect
                        ariaLabel="trainer battle to install"
                        onChange={(id) => {
                          setTrainerId(id)
                          setInstallerTouched(true)
                          setInstallerStaged(null)
                          setError('')
                        }}
                        options={trainerOptions}
                        placeholder="Filter by name, TRAINER_ constant, map, or id…"
                        value={trainerId}
                      />
                      {chosenRecord ? (
                        <small
                          className={
                            chosenRecord.usedOn.length > 0 || chosenRecord.alsoIn.length > 0
                              ? 'workbench-error'
                              : ''
                          }
                        >
                          <code>{chosenRecord.constant}</code>
                          {chosenRecord.usedOn.length > 0
                            ? ` is already battled on ${chosenRecord.usedOn.join(', ')} — both NPCs would share one defeat flag.`
                            : chosenRecord.alsoIn.length > 0
                              ? // The case that used to read as free. A rematch chain or a
                                // Match Call entry never puts a trainer on a second map, so
                                // "not placed on any map" was true and useless.
                                ` is on no map, but ${chosenRecord.alsoIn.join(' and ')} still names it — a rematch chain or Match Call entry. Taking it rewrites whoever that is.`
                              : ' is not referenced anywhere, so taking it is safe.'}
                        </small>
                      ) : null}
                    </label>
                  ) : (
                    <label>
                      <b>2</b>
                      <span>
                        <strong>Their name</strong>
                        <small>
                          Everything else starts at a sensible default. Once this is applied the
                          record exists, and the identity and party editors below — the same ones
                          the Trainers editor uses — are how you set the class, sprite, music, AI
                          and the rest of the team.
                        </small>
                      </span>
                      <input
                        maxLength={20}
                        onChange={(event) => {
                          setNewTrainer((current) => ({ ...current, name: event.target.value }))
                          setInstallerTouched(true)
                          setInstallerStaged(null)
                          setError('')
                        }}
                        placeholder="BEN"
                        type="text"
                        value={newTrainer.name}
                      />
                    </label>
                  )}
                  <label>
                    <b>2</b>
                    <span>
                      <strong>Sight range</strong>
                      <small>How many tiles away this NPC notices the player.</small>
                    </span>
                    <input
                      max={15}
                      min={1}
                      onChange={(event) => updateInstaller({ sightRange: event.target.value })}
                      type="number"
                      value={installerDraft.sightRange}
                    />
                  </label>
                  <div className="trainer-installer-safety">
                    <strong>What Prepare will do</strong>
                    <span>
                      {mode === 'new'
                        ? `✓ Declare a new trainer as id ${creation?.nextId ?? '?'} and give it a party`
                        : '✓ Keep the chosen trainer and its party unchanged'}
                    </span>
                    <span>✓ Allocate a new script and dialogue bundle in verified free space</span>
                    <span>✓ Repoint only NPC #{source.event?.label.replace('#', '')}</span>
                    <span>✓ Decode the candidate again before Apply is enabled</span>
                  </div>
                </div>
                {/* Divs, not labels: a label forwards any click on its blank space to
                    its first control, which here is the editor's "New line" button. */}
                <div className="trainer-installer-dialogue">
                  <div>
                    <span>
                      <strong>Before battle</strong>
                      <small>Spoken when the trainer challenges the player.</small>
                    </span>
                    <DialogueTextEditor
                      busy={busy}
                      onChange={(text) => updateInstaller({ introText: text })}
                      value={installerDraft.introText}
                    />
                  </div>
                  <div>
                    <span>
                      <strong>When defeated</strong>
                      <small>The short line shown on the battle result screen.</small>
                    </span>
                    <DialogueTextEditor
                      busy={busy}
                      onChange={(text) => updateInstaller({ defeatText: text })}
                      value={installerDraft.defeatText}
                    />
                  </div>
                  <div>
                    <span>
                      <strong>After battle</strong>
                      <small>What the NPC says when spoken to after losing.</small>
                    </span>
                    <DialogueTextEditor
                      busy={busy}
                      onChange={(text) => updateInstaller({ afterText: text })}
                      value={installerDraft.afterText}
                    />
                  </div>
                </div>
              </div>
              {error ? <p className="workbench-error">{error}</p> : null}
              {installerStaged ? (
                <div className="trainer-installer-preview">
                  <strong>Ready · {installerStaged.changedByteCount} changed bytes</strong>
                  <span>{installerStaged.patches.map((patch) => patch.reason).join(' · ')}</span>
                </div>
              ) : null}
              <footer>
                <button
                  disabled={!hasInstallerDraft || busy}
                  onClick={() => {
                    setInstallerDraft(freshInstallerDraft())
                    setNewTrainer(freshNewTrainer())
                    setTrainerId(0)
                    setInstallerTouched(false)
                    setInstallerStaged(null)
                    setError('')
                  }}
                  type="button"
                >
                  Discard
                </button>
                <button
                  disabled={(mode === 'existing' && trainerId === 0) || busy}
                  onClick={() => void previewInstaller()}
                  type="button"
                >
                  Prepare
                </button>
                <button
                  className="button--primary"
                  disabled={!installerStaged?.canApply || busy}
                  onClick={() => void applyInstaller()}
                  type="button"
                >
                  Apply to this NPC
                </button>
              </footer>
            </section>
          ) : null}
          {entity ? (
            <div className="trainer-workspace-body">
              {/* The same panel the Trainers editor mounts. */}
              <TrainerIdentityEditor
                documentVersion={documentVersion}
                entity={entity}
                onDirtyChange={setIdentityDirty}
                sessionId={sessionId}
              />
              <main className="trainer-workspace-overview">
                {/* The same editor the Trainers tool mounts; the workspace
                    is a consumer of it, not a second implementation. */}
                <TrainerPartyEditor
                  documentVersion={documentVersion}
                  entity={entity}
                  onDirtyChange={setPartyDirty}
                  sessionId={sessionId}
                />
                <TrainerOverview entity={entity} sessionId={sessionId} />
              </main>
            </div>
          ) : trainerId ? (
            <p className="workbench-note">
              Reading {trainerLabel(trainerId)}…{' '}
              {entityAnswer?.trainerId === trainerId ? entityAnswer.error : ''}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
