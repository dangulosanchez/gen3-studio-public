import { GbaAddressSpace, RomImage, type GbaPointer } from '@gen3/rom-core'
import {
  TONE_DATA_SIZE,
  TONE_TYPE_FIXED_FREQUENCY,
  TONE_TYPE_KEY_SPLIT,
  TONE_TYPE_PERCUSSION,
  TONE_TYPE_REVERSED,
  encodeWavFromInt16,
  isPlausibleWaveData,
  readSong,
  readToneData,
  tryReadSample,
  readWaveData,
  renderVoicePreview,
  resolveVoice
} from '@gen3/rom-audio'
import type { SongDetailsDefinition } from './songs'
import { songCategory } from './song-browser'

/** How many entries of a voicegroup to inspect. MP2K indexes voices with 7 bits. */
const VOICEGROUP_SIZE = 128

export interface VoiceSummary {
  readonly voice: number
  /** What the mixer resolves this to at middle C. */
  readonly kind: string
  readonly type: number
  readonly typeFlags: readonly string[]
  readonly baseKey: number
  readonly panSweep: number
  readonly attack: number
  readonly decay: number
  readonly sustain: number
  readonly release: number
  /** Sample rate in hertz, for sampled voices. */
  readonly sampleRate: number | null
  readonly sampleCount: number | null
  readonly looped: boolean
  /** The 32 four-bit steps of a programmable wave voice, when it is one. */
  readonly waveTable: readonly number[] | null
  /**
   * A 64-point peak envelope of the sample, for drawing.
   *
   * Downsampled here rather than shipping tens of thousands of PCM values for
   * something that renders 64 pixels wide.
   */
  readonly samplePeaks: readonly number[] | null
  readonly usable: boolean
}

export interface VoicegroupSummary {
  readonly address: GbaPointer
  readonly offset: number
  /** Songs that select this voicegroup, by id. */
  readonly songIds: readonly number[]
  readonly songNames: readonly string[]
  /** Distinct instruments, ignoring the repeated placeholder padding. */
  readonly voiceCount: number
}

/**
 * Every voicegroup the ROM's songs actually reference.
 *
 * There is no table of voicegroups to read — they exist only as addresses inside
 * song headers — so the catalogue is derived by collecting what the songs point
 * at. That also means the list is honest about use: a voicegroup no song selects
 * does not appear, because nothing in the ROM says it exists.
 */
export function listVoicegroups(
  rom: RomImage,
  details: SongDetailsDefinition
): readonly VoicegroupSummary[] {
  const addressSpace = new GbaAddressSpace(rom.size)
  const byAddress = new Map<number, { songIds: number[]; songNames: string[] }>()

  for (let songId = 0; songId < details.slotCount; songId += 1) {
    const song = readSong(rom, details.tableOffset, songId)
    if (!song.header) continue
    const address = song.header.voicegroup >>> 0
    if (addressSpace.tryToOffset(address) === null) continue

    const entry = byAddress.get(address) ?? { songIds: [], songNames: [] }
    entry.songIds.push(songId)
    entry.songNames.push(details.symbols[songId] ?? `song_${songId}`)
    byAddress.set(address, entry)
  }

  return [...byAddress]
    .map(([address, entry]) => ({
      address,
      offset: addressSpace.tryToOffset(address) as number,
      songIds: entry.songIds,
      songNames: entry.songNames,
      voiceCount: countDistinctVoices(rom, addressSpace.tryToOffset(address) as number)
    }))
    .sort((left, right) => right.songIds.length - left.songIds.length)
}

/**
 * How many genuinely different instruments a group holds.
 *
 * All 128 slots always parse, because unused ones are filled with a repeated
 * placeholder entry — so counting readable slots reports 128 for every group and
 * says nothing. Counting *distinct* twelve-byte entries separates the real
 * palette from the padding.
 */
function countDistinctVoices(rom: RomImage, offset: number): number {
  const seen = new Set<string>()
  for (let voice = 0; voice < VOICEGROUP_SIZE; voice += 1) {
    const entryOffset = offset + voice * TONE_DATA_SIZE
    if (entryOffset + TONE_DATA_SIZE > rom.size) break
    seen.add(String.fromCharCode(...rom.readBytes(entryOffset, TONE_DATA_SIZE)))
  }
  return seen.size
}

