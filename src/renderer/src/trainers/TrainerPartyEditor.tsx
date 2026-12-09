import type {
  ChangeSetPreview,
  EditorEntityResult,
  EntityPageResult,
  TrainerPartyEditRequest,
  TrainerPartySourceEdit
} from '@gen3/contracts'
import React from 'react'
import { FilterSelect } from '@renderer/overworld/FilterSelect'
import { requireStudioApi } from '@renderer/studio-api'
import { useRomGraphics, type RomGraphicsCache } from './rom-graphics'
import { RomSprite } from './RomSprite'
import { SpeciesPicker } from '@renderer/species/SpeciesPicker'
import { nameOf, optionsOf } from './trainer-options'

/**
 * Editing a trainer's battle party, wherever a trainer is open.
 *
 * The whole operation lives in one component — catalogues, draft, preview, and
 * apply — because a party edit is not an in-place field write. It changes the
 * record's byte length, so it has to allocate a replacement, repoint this
 * trainer, and leave the old party alone for whoever else points at it. That
 * needs its own prepare-and-apply review, which is why it cannot be expressed
 * as fields in the ordinary editor form and has to be mounted as a view.
 */

type StatKey = 'hp' | 'attack' | 'defense' | 'spAttack' | 'spDefense' | 'speed'
const STAT_KEYS: readonly StatKey[] = ['hp', 'attack', 'defense', 'spAttack', 'spDefense', 'speed']
const STAT_LABELS: Readonly<Record<StatKey, string>> = {
  hp: 'HP',
  attack: 'Atk',
  defense: 'Def',
  spAttack: 'SpA',
  spDefense: 'SpD',
  speed: 'Spe'
}
/** Six stats as the inputs hold them; '' is "unstated in the file". */
type StatSpreadDraft = Readonly<Record<StatKey, string>>
const EMPTY_SPREAD: StatSpreadDraft = {
  hp: '',
  attack: '',
  defense: '',
  spAttack: '',
  spDefense: '',
  speed: ''
}

/** The 25 natures, as the file spells them. */
const NATURES = [
  'Hardy', 'Lonely', 'Brave', 'Adamant', 'Naughty',
  'Bold', 'Docile', 'Relaxed', 'Impish', 'Lax',
  'Timid', 'Hasty', 'Serious', 'Jolly', 'Naive',
  'Modest', 'Mild', 'Quiet', 'Bashful', 'Rash',
  'Calm', 'Gentle', 'Sassy', 'Careful', 'Quirky'
] as const

/** The types, for a Tera type when the project's types table has not been read. */
const TYPES_FALLBACK = [
  'Normal', 'Fighting', 'Flying', 'Poison', 'Ground', 'Rock', 'Bug', 'Ghost', 'Steel',
  'Fire', 'Water', 'Grass', 'Electric', 'Psychic', 'Ice', 'Dragon', 'Dark', 'Fairy'
] as const

/**
 * What a `.party` file states about a Pokémon that a ROM record cannot hold.
 *
 * A project trainer's Pokémon carries a nature, an ability, a ball, a nickname,
 * a gender, happiness, shininess, a Tera type, Dynamax details and full IV and
 * EV spreads; the compiled record has one IV scale and no room for the rest.
 * The card edits them beside the fields a ROM card has, and the write sends
 * only what changed from the file.
 */
interface PartySourceDraft {
  readonly nickname: string
  readonly gender: '' | 'M' | 'F'
  readonly ability: string
  readonly nature: string
  readonly ball: string
  readonly happiness: string
  readonly shiny: boolean
  readonly teraType: string
  readonly gigantamax: boolean
  readonly dynamaxLevel: string
  readonly ivs: StatSpreadDraft
  readonly evs: StatSpreadDraft
}

const EMPTY_SOURCE: PartySourceDraft = {
  nickname: '',
  gender: '',
  ability: '',
  nature: '',
  ball: '',
  happiness: '',
  shiny: false,
  teraType: '',
  gigantamax: false,
  dynamaxLevel: '',
  ivs: EMPTY_SPREAD,
  evs: EMPTY_SPREAD
}

interface PartyMemberDraft {
  readonly speciesId: number
  readonly level: string
  readonly iv: string
  readonly heldItemId: number
  readonly moveIds: readonly [number, number, number, number]
  /** Present for a project party; absent for a ROM one. */
  readonly source?: PartySourceDraft
  /**
   * The 1-based slot this member came from in the file, so the write aligns
   * it after another slot is removed. Absent on a Pokémon added here.
   */
  readonly fileSlot?: number
}

