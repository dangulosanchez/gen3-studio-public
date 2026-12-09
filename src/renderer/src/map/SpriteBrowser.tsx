import React, { useEffect, useMemo, useRef, useState } from 'react'
import { spriteGalleries as galleries } from './sprite-gallery-cache'
import type { ObjectSpritePayload } from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import { matchingChoices } from './choice-values'
import { decodeObjectSprites, spriteKey } from './object-sprites'
import './sprite-browser.css'

/**
 * Who stands here, chosen by looking rather than by name.
 *
 * The Graphics field was a search over a few hundred names, and a name does
 * not say what somebody looks like: "Man 3" and "Man 4" are the same word, and
 * the only way to see one was to pick it and look at the map. So every sprite
 * is laid out as a picture. Clicking one is the same gesture as picking its
 * name — it goes into the form's draft — and the draft is already drawn on the
 * canvas, so the person on the map changes as you click. Left/right arrows
 * walk the grid, which turns "flick through until it looks right" into holding
 * a key.
 *
 * Nothing is written by browsing. The form's Preview/Apply still decides that.
 */
export function SpriteBrowser({
  sessionId,
  choices,
  value,
  onPick
}: {
  readonly sessionId: string
  /**
   * The field's own names, so a picture and its name always agree. Without
   * them, each picture is named by the document it came from.
   */
  readonly choices?: readonly { readonly value: number; readonly label: string }[]
  readonly value: number
  readonly onPick: (graphicsId: number) => void
}): React.JSX.Element | null {
  const sprites = useSpriteGallery(sessionId)
  const [filter, setFilter] = useState('')
  const [hovered, setHovered] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null)

  // Only ids with a picture are offered: an id whose sprite cannot be read is
  // still reachable through the name and number fields above, which keep
  // whatever the file holds.
  const pictured = useMemo(() => {
    if (!sprites) return []
    const names = new Map((choices ?? []).map((choice) => [choice.value, choice.label]))
    return [...sprites]
      .map(([id, picture]) => ({
        value: id,
        label: names.get(id) ?? picture.label ?? `Graphics ${id}`
      }))
      .sort((a, b) => a.value - b.value)
  }, [sprites, choices])

  const shown = useMemo(
    () => matchingChoices(pictured, filter, pictured.length),
    [pictured, filter]
  )

  // Open on the person being edited, not on the top of a 389-sprite list.
  useEffect(() => {
    grid.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [value, shown])

  if (!sprites) return <p className="sprite-browser__note">Loading sprites…</p>
  if (pictured.length === 0) return null

  const step = (by: number): void => {
    const at = shown.findIndex((choice) => choice.value === value)
    const next = shown[Math.min(Math.max(at + by, 0), shown.length - 1)]
    if (next && next.value !== value) onPick(next.value)
  }

  // The name under the pointer, else the one chosen: hovering is how a grid
  // of faces says who each one is without a label under every cell.
  const named = pictured.find((choice) => choice.value === (hovered ?? value))

  return (
    <div className="sprite-browser">
      <div className="sprite-browser__head">
        <input
          aria-label="Filter sprites by name"
          className="sprite-browser__filter"
          onChange={(input) => setFilter(input.target.value)}
          placeholder={`Filter ${pictured.length} sprites…`}
          type="search"
          value={filter}
        />
        <span className="sprite-browser__current" title={named?.label}>
          {named ? readable(named.label) : `#${value}`}
        </span>
      </div>
      <div
        aria-label="Sprites"
        className="sprite-browser__grid"
        onMouseLeave={() => setHovered(null)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') step(1)
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') step(-1)
          else return
          event.preventDefault()
        }}
        ref={grid}
        role="group"
      >
        {shown.map((choice) => (
          <SpriteCell
            chosen={choice.value === value}
            graphicsId={choice.value}
            key={choice.value}
            onHover={() => setHovered(choice.value)}
            label={choice.label}
            onPick={() => onPick(choice.value)}
            picture={sprites.get(choice.value)}
          />
        ))}
        {shown.length === 0 ? (
          <p className="sprite-browser__note">No sprite is called “{filter}”.</p>
        ) : null}
      </div>
    </div>
  )
}

