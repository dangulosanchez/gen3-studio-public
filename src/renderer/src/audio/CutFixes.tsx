import { useState } from 'react'
import type { VoiceCutFixesResult } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'

type Fix = VoiceCutFixesResult['fixes'][number]

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']

/**
 * Ways to get a lost note played, found on request.
 *
 * Each is a shortening the main process has already tried against the whole
 * song, so what is offered rescues the note and the count is what the song
 * gains overall. Applying one is an ordinary length edit, with its Undo.
 */
export function CutFixes({
  sessionId,
  songId,
  note,
  noteKeyOf,
  ticksPerBar,
  ticksPerBeat,
  apply
}: {
  readonly sessionId: string
  readonly songId: number
  readonly note: { readonly eventId: string; readonly tick: number }
  /** The pitch of the note a fix shortens, to name it. */
  readonly noteKeyOf: (fix: Fix) => number | null
  readonly ticksPerBar: number
  readonly ticksPerBeat: number
  readonly apply: (fix: Fix) => Promise<boolean>
}): React.JSX.Element {
  const key = `${note.eventId}@${note.tick}`
  // Answers belong to the note they were asked about; another selection
  // starts over without an effect clearing them.
  const [answer, setAnswer] = useState<{ key: string; result: VoiceCutFixesResult } | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = answer?.key === key ? answer.result : null

  const find = async (): Promise<void> => {
    setBusy(true)
    try {
      setAnswer({
        key,
        result: await requireStudioApi().suggestVoiceCutFixes(sessionId, songId, note)
      })
    } finally {
      setBusy(false)
    }
  }
  const at = (tick: number): string =>
    `bar ${Math.floor(tick / ticksPerBar) + 1} beat ${Math.floor((tick % ticksPerBar) / ticksPerBeat) + 1}`

  return (
    <div className="timeline-cut-fixes" aria-label="Ways to play this note">
      {shown === null ? (
        <button disabled={busy} onClick={() => void find()} type="button">
          {busy ? 'Trying fixes…' : 'Find a fix'}
        </button>
      ) : shown.fixes.length === 0 ? (
        <span className="song-player-detail">
          {shown.status !== 'ready'
            ? shown.reason
            : shown.diagnosis?.kind === 'sameStart'
              ? `Part ${(shown.diagnosis.track ?? 0) + 1} starts a note on the same channel at the same moment, and an earlier part always wins it. Give one of the two parts another instrument (the Part tab), or move one of the notes.`
              : shown.diagnosis?.kind === 'stolen'
                ? `It plays, then part ${(shown.diagnosis.track ?? 0) + 1}'s next note takes its channel. Shorten this note to end before that one, or move that note.`
                : 'No single shortening rescues it: the channel stays busy. Thin the parts sounding here, or give it a different instrument.'}
        </span>
      ) : (
        <ul>
          {shown.fixes.map((fix) => {
            const pitch = noteKeyOf(fix)
            const name =
              pitch === null ? 'note' : `${NOTE_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`
            const saved = fix.lostBefore - fix.lostAfter
            const beats = (fix.gateTicks - fix.newGateTicks) / ticksPerBeat
            return (
              <li key={`${fix.eventId}@${fix.tick}`}>
                <span>
                  End part {fix.track + 1}&rsquo;s {name} at {at(fix.tick + fix.newGateTicks)} (
                  {beats % 1 === 0 ? beats : beats.toFixed(2)} beat{beats === 1 ? '' : 's'}{' '}
                  shorter):{' '}
                  {saved > 0
                    ? `saves ${saved} note${saved === 1 ? '' : 's'}`
                    : `plays this one but loses ${1 - saved} elsewhere`}
                </span>
                <button
                  disabled={busy}
                  onClick={() => {
                    setBusy(true)
                    void apply(fix).finally(() => setBusy(false))
                  }}
                  type="button"
                >
                  Apply
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
