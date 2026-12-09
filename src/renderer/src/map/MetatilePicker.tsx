import type { MapRender } from '@gen3/contracts'
import {
  composeMetatileRgba,
  decodeMapCell,
  METATILE_PIXELS,
  metatileBehaviorName
} from '@gen3/rom-maps'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useSessionState } from '../shell/session-state'
import { MetatileGrid } from './MetatileGrid'
import type { MirrorAxis } from './mirror'
import { paletteQuery } from './palette-search'
import { cellOfId, paletteColumns, sheetLayout } from './sheet-layout'
import {
  capacitiesOf,
  cellsOf,
  createMetatileReader,
  metatileCountOf,
  tilesetPairOf
} from './payload'
import { patternFromSheet, type PaintPattern } from './tools'

/**
 * How wide a metatile is drawn before `scale`.
 *
 * Columns used to be a constant eight — "the widest that fits the side panel at
 * its narrowest" — but the side panel has a drag handle, so widening it bought
 * the palette nothing at all. They are measured now.
 */
const METATILE_CSS_PIXELS = 16

/** Where the chosen palette density is remembered. */
const PALETTE_SCALE_KEY = 'gen3.map.paletteScale'

/** Below this the sheet stops being a grid you can read. */
const MIN_PICKER_COLUMNS = 4

/** The sheet holds 1024 blocks; more columns than this is a row nobody scans. */
const MAX_PICKER_COLUMNS = 32

/** How many recent blocks to keep. Two rows of the strip. */
const RECENT_LIMIT = 12

/**
 * A multi-block selection: the rectangle, and what painting it writes.
 *
 * Both are kept because they answer different questions. The rectangle is what
 * the sheet draws and is expressed in sheet coordinates; the pattern is what the
 * map is painted with and knows nothing about how the sheet was laid out.
 */
export interface MetatileSelection {
  /**
   * Null once the pattern stops being a rectangle of the sheet — after it is
   * mirrored, its blocks are the twins, wherever those live.
   */
  readonly region: { readonly fromId: number; readonly toId: number } | null
  readonly pattern: PaintPattern
}

interface MetatilePickerProps {
  readonly render: MapRender
  readonly selected: number
  readonly onSelect: (metatileId: number) => void
  readonly selection: MetatileSelection | null
  readonly onSelectPattern: (selection: MetatileSelection | null) => void
  /** Mirrors the held rectangle; absent where nothing can. */
  readonly onMirror?: (axis: MirrorAxis) => void
  /** Most recently painted blocks, newest first. Owned by the workspace. */
  readonly recent: readonly number[]
  /**
   * A block to bring into view without choosing it: the first block of what
   * Select just lifted off the map, which the brush paints but the palette
   * does not select.
   */
  readonly reveal?: number
}

/**
 * The palette a mapper paints from.
 *
 * Dragging across it selects a rectangle of blocks and the brush becomes a
 * stamp — which is the whole reason a mapper can build a house in one gesture
 * rather than sixteen. The sheet itself is `MetatileGrid`, shared with the
 * tileset viewer, which passes no region handler and so keeps clicking.
 *
 * The sheet holds up to 1024 blocks, which at eight columns is a hundred and
 * twenty-eight rows of scrolling. Three things cut that down, and all three are
 * free because the data was already here:
 *
 * - **Filter by behavior**, the same control the tileset viewer has had all
 *   along. "Show me every tall-grass block" is how a mapper thinks.
 * - **Only blocks this map uses**, computed from the open map's own grid. On a
 *   typical route this is a few dozen out of a thousand.
 * - **Recently painted**, because building anything means using six blocks over
 *   and over.
 */
