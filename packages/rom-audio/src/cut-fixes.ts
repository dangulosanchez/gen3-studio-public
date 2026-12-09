import type { BundleNote, SongBundle } from './bundle'
import { Mp2kSynth, type SynthOptions, type VoiceReplacement } from './synth'

/** Shorten one earlier note so a lost note gets its channel. */
export interface CutFix {
  /** The note holding the channel; with `tick`, which playing of its command. */
  readonly eventId: string
  readonly tick: number
  readonly track: number
  readonly gateTicks: number
  /** Its length after the fix: it ends where the lost note starts. */
  readonly newGateTicks: number
  /** Held notes the song loses, before and after; every playing of the command changes. */
  readonly lostBefore: number
  readonly lostAfter: number
}

/**
 * Why no shortening helps, when none does, so the advice can be specific:
 * `sameStart` — another part starts on the same channel at the same moment
 * and is earlier, so it wins; `stolen` — the note sounds and a later note
 * takes its channel; `busy` — the channel stays held however one note is cut.
 */
export type CutDiagnosis =
  | { readonly kind: 'sameStart'; readonly track: number }
  | { readonly kind: 'stolen'; readonly track: number }
  | { readonly kind: 'busy' }

export interface CutFixSuggestions {
  readonly fixes: readonly CutFix[]
  readonly diagnosis: CutDiagnosis | null
}

type PredictOptions = Pick<SynthOptions, 'sampleRate' | 'maxDirectSoundVoices'>

const heldLosses = (events: readonly VoiceReplacement[]): number =>
  events.filter((event) => !event.releasing && event.eventId !== undefined).length

/** Whether a held loss lands on this playing of the note. */
function loses(events: readonly VoiceReplacement[], note: BundleNote): boolean {
  return events.some(
    (event) =>
      !event.releasing &&
      event.eventId === note.eventId &&
      event.tick >= note.tick &&
      event.tick < note.tick + note.gateTicks
  )
}

/**
 * Ways to rescue a note the engine loses, each tried before it is offered.
 *
 * A lost note needed a channel some other note still held — a DirectSound
 * voice, or its PSG channel. For each holder, ending it where the lost note
 * starts is tried by predicting the whole song again, and kept only if the
 * note then plays. A length edit changes a note *command*, which a repeated
 * pattern plays several times, so every playing is shortened, as applying the
 * fix would; the counts are the whole song's, so a fix that rescues this note
 * and loses two elsewhere shows it. Best first: most saved, then the smallest
 * trim.
 */
export function suggestCutFixes(
  bundle: SongBundle,
  target: { readonly eventId: string; readonly tick: number },
  options: PredictOptions = {},
  limit = 6
): CutFixSuggestions {
  const none = { fixes: [], diagnosis: null }
  const note = bundle.notes.find(
    (candidate) => candidate.eventId === target.eventId && candidate.tick === target.tick
  )
  const voice = note ? bundle.voices[note.voiceRef] : undefined
  if (!note || !voice) return none
  const baseline = Mp2kSynth.predictReplacements(bundle, options)
  const loss = baseline.find(
    (event) =>
      !event.releasing &&
      event.eventId === note.eventId &&
      event.tick >= note.tick &&
      event.tick < note.tick + note.gateTicks
  )
  if (!loss) return none
  const lostBefore = heldLosses(baseline)

  const sharesChannel = (other: BundleNote): boolean => {
    const definition = bundle.voices[other.voiceRef]
    if (!definition) return false
    return voice.cgbChannel >= 0
      ? definition.cgbChannel === voice.cgbChannel
      : definition.cgbChannel < 0
  }
  // Only a note still sounding when the lost one starts holds anything: one
  // the engine already dropped or cut never had the channel, and on a busy
  // square most overlapping notes are exactly that.
  const silencedBy = (other: BundleNote): boolean =>
    baseline.some(
      (event) =>
        !event.releasing &&
        event.eventId === other.eventId &&
        event.tick >= other.tick &&
        event.tick <= note.tick
    )
  const holders = new Map<string, BundleNote>()
  for (const other of bundle.notes) {
    if (
      other.eventId === undefined ||
      other.eventId === note.eventId ||
      holders.has(other.eventId) ||
      other.tick >= note.tick ||
      other.tick + other.gateTicks <= note.tick ||
      !sharesChannel(other) ||
      silencedBy(other)
    )
      continue
    holders.set(other.eventId, other)
  }

  const fixes: CutFix[] = []
  // Nearest to ending first: the smallest trims are the likeliest to be wanted.
  const candidates = [...holders.values()]
    .sort((a, b) => a.tick + a.gateTicks - (b.tick + b.gateTicks))
    .slice(0, limit)
  for (const holder of candidates) {
    const newGateTicks = note.tick - holder.tick
    const trimmed: SongBundle = {
      ...bundle,
      notes: bundle.notes.map((other) =>
        other.eventId === holder.eventId ? { ...other, gateTicks: newGateTicks } : other
      )
    }
    const after = Mp2kSynth.predictReplacements(trimmed, options)
    if (loses(after, note)) continue
    fixes.push({
      eventId: holder.eventId!,
      tick: holder.tick,
      track: holder.track,
      gateTicks: holder.gateTicks,
      newGateTicks,
      lostBefore,
      lostAfter: heldLosses(after)
    })
  }
  fixes.sort(
    (a, b) =>
      b.lostBefore - b.lostAfter - (a.lostBefore - a.lostAfter) ||
      a.gateTicks - a.newGateTicks - (b.gateTicks - b.newGateTicks)
  )
  if (fixes.length > 0) return { fixes, diagnosis: null }
  if (loss.incomingEventId !== loss.eventId)
    return { fixes, diagnosis: { kind: 'stolen', track: loss.incomingTrack } }
  const rival = bundle.notes.find(
    (other) =>
      other !== note &&
      other.tick === note.tick &&
      other.track < note.track &&
      sharesChannel(other) &&
      !silencedBy(other)
  )
  return {
    fixes,
    diagnosis: rival ? { kind: 'sameStart', track: rival.track } : { kind: 'busy' }
  }
}
