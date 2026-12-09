import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import {
  TONE_DATA_SIZE,
  TONE_TYPE_CGB_MASK,
  TONE_TYPE_FIXED_FREQUENCY,
  TONE_TYPE_KEY_SPLIT,
  TONE_TYPE_PERCUSSION,
  readToneData,
  type ToneData
} from './tone-data'

export type VoiceKind = 'directSound' | 'square1' | 'square2' | 'wave' | 'noise' | 'unsupported'

/**
 * How a voice entry was reached, which decides what a note's key *means*.
 *
 * For most instruments the key is a pitch. For a percussion entry it is an
 * index into a drum kit, and for a key split it chooses which sampled register
 * plays — so in both of those, transposing a note can change the instrument
 * rather than moving it up the scale.
 */
export type VoiceIndirection = 'none' | 'percussion' | 'keySplit'

export interface ResolvedVoice {
  readonly tone: ToneData
  readonly kind: VoiceKind
  /**
   * ROM offset of the entry that actually plays.
   *
   * The identity of the instrument, so two keys can be compared: the same
   * offset means one instrument at a different pitch, a different offset means
   * a different instrument entirely.
   */
  readonly toneOffset: number
  readonly indirection: VoiceIndirection
  /** Null for CGB voices, which synthesise rather than play a sample. */
  readonly sampleOffset: number | null
  /**
   * The key to pitch this note at.
   *
   * Normally the note's own key, but a percussion voice picks its entry *with*
   * the key and then plays that entry at its own fixed pitch, which is why a
   * drum does not change pitch as the melody moves.
   */
  readonly effectiveKey: number
  readonly fixedFrequency: boolean
}

/** Voicegroups nest at most a couple of levels; this stops a malformed cycle. */
const MAXIMUM_DEPTH = 3

function classify(tone: ToneData): VoiceKind {
  if ((tone.type & (TONE_TYPE_KEY_SPLIT | TONE_TYPE_PERCUSSION)) !== 0) return 'unsupported'
  const cgb = tone.type & TONE_TYPE_CGB_MASK
  if (cgb === 0) return 'directSound'
  if (cgb === 1) return 'square1'
  if (cgb === 2) return 'square2'
  if (cgb === 3) return 'wave'
  if (cgb === 4) return 'noise'
  return 'unsupported'
}

/**
 * Resolves one `voice` command plus a note key to the voice that actually plays.
 *
 * Two kinds of entry are indirections rather than instruments. A percussion
 * entry points at a nested voicegroup that the note key indexes, which is how
 * one MIDI channel holds a whole drum kit. A key-split entry points at a nested
 * group plus a table that maps each key to an index, which is how one voice
 * spans several sampled registers.
 */
export function resolveVoice(
  rom: RomImage,
  voicegroupOffset: number,
  voice: number,
  key: number,
  depth = 0
): ResolvedVoice | null {
  if (depth >= MAXIMUM_DEPTH) return null

  const entryOffset = voicegroupOffset + (voice & 0x7f) * TONE_DATA_SIZE
  if (entryOffset < 0 || entryOffset + TONE_DATA_SIZE > rom.size) return null

  const addressSpace = new GbaAddressSpace(rom.size)
  const tone = readToneData(rom, entryOffset)

  if ((tone.type & TONE_TYPE_PERCUSSION) !== 0) {
    const nested = addressSpace.tryToOffset(tone.wave)
    if (nested === null) return null
    const resolved = resolveVoice(rom, nested, key, key, depth + 1)
    // The nested entry carries the drum's own pitch, so the melody's key only
    // chose which drum to hit.
    return (
      resolved && {
        ...resolved,
        effectiveKey: resolved.tone.key,
        indirection: 'percussion' as const
      }
    )
  }

  if ((tone.type & TONE_TYPE_KEY_SPLIT) !== 0) {
    const nested = addressSpace.tryToOffset(tone.wave)
    // The split table lives where a sampled voice keeps its envelope.
    const splitTable = addressSpace.tryToOffset(rom.readU32LE(entryOffset + 8))
    if (nested === null || splitTable === null) return null
    if (splitTable + (key & 0x7f) >= rom.size) return null
    const split = resolveVoice(rom, nested, rom.readU8(splitTable + (key & 0x7f)), key, depth + 1)
    return split && { ...split, indirection: 'keySplit' as const }
  }

  const kind = classify(tone)
  return {
    tone,
    kind,
    toneOffset: entryOffset,
    indirection: 'none',
    sampleOffset: kind === 'directSound' ? addressSpace.tryToOffset(tone.wave) : null,
    effectiveKey: key,
    fixedFrequency: (tone.type & TONE_TYPE_FIXED_FREQUENCY) !== 0
  }
}

/**
 * What moving a note by some number of semitones would actually do.
 *
 * Worth asking before the edit rather than after, because for a good deal of
 * the soundtrack the answer is not "it goes up a bit". A drum kit uses the key
 * to choose the drum, a key split uses it to choose the register, and a
 * fixed-frequency voice ignores it altogether — so the same gesture that
 * transposes a melody swaps a snare for a cymbal, or does nothing at all.
 */
export type TransposeEffect =
  /** The same instrument, higher or lower. */
  | 'pitch'
  /** A different instrument: percussion, or a key split crossing a boundary. */
  | 'instrument'
  /** Audibly nothing — the voice plays at a fixed frequency. */
  | 'silent'
  /** The voicegroup could not be read, so no promise can be made. */
  | 'unknown'

export function transposeEffect(
  rom: RomImage,
  voicegroupOffset: number,
  voice: number,
  key: number,
  semitones: number
): TransposeEffect {
  const target = key + semitones
  if (target < 0 || target > 127) return 'unknown'

  const from = resolveVoice(rom, voicegroupOffset, voice, key)
  const to = resolveVoice(rom, voicegroupOffset, voice, target)
  if (!from || !to) return 'unknown'

  // Instrument identity first: a different entry is a different sound, whatever
  // the pitch fields happen to say.
  if (from.toneOffset !== to.toneOffset) return 'instrument'
  if (from.fixedFrequency || from.effectiveKey === to.effectiveKey) return 'silent'
  return 'pitch'
}
