import React, { useEffect, useState } from 'react'
import type { ProjectEventMessagesView } from '@gen3/contracts'
import { measureDialogue } from '@renderer/dialogue-creator/dialogue-fit'
import { ProjectDialogueEditor } from '@renderer/dialogue-creator/ProjectDialogueEditor'
import { useProjectTextMetrics } from '@renderer/dialogue-creator/use-project-text-metrics'
import { requireStudioApi } from '@renderer/studio-api'
import type { MapRef } from './map-identity'

/**
 * What this person says, edited where they are standing.
 *
 * The commonest edit on a map, and the one that used to cost the most: leave
 * the map, open the Scripts workspace, find the label, find the string inside
 * it. A ROM has never asked for that — a text argument in the inspector's
 * script viewer is a box you click into — so a project asking for it was the
 * kind of gap `project-backend-parity.md` is about.
 *
 * **The words are shown raw, and that is deliberate.** `\n`, `\l` and `\p` are
 * three different things — a new line, a scroll, a new box — and `{PLAYER}` is
 * a byte, not a word. `project-text.ts` sets out at length why no decoded form
 * can tell them apart, and therefore why raw is the only form in which reading
 * and writing back is a no-op. The box is `ProjectDialogueEditor`, which puts
 * each line of the game's box on a line of its own and measures it against
 * the box with this project's own `font_config.json` — so where a line cuts is
 * marked where it is typed — and Enter types the break the box needs there.
 *
 * Text that runs past the box is not refused — it is the author's call, and a
 * `{STR_VAR_1}` measured at its widest may be fine in practice — but it is
 * never saved without being asked: the first Save says what is wrong and asks.
 */

export function EventMessages({
  mapRef,
  sessionId,
  kind,
  index,
  onSaved
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly kind: 'object' | 'coord' | 'background'
  readonly index: number
  readonly onSaved: () => void
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [view, setView] = useState<ProjectEventMessagesView | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** The message whose Save was asked to go ahead despite not fitting. */
  const [confirming, setConfirming] = useState<number | null>(null)
  const metrics = useProjectTextMetrics(sessionId)

  // Nothing is reset here: the mount site keys this on the event, so moving to
  // another person remounts rather than clearing three pieces of state in an
  // effect and hoping they were all of them.
  useEffect(() => {
    let live = true
    void api
      .readProjectEventMessages({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        kind,
        index
      })
      .then((result) => {
        if (live) setView(result)
      })
      // A ROM session answers this with "this session is a ROM", which is not
      // a fault worth showing: the script viewer above already does this job.
      .catch(() => {
        if (live) setView(null)
      })
    return () => {
      live = false
    }
  }, [api, sessionId, mapRef.group, mapRef.number, kind, index])

  if (view === null) return null
  if (view.status !== 'ready') {
    // Only worth saying when there is something to be done about it. "It runs
    // no script yet" is already answered by the offer to give it one.
    return view.reason.includes('no script yet') ? null : (
      <p className="event-messages__note">{view.reason}</p>
    )
  }

  async function save(messageIndex: number, text: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const preview = await api.previewProjectEventMessage({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        kind,
        index,
        messageIndex,
        text
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'Nothing to change')
        return
      }
      await api.applyChangeSet(sessionId, preview.id)
      // Read it back from the file rather than assuming what was sent is what
      // landed. The draft is dropped only once the file agrees, so a box that
      // still shows your words is a box whose words are in the file — and a
      // message written into a shared block, which several scripts reach, has
      // whatever the file now says rather than whatever this form hoped.
      setView(
        await api.readProjectEventMessages({
          sessionId,
          group: mapRef.group,
          number: mapRef.number,
          kind,
          index
        })
      )
      setDrafts((current) => {
        const next = { ...current }
        delete next[messageIndex]
        return next
      })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    // No heading of its own: it sits in the event form's Says section, whose
    // title already says it, and two "Says" one above the other read as a fault.
    <div className="event-messages">
      {view.messages.map((message, messageIndex) => {
        const draft = drafts[messageIndex] ?? message.text
        const changed = draft !== message.text
        const problem =
          metrics === null
            ? null
            : measureDialogue(metrics.config, draft, message.form, message.format).problem
        const asking = confirming === messageIndex && problem !== null
        return (
          <div className="event-message" key={messageIndex}>
            <ProjectDialogueEditor
              actions={
                <>
                  <span className="event-message__where">
                    {message.sharedAs === null
                      ? message.command
                      : `${message.command} · shared as ${message.sharedAs}`}
                  </span>
                  {asking ? (
                    <>
                      <span className="event-message__ask">It won&rsquo;t fit. Save anyway?</span>
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => {
                          setConfirming(null)
                          void save(messageIndex, draft)
                        }}
                        type="button"
                      >
                        Save anyway
                      </button>
                      <button
                        className="button button--quiet"
                        onClick={() => setConfirming(null)}
                        type="button"
                      >
                        Keep editing
                      </button>
                    </>
                  ) : (
                    <button
                      className="button"
                      disabled={busy || !changed}
                      onClick={() => {
                        if (problem !== null) setConfirming(messageIndex)
                        else void save(messageIndex, draft)
                      }}
                      title={problem ?? undefined}
                      type="button"
                    >
                      Save
                    </button>
                  )}
                </>
              }
              disabled={busy}
              form={message.form}
              format={message.format}
              label={`What they say, message ${messageIndex + 1}`}
              metrics={metrics}
              sessionId={sessionId}
              onChange={(next) => {
                setConfirming(null)
                setDrafts((current) => ({ ...current, [messageIndex]: next }))
              }}
              value={draft}
            />
          </div>
        )
      })}
      {/* Shared words reach every script that names them, which is worth
          knowing before the change rather than after it. */}
      {view.messages.some((message) => message.sharedAs !== null) ? (
        <p className="event-messages__note">
          One of these lives in a shared text block, so changing it changes it everywhere that block
          is used.
        </p>
      ) : null}
      {error !== null ? <p className="map-note map-note--error">{error}</p> : null}
    </div>
  )
}
