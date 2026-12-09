import { describe, expect, it } from 'vitest'
import { filterSongChoices } from './song-catalog'

const songs = [
  { songId: 350, label: 'Littleroot Town' },
  { songId: 405, label: 'Route 101' },
  { songId: 127, label: 'Battle!' }
]

describe('shared song catalog', () => {
  it('finds songs by label or numeric id', () => {
    expect(filterSongChoices(songs, 'route', null).map((song) => song.songId)).toEqual([405])
    expect(filterSongChoices(songs, '12', null).map((song) => song.songId)).toEqual([127])
  })

  it('never hides the currently selected bank while searching for another', () => {
    expect(filterSongChoices(songs, 'battle', 350).map((song) => song.songId)).toEqual([350, 127])
  })
})
