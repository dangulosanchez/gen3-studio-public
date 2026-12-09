import type { EditorEntity, EditorEntitySummary, EntityPage, EntityQuery } from '@gen3/editor-core'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { readSong, sequenceSong } from '@gen3/rom-audio'
import { RomTableReader, type PlausibilityResult, TableProbeResult } from './index'
import { songLabel, type SongDetailsDefinition } from './songs'

/** What a slot is for, inferred from its symbol prefix. */
export type SongCategory = 'Music' | 'Sound effect' | 'Phoneme' | 'Unused'

export function songCategory(symbol: string | undefined): SongCategory {
  if (!symbol || symbol === 'mus_dummy' || symbol === 'dummy_song_header') return 'Unused'
  if (symbol.startsWith('se_')) return 'Sound effect'
  if (symbol.startsWith('ph_')) return 'Phoneme'
  return 'Music'
}

/**
 * Browses every slot in `gSongTable`.
 *
 * Without this, audio is only reachable through something that happens to
 * reference it — a map header, a trainer's class, a species' cry — which leaves
 * most of the ROM's sound unreachable: the sound effects, the fanfares, the
 * victory themes, and every song no map plays.
 *
 * Sequencing a song costs real work, so the list stays cheap and only an opened
 * entry is analysed.
 */
export class SongTableReader {
  readonly definition
  readonly #addressSpace: GbaAddressSpace

  constructor(
    private readonly rom: RomImage,
    private readonly base: RomTableReader,
    private readonly details: SongDetailsDefinition
  ) {
    this.definition = base.definition
    this.#addressSpace = new GbaAddressSpace(rom.size)
  }

  runProbes(): readonly TableProbeResult[] {
    return this.base.runProbes()
  }

  assertProbes(): void {
    this.base.assertProbes()
  }

  checkPlausibility(sampleSize?: number): PlausibilityResult {
    return this.base.checkPlausibility(sampleSize)
  }

  resolvedSourceOffset(sourceId: string): number {
    return this.base.resolvedSourceOffset(sourceId)
  }

  /**
   * Names, categorises, and searches every slot.
   *
   * Search is done here rather than delegated, because the base table can only
   * match on fields the ROM actually stores and a song slot stores no text at
   * all. Filtering there would leave a browser of 610 entries searchable only
   * by number, which is barely a browser.
   *
   * Track count comes from the header, which is one read; note counts and tempo
   * would need a full traversal per song and are left to `readEntityById`.
   */
  list(query: EntityQuery): EntityPage {
    if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
      throw new RangeError('Entity query offset must be a non-negative integer')
    }
    if (!Number.isSafeInteger(query.limit) || query.limit < 1) {
      throw new RangeError('Entity query limit must be a positive integer')
    }

    const needle = query.search.trim().toLocaleLowerCase()
    const matches: EditorEntitySummary[] = []

    for (let songId = 0; songId < this.definition.entityCount; songId += 1) {
      const symbol = this.details.symbols[songId] ?? ''
      const label = symbol ? songLabel(this.details, songId) : `Song ${songId}`
      const category = songCategory(symbol)

      // Symbol and id are searchable too: a hacker who knows `mus_route104` or
      // slot 401 should not have to guess at the display name.
      if (
        needle &&
        !label.toLocaleLowerCase().includes(needle) &&
        !symbol.toLocaleLowerCase().includes(needle) &&
        !category.toLocaleLowerCase().includes(needle) &&
        String(songId) !== needle
      ) {
        continue
      }

      const song = readSong(this.rom, this.details.tableOffset, songId)
      matches.push({
        id: `${this.definition.editorId}:${songId}`,
        label,
        description: `#${songId} · ${song.header ? `${song.header.trackCount} tracks` : 'reserved'}`,
        badges: [category]
      })
    }

    return {
      items: matches.slice(query.offset, query.offset + query.limit),
      total: matches.length
    }
  }

  readEntityById(entityId: string): EditorEntity {
    const entity = this.base.readEntityById(entityId)
    const songId = entity.values.songId
    if (typeof songId !== 'number') throw new TypeError('Song table did not return a numeric ID')

    const symbol = this.details.symbols[songId] ?? ''
    const song = readSong(this.rom, this.details.tableOffset, songId)
    const values: Record<string, EditorEntity['values'][string]> = {
      ...entity.values,
      name: symbol ? songLabel(this.details, songId) : `Song ${songId}`,
      symbol,
      category: songCategory(symbol),
      // The song id is what every player in the app takes, so surface it under
      // the name the audio bridge expects.
      songAudioId: song.header ? songId : -1,
      trackCount: song.header?.trackCount ?? 0,
      // Header fields the parser has always read but nothing has shown.
      blockCount: song.header?.blockCount ?? 0,
      priority: song.header?.priority ?? 0,
      reverb: song.header ? song.header.reverb & 0x7f : 0,
      voicegroup: song.header ? `0x${(song.header.voicegroup >>> 0).toString(16)}` : '',
      playable: song.header !== null
    }

    if (song.header && song.headerOffset !== null) {
      const sequenced = sequenceSong(this.rom, song.headerOffset)
      const canonical = sequenced.canonicalTicks
      const notes = canonical
        ? sequenced.notes.filter((note) => note.startTick < canonical)
        : sequenced.notes
      values.tempo = sequenced.tempoChanges[0]?.beatsPerMinute ?? 0
      values.noteCount = notes.length
      values.loopBeats = canonical ? Math.round((canonical / 24) * 10) / 10 : 0
      values.voicesUsed = new Set(notes.map((note) => note.voice)).size
    } else {
      values.tempo = 0
      values.noteCount = 0
      values.loopBeats = 0
      values.voicesUsed = 0
    }

    void this.#addressSpace
    return { ...entity, values }
  }
}
