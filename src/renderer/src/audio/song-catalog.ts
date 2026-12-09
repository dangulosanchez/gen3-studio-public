import { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

export interface SongChoice {
  readonly songId: number
  readonly label: string
}

/** Keeps the current value visible while narrowing by id or label. */
export function filterSongChoices(
  songs: readonly SongChoice[],
  query: string,
  selected: number | null
): readonly SongChoice[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return songs
  return songs.filter(
    (song) =>
      song.songId === selected ||
      String(song.songId).includes(needle) ||
      song.label.toLowerCase().includes(needle)
  )
}

/**
 * The playable song slots, shared by import destinations and instrument banks.
 *
 * Reserved rows remain visible in the Songs table, but cannot lend a bank or
 * receive an import through the current writer, so this catalog excludes them.
 */
export function usePlayableSongs(sessionId: string | null): readonly SongChoice[] | null {
  const [loaded, setLoaded] = useState<{
    readonly sessionId: string
    readonly songs: readonly SongChoice[]
  } | null>(null)

  useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    void requireStudioApi()
      .listEditorEntities(sessionId, 'songs', { search: '', offset: 0, limit: 700 })
      .then((result) => {
        if (cancelled) return
        setLoaded({
          sessionId,
          songs: result.items
            .map((item) => ({
              songId: Number(item.id.split(':').pop()),
              label: item.label,
              reserved: (item.description ?? '').includes('reserved')
            }))
            .filter((item) => Number.isFinite(item.songId) && !item.reserved)
            .map(({ songId, label }) => ({ songId, label }))
        })
      })
      .catch(() => {
        if (!cancelled) setLoaded({ sessionId, songs: [] })
      })
    return () => {
      cancelled = true
    }
  }, [sessionId])

  return loaded?.sessionId === sessionId ? loaded.songs : null
}
