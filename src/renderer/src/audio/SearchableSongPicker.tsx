import React, { useMemo, useState } from 'react'
import { filterSongChoices, type SongChoice } from './song-catalog'

/** One searchable song choice, reused for banks and write destinations. */
export function SearchableSongPicker({
  label,
  songs,
  value,
  onChange,
  allowEmpty = false,
  emptyLabel = 'Choose a song…',
  className = '',
  disabled = false
}: {
  readonly label: string
  readonly songs: readonly SongChoice[] | null
  readonly value: number | null
  readonly onChange: (songId: number | null) => void
  readonly allowEmpty?: boolean
  readonly emptyLabel?: string
  readonly className?: string
  readonly disabled?: boolean
}): React.JSX.Element {
  const [filter, setFilter] = useState('')
  const shown = useMemo(() => filterSongChoices(songs ?? [], filter, value), [songs, filter, value])

  return (
    <label className={`interpolation-toggle ${className}`.trim()}>
      <span>{label}</span>
      <input
        aria-label={`Search ${label.toLowerCase()}`}
        className="song-picker-search"
        disabled={disabled}
        onChange={(event) => setFilter(event.target.value)}
        placeholder="Search…"
        type="search"
        value={filter}
      />
      <select
        aria-label={label}
        disabled={disabled || songs === null || songs.length === 0}
        onChange={(event) =>
          onChange(event.target.value === '' ? null : Number(event.target.value))
        }
        value={value ?? ''}
      >
        {allowEmpty ? <option value="">{emptyLabel}</option> : null}
        {shown.map((song) => (
          <option key={song.songId} value={song.songId}>
            {`${song.songId} · ${song.label || 'Song ' + song.songId}`}
          </option>
        ))}
        {!allowEmpty && shown.length === 0 ? (
          <option value={value ?? ''}>{songs === null ? 'Loading…' : 'No playable songs'}</option>
        ) : null}
      </select>
    </label>
  )
}
