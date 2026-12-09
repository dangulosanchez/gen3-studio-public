import type { ProjectMapScriptsView } from '@gen3/contracts'

/** One event of a map that can run a script, as the Scripts workspace lists them. */
export type ScriptEvent = NonNullable<ProjectMapScriptsView['events']>[number]

export function eventKey(event: { readonly kind: string; readonly index: number }): string {
  return `${event.kind}:${event.index}`
}

export function eventWords(event: ScriptEvent): string {
  const who =
    event.kind === 'object'
      ? `${event.localId ? event.localId.replace(/^LOCALID_/u, '').toLowerCase() : `object ${event.index}`}`
      : event.label
  return event.kind === 'object' ? `${who} (${event.label})` : who
}
