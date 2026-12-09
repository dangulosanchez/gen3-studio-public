import type { ShopCatalogEntry, ShopEditPreview, ShopSummary } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * What the shops sell.
 *
 * A shop has no id of its own in a Gen III ROM — it is a `pokemart` command and
 * an address — so the list is keyed by the address and named by a script that
 * reaches it. Two entries from one clerk is ordinary and correct: most Poké
 * Marts carry a second, longer list that replaces the first once the player has
 * enough badges.
 *
 * Stock is edited as a list, and the panel says which of the two things an edit
 * will do before it does either. Removing or replacing an item writes over the
 * bytes that are already there. Adding one makes the list longer than its span,
 * so it has to move — and the panel reports the move and the new address rather
 * than presenting a relocation as if nothing had happened.
 */
export function ShopsPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [shops, setShops] = useState<readonly ShopSummary[] | null>(null)
  const [catalog, setCatalog] = useState<readonly ShopCatalogEntry[]>([])
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  // The draft carries the shop and document it was made against, so a change of
  // either abandons it during render rather than in an effect that would show
  // the stale list once before clearing it.
  const [draftState, setDraftState] = useState<{
    readonly offset: number
    readonly version: number
    readonly items: readonly number[]
  } | null>(null)
  const [staged, setStaged] = useState<{ preview: ShopEditPreview; version: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const preview = staged !== null && staged.version === version ? staged.preview : null
  const draft =
    draftState !== null && draftState.offset === selected && draftState.version === version
      ? draftState.items
      : null

  const setDraft = useCallback(
    (items: readonly number[] | null): void => {
      setDraftState(
        items === null || selected === null ? null : { offset: selected, version, items }
      )
    },
    [selected, version]
  )

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readShops(sessionId)
      .then((list) => {
        if (canceled) return
        setShops(list.shops)
        setCatalog(list.catalog)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the shops failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const shop = useMemo(
    () => shops?.find((entry) => entry.offset === selected) ?? null,
    [shops, selected]
  )
  const items = draft ?? shop?.items ?? []
  const byId = useMemo(() => new Map(catalog.map((entry) => [entry.id, entry])), [catalog])
  // Falls back to the id so a hack's undecodable row is still editable.
  const nameOf = useCallback((id: number): string => byId.get(id)?.name ?? `#${id}`, [byId])
  const iconOf = useCallback((id: number): string => byId.get(id)?.icon ?? '', [byId])

  const stage = useCallback(
    async (next: readonly number[], acceptShared: boolean): Promise<void> => {
      if (!sessionId || !shop) return
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewShopEdit({
          sessionId,
          offset: shop.offset,
          items: [...next],
          acceptShared
        })
        setStaged({ preview: result, version })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [sessionId, shop, version]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setStaged(null)
      // The applied change bumps the document version, which retires the draft
      // during the next render; clearing the state outright is the same result
      // without a second source of truth.
      setDraftState(null)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to see what its shops sell.</p>
      </div>
    )
  }

  const grows = shop !== null && items.length > shop.items.length
  const changed =
    shop !== null &&
    (items.length !== shop.items.length || items.some((id, index) => id !== shop.items[index]))

  return (
    <div className="shops">
      <div className="panel-heading">
        <h2>Shops</h2>
        <p className="crud-command-note">
          Every <code>pokemart</code> in the game, found by walking its scripts. A clerk with two
          entries sells a different list once the player has the badges for it.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <div className="shops__layout">
        <ul className="shops__list">
          {shops === null ? (
            <li className="crud-command-note">Walking the scripts…</li>
          ) : (
            shops.map((entry) => (
              <li key={entry.offset}>
                <button
                  className={
                    entry.offset === selected ? 'shops__entry shops__entry--active' : 'shops__entry'
                  }
                  onClick={() => setSelected(entry.offset)}
                  type="button"
                >
                  <span className="shops__entry-name">{entry.references[0]?.source ?? '—'}</span>
                  <span className="shops__entry-meta">
                    <span className={`shops__kind shops__kind--${entry.kind}`}>
                      {entry.kind === 'decorations' ? 'Decorations' : 'Items'}
                    </span>
                    {entry.items.length} in stock
                  </span>
                  {/* A few icons say more about which shop this is than the
                      count does — two clerks in one town differ by their
                      stock, and this is the stock. */}
                  <span className="shops__entry-icons">
                    {entry.items
                      .slice(0, 8)
                      .map((id, index) =>
                        iconOf(id) ? <img alt="" key={`${index}-${id}`} src={iconOf(id)} /> : null
                      )}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>

        <section className="shops__detail">
          {shop === null ? (
            <p className="crud-command-note">Choose a shop.</p>
          ) : (
            <>
              <header className="card-heading-row">
                <h2>{shop.references[0]?.source ?? 'Shop'}</h2>
                {/* A project shop's `offset` is a stable hash of its list's
                    label, not an address — printing it as `0x…` read as a ROM
                    fact the project does not have. `label` is set only there,
                    and names the same list the hash was made from. */}
                {shop.label !== undefined ? (
                  <code title={shop.label}>{shop.label}</code>
                ) : (
                  <code>0x{shop.offset.toString(16).toUpperCase()}</code>
                )}
              </header>

              <p className="crud-command-note">
                {shop.kind === 'decorations' &&
                  'These are decoration ids, not item ids — a separate space with no name table here, so they are shown as numbers. '}
                {shop.references.length === 1
                  ? `One ${shop.references[0]?.mnemonic} names this list.`
                  : `${shop.references.length} commands name this list, so an edit changes all of them.`}
                {!shop.terminated &&
                  ' This list has no terminator, so it is read as far as it goes.'}
              </p>

              <ol className="shops__stock">
                {items.map((id, index) => (
                  <li key={`${index}-${id}`}>
                    {/* The item's own inventory icon, the same one the bag
                        draws — a shop reads as stock rather than as ids. */}
                    {iconOf(id) ? (
                      <img alt="" className="shops__stock-icon" src={iconOf(id)} />
                    ) : (
                      <span className="shops__stock-icon shops__stock-icon--none" />
                    )}
                    {catalog.length > 0 && shop.kind === 'items' ? (
                      <select
                        aria-label={`Item ${index + 1}`}
                        onChange={(changeEvent) => {
                          const next = [...items]
                          next[index] = Number(changeEvent.target.value)
                          setDraft(next)
                        }}
                        value={id}
                      >
                        {/* An id the catalog does not cover still has to be
                            selectable, or opening the shop would change it. */}
                        {!catalog.some((entry) => entry.id === id) && (
                          <option value={id}>{nameOf(id)}</option>
                        )}
                        {catalog.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        aria-label={`Item ${index + 1} id`}
                        max={0xffff}
                        min={1}
                        onChange={(changeEvent) => {
                          const value = Number(changeEvent.target.value)
                          const next = [...items]
                          next[index] = Number.isFinite(value) ? value : id
                          setDraft(next)
                        }}
                        type="number"
                        value={id}
                      />
                    )}
                    <span className="shops__stock-id">#{id}</span>
                    <button
                      onClick={() => setDraft(items.filter((_, at) => at !== index))}
                      type="button"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ol>

              <div className="shops__actions">
                <button onClick={() => setDraft([...items, 13])} type="button">
                  Add an item
                </button>
                <button
                  disabled={!changed || busy}
                  onClick={() => void stage(items, shop.references.length > 1)}
                  type="button"
                >
                  Prepare change
                </button>
                {draft !== null && (
                  <button onClick={() => setDraft(null)} type="button">
                    Discard
                  </button>
                )}
              </div>

              {grows && preview === null && (
                <p className="crud-command-note">
                  This list is longer than it was, so it cannot stay where it is. Preparing the
                  change will find it somewhere free and repoint the command that names it.
                </p>
              )}

              {preview !== null && (
                <div className="card card--transaction">
                  {preview.refusal !== null ? (
                    <div className="error-card error-card--compact">{preview.refusal}</div>
                  ) : (
                    <>
                      <p>
                        {preview.strategy === 'relocated'
                          ? `Moved to 0x${(preview.destination ?? 0).toString(16).toUpperCase()} and repointed.`
                          : 'Written in place; nothing moved.'}{' '}
                        {preview.changedByteCount} bytes.
                      </p>
                      <button
                        disabled={busy || !preview.canApply}
                        onClick={() => void apply()}
                        type="button"
                      >
                        Apply
                      </button>
                      {!preview.canApply && preview.blockedReason !== null && (
                        <p className="crud-command-note">{preview.blockedReason}</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