export function MetatilePicker({
  render,
  selected,
  onSelect,
  selection,
  onSelectPattern,
  onMirror,
  recent,
  reveal
}: MetatilePickerProps): React.JSX.Element {
  const [behavior, setBehavior] = useState<number | null>(null)
  const [usedOnly, setUsedOnly] = useState(false)
  // Kept for the session, so a search survives switching maps and modes: the
  // block being hunted for is usually wanted on the next map too.
  const [query, setQuery] = useSessionState('map.paletteQuery', '')
  /**
   * How big a block is drawn, remembered across maps and sessions.
   *
   * It used to reset to 2x every time the panel mounted, which made the choice
   * worth nothing: the scale is the single biggest lever on how much of the
   * palette you can see — 8% of the sheet at 2x against 34% at 1x — so a person
   * who has decided they want the dense view should not have to re-decide it
   * every time they open a map.
   */
  const [scale, setScale] = useState(() => {
    const stored = Number(globalThis.localStorage?.getItem(PALETTE_SCALE_KEY))
    return stored === 1 || stored === 2 || stored === 3 ? stored : 2
  })

  useEffect(() => {
    globalThis.localStorage?.setItem(PALETTE_SCALE_KEY, String(scale))
  }, [scale])
  const pattern = selection?.pattern

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [sheetWidth, setSheetWidth] = useState(0)

  // The panel is resizable, so the column count follows it rather than a
  // constant chosen for the narrowest case.
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return undefined

    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width
      if (typeof measured === 'number') setSheetWidth(measured)
    })
    observer.observe(element)
    setSheetWidth(element.clientWidth)
    return () => observer.disconnect()
  }, [])

  const columns = useMemo(() => {
    const cell = METATILE_CSS_PIXELS * scale
    const fits = Math.floor(sheetWidth / cell)
    if (!Number.isFinite(fits) || fits < MIN_PICKER_COLUMNS) return MIN_PICKER_COLUMNS
    // Whole strips of eight from eight up, so the tileset's drawings stay
    // whole; the leftover columns are margin rather than a scrambled sheet.
    return paletteColumns(fits, MAX_PICKER_COLUMNS)
  }, [sheetWidth, scale])
  const layout = useMemo(
    () => sheetLayout(columns, render.metatilesInPrimary, metatileCountOf(render)),
    [columns, render]
  )

  /**
   * Scrolls the sheet to a block when it is out of sight, centred so the
   * blocks around it show too.
   *
   * Run whenever the chosen block changes from anywhere -- the eyedropper, a
   * recent chip, a number key, coming back to this map -- so the palette always
   * shows where the block you are holding lives. A click in the sheet is
   * already in sight and so never moves it.
   */
  const revealBlock = React.useCallback(
    (id: number): void => {
      const scroller = scrollRef.current
      if (!scroller || sheetWidth === 0) return
      const cell = METATILE_CSS_PIXELS * scale
      const top = (cellOfId(layout, id)?.row ?? 0) * cell
      if (top >= scroller.scrollTop && top + cell <= scroller.scrollTop + scroller.clientHeight) {
        return
      }
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight / 2 + cell / 2) })
    },
    [layout, scale, sheetWidth]
  )
  useEffect(() => revealBlock(selected), [selected, revealBlock])
  useEffect(() => {
    if (reveal !== undefined) revealBlock(reveal)
  }, [reveal, revealBlock])

  /** Which behaviors this pair actually uses, and how many blocks each. */
  const behaviors = useMemo(() => {
    const metatileFor = createMetatileReader(render)
    const counts = new Map<number, number>()
    for (let id = 0; id < metatileCountOf(render); id += 1) {
      const value = metatileFor(id)?.attributes.behavior
      if (value === undefined) continue
      counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    return [...counts.entries()].sort(([left], [right]) => left - right)
  }, [render])

  /** Every block the open map paints, which is what "used" means here. */
  const used = useMemo(() => {
    const cells = cellsOf(render)
    const found = new Set<number>()
    for (const cell of cells) found.add(decodeMapCell(cell).metatileId)
    return found
  }, [render])

  /**
   * The blocks left after the filters, or undefined for "no filter".
   *
   * Undefined rather than the full set, because `MetatileGrid` dims what is not
   * highlighted and dimming everything-that-is-everything would be a redraw for
   * no change.
   */
  const highlight = useMemo(() => {
    const searched = paletteQuery(query)
    if (behavior === null && !usedOnly && !searched) return undefined

    const metatileFor = createMetatileReader(render)
    const found = new Set<number>()
    for (let id = 0; id < metatileCountOf(render); id += 1) {
      if (usedOnly && !used.has(id)) continue
      const value = metatileFor(id)?.attributes.behavior
      if (behavior !== null && value !== behavior) continue
      if (searched && !searched(id, value === undefined ? '' : metatileBehaviorName(value))) {
        continue
      }
      found.add(id)
    }
    return found
  }, [render, behavior, usedOnly, used, query])

  /** The filtered blocks in sheet order, so "next" means something. */
  const matches = useMemo(
    () => (highlight ? [...highlight].sort((left, right) => left - right) : []),
    [highlight]
  )

  /** Arms one block and brings it to the middle of the sheet. */
  const jumpTo = React.useCallback(
    (id: number): void => {
      onSelectPattern(null)
      onSelect(id)

      const scroller = scrollRef.current
      if (!scroller) return
      const top = (cellOfId(layout, id)?.row ?? 0) * METATILE_CSS_PIXELS * scale
      // Centre it, so the blocks around it are visible too — half of choosing a
      // block is seeing what sits beside it.
      scroller.scrollTo({ top: Math.max(0, top - scroller.clientHeight / 2) })
    },
    [layout, scale, onSelect, onSelectPattern]
  )

  /**
   * Move to the next or previous block that survived the filters.
   *
   * Filtering dims rather than hides, deliberately — blocks stay where you
   * remember them. The cost is that filtering cuts *noise* and not *distance*:
   * narrowing 656 blocks to the 129 this map paints still leaves 82 rows to
   * scroll, 527 of them greyed. Stepping collapses the distance without moving
   * anything, which is the part worth keeping.
   */
  const step = React.useCallback(
    (direction: 1 | -1): void => {
      if (matches.length === 0) return
      const at = matches.indexOf(selected)
      const next =
        at === -1
          ? // Not currently on a match: go to the first one after the caret
            // rather than jumping to the top of the sheet.
            (matches.find((id) => (direction === 1 ? id > selected : false)) ??
            (direction === 1 ? matches[0] : matches[matches.length - 1]))
          : matches[(at + direction + matches.length) % matches.length]
      jumpTo(next)
    },
    [matches, selected, jumpTo]
  )

  useEffect(() => {
    if (matches.length === 0) return undefined

    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }
      if (event.key === 'n') {
        event.preventDefault()
        step(1)
      } else if (event.key === 'N') {
        event.preventDefault()
        step(-1)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [matches, step])

  return (
    <aside className="metatile-picker">
      {/* One line of chrome, not two: the counts that used to be a footer sit
          with the title, and the palette density sits here rather than in the
          filter row, which it was squeezing until the behavior list read
          "All bel". The sheet is what a mapper looks at all day; every line
          taken from it is a row of blocks they scroll for. */}
      <div className="metatile-picker-head">
        <span>
          Metatiles{' '}
          <small title="Blocks in the main tileset, then in the town tileset">
            {render.metatilesInPrimary} + {render.secondary?.metatileCount ?? 0}
          </small>
        </span>
        {pattern ? (
          <span className="map-stamp-chip">
            <button
              className="button button--quiet map-clipboard"
              onClick={() => onSelectPattern(null)}
              title={`The brush is stamping a ${pattern.width}×${pattern.height} block of tiles instead of one. Fill and rectangle repeat it. Click here, or press ⌘D, to go back to a single block.`}
              type="button"
            >
              ▦ {pattern.width}×{pattern.height} ✕
            </button>
            {onMirror ? <MirrorButtons onMirror={onMirror} /> : null}
          </span>
        ) : (
          <span className="overview-datum">
            0x{selected.toString(16).toUpperCase().padStart(3, '0')}
          </span>
        )}
        <div className="map-pane-toggles" role="group" aria-label="Palette size">
          {[1, 2, 3].map((step) => (
            <button
              aria-pressed={scale === step}
              className={scale === step ? 'map-tool map-tool--active' : 'map-tool'}
              key={step}
              onClick={() => setScale(step)}
              title={
                step === 1
                  ? 'Draw the palette at 1× — the densest view, and about four times as many blocks on screen'
                  : `Draw the palette at ${step}×`
              }
              type="button"
            >
              {step}×
            </button>
          ))}
        </div>
      </div>

      <div className="metatile-picker-filters">
        {/* Dims like the other filters rather than hiding, so n and N step
            through what it found and Enter takes the first. The tool keys
            never fire from here: every bare-key handler skips an input. */}
        <input
          aria-label="Find a block"
          className="metatile-picker-search"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || matches.length === 0) return
            event.preventDefault()
            jumpTo(matches[0])
          }}
          placeholder="Find 0x1A3, grass…"
          spellCheck={false}
          title="Find a block by its id (0x1A3, 1a3 or 419) or by what it does (grass, door, MB_TALL_GRASS). Everything else is dimmed; Enter takes the first match, n and N step through the rest."
          type="search"
          value={query}
        />
        <select
          onChange={(event) =>
            setBehavior(event.target.value === '' ? null : Number(event.target.value))
          }
          title="A block's behavior is what it does in game — tall grass starts encounters, water can be surfed, a door warps. Picking one dims every block that does something else."
          value={behavior ?? ''}
        >
          <option value="">All behaviors</option>
          {behaviors.map(([value, count]) => (
            <option key={value} value={value}>
              {metatileBehaviorName(value) || `0x${value.toString(16).toUpperCase()}`} · {count}
            </option>
          ))}
        </select>

        <label
          className="map-toggle"
          title={`Dim everything except the ${used.size} blocks this map already paints. Nothing is hidden — blocks stay where they are in the sheet so they are still where you remember them.`}
        >
          <input
            checked={usedOnly}
            onChange={(event) => setUsedOnly(event.target.checked)}
            type="checkbox"
          />
          Used ({used.size})
        </label>

        {highlight ? (
          <div className="metatile-matches" role="group" aria-label="Step through matches">
            <button
              className="map-tool"
              disabled={matches.length === 0}
              onClick={() => step(-1)}
              title="Previous matching block (Shift+N)"
              type="button"
            >
              ‹
            </button>
            <span className="overview-datum">{matches.length}</span>
            <button
              className="map-tool"
              disabled={matches.length === 0}
              onClick={() => step(1)}
              title="Next matching block (N)"
              type="button"
            >
              ›
            </button>
          </div>
        ) : null}
      </div>

      {/* Building anything means reaching for the same six blocks repeatedly,
          and finding each of them again in a thousand-block sheet every time is
          most of the work. */}
      {recent.length > 0 ? (
        <div className="metatile-recent">
          <span
            className="eyebrow"
            title="Blocks you have picked up recently, newest first. Press 1–9 to reach one, or [ and ] to step through them."
          >
            Recent
          </span>
          <div className="metatile-recent-strip">
            {recent.slice(0, RECENT_LIMIT).map((id) => (
              <button
                aria-pressed={selected === id && !pattern}
                className={
                  selected === id && !pattern
                    ? 'metatile-recent-chip metatile-recent-chip--active'
                    : 'metatile-recent-chip'
                }
                key={id}
                onClick={() => {
                  onSelectPattern(null)
                  onSelect(id)
                }}
                title={`0x${id.toString(16).toUpperCase().padStart(3, '0')}`}
                type="button"
              >
                <MetatileChip id={id} render={render} />
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="metatile-picker-scroll" ref={scrollRef}>
        <MetatileGrid
          columns={columns}
          highlight={highlight}
          onSelect={(metatileId) => {
            // A plain click is a one-block selection, so it replaces whatever
            // rectangle was there rather than leaving a stale stamp armed.
            onSelectPattern(null)
            onSelect(metatileId)
          }}
          onSelectRegion={(fromId, toId) => {
            const built = patternFromSheet(layout, fromId, toId)
            if (!built) return
            // The anchor follows the rectangle's first corner so the panels that
            // describe "the selected block" still describe one of the chosen.
            // First, because choosing one block drops any held pattern — after
            // the rectangle it dropped the rectangle the moment it was made.
            onSelect(fromId)
            onSelectPattern({ region: { fromId, toId }, pattern: built })
          }}
          region={selection?.region ?? null}
          render={render}
          scale={scale}
          selected={selected}
        />
      </div>
    </aside>
  )
}

/**
 * Mirror the held stamp left-right or top-bottom, beside the chip that says
 * what is held. Shared by the toolbar's clipboard chip and the palette's.
 */
export function MirrorButtons({
  onMirror
}: {
  readonly onMirror: (axis: MirrorAxis) => void
}): React.JSX.Element {
  return (
    <>
      <button
        aria-label="Mirror left to right"
        className="map-tool"
        onClick={() => onMirror('horizontal')}
        title="Mirror left to right (X). Each block becomes the one that draws its reflection; if the tilesets have none for some block, nothing changes and the status bar says how many."
        type="button"
      >
        ⇋
      </button>
      <button
        aria-label="Mirror top to bottom"
        className="map-tool"
        onClick={() => onMirror('vertical')}
        title="Mirror top to bottom (Y). Each block becomes the one that draws its reflection; if the tilesets have none for some block, nothing changes and the status bar says how many."
        type="button"
      >
        ⇵
      </button>
    </>
  )
}

/**
 * One block, drawn on its own.
 *
 * Composed through exactly the same routine as the sheet and the map, because a
 * chip that composed differently would show art that painting it does not
 * produce — which is the one thing a palette must never do.
 */
function MetatileChip({
  render,
  id
}: {
  readonly render: MapRender
  readonly id: number
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const metatile = createMetatileReader(render)(id)
    const context = canvas?.getContext('2d')
    if (!canvas || !metatile || !context) return

    const rgba = new Uint8ClampedArray(METATILE_PIXELS * METATILE_PIXELS * 4)
    composeMetatileRgba(
      metatile,
      tilesetPairOf(render),
      capacitiesOf(render),
      new Uint8Array(rgba.buffer)
    )
    context.putImageData(new ImageData(rgba, METATILE_PIXELS, METATILE_PIXELS), 0, 0)
  }, [render, id])

  return <canvas height={METATILE_PIXELS} ref={canvasRef} width={METATILE_PIXELS} />
}
