import type { MapEventSummary } from '@gen3/contracts'

/**
 * The three questions the Events panel asks many times an hour, kept apart
 * from the panel so they can be tested without one: where does a new event
 * go, which part of the form does a field belong in, and does this row match
 * what was typed into the filter.
 */

export interface Cell {
  readonly x: number
  readonly y: number
}

/** The part of the map on screen, in whole cells, inclusive on both ends. */
export interface CellRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/**
 * Where a new event lands.
 *
 * The last cell clicked in Events mode, because that is where somebody was
 * just looking; then the middle of what is on screen; then 0, 0, which is
 * where every event used to go — the top-left corner, usually off screen on a
 * town, so a new person appeared somewhere nobody was looking and had to be
 * found before they could be dragged into place.
 */
export function placementFor(
  pressed: Cell | null,
  view: CellRect | null,
  width: number,
  height: number
): Cell {
  if (pressed && onMap(pressed, width, height)) return pressed
  if (view) {
    const centre = {
      x: Math.floor((view.left + view.right) / 2),
      y: Math.floor((view.top + view.bottom) / 2)
    }
    if (onMap(centre, width, height)) return centre
  }
  return { x: 0, y: 0 }
}

/**
 * The nearest cell to `start` that no event stands on.
 *
 * Rings outward, so the answer is a neighbour whenever one is free. Two
 * events on one cell are legal and occasionally intended, but a new one
 * dropped on top of an old one hides it, and the next click picks whichever
 * the canvas prefers rather than the one just made. When the whole map is
 * taken — it never is — `start` itself is the answer.
 */
export function freeCellNear(
  start: Cell,
  events: readonly Pick<MapEventSummary, 'x' | 'y'>[],
  width: number,
  height: number
): Cell {
  const clamped = {
    x: Math.min(Math.max(start.x, 0), Math.max(width - 1, 0)),
    y: Math.min(Math.max(start.y, 0), Math.max(height - 1, 0))
  }
  const taken = new Set(events.map((event) => `${event.x},${event.y}`))
  const reach = Math.max(width, height)
  for (let ring = 0; ring <= reach; ring += 1) {
    for (let dy = -ring; dy <= ring; dy += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue
        const cell = { x: clamped.x + dx, y: clamped.y + dy }
        if (onMap(cell, width, height) && !taken.has(`${cell.x},${cell.y}`)) return cell
      }
    }
  }
  return clamped
}

function onMap(cell: Cell, width: number, height: number): boolean {
  return cell.x >= 0 && cell.y >= 0 && cell.x < width && cell.y < height
}

export function insideView(event: Cell, view: CellRect | null): boolean {
  return (
    view !== null &&
    event.x >= view.left &&
    event.x <= view.right &&
    event.y >= view.top &&
    event.y <= view.bottom
  )
}

/**
 * The sections of the selected event's form, in the order they appear.
 *
 * Says first because it is the commonest edit there is. Then where it stands,
 * what it looks like and how it moves — the physical facts, which every kind
 * shares some of — then what happening on it does, and last the identity
 * scripts use, which is rarely changed and dangerous to change.
 */
export const EVENT_SECTIONS = [
  'says',
  'placement',
  'appearance',
  'movement',
  'interaction',
  'advanced'
] as const
export type EventSection = (typeof EVENT_SECTIONS)[number]

export const EVENT_SECTION_LABELS: Readonly<Record<EventSection, string>> = {
  says: 'Says',
  placement: 'Placement',
  appearance: 'Appearance',
  movement: 'Movement',
  interaction: 'Interaction',
  advanced: 'Advanced'
}

/**
 * Which section a field key belongs in, for every key either backend sends.
 *
 * The ROM's keys are `OBJECT_EVENT_FIELDS` and its siblings in
 * `rom-maps/event-write.ts`; the project's are `localIdField` and
 * `projectEventFields` in `expansion-map-render.ts`. They are the same keys
 * by design. A key neither names — a backend growing a field this table has
 * not heard of — goes to Advanced rather than vanishing, because a field the
 * form does not show is a field nobody can edit.
 */
const FIELD_SECTIONS: Readonly<Record<string, EventSection>> = {
  x: 'placement',
  y: 'placement',
  elevation: 'placement',
  graphicsId: 'appearance',
  movementType: 'movement',
  movementRangeX: 'movement',
  movementRangeY: 'movement',
  trainerType: 'interaction',
  trainerRangeOrBerryTreeId: 'interaction',
  flagId: 'interaction',
  destinationWarpId: 'interaction',
  destinationNumber: 'interaction',
  destinationGroup: 'interaction',
  triggerVariable: 'interaction',
  comparisonValue: 'interaction',
  // A weather trigger's one value: what it sets.
  coordWeather: 'interaction',
  itemId: 'interaction',
  hiddenItemId: 'interaction',
  secretBaseId: 'interaction',
  localId: 'advanced'
}

export function sectionOfField(key: string): EventSection {
  return FIELD_SECTIONS[key] ?? 'advanced'
}

/**
 * Whether a row answers to what was typed in the filter.
 *
 * Every word must appear somewhere in what the row is known by: its name, what
 * it is about, what kind of thing it is, the sprite it wears, the script it
 * runs and the local id scripts reach it by. Words rather than one string, so
 * "boy 3" finds the third boy without the two having to sit side by side.
 */
export function eventMatches(event: MapEventSummary, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean)
  if (words.length === 0) return true
  const haystack = eventHaystack(event)
  return words.every((word) => haystack.includes(word))
}

function eventHaystack(event: MapEventSummary): string {
  const field = (key: string): MapEventSummary['fields'][number] | undefined =>
    event.fields.find((candidate) => candidate.key === key)
  const graphics = field('graphicsId')
  const graphicsChoice = graphics?.choices?.find((choice) => choice.value === graphics.value)
  const localId = field('localId')
  return [
    event.label,
    event.secondary,
    event.archetype?.label ?? '',
    graphicsChoice?.label ?? '',
    graphicsChoice?.symbol ?? '',
    graphics?.note ?? '',
    // The key is a label on a project and the pointer, in decimal, on a ROM —
    // so the ROM's pointer also goes in the way the rest of the app prints it.
    event.scriptKey,
    event.script ? `0x${event.script.toString(16)}` : '',
    localId ? `#${localId.value} local id ${localId.value}` : ''
  ]
    .join('\n')
    .toLowerCase()
}
