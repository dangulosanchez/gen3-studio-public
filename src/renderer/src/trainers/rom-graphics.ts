import React from 'react'
import { requireStudioApi } from '@renderer/studio-api'

/**
 * Pictures for trainer and party values by id, shared by every surface that
 * edits a trainer.
 *
 * Lives here rather than beside one editor because both the Trainers editor and
 * the Trainer Workspace show the same thing: a value someone is *choosing*,
 * which the record does not hold yet and so cannot supply a picture for.
 */

export interface RomGraphicsCache {
  readonly species: Readonly<Record<number, string>>
  readonly items: Readonly<Record<number, string>>
  readonly portraits: Readonly<Record<number, string>>
}

const EMPTY_GRAPHICS: RomGraphicsCache = { species: {}, items: {}, portraits: {} }

/** A stable dependency for a set of ids, so a re-render is not a re-fetch. */
function idKey(ids: readonly number[]): string {
  return [...new Set(ids)]
    .filter((id) => Number.isInteger(id) && id >= 0)
    .sort((left, right) => left - right)
    .join(',')
}

function idsOf(key: string): readonly number[] {
  return key ? key.split(',').map(Number) : []
}

function withGraphics(
  held: Readonly<Record<number, string>>,
  fetched: readonly { readonly id: number; readonly image: string }[]
): Readonly<Record<number, string>> {
  const next = { ...held }
  for (const entry of fetched) next[entry.id] = entry.image
  return next
}

/** Records ids as answered-with-nothing, so a failure is not retried forever. */
function withBlanks(
  held: Readonly<Record<number, string>>,
  ids: readonly number[]
): Readonly<Record<number, string>> {
  const next = { ...held }
  for (const id of ids) if (next[id] === undefined) next[id] = ''
  return next
}

/**
 * Pictures for the ids on screen, fetched as they are needed and kept.
 *
 * These cannot come from the trainer entity. An editor is mostly showing values
 * the record does not hold yet — that is what choosing one means — so the
 * pictures are fetched by id instead. They are cached because filtering a
 * species picker would otherwise re-decompress the same sprite on every
 * keystroke, and because applying a change re-reads the trainer.
 */
export function useRomGraphics(
  sessionId: string | null,
  documentVersion: number,
  wanted: {
    readonly speciesIds: readonly number[]
    readonly itemIds: readonly number[]
    readonly portraitIds: readonly number[]
  }
): RomGraphicsCache {
  // A different ROM, or the same ROM after a write, invalidates every picture.
  // The generation is carried *in* the cache and compared while rendering,
  // rather than cleared by an effect: an effect would hand back one render of
  // stale pictures before the clear landed.
  const generation = `${sessionId ?? ''}:${documentVersion}`
  const [held, setHeld] = React.useState<RomGraphicsCache & { readonly generation: string }>({
    generation,
    ...EMPTY_GRAPHICS
  })
  const cache = held.generation === generation ? held : { generation, ...EMPTY_GRAPHICS }
  const setCache = React.useCallback(
    (update: (current: RomGraphicsCache) => RomGraphicsCache): void => {
      setHeld((current) => ({
        generation,
        ...update(current.generation === generation ? current : EMPTY_GRAPHICS)
      }))
    },
    [generation]
  )

  // What is on screen minus what is already cached, decided while rendering so
  // the effect below needs no ref into React state. Each is a stable string, so
  // a re-render that changes nothing requests nothing.
  // The cap matches the contract's. Species and items are asked for a party at
  // a time; portraits are asked for a whole table at once, because the picker
  // is a gallery — 93 of them in vanilla Emerald, 124 KB, 33 ms to render.
  const outstanding = (
    key: string,
    cached: Readonly<Record<number, string>>,
    cap: number
  ): string =>
    idsOf(key)
      .filter((id) => cached[id] === undefined)
      .slice(0, cap)
      .join(',')
  const wantSpecies = outstanding(idKey(wanted.speciesIds), cache.species, 24)
  const wantItems = outstanding(idKey(wanted.itemIds), cache.items, 24)
  const wantPortraits = outstanding(idKey(wanted.portraitIds), cache.portraits, 256)

  React.useEffect(() => {
    if (!sessionId) return
    const speciesIds = idsOf(wantSpecies)
    const itemIds = idsOf(wantItems)
    const portraitIds = idsOf(wantPortraits)
    if (speciesIds.length + itemIds.length + portraitIds.length === 0) return

    let live = true
    void (async () => {
      try {
        const assets = await requireStudioApi().readTrainerAssets({
          sessionId,
          speciesIds: [...speciesIds],
          itemIds: [...itemIds],
          portraitIds: [...portraitIds]
        })
        if (!live) return
        setCache((current) => ({
          species: withGraphics(current.species, assets.species),
          items: withGraphics(current.items, assets.items),
          portraits: withGraphics(current.portraits, assets.portraits)
        }))
      } catch {
        // A ROM whose profile cannot supply these tables still has a working
        // editor; it just has no pictures. Remember that, or the failed ids
        // stay missing and the effect asks again on every render.
        if (!live) return
        setCache((current) => ({
          species: withBlanks(current.species, speciesIds),
          items: withBlanks(current.items, itemIds),
          portraits: withBlanks(current.portraits, portraitIds)
        }))
      }
    })()
    return () => {
      live = false
    }
  }, [sessionId, setCache, wantItems, wantPortraits, wantSpecies])

  return cache
}
