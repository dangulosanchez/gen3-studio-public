import type { ChangeSetPreview, ItemSourcesView } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * Where an item comes from — and where a roamer goes.
 *
 * "Where do I get a Rare Candy" is spread across five unrelated mechanisms: an
 * NPC's script, a sparkle on the ground, a shop's stock, the Pickup roll, and
 * the lottery. No table answers it, and until now finding them meant knowing
 * where to look in each. The report is one search box over all five.
 *
 * The two roll tables and the roamer's routes are edited here rather than
 * somewhere else because they *are* the answer to the same question — Pickup
 * and the lottery are sources, and a roaming Pokémon is the one thing in this
 * game whose "where do I find it" is a table rather than an encounter slot.
 *
 * The report is read-only on purpose. A gift lives inside a script, so changing
 * it belongs to the script editor, and offering a second way in would be two
 * paths to the same bytes with only one of them able to keep the script valid.
 */

const KIND_LABEL: Record<string, string> = {
  'script-gift': 'Given',
  'hidden-item': 'Hidden',
  shop: 'Sold',
  pickup: 'Pickup',
  lottery: 'Lottery',
  check: 'Only checked'
}

export function ItemSourcesPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ItemSourcesView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [rollDraft, setRollDraft] = useState<Record<string, number>>({})
  const [staged, setStaged] = useState<{
    readonly label: string
    readonly preview: ChangeSetPreview
    readonly version: number
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const preview = staged !== null && staged.version === version ? staged : null

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readItemSources(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setRollDraft({})
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) setError(cause instanceof Error ? cause.message : 'Reading failed.')
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const matches = useMemo(() => {
    if (!view) return []
    const needle = query.trim().toLowerCase()
    const rows =
      needle.length === 0
        ? view.items
        : view.items.filter((item) => item.name.toLowerCase().includes(needle))
    return rows.slice(0, 300)
  }, [query, view])

  const item = useMemo(
    () => view?.items.find((entry) => entry.itemId === selected) ?? null,
    [selected, view]
  )

  const stage = useCallback(
    async (label: string, run: () => Promise<ChangeSetPreview>): Promise<void> => {
      setBusy(true)
      setError(null)
      try {
        setStaged({ label, preview: await run(), version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [version]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.preview.id)
      setStaged(null)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to see where its items come from.</p>
      </div>
    )
  }

  const rollTable = (
    table: 'pickup' | 'rare-pickup' | 'lottery',
    title: string,
    rolls: ItemSourcesView['pickup'],
    labels?: readonly string[]
  ): React.JSX.Element => (
    <div className="rolls">
      <h3>{title}</h3>
      <ol className="rolls__list">
        {rolls.map((entry) => {
          const key = `${table}:${entry.index}`
          const value = rollDraft[key] ?? entry.itemId
          return (
            <li key={key}>
              {labels && (
                <span className="rolls__slot">{labels[entry.index] ?? entry.index + 1}</span>
              )}
              {entry.icon ? (
                <img alt="" className="shops__stock-icon" src={entry.icon} />
              ) : (
                <span className="shops__stock-icon shops__stock-icon--none" />
              )}
              <input
                aria-label={`${title} slot ${entry.index + 1}`}
                max={0xffff}
                min={0}
                onChange={(e) => setRollDraft({ ...rollDraft, [key]: Number(e.target.value) })}
                type="number"
                value={value}
              />
              <span className="rolls__name">{entry.itemName}</span>
              <button
                disabled={busy || value === entry.itemId}
                onClick={() =>
                  void stage(`${title} slot ${entry.index + 1}`, () =>
                    requireStudioApi().previewItemRollEdit({
                      sessionId,
                      table,
                      index: entry.index,
                      itemId: value
                    })
                  )
                }
                type="button"
              >
                Prepare
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Item Sources</h2>
        <p className="crud-command-note">
          {view === null
            ? 'Walking every script and every map…'
            : `Every way an item can be obtained, across ${view.scriptsWalked.toLocaleString()} scripts and ${view.mapsRead} maps — gifts, hidden items, shops, the Pickup roll and the lottery.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view === null ? (
        <p className="crud-command-note">Reading…</p>
      ) : (
        <>
          <section className="card card--wide">
            <input
              aria-label="Search items"
              className="learn__search"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Rare candy"
              type="search"
              value={query}
            />
            <div className="learn__layout">
              <ol className="learn__species">
                {matches.map((entry) => (
                  <li key={entry.itemId}>
                    <button
                      className={
                        entry.itemId === selected
                          ? 'sources__row sources__row--active'
                          : 'sources__row'
                      }
                      onClick={() => setSelected(entry.itemId)}
                      type="button"
                    >
                      {entry.icon ? (
                        <img alt="" className="shops__stock-icon" src={entry.icon} />
                      ) : (
                        <span className="shops__stock-icon shops__stock-icon--none" />
                      )}
                      <span>{entry.name}</span>
                      <span className="learn__count">
                        {entry.sources.filter((source) => source.kind !== 'check').length}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>

              <div className="learn__detail">
                {item === null ? (
                  <div className="entity-empty-state">
                    <strong>Pick an item.</strong>
                    <p>The count beside each is how many ways there are to get one.</p>
                  </div>
                ) : (
                  <>
                    <header className="card-heading-row">
                      <h2>{item.name}</h2>
                      <code>#{item.itemId}</code>
                    </header>
                    <ol className="sources__list">
                      {item.sources.map((source) => (
                        <li key={`${source.kind}-${source.offset}`}>
                          <span className={`sources__kind sources__kind--${source.kind}`}>
                            {KIND_LABEL[source.kind] ?? source.kind}
                          </span>
                          <span className="sources__where">{source.where}</span>
                          <span className="sources__detail">
                            {source.detail}
                            {source.quantity !== null && source.quantity > 1
                              ? ` ×${source.quantity}`
                              : ''}
                          </span>
                        </li>
                      ))}
                    </ol>
                    <p className="crud-command-note">
                      Read only: a gift lives inside a script, so changing it belongs to the script
                      editor, which can keep the script valid.
                    </p>
                  </>
                )}
              </div>
            </div>
          </section>

          <section className="card card--wide">
            <h2>Pickup and the lottery</h2>
            <p className="crud-command-note">
              The two tables the game rolls against. Each list’s length is compiled into the code
              that reads it, so entries are replaced rather than added.
            </p>
            {rollTable('pickup', 'Pickup · common', view.pickup)}
            {rollTable('rare-pickup', 'Pickup · rare', view.rarePickup)}
            {rollTable('lottery', 'ID lottery', view.lottery, view.lotteryLabels)}
          </section>

          <section className="card card--wide">
            <h2>Roaming Pokémon</h2>
            <p className="crud-command-note">
              Each row is one location set: the route the roamer can be on, and where it may move to
              next. The map group is a compile-time constant, so every route here is group{' '}
              <code>0</code>. The last row is the table’s terminator and is not editable.
            </p>
            <ol className="roamers">
              {view.roamers
                .filter((set) => !set.terminator)
                .map((set) => (
                  <li key={set.index}>
                    <span className="roamers__route">{set.routeName}</span>
                    <span className="roamers__moves">
                      {set.moveNames.length === 0 ? '—' : set.moveNames.join(' · ')}
                    </span>
                  </li>
                ))}
            </ol>
          </section>
        </>
      )}

      {preview !== null && (
        <div className="card card--transaction">
          <p>
            {preview.label} — {preview.preview.changedByteCount} bytes.
          </p>
          <button disabled={busy} onClick={() => void apply()} type="button">
            Apply
          </button>
        </div>
      )}
    </div>
  )
}
