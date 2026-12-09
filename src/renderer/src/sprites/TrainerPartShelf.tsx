import React from 'react'
import { PixelGrid } from '../graphics/PixelGrid'

/** One thing on the shelf: a part cut out of a portrait, or one accessory. */
export interface ShelfEntry {
  readonly key: string
  readonly name: string
  readonly pixels: readonly number[]
  readonly width: number
  readonly height: number
  readonly palette: readonly number[]
}

export interface ShelfGroup {
  readonly label: string
  readonly entries: readonly ShelfEntry[]
}

/** The side a cut-out is drawn to fill, before the tile's own width caps it. */
const TILE = 84

/**
 * A shelf of parts to choose from by looking at them. Choosing a torso from a
 * list of ninety names means knowing what all ninety look like; here every
 * one is shown as the piece that would arrive, and like is put beside like,
 * because what makes parts from two portraits fit is the pose they were drawn
 * in. It stays open after a choice, so several can be tried on in a row.
 */
export function TrainerPartShelf({
  groups,
  loading,
  onClose,
  onPick,
  selected,
  title
}: {
  readonly groups: readonly ShelfGroup[]
  readonly loading: boolean
  readonly onClose: () => void
  readonly onPick: (key: string) => void
  readonly selected: ReadonlySet<string>
  readonly title: string
}): React.JSX.Element {
  return (
    <div className="trainer-part-shelf">
      <div className="trainer-part-shelf-head">
        <strong>{title}</strong>
        <span>{loading ? 'Loading every portrait…' : 'Click one to try it on.'}</span>
        <button onClick={onClose} type="button">
          close
        </button>
      </div>
      {groups.map((group) => (
        <section key={group.label}>
          <h4>
            {group.label} <small>{group.entries.length}</small>
          </h4>
          <div className="trainer-part-shelf-tiles">
            {group.entries.map((entry) => (
              <button
                aria-pressed={selected.has(entry.key)}
                className={selected.has(entry.key) ? 'is-active' : ''}
                key={entry.key}
                onClick={() => onPick(entry.key)}
                title={entry.name}
                type="button"
              >
                <PixelGrid
                  height={entry.height}
                  palette={entry.palette}
                  pixels={entry.pixels}
                  scale={Math.max(
                    1,
                    Math.min(4, Math.floor(TILE / Math.max(entry.width, entry.height)))
                  )}
                  showGrid={false}
                  width={entry.width}
                />
                <span>{entry.name}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
