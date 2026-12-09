import type {
  ChangeSetPreview,
  EditorEntityResult,
  EntityPageResult,
  TrainerFieldChoicesResult
} from '@gen3/contracts'
import React from 'react'
import { FilterSelect } from '@renderer/overworld/FilterSelect'
import { requireStudioApi } from '@renderer/studio-api'
import { useRomGraphics } from './rom-graphics'
import { RomSprite } from './RomSprite'
import { optionsOf, type PickerOption } from './trainer-options'

/**
 * Every field of a trainer's fixed row, wherever a trainer is open.
 *
 * These are all fixed-width writes into the record that already exists, which
 * is why they can share one prepare-and-apply cycle — unlike the party, whose
 * size changes and so has to be allocated and repointed.
 *
 * Nothing here is edited as a bare number any more. The portrait is picked from
 * a gallery of the ROM's own art, AI flags are named behaviours from
 * `battle_ai.h`, and class and music come from the ROM's own name tables. Each
 * still keeps its raw value reachable, because a catalogue describes what
 * vanilla uses and a hack may hold something else.
 */

interface Draft {
  readonly name: string
  readonly spriteId: string
  readonly aiFlags: string
  readonly classId: number
  readonly encounterMusicId: number
  readonly genderId: number
  readonly doubleBattle: boolean
  readonly items: readonly [number, number, number, number]
}

function entityValue(
  entity: EditorEntityResult,
  key: string
): string | number | boolean | null | readonly string[] {
  return entity.values[key] ?? null
}

function draftFrom(entity: EditorEntityResult): Draft {
  return {
    name: String(entityValue(entity, 'name') ?? ''),
    spriteId: String(entityValue(entity, 'spriteId') ?? 0),
    aiFlags: String(entityValue(entity, 'aiFlags') ?? 0),
    classId: Number(entityValue(entity, 'classId') ?? 0),
    encounterMusicId: Number(entityValue(entity, 'encounterMusicId') ?? 0),
    genderId: Number(entityValue(entity, 'genderId') ?? 0),
    doubleBattle: Boolean(entityValue(entity, 'doubleBattle')),
    items: [1, 2, 3, 4].map((slot) => Number(entityValue(entity, `item${slot}`) ?? 0)) as [
      number,
      number,
      number,
      number
    ]
  }
}

function countBits(value: number): number {
  let bits = 0
  for (let shift = 0; shift < 32; shift += 1) if ((value & (1 << shift)) !== 0) bits += 1
  return bits
}

function parseInteger(text: string, maximum: number): number | null {
  const trimmed = text.trim()
  if (!/^(?:0x[0-9a-f]+|\d+)$/iu.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null
}

/**
 * Class and encounter-music names for this ROM.
 *
 * A profile that cannot name them leaves both lists empty, and the controls
 * built on them fall back to the raw number — which is still the honest answer
 * for a hack holding a value no catalogue describes.
 */
function useTrainerFieldChoices(
  sessionId: string | null,
  documentVersion: number
): TrainerFieldChoicesResult | null {
  const [choices, setChoices] = React.useState<TrainerFieldChoicesResult | null>(null)

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    requireStudioApi()
      .readTrainerFieldChoices(sessionId)
      .then((next) => {
        if (live) setChoices(next)
      })
      .catch(() => {
        if (live) setChoices(null)
      })
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  return choices
}

/** The item list, for the four battle-inventory slots. */
function useItemCatalogue(
  sessionId: string | null,
  documentVersion: number
): EntityPageResult['items'] {
  const [items, setItems] = React.useState<EntityPageResult['items']>([])

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    void (async () => {
      try {
        const collected: EntityPageResult['items'] = []
        let offset = 0
        let total = 1
        while (offset < total) {
          const page = await requireStudioApi().listEditorEntities(sessionId, 'items', {
            search: '',
            offset,
            limit: 400
          })
          collected.push(...page.items)
          total = page.total
          if (page.items.length === 0) break
          offset += page.items.length
        }
        if (live) setItems(collected)
      } catch {
        if (live) setItems([])
      }
    })()
    return () => {
      live = false
    }
  }, [documentVersion, sessionId])

  return items
}

