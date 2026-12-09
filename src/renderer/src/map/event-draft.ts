import type { Facing, MapEventSummary } from '@gen3/contracts'

/**
 * What an unapplied edit would look like.
 *
 * The event form has always held a draft — the values you have typed but not
 * yet applied — and kept it to itself. So changing a person's movement type
 * showed you nothing until you pressed Apply, and finding out that you had
 * turned them the wrong way meant applying an edit to discover it and applying
 * another to undo it.
 *
 * This is the rule for reading an event *as drafted*, kept apart from the panel
 * that holds the draft and the canvas that draws it so that both agree and
 * neither owns it.
 */

export interface EventDraft {
  readonly kind: MapEventSummary['kind']
  readonly index: number
  /** Field key to value, exactly as the form holds it. */
  readonly values: Readonly<Record<string, number>>
}

/** True when this draft is about this event. */
export function draftsThisEvent(draft: EventDraft | null, event: MapEventSummary): boolean {
  return draft !== null && draft.kind === event.kind && draft.index === event.index
}

/**
 * The direction a movement type looks, using the ROM's own table.
 *
 * The table crosses with the map so a draft can answer this without asking the
 * main process. A movement type past its end is south, which is what the
 * domain does with the same question — five objects in the hack are past it,
 * all on one corrupt header.
 */
export function draftFacing(
  facingByMovementType: readonly Facing[],
  movementType: number | undefined,
  fallback: Facing | null
): Facing | null {
  if (movementType === undefined) return fallback
  return facingByMovementType[movementType] ?? 'south'
}

/**
 * An event with its draft applied, or the event itself.
 *
 * Only the fields the canvas and the event rows draw: where somebody stands,
 * which sprite they are, and which way they look. Everything else is the
 * form's business until it is applied.
 */
export function eventAsDrafted(
  event: MapEventSummary,
  draft: EventDraft | null,
  facingByMovementType: readonly Facing[]
): MapEventSummary {
  if (!draftsThisEvent(draft, event)) return event
  const values = draft!.values

  const graphicsId = values['graphicsId'] ?? event.graphicsId
  const facing =
    event.kind === 'object'
      ? draftFacing(facingByMovementType, values['movementType'], event.facing)
      : event.facing

  // Object identity matters: an unchanged event must come back as itself, so
  // memoised consumers are not invalidated by a draft on a different person.
  if (
    graphicsId === event.graphicsId &&
    facing === event.facing &&
    values['x'] === undefined &&
    values['y'] === undefined
  ) {
    return event
  }

  return {
    ...event,
    graphicsId,
    facing,
    x: values['x'] ?? event.x,
    y: values['y'] ?? event.y
  }
}

/** Every event on the map, read as drafted. */
export function eventsAsDrafted(
  events: readonly MapEventSummary[],
  draft: EventDraft | null,
  facingByMovementType: readonly Facing[]
): readonly MapEventSummary[] {
  if (!draft) return events
  return events.map((event) => eventAsDrafted(event, draft, facingByMovementType))
}
