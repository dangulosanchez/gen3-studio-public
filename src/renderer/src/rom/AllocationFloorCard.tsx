import type { AllocationFloorView } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * Where new bytes are allowed to land.
 *
 * XSE's `#dynamic`, written down once instead of retyped per script. Hackers
 * routinely reserve the low half of an expanded ROM for the game as shipped and
 * put everything they add above a line they choose; the allocator has supported
 * that since it was written and nothing ever set it, so every operation went
 * wherever best-fit liked — frequently a gap somebody was saving.
 *
 * Stored beside the ROM in the project sidecar, because it is a decision about
 * the hack rather than about this sitting.
 *
 * The free-space figures either side of it are the point of the panel: a floor
 * is only meaningful against what it excludes, and a floor with nothing behind
 * it turns every future edit into a refusal.
 */
export function AllocationFloorCard({
  sessionId
}: {
  readonly sessionId: string
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [view, setView] = useState<AllocationFloorView | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void api
      .readAllocationFloor(sessionId)
      .then((result) => {
        if (!live) return
        setView(result)
        setDraft(result.floor === null ? '' : `0x${result.floor.toString(16).toUpperCase()}`)
      })
      .catch(() => {
        // A ROM with no map profile simply does not offer the setting.
      })
    return () => {
      live = false
    }
  }, [api, sessionId])

  if (!view) return null

  async function save(floor: number | null): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const result = await api.setAllocationFloor({ sessionId, floor })
      setView(result)
      setDraft(result.floor === null ? '' : `0x${result.floor.toString(16).toUpperCase()}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  function commit(): void {
    const text = draft.trim()
    if (text === '') {
      void save(null)
      return
    }
    // Hex with or without the prefix, because both are what people type.
    const parsed = /^0x/iu.test(text)
      ? Number.parseInt(text.slice(2), 16)
      : Number.parseInt(text, 16)
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      setError(`"${text}" is not a ROM offset. Try something like 0x900000.`)
      return
    }
    void save(parsed)
  }

  const percentage =
    view.freeTotal === 0 ? 0 : Math.round((view.freeAboveFloor / view.freeTotal) * 100)

  return (
    <article className="card">
      <div className="card-heading-row">
        <h2>Where new data goes</h2>
      </div>
      <div className="allocation-floor">
        <p className="crud-command-note">
          Every operation that needs room takes it from the free space above this offset. Leave it
          empty to use the whole ROM. The same idea as XSE’s <code>#dynamic</code>, kept with the
          project rather than typed each time.
        </p>
        <div className="allocation-floor-row">
          <input
            aria-label="Allocation floor"
            disabled={busy}
            onBlur={commit}
            onChange={(change) => setDraft(change.target.value)}
            onKeyDown={(press) => {
              if (press.key === 'Enter') commit()
            }}
            placeholder="0x900000"
            value={draft}
          />
          {view.floor === null ? null : (
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => void save(null)}
              type="button"
            >
              Clear
            </button>
          )}
        </div>
        <p className="crud-command-note">
          {view.floor === null ? (
            <>
              <strong>{view.freeTotal.toLocaleString()}</strong> free bytes, anywhere in the ROM.
            </>
          ) : (
            <>
              <strong>{view.freeAboveFloor.toLocaleString()}</strong> free bytes above it, of{' '}
              {view.freeTotal.toLocaleString()} in the ROM ({percentage}%).
              {view.freeAboveFloor === 0
                ? ' Nothing can be allocated at all while that is true.'
                : ''}
            </>
          )}
        </p>
        {view.reclaimedSpans > 0 ? (
          <p className="crud-command-note">
            <strong>{view.reclaimedBytes.toLocaleString()}</strong> of those bytes are room earlier
            edits stopped using, from {view.reclaimedSpans}{' '}
            {view.reclaimedSpans === 1 ? 'span' : 'spans'}. They are offered back only while nothing
            points into them — the bytes are never erased, so a stale note costs room rather than
            data.
          </p>
        ) : null}

        {error ? <span className="map-head-problem">{error}</span> : null}
      </div>
    </article>
  )
}