/** Trainer-level lines a `.party` file may state and a ROM record cannot. */
interface PartyTrainerDraft {
  readonly battleType: string
  readonly mugshot: string
  readonly startingStatus: string
  readonly difficulty: string
}

interface PartyDraft {
  readonly hasCustomMoves: boolean
  readonly hasHeldItems: boolean
  readonly members: readonly PartyMemberDraft[]
  /** File slots removed from a project party, applied after the edits. */
  readonly removeSlots: readonly number[]
  /** Present for a project party. */
  readonly trainer?: PartyTrainerDraft
}

interface PartyCatalogues {
  readonly species: EntityPageResult['items']
  readonly items: EntityPageResult['items']
  readonly moves: EntityPageResult['items']
  readonly abilities: EntityPageResult['items']
  readonly types: EntityPageResult['items']
}

const EMPTY_CATALOGUES: PartyCatalogues = {
  species: [],
  items: [],
  moves: [],
  abilities: [],
  types: []
}

function entityValue(
  entity: EditorEntityResult,
  key: string
): string | number | boolean | null | readonly string[] {
  return entity.values[key] ?? null
}

function partyDraftFrom(entity: EditorEntityResult): PartyDraft {
  const partyFlags = Number(entityValue(entity, 'partyFlags') ?? 0)
  const size = Number(entityValue(entity, 'partySize') ?? 0)
  const isProject = entityValue(entity, 'partyFormat') === 'expansion-party'
  return {
    hasCustomMoves: (partyFlags & 0x01) !== 0,
    hasHeldItems: (partyFlags & 0x02) !== 0,
    members: Array.from({ length: Math.min(6, size) }, (_, offset) => {
      const slot = offset + 1
      return {
        speciesId: Number(entityValue(entity, `party${slot}SpeciesId`) ?? 1),
        level: String(entityValue(entity, `party${slot}Level`) ?? 5),
        iv: String(entityValue(entity, `party${slot}Iv`) ?? 0),
        heldItemId: Number(entityValue(entity, `party${slot}HeldItemId`) ?? 0),
        moveIds: [0, 1, 2, 3].map((move) =>
          Number(entityValue(entity, `party${slot}Move${move + 1}Id`) ?? 0)
        ) as [number, number, number, number],
        ...(isProject ? { source: sourceDraftFrom(entity, slot), fileSlot: slot } : {})
      }
    }),
    removeSlots: [],
    ...(isProject
      ? {
          trainer: {
            battleType: textValue(entity, 'battleType'),
            mugshot: textValue(entity, 'mugshot'),
            startingStatus: textValue(entity, 'startingStatus'),
            difficulty: textValue(entity, 'difficulty')
          }
        }
      : {})
  }
}

function textValue(entity: EditorEntityResult, key: string): string {
  const value = entityValue(entity, key)
  return typeof value === 'string' ? value : ''
}

/** A spread the reader states as JSON of the six keys, numbers or null. */
function spreadFrom(entity: EditorEntityResult, key: string): StatSpreadDraft {
  const raw = entityValue(entity, key)
  if (typeof raw !== 'string' || raw === '') return EMPTY_SPREAD
  try {
    const parsed = JSON.parse(raw) as Partial<Record<StatKey, number | null>>
    const spread: Record<StatKey, string> = { ...EMPTY_SPREAD }
    for (const stat of STAT_KEYS) {
      const value = parsed[stat]
      spread[stat] = typeof value === 'number' ? String(value) : ''
    }
    return spread
  } catch {
    return EMPTY_SPREAD
  }
}

function sourceDraftFrom(entity: EditorEntityResult, slot: number): PartySourceDraft {
  const text = (key: string): string => textValue(entity, `party${slot}${key}`)
  const gender = text('Gender').toUpperCase()
  // The reader answers -1 for a number the file does not state, because zero
  // is a value a trainer states on purpose.
  const number = (key: string): string => {
    const value = entityValue(entity, `party${slot}${key}`)
    return typeof value === 'number' && value >= 0 ? String(value) : ''
  }
  return {
    nickname: text('Nickname'),
    gender: gender === 'M' || gender === 'F' ? gender : '',
    ability: text('Ability'),
    nature: text('Nature'),
    ball: text('Ball').replace(/ Ball$/u, ''),
    happiness: number('Happiness'),
    shiny: entityValue(entity, `party${slot}Shiny`) === true,
    teraType: text('TeraType'),
    gigantamax: entityValue(entity, `party${slot}Gigantamax`) === true,
    dynamaxLevel: number('DynamaxLevel'),
    ivs: spreadFrom(entity, `party${slot}IvSpread`),
    evs: spreadFrom(entity, `party${slot}EvSpread`)
  }
}

