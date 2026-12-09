import type { VoiceReplacement } from '@gen3/rom-audio'
import { replacementLocations } from './voice-replacements'
import type { LiveValueSource } from './useLiveSong'
import { useMemo, useSyncExternalStore } from 'react'
import { compositionChecks } from './composition-checks'
import { barAndBeat, type ChannelClash } from './song-editing'
import type { SongTimelineResult } from '@gen3/contracts'
export function CompositionChecks({
  timeline,
  ceiling,
  clashes,
  showTick,
  embedded = false,
  checks,
  resetDiagnostics,
  voiceCuts,
  voiceReplacements,
  beatsPerBar,
  clippedSamples,
  outputPeak,
  select
}: {
  readonly timeline: SongTimelineResult
  readonly ceiling: number | null
  /**
   * Channels asked to sound more notes at once than they have. These were a
   * standing line under the score; they are counted in the summary instead,
   * which stays in view, and described here.
   */
  readonly clashes: readonly ChannelClash[]
  readonly showTick: (tick: number) => void
  /** Shown open in a panel of its own, instead of folded under a summary. */
  readonly embedded?: boolean
  /** Already worked out by the caller, which counts the findings on a tab. */
  readonly checks?: ReturnType<typeof compositionChecks> | null
  readonly resetDiagnostics: () => void
  readonly beatsPerBar: number
  readonly voiceReplacements: LiveValueSource<readonly VoiceReplacement[]>
  readonly voiceCuts: LiveValueSource<number>
  readonly clippedSamples: LiveValueSource<number>
  readonly outputPeak: LiveValueSource<number>
  readonly select: (ids: readonly string[], tick: number) => void
}): React.JSX.Element {
  const replacements = useSyncExternalStore(
    voiceReplacements.subscribe,
    voiceReplacements.getSnapshot
  )
  const locations = useMemo(
    () => replacementLocations(replacements, timeline.ticksPerBeat * beatsPerBar),
    [replacements, timeline.ticksPerBeat, beatsPerBar]
  )
  const cuts = useSyncExternalStore(voiceCuts.subscribe, voiceCuts.getSnapshot)
  const clips = useSyncExternalStore(clippedSamples.subscribe, clippedSamples.getSnapshot)
  const peak = useSyncExternalStore(outputPeak.subscribe, outputPeak.getSnapshot)
  const computed = useMemo(
    () => (checks ? null : compositionChecks(timeline.notes, timeline.loopTicks)),
    [checks, timeline.notes, timeline.loopTicks]
  )
  const result = checks ?? computed!
  const summary = (
    <>
      Composition checks · {result.findings.length} findings
      {clashes.length > 0
        ? ` · ${clashes.length} channel ${clashes.length === 1 ? 'clash' : 'clashes'}`
        : ''}
      {cuts > 0 ? ` · ${cuts} voice replacements` : ''}
      {clips > 0 ? ' · Output overload detected' : ''}
    </>
  )
  const findings = (
    <>
      {result.findings.map((f, i) => (
        <p key={i}>
          {f.message}{' '}
          <button type="button" onClick={() => select(f.noteIds, f.tick)}>
            Show affected notes
          </button>
        </p>
      ))}
      {!result.findings.length && (
        <p>No duplicate onsets, zero-velocity notes or notes beyond the ending found.</p>
      )}
      {clashes.map((clash) => {
        // Said the way the rest of the editor says it: bars and beats, and
        // parts counted from one. What happens next is what the synth and
        // the game do.
        const at = barAndBeat(clash.atTick, timeline.ticksPerBeat, beatsPerBar)
        const parts =
          clash.tracks.length > 1
            ? ` (parts ${clash.tracks.map((track) => track + 1).join(', ')})`
            : ''
        return (
          <p key={clash.channel}>
            {clash.capacity === 1
              ? `${clash.channel} is one oscillator, but ${clash.worst} notes sound together at bar ${at.bar} beat ${at.beat}${parts}. Each new note cuts off the one before.`
              : `${clash.worst} sampled voices sound together at bar ${at.bar} beat ${at.beat}${parts}, past the ${clash.capacity} ${ceiling !== null ? 'this ROM mixes' : 'the engine can mix'} at once. Each new note takes over a fading voice, or else cuts off the oldest.`}{' '}
            <button type="button" onClick={() => showTick(clash.atTick)}>
              Show bar {at.bar}
            </button>
          </p>
        )
      })}
      <p>
        Written overlap peaks at {result.peak} notes.
        {ceiling !== null
          ? ` This ROM has a ${ceiling}-voice DirectSound ceiling.`
          : ' Load playback to read the ROM voice ceiling.'}{' '}
        <button
          type="button"
          disabled={!result.peak}
          onClick={() => select(result.peakIds, result.peakTick)}
        >
          Show busiest moment
        </button>
      </p>
      <p>
        Output peak:{' '}
        <output aria-label="Synth output peak">
          {peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1)} dBFS` : 'No signal yet'}
        </output>
        . <output aria-label="Overloaded samples">{clips}</output> samples at or above full scale
        since audio loaded or feedback was reset.{' '}
        {clips > 0
          ? 'Lower part volumes in the mixer to leave headroom.'
          : 'Keep peaks below 0 dBFS.'}
      </p>
      <p>
        Engine voice replacements: <output aria-label="Engine voice replacements">{cuts}</output>{' '}
        since audio loaded or feedback was reset. This counts voices cut short by channel limits,
        including percussion and Listen notes. Listen to judge their musical impact.
      </p>
      {locations.length > 0 && (
        <div aria-label="Voice replacement locations">
          <p>
            Where voices were cut (latest {replacements.length} events; repeated passes count
            again):
          </p>
          <ul style={{ maxHeight: '18rem', overflowY: 'auto' }}>
            {locations.map((location) => (
              <li key={`${location.bar}:${location.track}`}>
                Bar {location.bar}, Part {location.track + 1}: {location.held} held notes,{' '}
                {location.tails} release tails. Triggered by Part{' '}
                {[...location.incomingTracks].map((track) => track + 1).join(', ')}.{' '}
                {[...location.channels]
                  .map((channel) =>
                    channel < 0 ? 'DirectSound limit' : `Hardware channel ${channel + 1}`
                  )
                  .join(', ')}
                .{' '}
                <button
                  type="button"
                  onClick={() =>
                    select(
                      [...location.noteIds].filter((id) =>
                        timeline.notes.some((note) => note.eventId === id)
                      ),
                      location.tick
                    )
                  }
                >
                  Show bar {location.bar}, Part {location.track + 1}
                </button>
              </li>
            ))}
          </ul>
          <p>
            Inspect held-note cuts first. Release tails and percussion replacements can be
            intentional. Try thinning chords or moving overlapping hits; shorter gates may still
            leave release tails.
          </p>
        </div>
      )}
      {replacements.some((event) => event.audition) && (
        <p>Listen replacements are included in the total and excluded from score locations.</p>
      )}
      <button type="button" onClick={resetDiagnostics}>
        Reset audio feedback
      </button>
      <small>
        Overlap is an estimate of demand, not a count of stolen voices: instrument types and release
        tails affect the result. If notes disappear during playback, try fewer simultaneous notes or
        shorter held lengths here.
      </small>
    </>
  )
  // In the studio's Checks tab it is always open; elsewhere it folds away.
  return embedded ? (
    <section className="timeline-composition-checks timeline-composition-checks--embedded">
      <h3>{summary}</h3>
      {findings}
    </section>
  ) : (
    <details className="timeline-composition-checks">
      <summary>{summary}</summary>
      {findings}
    </details>
  )
}
