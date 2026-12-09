import type { SectionAction } from './section-music'
import type { SongSection } from './sections'
import type { SectionHistory, SectionSnapshot } from './section-history'
import { SectionMarkers } from './SectionMarkers'
import { useState } from 'react'
import type { ArrangementPhrase } from './phrase-automation'
interface Props {
  /** Shown open in a panel of its own, instead of folded under a summary. */
  readonly embedded?: boolean
  readonly storageKey: string
  readonly pickSection: (section: SongSection | null) => void
  readonly editSection: (
    section: SongSection,
    action: SectionAction,
    bar: number,
    mode: 'layer' | 'replace'
  ) => Promise<boolean>
  readonly pickedSection: SongSection | null
  readonly sectionHistory: SectionHistory & SectionSnapshot
  readonly ticksPerBar: number
  readonly songEnd: number
  readonly selectTicks: (start: number, end: number) => void
  readonly bars: number
  readonly currentPart: number | null
  readonly busy: boolean
  readonly capture: (start: number, end: number, part: number | null) => ArrangementPhrase | null
  readonly select: (start: number, end: number, part: number | null) => void
  readonly paste: (
    phrase: ArrangementPhrase,
    bar: number,
    label: string,
    mode: 'layer' | 'replace'
  ) => Promise<void>
}
export function PhraseEditor({
  storageKey,
  sectionHistory,
  pickedSection,
  pickSection,
  editSection,
  ticksPerBar,
  songEnd,
  selectTicks,
  bars,
  currentPart,
  busy,
  capture,
  select,
  paste,
  embedded = false
}: Props): React.JSX.Element {
  const [start, setStart] = useState(1),
    [end, setEnd] = useState(Math.min(4, bars)),
    [target, setTarget] = useState(Math.min(5, bars))
  const [partOnly, setPartOnly] = useState(false),
    [name, setName] = useState('Phrase A')
  const [shelf, setShelf] = useState<{ name: string; phrase: ArrangementPhrase }[]>([])
  const [mode, setMode] = useState<'layer' | 'replace'>('layer')
  const [notice, setNotice] = useState('')
  const [lastPicked, setLastPicked] = useState<SongSection | null>(null)
  if (pickedSection !== lastPicked) {
    setLastPicked(pickedSection)
    if (pickedSection) {
      setName(pickedSection.name)
      setStart(1 + pickedSection.startTick / ticksPerBar)
      setEnd(Math.ceil(pickedSection.endTick / ticksPerBar))
    }
  }
  const part = partOnly ? currentPart : null
  const rangeValid =
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 1 &&
    end >= start &&
    end <= bars &&
    (!partOnly || currentPart !== null)
  const fits = (span: number): boolean =>
    Number.isInteger(target) && target >= 1 && (target - 1) * ticksPerBar + span <= songEnd
  const valid = rangeValid && fits(Math.min(end * ticksPerBar, songEnd) - (start - 1) * ticksPerBar)
  const remember = (): void => {
    const phrase = capture(start, end, part)
    if (!phrase) {
      setNotice('This range contains no note onsets.')
      return
    }
    setShelf([...shelf, { name: name.trim() || `Phrase ${shelf.length + 1}`, phrase }])
    setNotice('Phrase captured. Copies can be edited independently.')
  }
  const controls = (
    <fieldset disabled={busy}>
      <div className="timeline-expression-controls" aria-label="Section music editing">
        <label>
          Whole section{' '}
          <select
            aria-label="Section to arrange"
            value={pickedSection?.id ?? ''}
            onChange={(e) =>
              pickSection(sectionHistory.sections.find((s) => s.id === e.target.value) ?? null)
            }
          >
            <option value="">Choose a saved section</option>
            {sectionHistory.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={
            !pickedSection ||
            !fits(pickedSection.endTick - pickedSection.startTick) ||
            sectionHistory.sections.length >= 128
          }
          onClick={async () => {
            if (pickedSection && (await editSection(pickedSection, 'copy', target, mode)))
              setNotice(
                'Section duplicated with all parts and automation. Undo restores music and markers together.'
              )
          }}
        >
          Duplicate section here
        </button>
        <button
          type="button"
          disabled={!pickedSection || !fits(pickedSection.endTick - pickedSection.startTick)}
          onClick={async () => {
            if (pickedSection && (await editSection(pickedSection, 'move', target, mode)))
              setNotice(
                'Section moved with all parts and automation. Undo restores music and markers together.'
              )
          }}
        >
          Move section here
        </button>
        <button
          type="button"
          disabled={!pickedSection}
          onClick={async () => {
            if (pickedSection && (await editSection(pickedSection, 'clear', target, mode)))
              setNotice(
                'Section music and marker deleted. Following bars stay in place. Undo restores both.'
              )
          }}
        >
          Delete section music
        </button>
      </div>
      <small>
        Whole-section actions include every part’s notes, volume, pan, modulation and bend, and use
        the destination bar and mode below. Tempo stays at its original position. They preserve song
        length; deleting leaves empty bars. Notes starting before a section keep ringing. One score
        Undo restores its music and marker.
      </small>
      <div className="timeline-expression-controls">
        <label>
          From bar{' '}
          <input
            aria-label="Phrase start bar"
            type="number"
            min={1}
            max={bars}
            value={start}
            onChange={(e) => setStart(Number(e.target.value))}
          />
        </label>
        <label>
          Through bar{' '}
          <input
            aria-label="Phrase end bar"
            type="number"
            min={start}
            max={bars}
            value={end}
            onChange={(e) => setEnd(Number(e.target.value))}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={partOnly}
            onChange={(e) => setPartOnly(e.target.checked)}
          />{' '}
          Input part only
        </label>
        <button type="button" disabled={!rangeValid} onClick={() => select(start, end, part)}>
          Select phrase
        </button>
        <label>
          Destination bar{' '}
          <input
            aria-label="Phrase destination bar"
            type="number"
            min={1}
            max={bars}
            value={target}
            onChange={(e) => setTarget(Number(e.target.value))}
          />
        </label>
        <label>
          Destination notes{' '}
          <select
            aria-label="Phrase paste mode"
            value={mode}
            onChange={(e) => setMode(e.target.value as 'layer' | 'replace')}
          >
            <option value="layer">Layer with existing notes</option>
            <option value="replace">Replace notes in copied parts</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!valid}
          onClick={() => {
            const phrase = capture(start, end, part)
            if (phrase) void paste(phrase, target, 'Copy bar phrase', mode)
            else setNotice('This range contains no note onsets.')
          }}
        >
          Copy phrase here
        </button>
      </div>
      <div className="timeline-expression-controls">
        <label>
          Name{' '}
          <input
            aria-label="Phrase name"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button type="button" disabled={!rangeValid} onClick={remember}>
          Remember phrase
        </button>
        {shelf.map((item, index) => (
          <span key={index}>
            <button
              type="button"
              disabled={!fits(item.phrase.spanTicks)}
              onClick={() => void paste(item.phrase, target, `Paste ${item.name}`, mode)}
            >
              {item.name} → bar {target}
            </button>
            <button
              type="button"
              aria-label={`Remove ${item.name} from shelf`}
              onClick={() => setShelf(shelf.filter((_, i) => i !== index))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <SectionMarkers
        key={storageKey}
        history={sectionHistory}
        name={name}
        startTick={(start - 1) * ticksPerBar}
        endTick={Math.min(end * ticksPerBar, songEnd)}
        songEnd={songEnd}
        ticksPerBar={ticksPerBar}
        busy={busy}
        select={(first, last, name) => {
          setName(name)
          setStart(1 + first / ticksPerBar)
          setEnd(Math.ceil(last / ticksPerBar))
          pickSection(
            sectionHistory.sections.find(
              (s) => s.startTick === first && s.endTick === last && s.name === name
            ) ?? null
          )
          selectTicks(first, last)
        }}
      />
      <small>
        Copies note onsets and preserves rests and held lengths. Layer keeps destination notes;
        Replace removes note onsets in the destination range for copied parts. Notes starting before
        the range keep ringing. Volume, pan, modulation and bend are copied; destination automation
        resumes after the phrase. The shelf lasts while this score is open.
      </small>
      <p role="status">{notice}</p>
    </fieldset>
  )
  // In the studio's Arrange tab it is always open; elsewhere it folds away.
  return embedded ? (
    <section
      className="timeline-phrases timeline-phrases--embedded"
      aria-label="Phrases and arrangement"
    >
      <h3>Phrases &amp; arrangement</h3>
      {controls}
    </section>
  ) : (
    <details className="timeline-phrases">
      <summary>Phrases &amp; arrangement</summary>
      {controls}
    </details>
  )
}