/** Every species, item, and move name, read once per open document. */
function usePartyCatalogues(sessionId: string | null, documentVersion: number): PartyCatalogues {
  const [catalogues, setCatalogues] = React.useState<PartyCatalogues>(EMPTY_CATALOGUES)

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
        // Each table on its own: a document that cannot answer one of them
        // must not empty the pickers that could be filled. Both backends
        // answer all five today; this is for the day one of them regresses.
        const tolerant = (editorId: string): Promise<EntityPageResult['items']> =>
          readAll(editorId).catch(() => [])
        const [species, items, moves, abilities, types] = await Promise.all(
          ['species', 'items', 'moves', 'abilities', 'types'].map(tolerant)
        )
        if (live) setCatalogues({ species, items, moves, abilities, types })
      } catch {
        // A profile that cannot list these leaves the pickers empty rather
        // than taking the editor down with it.
        if (live) setCatalogues(EMPTY_CATALOGUES)
      }
    })()
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  return catalogues
}

/**
 * The party editor, owning its own draft and its own prepare/apply cycle.
 *
 * `entity.revision` re-seeds the draft, so applying a change — or opening a
 * different trainer — starts from what the ROM now holds rather than from
 * whatever was on screen.
 */
/**
 * Names the record itself already carries, keyed by id.
 *
 * The species catalogue is 400-odd entries and arrives a moment after the
 * record does. Without this the cards read "#369" on first paint and correct
 * themselves afterwards — worse than what they replaced. The entity's own
 * labels are already resolved, and they are right for any slot still showing
 * what the ROM holds; a slot the person has since changed falls through to the
 * catalogue, which by then has arrived.
 */
