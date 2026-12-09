import React from 'react'
import type { ScriptNameSprites, ScriptNameTables } from '@gen3/contracts'
import { requireStudioApi } from '@renderer/studio-api'
import type { OperandNameDomain, ScriptNameResolver } from './command-rows'

/** Pictures for typeahead rows, keyed domain → identifier → PNG data URL. */
export type OperandNameSprites = Partial<
  Record<OperandNameDomain, Readonly<Record<string, string>>>
>

/**
 * The typeahead's pictures — item icons, species party icons, trainer
 * portraits — fetched once per session, separately from the name tables:
 * every parser call needs names, only the two mounted editors need a few
 * megabytes of pictures. `undefined` until loaded (or on failure), which
 * renders the dropdown as text alone, exactly as before pictures existed.
 */
export function useScriptNameSprites(sessionId: string | null): OperandNameSprites | undefined {
  const [sprites, setSprites] = React.useState<ScriptNameSprites | null>(null)

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    void requireStudioApi()
      .readScriptNameSprites(sessionId)
      .then((result) => {
        if (live) setSprites(result)
      })
      .catch(() => {
        if (live) setSprites(null)
      })
    return () => {
      live = false
    }
  }, [sessionId])

  return React.useMemo(
    () =>
      sprites === null
        ? undefined
        : { item: sprites.items, species: sprites.species, trainer: sprites.trainers },
    [sprites]
  )
}

/**
 * Name→id for every typeable domain — flags/variables from the registry
 * merge, and item/species/move/trainer/special identifiers synthesized
 * from this ROM's own tables — fetched once per session, the same
 * fetch-once-into-state shape `TrainerPartyEditor.tsx`'s own
 * `usePartyCatalogues` already uses. Falls back to `undefined` on failure
 * or before the fetch resolves, which degrades to numeric-only parsing
 * exactly like every script written before this existed — never a hard
 * error, since typing the number instead always still works.
 *
 * No `documentVersion` dependency, unlike `usePartyCatalogues`: flags and
 * variables aren't edited through Script Creator itself, so a stale cache
 * here only means a rename made a moment ago elsewhere doesn't resolve yet
 * — degrading to "type the number," never silent corruption.
 */
export function useScriptNameResolver(sessionId: string | null): ScriptNameResolver | undefined {
  const [tables, setTables] = React.useState<ScriptNameTables | null>(null)

  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    void requireStudioApi()
      .readScriptNameTables(sessionId)
      .then((result) => {
        if (live) setTables(result)
      })
      .catch(() => {
        if (live) setTables(null)
      })
    return () => {
      live = false
    }
  }, [sessionId])

  return React.useMemo(
    () =>
      tables === null
        ? undefined
        : {
            flag: (name) => tables.flags[name] ?? null,
            variable: (name) => tables.variables[name] ?? null,
            item: (name) => tables.items[name] ?? null,
            species: (name) => tables.species[name] ?? null,
            move: (name) => tables.moves[name] ?? null,
            trainer: (name) => tables.trainers[name] ?? null,
            special: (name) => tables.specials[name] ?? null,
            candidates: {
              flag: Object.keys(tables.flags).sort(),
              variable: Object.keys(tables.variables).sort(),
              item: Object.keys(tables.items).sort(),
              species: Object.keys(tables.species).sort(),
              move: Object.keys(tables.moves).sort(),
              trainer: Object.keys(tables.trainers).sort(),
              special: Object.keys(tables.specials).sort()
            }
          },
    [tables]
  )
}