export function readVoice(rom: RomImage, voicegroupOffset: number, voice: number): VoiceSummary {
  const entryOffset = voicegroupOffset + voice * TONE_DATA_SIZE
  const empty: VoiceSummary = {
    voice,
    kind: 'unreadable',
    type: 0,
    typeFlags: [],
    baseKey: 0,
    panSweep: 0,
    attack: 0,
    decay: 0,
    sustain: 0,
    release: 0,
    sampleRate: null,
    sampleCount: null,
    looped: false,
    waveTable: null,
    samplePeaks: null,
    usable: false
  }
  if (entryOffset < 0 || entryOffset + TONE_DATA_SIZE > rom.size) return empty

  const tone = readToneData(rom, entryOffset)
  const resolved = resolveVoice(rom, voicegroupOffset, voice, 60)
  const addressSpace = new GbaAddressSpace(rom.size)

  const typeFlags: string[] = []
  if ((tone.type & TONE_TYPE_KEY_SPLIT) !== 0) typeFlags.push('key split')
  if ((tone.type & TONE_TYPE_PERCUSSION) !== 0) typeFlags.push('percussion')
  if ((tone.type & TONE_TYPE_FIXED_FREQUENCY) !== 0) typeFlags.push('fixed frequency')
  if ((tone.type & TONE_TYPE_REVERSED) !== 0) typeFlags.push('reversed')

  let sampleRate: number | null = null
  let sampleCount: number | null = null
  let looped = false
  let samplePeaks: number[] | null = null
  if (resolved?.kind === 'directSound' && resolved.sampleOffset !== null) {
    const wave = readWaveData(rom, resolved.sampleOffset)
    if (isPlausibleWaveData(wave, rom.size)) {
      sampleRate = Math.round(wave.sampleRate)
      sampleCount = wave.sampleCount
      looped = wave.looped

      const decoded = tryReadSample(rom, resolved.sampleOffset)
      if (decoded && decoded.samples.length > 0) {
        samplePeaks = []
        const buckets = 64
        const per = Math.max(1, Math.floor(decoded.samples.length / buckets))
        for (let bucket = 0; bucket < buckets; bucket += 1) {
          let peak = 0
          const start = bucket * per
          for (
            let index = start;
            index < Math.min(start + per, decoded.samples.length);
            index += 1
          ) {
            peak = Math.max(peak, Math.abs(decoded.samples[index]))
          }
          samplePeaks.push(Math.round((peak / 128) * 100) / 100)
        }
      }
    }
  }

  // A programmable wave voice keeps its 32 four-bit steps where a sampled voice
  // keeps a pointer, which is the only place the waveform itself is visible.
  let waveTable: number[] | null = null
  if (resolved?.kind === 'wave') {
    const waveOffset = addressSpace.tryToOffset(tone.wave)
    if (waveOffset !== null && waveOffset + 16 <= rom.size) {
      const bytes = rom.readBytes(waveOffset, 16)
      waveTable = []
      for (const byte of bytes) waveTable.push(byte >> 4, byte & 0x0f)
    }
  }

  return {
    voice,
    kind: resolved?.kind ?? 'unsupported',
    type: tone.type,
    typeFlags,
    baseKey: tone.key,
    // Read at last: pan for a sampled voice, sweep for a CGB one.
    panSweep: tone.panSweep,
    attack: tone.attack,
    decay: tone.decay,
    sustain: tone.sustain,
    release: tone.release,
    sampleRate,
    sampleCount,
    looped,
    waveTable,
    samplePeaks,
    usable:
      resolved !== null &&
      resolved.kind !== 'unsupported' &&
      (sampleRate !== null || resolved.kind !== 'directSound')
  }
}

export interface VoicePreviewAudio {
  readonly wavBase64: string
  readonly durationSeconds: number
  readonly notesRendered: number
}

/** Renders a short phrase on one voice so it can be auditioned. */
export function readVoicePreview(
  rom: RomImage,
  voicegroup: GbaPointer,
  voice: number,
  rootKey = 60
): VoicePreviewAudio | null {
  const rendered = renderVoicePreview(rom, voicegroup, voice, { rootKey })
  if (rendered.samples.length === 0 || rendered.notesRendered === 0) return null

  const wav = encodeWavFromInt16(rendered.samples, {
    sampleRate: rendered.sampleRate,
    channels: rendered.channels
  })
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < wav.length; index += chunk) {
    binary += String.fromCharCode(...wav.subarray(index, index + chunk))
  }

  return {
    wavBase64: btoa(binary),
    durationSeconds: rendered.durationSeconds,
    notesRendered: rendered.notesRendered
  }
}

/** Only music voicegroups are worth browsing; effects share a few banks. */
export function isMusicVoicegroup(
  summary: VoicegroupSummary,
  details: SongDetailsDefinition
): boolean {
  return summary.songIds.some((songId) => songCategory(details.symbols[songId]) === 'Music')
}
