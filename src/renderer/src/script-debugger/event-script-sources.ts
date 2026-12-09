import type { MapEventSummary, MapRender } from '@gen3/contracts'

/**
 * Which events on a map can be opened as a script, and how each is named.
 *
 * Pulled out of the picker because the rule is a backend question, not a
 * rendering one, and it was silently wrong for one of the two backends.
 *
 * A ROM event names its script with an **address**, and zero is a real value
 * there — an NPC with no script yet is exactly the one somebody wants to give
 * one to. A project event names its script with a **label** (`script:` in the
 * map's JSON, `LittlerootTown_EventScript_Twin`), so `script` is null for every
 * object on every project map by construction.
 *
 * The picker used to require a non-null address, which excluded every NPC in
 * every project — measured on a real one: Littleroot renders 8 object events
 * and none of them passed. The list then said "No scripted NPCs on this map",
 * which was the opposite of true; they all have scripts, by name.
 */
export interface EventScriptOption {
  readonly value: string
  /** The ROM address, or 0 where the script is named rather than addressed. */
  readonly pointer: number
  /** The project's script label, or null on a ROM where scripts are addresses. */
  readonly scriptLabel: string | null
  readonly label: string
  readonly keywords: string
  readonly event: MapEventSummary | null
}

/**
 * The project's script label for this event: its name, `''` when it has none
 * yet, or null on a ROM.
 *
 * Read from `scriptKey`. This used to read `secondary`, which carried the label
 * until the events list started showing what someone *says* there instead — so
 * the "label" became a line of dialogue, and an NPC with no script, having
 * nothing to say, dropped out of the list entirely.
 */
function projectScriptLabel(event: MapEventSummary): string | null {
  return event.script !== null ? null : event.scriptKey.trim()
}

/**
 * True when this event can run a script, on either backend — whether or not it
 * has one yet.
 *
 * Deliberately not "has a script": an NPC with no script yet is exactly the one
 * somebody wants to give one to. A ROM reports that as pointer 0, a project as
 * an empty `scriptKey`; `canRunScript` is what rules out hidden items.
 */
export function isScriptableEvent(event: MapEventSummary): boolean {
  return event.script !== null || event.canRunScript
}

export function eventScriptSources(
  render: MapRender | null,
  objectsOnly: boolean
): readonly EventScriptOption[] {
  if (!render || render.status !== 'ready') return []

  const eventSources = render.events
    .filter((event) => isScriptableEvent(event) && (!objectsOnly || event.kind === 'object'))
    .map((event): EventScriptOption => {
      const scriptLabel = projectScriptLabel(event)
      return {
        // Selection identity belongs to the event record, not its mutable
        // script pointer. A safe repoint should refresh this same selection
        // instead of making it disappear from beneath the user.
        value: `event:${event.kind}:${event.index}`,
        pointer: event.script ?? 0,
        scriptLabel,
        label: `${event.kind === 'object' ? 'NPC' : event.kind} · ${event.label} — ${
          scriptLabel === null ? event.detail : scriptLabel || 'no script yet'
        }`,
        keywords: `${event.kind} ${event.label} ${event.detail} ${scriptLabel ?? ''} ${event.secondary} ${event.x} ${event.y}`,
        event
      }
    })
  if (objectsOnly) return eventSources

  const mapScripts = render.scripts.flatMap((script, index): EventScriptOption[] => [
    ...(script.script === null
      ? []
      : [
          {
            value: `map:${index}`,
            pointer: script.script,
            scriptLabel: null,
            label: `Map script ${index + 1} · ${script.typeLabel}`,
            keywords: script.typeLabel,
            event: null
          }
        ]),
    ...script.conditions.map((condition, conditionIndex) => ({
      value: `condition:${index}:${conditionIndex}`,
      pointer: condition.script,
      scriptLabel: null,
      label: `Map condition ${index + 1}.${conditionIndex + 1} · VAR 0x${condition.variable
        .toString(16)
        .toUpperCase()} = ${condition.value}`,
      keywords: `${script.typeLabel} condition variable`,
      event: null
    }))
  ])
  return [...eventSources, ...mapScripts]
}

/**
 * Why the list is empty, said accurately.
 *
 * One sentence used to cover four different situations — the render had not
 * arrived yet, the render failed, the map genuinely has nobody on it, and the
 * backend could not list anyone. Only the third was ever true when it was
 * shown, and "No scripted NPCs on this map" is how a loading state looked.
 */
export function emptyReason(
  render: MapRender | null,
  mapChosen: boolean,
  error: string,
  objectsOnly: boolean
): string {
  const subject = objectsOnly ? 'NPCs' : 'scripts'
  if (!mapChosen) return `Choose a map to see its ${subject}.`
  if (error) return `This map could not be read: ${error}`
  if (!render) return 'Reading the map…'
  if (render.status !== 'ready') {
    return `This map did not finish loading${render.status ? ` (${render.status})` : ''}.`
  }
  return `This map has no ${subject}.`
}