function SpriteCell({
  chosen,
  graphicsId,
  label,
  picture,
  onHover,
  onPick
}: {
  readonly chosen: boolean
  readonly graphicsId: number
  readonly onHover: () => void
  readonly label: string
  readonly picture: Picture | undefined
  readonly onPick: () => void
}): React.JSX.Element {
  const cell = useRef<HTMLButtonElement>(null)
  // Arrow keys move the choice; focus follows it so the next key press keeps
  // walking from where the eye is.
  useEffect(() => {
    if (chosen && cell.current?.parentElement?.contains(document.activeElement)) {
      cell.current.focus({ preventScroll: true })
    }
  }, [chosen])

  return (
    <button
      aria-label={label}
      aria-pressed={chosen}
      className="sprite-browser__cell"
      data-graphics-id={graphicsId}
      onClick={onPick}
      onMouseEnter={onHover}
      ref={cell}
      tabIndex={chosen ? 0 : -1}
      title={label}
      type="button"
    >
      {picture ? (
        <img
          alt=""
          draggable={false}
          height={picture.height}
          src={picture.url}
          width={picture.width}
        />
      ) : null}
    </button>
  )
}

/**
 * `OBJ_EVENT_GFX_SCIENTIST_1` as "Scientist 1".
 *
 * A project's names are its constants, which are right in the field above and
 * too long for the line beside a filter. The constant stays in the tooltip.
 */
function readable(label: string): string {
  // `OBJ_EVENT_GFX_SPECIES(LILLIPUP)`: a Pokémon, named as one.
  const species = /^OBJ_EVENT_GFX_SPECIES(_SHINY)?(_FEMALE)?\((\w+)\)$/u.exec(label)
  if (species) return readable(`OBJ_EVENT_GFX_${species[3]}`) + (species[1] ? ' (shiny)' : '')
  if (!label.startsWith('OBJ_EVENT_GFX_')) return label
  const words = label.slice('OBJ_EVENT_GFX_'.length).toLowerCase().replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * Every sprite as a picture, fetched once per document session.
 *
 * Held outside the component because the form is remounted for every person
 * selected, and re-reading a few hundred sheets per click would be the
 * slowness this exists to remove. Overworld Studio calls
 * `forgetSpriteGallery` when it applies, so a sprite it edits or creates shows
 * here from the next person selected; the canvas, which reads the map, is the
 * one that is always current.
 */

function useSpriteGallery(sessionId: string): Map<number, Picture> | null {
  const [sprites, setSprites] = useState<Map<number, Picture> | null>(null)

  useEffect(() => {
    let live = true
    let pending = galleries.get(sessionId) as Promise<Map<number, Picture>> | undefined
    if (!pending) {
      pending = requireStudioApi().readObjectSpriteGallery({ sessionId }).then(pictures)
      // A failed read is not cached, so the next form tries again.
      pending.catch(() => galleries.delete(sessionId))
      galleries.set(sessionId, pending)
    }
    pending.then(
      (result) => live && setSprites(result),
      () => live && setSprites(new Map())
    )
    return () => {
      live = false
    }
  }, [sessionId])

  return sprites
}

interface Picture {
  readonly url: string
  readonly width: number
  readonly height: number
  readonly label?: string
}

/** The cell's drawing area, in CSS pixels. */
const CELL_WIDTH = 30
const CELL_HEIGHT = 48

function pictures(payloads: readonly ObjectSpritePayload[]): Map<number, Picture> {
  const decoded = decodeObjectSprites(payloads)
  const byId = new Map<number, Picture>()
  for (const sprite of payloads) {
    const surface = decoded.get(spriteKey(sprite.graphicsId, sprite.facing))
    if (!surface || byId.has(sprite.graphicsId)) continue
    byId.set(sprite.graphicsId, {
      ...fitted(surface.toDataURL(), sprite.width, sprite.height),
      label: sprite.label
    })
  }
  return byId
}

/**
 * A person at 1.5x, or smaller when that would not fit.
 *
 * Every townsperson is 16x32, so at one scale they line up and can be compared
 * by eye; the trucks and big Pokémon shrink to the cell instead of making one
 * row taller than the rest.
 */
function fitted(url: string, width: number, height: number): Picture {
  const scale = Math.min(1.5, CELL_WIDTH / width, CELL_HEIGHT / height)
  return { url, width: Math.round(width * scale), height: Math.round(height * scale) }
}