function labelsFromRecord(entity: EditorEntityResult, suffix: string): ReadonlyMap<number, string> {
  const names = new Map<number, string>()
  for (let slot = 1; slot <= 6; slot += 1) {
    const id = Number(entityValue(entity, `party${slot}${suffix}Id`) ?? -1)
    const label = String(entityValue(entity, `party${slot}${suffix}`) ?? '')
    if (id > 0 && label) names.set(id, label.replace(/^#\d+\s*·\s*/u, ''))
  }
  return names
}

/** One member as the request carries it; the project fields ride on `source`. */
type PartyMemberRequest = TrainerPartyEditRequest['members'][number]

/**
 * A spread as the write takes it: a number per stat, null for a stat cleared
 * here, and nothing at all when no stat changed.
 */
function spreadRequest(
  now: StatSpreadDraft,
  before: StatSpreadDraft | undefined,
  what: string,
  slot: number,
  max: number
): Record<StatKey, number | null> | undefined {
  if (before && STAT_KEYS.every((stat) => now[stat] === before[stat])) return undefined
  const out: Record<StatKey, number | null> = { ...({} as Record<StatKey, number | null>) }
  for (const stat of STAT_KEYS) {
    if (now[stat] === '') {
      out[stat] = null
      continue
    }
    const value = Number(now[stat])
    if (!Number.isInteger(value) || value < 0 || value > max) {
      throw new Error(`Slot ${slot} needs ${what} ${STAT_LABELS[stat]} between 0 and ${max}.`)
    }
    out[stat] = value
  }
  return out
}

/**
 * The project fields, as differences from the file: a field the person did
 * not touch is left out, one cleared is null, one set carries its value.
 */
function sourceRequest(
  now: PartySourceDraft,
  before: PartySourceDraft | undefined,
  index: number
): TrainerPartySourceEdit {
  const slot = index + 1
  const out: Record<string, unknown> = {}
  const text = (key: keyof PartySourceDraft & string): void => {
    const value = now[key]
    if (typeof value !== 'string') return
    if (before && value === before[key]) return
    out[key] = value === '' ? null : value
  }
  text('nickname')
  text('ability')
  text('nature')
  text('teraType')
  if (now.nickname.length > 10) throw new Error(`Slot ${slot}'s nickname is longer than ten characters.`)
  if (!before || now.gender !== before.gender) out.gender = now.gender === '' ? null : now.gender
  if (!before || now.ball !== before.ball) out.ball = now.ball === '' ? null : now.ball
  // Unticked removes the line -- the game's default -- rather than writing No.
  if (!before || now.shiny !== before.shiny) out.shiny = now.shiny ? true : null
  if (!before || now.gigantamax !== before.gigantamax) out.gigantamax = now.gigantamax ? true : null
  const number = (key: 'happiness' | 'dynamaxLevel', max: number): void => {
    if (before && now[key] === before[key]) return
    if (now[key] === '') {
      out[key] = null
      return
    }
    const value = Number(now[key])
    if (!Number.isInteger(value) || value < 0 || value > max) {
      throw new Error(`Slot ${slot} needs ${key} between 0 and ${max}.`)
    }
    out[key] = value
  }
  number('happiness', 255)
  number('dynamaxLevel', 10)
  const ivs = spreadRequest(now.ivs, before?.ivs, 'an IV', slot, 31)
  if (ivs) out.ivs = ivs
  const evs = spreadRequest(now.evs, before?.evs, 'an EV', slot, 252)
  if (evs) {
    const total = STAT_KEYS.reduce((sum, stat) => sum + (evs[stat] ?? 0), 0)
    if (total > 510) throw new Error(`Slot ${slot}'s EVs add up to ${total}; the game allows 510.`)
    out.evs = evs
  }
  return out as TrainerPartySourceEdit
}

function trainerRequest(
  now: PartyTrainerDraft,
  before: PartyTrainerDraft | undefined
): NonNullable<TrainerPartyEditRequest['trainer']> {
  const out: Record<string, string | null> = {}
  for (const key of ['battleType', 'mugshot', 'startingStatus', 'difficulty'] as const) {
    if (before && now[key] === before[key]) continue
    out[key] = now[key] === '' ? null : now[key]
  }
  return out
}

export function TrainerPartyEditor({
  entity,
  sessionId,
  documentVersion,
  onDirtyChange
}: {
  readonly entity: EditorEntityResult
  readonly sessionId: string | null
  readonly documentVersion: number
  readonly onDirtyChange?: (dirty: boolean) => void
}): React.JSX.Element {
  const catalogues = usePartyCatalogues(sessionId, documentVersion)
  const original = React.useMemo(() => partyDraftFrom(entity), [entity])
  const [draft, setDraft] = React.useState<PartyDraft>(original)
  const [staged, setStaged] = React.useState<ChangeSetPreview | null>(null)
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)

  // Re-seed whenever the underlying record changes identity or revision.
  const [seed, setSeed] = React.useState(`${entity.id}:${entity.revision}`)
  const currentSeed = `${entity.id}:${entity.revision}`
  if (seed !== currentSeed) {
    setSeed(currentSeed)
    setDraft(original)
    setStaged(null)
    setError('')
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(original)
  React.useEffect(() => {
    onDirtyChange?.(dirty || staged !== null)
  }, [dirty, onDirtyChange, staged])

  const graphics = useRomGraphics(sessionId, documentVersion, {
    speciesIds: draft.members.map((member) => member.speciesId),
    itemIds: draft.members.map((member) => member.heldItemId).filter((itemId) => itemId > 0),
    portraitIds: []
  })

  const change = (next: PartyDraft): void => {
    setDraft(next)
    setStaged(null)
    setError('')
  }

  const prepare = async (): Promise<void> => {
    if (!sessionId) return
    let members: PartyMemberRequest[]
    try {
      members = draft.members.map((member, index) => {
        const level = Number(member.level)
        const iv = Number(member.iv)
        if (!Number.isInteger(level) || level < 1 || level > 100) {
          throw new Error(`Slot ${index + 1} needs a level between 1 and 100.`)
        }
        if (!Number.isInteger(iv) || iv < 0 || iv > 255) {
          throw new Error(`Slot ${index + 1} needs an IV scale between 0 and 255.`)
        }
        const before = member.fileSlot
          ? original.members.find((candidate) => candidate.fileSlot === member.fileSlot)
          : undefined
        return {
          iv,
          level,
          speciesId: member.speciesId,
          heldItemId: draft.hasHeldItems ? member.heldItemId : 0,
          moveIds: (draft.hasCustomMoves ? member.moveIds : [0, 0, 0, 0]) as [
            number,
            number,
            number,
            number
          ],
          ...(member.fileSlot ? { fileSlot: member.fileSlot } : {}),
          ...(member.source ? { source: sourceRequest(member.source, before?.source, index) } : {})
        }
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The party contains invalid values.')
      return
    }
    setBusy(true)
    setError('')
    try {
      setStaged(
        await requireStudioApi().previewTrainerPartyEdit({
          sessionId,
          trainerId: Number(entity.id.split(':')[1]),
          expectedPartyPointer: Number(entityValue(entity, 'partyPointer') ?? 0),
          expectedPartyFlags: Number(entityValue(entity, 'partyFlags') ?? 0),
          expectedPartySize: Number(entityValue(entity, 'partySize') ?? 0),
          hasCustomMoves: draft.hasCustomMoves,
          hasHeldItems: draft.hasHeldItems,
          members,
          ...(draft.removeSlots.length > 0 ? { removeSlots: [...draft.removeSlots] } : {}),
          ...(draft.trainer ? { trainer: trainerRequest(draft.trainer, original.trainer) } : {})
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The party could not be prepared.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!sessionId || !staged) return
    setBusy(true)
    setError('')
    try {
      // Applying bumps the document version, which re-reads the trainer and
      // re-seeds this draft through `entity.revision`.
      await requireStudioApi().applyChangeSet(sessionId, staged.id)
      setStaged(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The party could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <PartyCards
      busy={busy}
      doubleBattle={Boolean(entityValue(entity, 'doubleBattle'))}
      catalogues={catalogues}
      knownItemNames={labelsFromRecord(entity, 'HeldItem')}
      knownSpeciesNames={labelsFromRecord(entity, 'Species')}
      dirty={dirty}
      draft={draft}
      error={error}
      graphics={graphics}
      onApply={() => void apply()}
      onChange={change}
      onDiscard={() => change(original)}
      onPrepare={() => void prepare()}
      sessionId={sessionId}
      staged={staged}
    />
  )
}

function PartyCards({
  busy,
  sessionId,
  doubleBattle,
  catalogues,
  knownItemNames,
  knownSpeciesNames,
  graphics,
  dirty,
  draft,
  error,
  onApply,
  onChange,
  onDiscard,
  onPrepare,
  staged
}: {
  readonly busy: boolean
  readonly doubleBattle: boolean
  readonly catalogues: PartyCatalogues
  readonly knownItemNames: ReadonlyMap<number, string>
  readonly knownSpeciesNames: ReadonlyMap<number, string>
  readonly graphics: RomGraphicsCache
  readonly dirty: boolean
  readonly draft: PartyDraft
  readonly error: string
  readonly onApply: () => void
  readonly onChange: (draft: PartyDraft) => void
  readonly onDiscard: () => void
  readonly onPrepare: () => void
  readonly sessionId: string | null
  readonly staged: ChangeSetPreview | null
}): React.JSX.Element {
  const speciesOptions = optionsOf(catalogues.species).filter((option) => option.value > 0)
  const itemOptions = optionsOf(catalogues.items, 'None')
  const moveOptions = optionsOf(catalogues.moves, 'None / empty move')
  // String-valued pickers for what a .party file states by name. Each starts
  // with "unstated", which the write turns into removing the line.
  const named$ = (labels: readonly string[], unstated: string) => [
    { value: '', label: unstated, keywords: '' },
    ...labels.map((label) => ({ value: label, label, keywords: label.toLowerCase() }))
  ]
  const natureOptions = named$(NATURES, 'Unstated — the game rolls one')
  // The expansion names several abilities alike -- three "Embody Aspect",
  // two "As One" -- and pads removed slots with dashes. A .party file states
  // an ability by name, so one row per name is all the picker can offer, and
  // the value doubles as the React key, where a duplicate renders stale rows.
  const abilityOptions = named$(
    [...new Set(catalogues.abilities.map((entry) => entry.label))].filter(
      (label) => label && !/^-+$/u.test(label)
    ),
    'Unstated — the species default'
  )
  const typeOptions = named$(
    catalogues.types.length > 0
      ? catalogues.types.map((entry) => entry.label).filter((label) => label && label !== '???')
      : TYPES_FALLBACK,
    'Unstated — no Tera type'
  )
  const ballOptions = named$(
    catalogues.items
      .map((entry) => entry.label)
      .filter((label) => / Ball$/u.test(label))
      .map((label) => label.replace(/ Ball$/u, '')),
    'Unstated — a Poké Ball'
  )
  const replaceMember = (index: number, member: PartyMemberDraft): void =>
    onChange({
      ...draft,
      members: draft.members.map((current, slot) => (slot === index ? member : current))
    })
  const isProject = draft.trainer !== undefined
  const fileSlotsLeft = 6 - draft.members.length
  const setSource = (index: number, member: PartyMemberDraft, patch: Partial<PartySourceDraft>): void =>
    replaceMember(index, { ...member, source: { ...(member.source ?? EMPTY_SOURCE), ...patch } })
  const setSpread = (
    index: number,
    member: PartyMemberDraft,
    which: 'ivs' | 'evs',
    stat: StatKey,
    value: string
  ): void =>
    setSource(index, member, { [which]: { ...(member.source ?? EMPTY_SOURCE)[which], [stat]: value } })
  // Catalogue first, then what the record already told us, then the bare id.
  const named = (
    options: readonly { value: number; label: string }[],
    known: ReadonlyMap<number, string>,
    id: number
  ): string => (options.length > 0 ? nameOf(options, id) : (known.get(id) ?? nameOf(options, id)))

  return (
    <section className="trainer-party-editor">
      <header>
        <div>
          <span className="overview-kicker">Fork-and-repoint party editor</span>
          <h2>Battle party</h2>
          <p>
            The old party is preserved. Apply allocates a replacement and repoints only this trainer
            record.
          </p>
        </div>
        {draft.trainer && (
          <div className="trainer-party-battle-row">
            {(
              [
                ['battleType', 'Battle type', 'B_TRANSITION_…'],
                ['mugshot', 'Mugshot', 'MUGSHOT_…'],
                ['startingStatus', 'Starting status', 'STATUS1_…'],
                ['difficulty', 'Difficulty', 'DIFFICULTY_…']
              ] as const
            ).map(([key, label, placeholder]) => (
              <label key={key}>
                {label}
                <input
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      trainer: { ...(draft.trainer as PartyTrainerDraft), [key]: event.target.value }
                    })
                  }
                  placeholder={placeholder}
                  type="text"
                  value={draft.trainer?.[key] ?? ''}
                />
              </label>
            ))}
          </div>
        )}
        <div className="trainer-party-format-controls">
          <label>
            <input
              checked={draft.hasHeldItems}
              onChange={(event) =>
                onChange({
                  ...draft,
                  hasHeldItems: event.target.checked,
                  members: event.target.checked
                    ? draft.members
                    : draft.members.map((member) => ({ ...member, heldItemId: 0 }))
                })
              }
              type="checkbox"
            />
            Held items
          </label>
          <label>
            <input
              checked={draft.hasCustomMoves}
              onChange={(event) =>
                onChange({
                  ...draft,
                  hasCustomMoves: event.target.checked,
                  members: event.target.checked
                    ? draft.members
                    : draft.members.map((member) => ({
                        ...member,
                        moveIds: [0, 0, 0, 0] as const
                      }))
                })
              }
              type="checkbox"
            />
            Custom moves
          </label>
        </div>
      </header>
      <div className="trainer-party-editor-grid">
        {draft.members.map((member, index) => (
          <article className="trainer-party-edit-card" key={index}>
            <header>
              <strong>Slot {index + 1}</strong>
              <button
                disabled={draft.members.length === 1 || busy}
                onClick={() =>
                  onChange({
                    ...draft,
                    members: draft.members.filter((_, slot) => slot !== index),
                    // A file slot goes on the removal list; a Pokémon added
                    // here and removed again was never in the file.
                    removeSlots: member.fileSlot
                      ? [...draft.removeSlots, member.fileSlot]
                      : draft.removeSlots
                  })
                }
                type="button"
              >
                Remove
              </button>
            </header>
            {/* The picture tracks the draft, not the record, so it is already
                the Pokémon being chosen before anything is written. */}
            <div className="trainer-party-edit-identity">
              <RomSprite
                className="trainer-party-edit-sprite"
                label={named(speciesOptions, knownSpeciesNames, member.speciesId)}
                source={graphics.species[member.speciesId] ?? ''}
              />
              <div>
                <h4>{named(speciesOptions, knownSpeciesNames, member.speciesId)}</h4>
                <span>Lv. {member.level || '—'}</span>
              </div>
            </div>
            <label>
              Pokémon
              <SpeciesPicker
                ariaLabel={`party slot ${index + 1} species`}
                onChange={(species) => replaceMember(index, { ...member, speciesId: species.id })}
                sessionId={sessionId}
                value={member.speciesId}
              />
            </label>
            <div className="trainer-party-number-row">
              <label>
                Level
                <input
                  max={100}
                  min={1}
                  onChange={(event) =>
                    replaceMember(index, { ...member, level: event.target.value })
                  }
                  type="number"
                  value={member.level}
                />
              </label>
              {member.source ? (
                <label>
                  Nickname
                  <input
                    maxLength={10}
                    onChange={(event) => setSource(index, member, { nickname: event.target.value })}
                    placeholder="None"
                    type="text"
                    value={member.source.nickname}
                  />
                </label>
              ) : (
                <label>
                  IV scale (0–255)
                  <input
                    max={255}
                    min={0}
                    onChange={(event) => replaceMember(index, { ...member, iv: event.target.value })}
                    type="number"
                    value={member.iv}
                  />
                </label>
              )}
            </div>
            {draft.hasHeldItems ? (
              <label>
                Held item
                <span className="trainer-party-held-item">
                  <RomSprite
                    className="trainer-party-item-icon"
                    label={named(itemOptions, knownItemNames, member.heldItemId)}
                    source={graphics.items[member.heldItemId] ?? ''}
                  />
                  <FilterSelect
                    ariaLabel={`party slot ${index + 1} held item`}
                    onChange={(heldItemId) => replaceMember(index, { ...member, heldItemId })}
                    options={itemOptions}
                    placeholder="Filter items…"
                    value={member.heldItemId}
                  />
                </span>
              </label>
            ) : null}
            {draft.hasCustomMoves ? (
              <div className="trainer-party-move-editor">
                <span className="field-label">
                  Moves ·{' '}
                  {member.moveIds.some((moveId) => moveId !== 0)
                    ? member.moveIds
                        .filter((moveId) => moveId !== 0)
                        .map((moveId) => nameOf(moveOptions, moveId))
                        .join(' / ')
                    : 'none set — the game gives this Pokémon no moves'}
                </span>
                {member.moveIds.map((moveId, move) => (
                  <FilterSelect
                    ariaLabel={`party slot ${index + 1} move ${move + 1}`}
                    key={move}
                    onChange={(next) => {
                      const moveIds = [...member.moveIds] as [number, number, number, number]
                      moveIds[move] = next
                      replaceMember(index, { ...member, moveIds })
                    }}
                    options={moveOptions}
                    placeholder={`Filter move ${move + 1}…`}
                    value={moveId}
                  />
                ))}
              </div>
            ) : (
              <small>Moves come from this Pokémon’s level-up set.</small>
            )}
            {member.source && (
              <div className="trainer-party-source-editor">
                <div className="trainer-party-number-row">
                  <label>
                    Nature
                    <FilterSelect
                      ariaLabel={`party slot ${index + 1} nature`}
                      onChange={(nature) => setSource(index, member, { nature })}
                      options={natureOptions}
                      placeholder="Filter natures…"
                      value={member.source.nature}
                    />
                  </label>
                  <label>
                    Ability
                    <FilterSelect
                      ariaLabel={`party slot ${index + 1} ability`}
                      onChange={(ability) => setSource(index, member, { ability })}
                      options={abilityOptions}
                      placeholder="Filter abilities…"
                      value={member.source.ability}
                    />
                  </label>
                </div>
                <div className="trainer-party-number-row">
                  <label>
                    Ball
                    <FilterSelect
                      ariaLabel={`party slot ${index + 1} ball`}
                      onChange={(ball) => setSource(index, member, { ball })}
                      options={ballOptions}
                      placeholder="Filter balls…"
                      value={member.source.ball}
                    />
                  </label>
                  <label>
                    Tera type
                    <FilterSelect
                      ariaLabel={`party slot ${index + 1} tera type`}
                      onChange={(teraType) => setSource(index, member, { teraType })}
                      options={typeOptions}
                      placeholder="Filter types…"
                      value={member.source.teraType}
                    />
                  </label>
                </div>
                {(['ivs', 'evs'] as const).map((which) => (
                  <div className="trainer-party-stat-row" key={which}>
                    <span className="field-label">
                      {which === 'ivs' ? 'IVs (0–31)' : 'EVs (0–252)'}
                      {which === 'evs' &&
                        (() => {
                          const total = STAT_KEYS.reduce(
                            (sum, stat) => sum + (Number(member.source?.evs[stat]) || 0),
                            0
                          )
                          return total > 0 ? ` · ${total} of 510` : ''
                        })()}
                    </span>
                    <div>
                      {STAT_KEYS.map((stat) => (
                        <label key={stat}>
                          <span>{STAT_LABELS[stat]}</span>
                          <input
                            max={which === 'ivs' ? 31 : 252}
                            min={0}
                            onChange={(event) =>
                              setSpread(index, member, which, stat, event.target.value)
                            }
                            placeholder="—"
                            type="number"
                            value={member.source?.[which][stat] ?? ''}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="trainer-party-flag-row">
                  <label>
                    Gender
                    <select
                      onChange={(event) =>
                        setSource(index, member, {
                          gender: event.target.value as '' | 'M' | 'F'
                        })
                      }
                      value={member.source.gender}
                    >
                      <option value="">Unstated</option>
                      <option value="M">Male</option>
                      <option value="F">Female</option>
                    </select>
                  </label>
                  <label>
                    Happiness
                    <input
                      max={255}
                      min={0}
                      onChange={(event) => setSource(index, member, { happiness: event.target.value })}
                      placeholder="—"
                      type="number"
                      value={member.source.happiness}
                    />
                  </label>
                  <label className="trainer-party-check">
                    <input
                      checked={member.source.shiny}
                      onChange={(event) => setSource(index, member, { shiny: event.target.checked })}
                      type="checkbox"
                    />
                    Shiny
                  </label>
                  <label className="trainer-party-check">
                    <input
                      checked={member.source.gigantamax}
                      onChange={(event) =>
                        setSource(index, member, { gigantamax: event.target.checked })
                      }
                      type="checkbox"
                    />
                    Gigantamax
                  </label>
                  <label>
                    Dynamax level
                    <input
                      max={10}
                      min={0}
                      onChange={(event) =>
                        setSource(index, member, { dynamaxLevel: event.target.value })
                      }
                      placeholder="—"
                      type="number"
                      value={member.source.dynamaxLevel}
                    />
                  </label>
                </div>
              </div>
            )}
          </article>
        ))}
        {draft.members.length < 6 ? (
          <button
            className="trainer-party-add"
            disabled={busy}
            onClick={() =>
              onChange({
                ...draft,
                members: [
                  ...draft.members,
                  {
                    speciesId: speciesOptions[0]?.value ?? 1,
                    level: '5',
                    iv: '0',
                    heldItemId: 0,
                    moveIds: [0, 0, 0, 0]
                  }
                ]
              })
            }
            type="button"
          >
            <strong>＋ Add Pokémon</strong>
            <span>{6 - draft.members.length} open party slots</span>
          </button>
        ) : null}
      </div>
      {doubleBattle && draft.members.length < 2 ? (
        <p className="trainer-warning">
          This trainer fights double battles, and the engine assumes one always has at least two
          Pok&eacute;mon. One will not be enough.
        </p>
      ) : null}
      {error ? <p className="workbench-error">{error}</p> : null}
      {staged ? (
        <div className="trainer-installer-preview">
          <strong>Ready · {staged.changedByteCount} changed bytes</strong>
          <span>{staged.patches.map((patch) => patch.reason).join(' · ')}</span>
        </div>
      ) : null}
      <footer>
        {isProject && (
          <button
            disabled={busy || fileSlotsLeft <= 0}
            onClick={() =>
              onChange({
                ...draft,
                members: [
                  ...draft.members,
                  {
                    speciesId: speciesOptions[0]?.value ?? 1,
                    level: '5',
                    iv: '0',
                    heldItemId: 0,
                    moveIds: [0, 0, 0, 0],
                    source: EMPTY_SOURCE
                  }
                ]
              })
            }
            title={fileSlotsLeft <= 0 ? 'A party holds six' : 'Append a Pokémon to this party'}
            type="button"
          >
            Add a Pokémon
          </button>
        )}
        <button disabled={!dirty || busy} onClick={onDiscard} type="button">
          Discard party changes
        </button>
        <button disabled={!dirty || busy} onClick={onPrepare} type="button">
          Prepare party
        </button>
        <button
          className="button--primary"
          disabled={!staged?.canApply || busy}
          onClick={onApply}
          type="button"
        >
          Apply replacement party
        </button>
      </footer>
    </section>
  )
}