export function TrainerIdentityEditor({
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
  const original = React.useMemo(() => draftFrom(entity), [entity])
  const [draft, setDraft] = React.useState<Draft>(original)
  const [staged, setStaged] = React.useState<ChangeSetPreview | null>(null)
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [galleryOpen, setGalleryOpen] = React.useState(false)

  // Re-seed from the record whenever it changes identity or revision, so an
  // applied change starts from what the ROM now holds.
  const [seed, setSeed] = React.useState(`${entity.id}:${entity.revision}`)
  const currentSeed = `${entity.id}:${entity.revision}`
  if (seed !== currentSeed) {
    setSeed(currentSeed)
    setDraft(original)
    setStaged(null)
    setError('')
  }

  const choices = useTrainerFieldChoices(sessionId, documentVersion)
  const itemCatalogue = useItemCatalogue(sessionId, documentVersion)
  // Read from the record rather than a draft: the party is edited by its own
  // component, which owns a draft this one cannot see.
  const storedPartySize = Number(entityValue(entity, 'partySize') ?? 0)
  const portraitCount = choices?.portraitCount ?? 0
  const portraitId = parseInteger(draft.spriteId, 0xff)

  const graphics = useRomGraphics(sessionId, documentVersion, {
    speciesIds: [],
    itemIds: draft.items.filter((itemId) => itemId > 0),
    // The whole table only while the gallery is open. Opening a trainer should
    // cost one portrait, not all 93 of them.
    portraitIds: galleryOpen
      ? Array.from({ length: portraitCount }, (_, id) => id)
      : [parseInteger(draft.spriteId, 0xff) ?? 0]
  })

  const dirty = JSON.stringify(draft) !== JSON.stringify(original)
  React.useEffect(() => {
    onDirtyChange?.(dirty || staged !== null)
  }, [dirty, onDirtyChange, staged])

  const namedOptions = (
    values: TrainerFieldChoicesResult['classes'] | undefined
  ): readonly PickerOption[] =>
    (values ?? []).map((choice) => ({
      value: choice.value,
      label: `${choice.label} · #${choice.value}`,
      keywords: `${choice.label} ${choice.value}`
    }))

  const classOptions = namedOptions(choices?.classes)
  const musicOptions = namedOptions(choices?.encounterMusic)
  const itemOptions = optionsOf(itemCatalogue, 'None')

  const aiFlagOptions = choices?.aiFlags ?? []
  const aiFlagValue = parseInteger(draft.aiFlags, 0xffffffff)
  // Bits the profile has no name for. Not lost and not hidden: the raw value
  // still holds them, and the panel says how many there are.
  const namedAiMask = aiFlagOptions.reduce((mask, flag) => (mask | (1 << flag.value)) >>> 0, 0)
  const unnamedAiBits = aiFlagValue === null ? 0 : countBits((aiFlagValue & ~namedAiMask) >>> 0)

  const setField = (changes: Partial<Draft>): void => {
    setDraft((current) => ({ ...current, ...changes }))
    setStaged(null)
    setError('')
  }

  const discard = (): void => {
    setDraft(original)
    setStaged(null)
    setError('')
  }

  const preview = async (): Promise<void> => {
    if (!sessionId) return
    const numeric = {
      spriteId: parseInteger(draft.spriteId, 0xff),
      aiFlags: parseInteger(draft.aiFlags, 0xffffffff)
    }
    if (Object.values(numeric).some((entry) => entry === null)) {
      setError('Portrait must be 0–255, and AI flags must be a 32-bit integer.')
      return
    }
    const after = {
      name: draft.name,
      classId: draft.classId,
      encounterMusicId: draft.encounterMusicId,
      genderId: draft.genderId,
      doubleBattle: draft.doubleBattle,
      item1: draft.items[0],
      item2: draft.items[1],
      item3: draft.items[2],
      item4: draft.items[3],
      ...numeric
    }
    const changes = Object.fromEntries(
      Object.entries(after)
        .filter(([key, next]) => entityValue(entity, key) !== next)
        .map(([key, next]) => [key, { before: entityValue(entity, key), after: next }])
    )
    setBusy(true)
    setError('')
    try {
      setStaged(
        await requireStudioApi().previewEditorUpdate(sessionId, {
          kind: 'update',
          editorId: 'trainers',
          entityId: entity.id,
          baseRevision: entity.revision,
          changes
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The trainer change could not be prepared.')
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
      setError(cause instanceof Error ? cause.message : 'The trainer change could not be applied.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="trainer-quick-editor">
      <span className="overview-kicker">Safe trainer fields</span>
      <h2>Battle identity</h2>
      <div className="trainer-portrait-field">
        <RomSprite
          className="trainer-portrait-preview"
          label={`Portrait ${draft.spriteId}`}
          source={graphics.portraits[portraitId ?? -1] ?? ''}
        />
        <label>
          Portrait ID
          <input
            onChange={(event) => setField({ spriteId: event.target.value })}
            value={draft.spriteId}
          />
        </label>
        {portraitCount > 0 ? (
          <button
            aria-expanded={galleryOpen}
            className="trainer-portrait-browse"
            onClick={() => setGalleryOpen((open) => !open)}
            type="button"
          >
            {galleryOpen ? 'Close' : `Browse ${portraitCount}`}
          </button>
        ) : null}
      </div>
      {/* Trainer portraits have no names in the ROM, so a list of numbers would
          be no better than typing one. The art is the only thing that
          identifies them, so the picker shows the art. */}
      {galleryOpen && portraitCount > 0 ? (
        <div className="trainer-portrait-gallery">
          {Array.from({ length: portraitCount }, (_, id) => (
            <button
              aria-label={`Portrait ${id}`}
              aria-pressed={id === portraitId}
              className={
                id === portraitId
                  ? 'trainer-portrait-choice trainer-portrait-choice--current'
                  : 'trainer-portrait-choice'
              }
              key={id}
              onClick={() => {
                setField({ spriteId: String(id) })
                setGalleryOpen(false)
              }}
              type="button"
            >
              <RomSprite label={`Portrait ${id}`} source={graphics.portraits[id] ?? ''} />
              <span>{id}</span>
            </button>
          ))}
        </div>
      ) : null}
      <label>
        Name
        <input
          maxLength={10}
          onChange={(event) => setField({ name: event.target.value })}
          value={draft.name}
        />
      </label>
      <label>
        Class
        {classOptions.length > 0 ? (
          <FilterSelect
            ariaLabel="trainer class"
            onChange={(classId) => setField({ classId })}
            options={classOptions}
            placeholder="Filter classes…"
            value={draft.classId}
          />
        ) : (
          <input
            onChange={(event) => setField({ classId: parseInteger(event.target.value, 0xff) ?? 0 })}
            value={String(draft.classId)}
          />
        )}
      </label>
      <label>
        Encounter music
        {musicOptions.length > 0 ? (
          <FilterSelect
            ariaLabel="encounter music"
            onChange={(encounterMusicId) => setField({ encounterMusicId })}
            options={musicOptions}
            placeholder="Filter music…"
            value={draft.encounterMusicId}
          />
        ) : (
          <input
            onChange={(event) =>
              setField({ encounterMusicId: parseInteger(event.target.value, 0x7f) ?? 0 })
            }
            value={String(draft.encounterMusicId)}
          />
        )}
      </label>
      <label>
        Gender
        <select
          onChange={(event) => setField({ genderId: Number(event.target.value) })}
          value={String(draft.genderId)}
        >
          <option value="0">Male</option>
          <option value="1">Female</option>
        </select>
      </label>
      <div className="trainer-ai-flags">
        <span className="field-label">AI behaviour</span>
        {aiFlagValue === null ? (
          <small>The raw value below is not a number, so the behaviours cannot be read.</small>
        ) : (
          <div className="trainer-ai-flag-list">
            {aiFlagOptions.map((flag) => (
              <label key={flag.value}>
                <input
                  checked={(aiFlagValue & (1 << flag.value)) !== 0}
                  onChange={() =>
                    setField({ aiFlags: String((aiFlagValue ^ (1 << flag.value)) >>> 0) })
                  }
                  type="checkbox"
                />{' '}
                {flag.label}
              </label>
            ))}
          </div>
        )}
        {/* The catalogue names the bits vanilla uses. A hack may set one it does
            not, so the word itself stays editable, and says when it holds more. */}
        <label className="trainer-ai-raw">
          Raw value
          <input
            onChange={(event) => setField({ aiFlags: event.target.value })}
            value={draft.aiFlags}
          />
        </label>
        {unnamedAiBits > 0 ? (
          <small>
            {unnamedAiBits} bit{unnamedAiBits === 1 ? '' : 's'} set that this ROM profile does not
            name — edit the raw value to change {unnamedAiBits === 1 ? 'it' : 'them'}.
          </small>
        ) : null}
      </div>
      {draft.doubleBattle && storedPartySize < 2 ? (
        <p className="trainer-warning">
          A double battle needs two Pokémon. The engine assumes it — <code>battle_setup.c</code>{' '}
          says &ldquo;double battles always at least have 2 Pok&eacute;mon&rdquo; — and this trainer
          has {storedPartySize}. Add one in the party editor.
        </p>
      ) : null}
      <label className="trainer-check">
        <input
          checked={draft.doubleBattle}
          onChange={(event) => setField({ doubleBattle: event.target.checked })}
          type="checkbox"
        />{' '}
        Double battle
      </label>
      <div className="trainer-inventory-editor">
        <span className="field-label">Battle items</span>
        <p>The four items this trainer may use on itself mid-battle.</p>
        {draft.items.map((itemId, slot) => (
          <div className="trainer-inventory-slot" key={slot}>
            <RomSprite
              className="trainer-inventory-icon"
              label={`Battle item ${slot + 1}`}
              source={graphics.items[itemId] ?? ''}
            />
            <FilterSelect
              ariaLabel={`battle item ${slot + 1}`}
              onChange={(next) =>
                setField({
                  items: draft.items.map((current, index) => (index === slot ? next : current)) as [
                    number,
                    number,
                    number,
                    number
                  ]
                })
              }
              options={itemOptions}
              placeholder={`Filter item ${slot + 1}…`}
              value={itemId}
            />
          </div>
        ))}
      </div>
      <p className="workbench-note">
        Every field here is a fixed-width write into the trainer&apos;s existing row. The party is
        the one part that cannot be, so it has a review of its own.
      </p>
      {error ? <p className="workbench-error">{error}</p> : null}
      {staged ? (
        <p className="workbench-ready">
          Ready · {staged.changedByteCount} bytes in the existing trainer record.
        </p>
      ) : null}
      <div className="trainer-edit-actions">
        <button disabled={!dirty || busy} onClick={discard} type="button">
          Discard
        </button>
        <button disabled={!dirty || busy} onClick={() => void preview()} type="button">
          Prepare
        </button>
        <button
          className="button--primary"
          disabled={!staged || !staged.canApply || busy}
          onClick={() => void apply()}
          type="button"
        >
          Apply
        </button>
      </div>
    </aside>
  )
}
