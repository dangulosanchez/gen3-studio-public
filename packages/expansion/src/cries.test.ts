import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CryReadError, listProjectCries, projectCryCount, readProjectCryEntity } from './cries'

function write(root: string, relative: string, contents: string): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents, 'utf8')
}

/** A 16-byte DirectSound header (uncompressed, 8000 Hz, 4 samples) + payload. */
function waveDataBytes(): Buffer {
  const buffer = Buffer.alloc(20)
  buffer.writeUInt32LE(0, 0) // flags: uncompressed, not looped
  buffer.writeUInt32LE(8000 * 1024, 4) // pitchAdjust -> 8000 Hz
  buffer.writeUInt32LE(0, 8) // loopStart
  buffer.writeUInt32LE(3, 12) // storedSize -> 4 samples
  buffer.writeInt8(0, 16)
  buffer.writeInt8(10, 17)
  buffer.writeInt8(-10, 18)
  buffer.writeInt8(20, 19)
  return buffer
}

/**
 * A fixture project's cry files. `cries.h` guards the second family with
 * `#if`, the same shape the real project's file uses for every family after
 * the first — the case `symbols.ts`'s generic registry gives up on (see the
 * module comment on `cries.ts`) and this reader has to get right on its own.
 */
function makeProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-project-cries-'))

  write(
    root,
    'include/constants/cries.h',
    `enum PokemonCry
{
    CRY_NONE,
#if P_FAMILY_BULBASAUR
    CRY_BULBASAUR,
    CRY_IVYSAUR,
#endif //P_FAMILY_BULBASAUR
#if P_FAMILY_NIDORAN_F
    CRY_NIDORAN_F,
#endif //P_FAMILY_NIDORAN_F
};
`
  )
  write(
    root,
    'sound/direct_sound_data.inc',
    `	.align 2
Cry_Bulbasaur::
.if TESTING == FALSE
	.incbin "sound/direct_sound_samples/cries/bulbasaur.bin"
.endif

	.align 2
Cry_Ivysaur::
.if TESTING == FALSE
	.incbin "sound/direct_sound_samples/cries/ivysaur.bin"
.endif

	.align 2
Cry_NidoranF::
.if TESTING == FALSE
	.incbin "sound/direct_sound_samples/cries/nidoranf.bin"
.endif
`
  )
  mkdirSync(join(root, 'sound/direct_sound_samples/cries'), { recursive: true })
  writeFileSync(join(root, 'sound/direct_sound_samples/cries/bulbasaur.bin'), waveDataBytes())
  // Ivysaur and Nidoran-F are declared but have no sample on disk — a normal
  // thing for a hack mid-import, not an error.

  write(
    root,
    'src/data/pokemon/species_info/gen_1_families.h',
    `const struct SpeciesInfo gSpeciesInfo[] =
{
    [SPECIES_BULBASAUR] =
    {
        .speciesName = _("Bulbasaur"),
        .cryId = CRY_BULBASAUR,
    },
    [SPECIES_IVYSAUR] =
    {
        .speciesName = _("Ivysaur"),
        .cryId = CRY_IVYSAUR,
    },
};
`
  )

  return root
}

describe('listProjectCries', () => {
  it('lists every declared cry, CRY_NONE excluded but its slot still reserved, in declaration order', () => {
    const root = makeProject()
    expect(projectCryCount(root)).toBe(3)

    const page = listProjectCries(root, { search: '', offset: 0, limit: 10 })
    expect(page.total).toBe(3)
    expect(page.items.map((item) => item.id)).toEqual([
      'cries:CRY_BULBASAUR',
      'cries:CRY_IVYSAUR',
      'cries:CRY_NIDORAN_F'
    ])
    // The #if guard around the second family does not stop the count or the
    // numbering the way it stops symbols.ts's generic registry.
    expect(page.items.map((item) => item.numericId)).toEqual([1, 2, 3])
    expect(page.items[0].label).toBe('Bulbasaur')
  })

  it('falls back to the constant name when no species claims a cry', () => {
    const root = makeProject()
    const page = listProjectCries(root, { search: '', offset: 0, limit: 10 })
    const nidoran = page.items.find((item) => item.id === 'cries:CRY_NIDORAN_F')
    expect(nidoran?.label).toBe('NIDORAN_F')
  })
})

describe('readProjectCryEntity', () => {
  it('decodes a project .bin the same way a ROM sample decodes', () => {
    const root = makeProject()
    const entity = readProjectCryEntity(root, 'cries:CRY_BULBASAUR')

    expect(entity.values.cryId).toBe(1)
    expect(entity.values.species).toBe('Bulbasaur')
    expect(entity.values.sample).toBe('sound/direct_sound_samples/cries/bulbasaur.bin')
    expect(entity.values.crySampleRate).toBe('8000 Hz')
    expect(entity.values.cryDuration).toBe('0.00 s')
    expect(typeof entity.values.cry).toBe('string')
    expect(entity.values.cry).toMatch(/^data:audio\/wav/)
    expect(entity.values.cryReversed).toMatch(/^data:audio\/wav/)
  })

  it('reports the shared envelope every cry states through the cry macro', () => {
    const root = makeProject()
    const entity = readProjectCryEntity(root, 'cries:CRY_BULBASAUR')
    expect(entity.values).toMatchObject({
      toneType: 0x20,
      key: 60,
      sampleLength: 0,
      panSweep: 0,
      attack: 0xff,
      decay: 0,
      sustain: 0xff,
      release: 0
    })
  })

  it('leaves audio fields absent when the .bin file is missing, rather than throwing', () => {
    const root = makeProject()
    const entity = readProjectCryEntity(root, 'cries:CRY_IVYSAUR')
    expect(entity.values.sample).toBe('sound/direct_sound_samples/cries/ivysaur.bin')
    expect(entity.values.cry).toBeUndefined()
    expect(entity.values.cryReversed).toBeUndefined()
    expect(entity.values.species).toBe('Ivysaur')
  })

  it('refuses an id this project does not declare', () => {
    const root = makeProject()
    expect(() => readProjectCryEntity(root, 'cries:CRY_MEWTWO')).toThrow(CryReadError)
  })
})
