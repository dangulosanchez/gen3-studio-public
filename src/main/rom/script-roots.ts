import { GBA_NULL_POINTER, type RomImage } from '@gen3/rom-core'
import {
  isConditionalScriptType,
  mapKeyToString,
  readMapEvents,
  readMapIndex,
  readMapScripts,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { ScriptEntryRequest } from '@gen3/rom-scripts'

/**
 * Every script entry point the map data exposes — every object, coord, and
 * sign event's script, plus every level script and level-script condition,
 * across every map. The corpus-scale root set: walking `ScriptGraph`s from
 * all of these at once (`walkScriptGraph(rom, roots, {maxBlocks: 65536})`,
 * already proven by `claimed-spans.ts`'s span-claiming pass and
 * `script-corpus.rom.test.ts`'s decode oracle) is what makes "does anything
 * in the game fall through into this address" a cheap filter over one
 * merged graph instead of 4,000+ separate walks.
 */
export function collectMapScriptRoots(
  rom: RomImage,
  profile: MapProfileDefinition
): ScriptEntryRequest[] {
  const index = readMapIndex(rom, profile)
  const entries: ScriptEntryRequest[] = []

  const push = (
    pointer: number,
    kind: ScriptEntryRequest['source']['kind'],
    label: string
  ): void => {
    // A zero script pointer means "this event has no script", ordinary data
    // rather than a dangling reference.
    if (pointer === GBA_NULL_POINTER) return
    entries.push({ pointer, source: { kind, label } })
  }

  for (const map of index.maps) {
    const name = mapKeyToString(map.key)
    const events = readMapEvents(rom, map.header)

    for (const object of events.objects) {
      push(object.script, 'object-event', `${name} object ${object.localId}`)
    }
    for (const coord of events.coordEvents) {
      push(coord.script, 'coord-event', `${name} coord event`)
    }
    for (const bg of events.bgEvents) {
      if (bg.type === 'script') push(bg.script, 'bg-event', `${name} sign`)
    }

    const scripts = readMapScripts(rom, map.header)
    for (const entry of scripts.entries) {
      if (isConditionalScriptType(entry.type)) {
        for (const condition of entry.conditions) {
          push(condition.script, 'map-script-condition', `${name} ${entry.typeLabel}`)
        }
      } else if (entry.script !== null) {
        push(entry.script, 'map-script', `${name} ${entry.typeLabel}`)
      }
    }
  }

  return entries
}
