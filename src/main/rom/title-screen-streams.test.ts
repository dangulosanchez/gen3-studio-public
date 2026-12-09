import { readFileSync } from 'node:fs'
import { compressGbaLz77, decompressGbaLz77, measureGbaLz77 } from '@gen3/gba-graphics/lz77'
import { GBA_ROM_BASE, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from '@gen3/rom-maps'
import { EMERALD_US_TABLE_PROFILE } from '@gen3/rom-tables/profiles'
import {
  diffTitleScreenDraft,
  draftFromTitleScreen,
  EMERALD_US_TITLE_SCREEN_PROFILE,
  firstTitleScreenDifference,
  readTitleScreen,
  withTitleAssetReplacement,
  withTitlePaletteColor
} from '@gen3/rom-title'
import { describe, expect, it } from 'vitest'
import { makeSyntheticTitleRom } from '../../../packages/rom-title/src/test-fixtures'
import { collectClaimedSpans } from './claimed-spans'
import { planTitleScreenStreams } from './title-screen-streams'

describe('planTitleScreenStreams', () => {
  it('folds a verified compressed edit and palette edit into one atomic change', () => {
    const sourceOffset = 0x100
    const pointerOffset = 0x20
    const paletteOffset = 0x500
    const palettePointerOffset = 0x24
    const original = Uint8Array.from({ length: 256 }, (_, index) => (index * 37) & 0xff)
    const intended = new Uint8Array(256).fill(7)
    const stored = compressGbaLz77(original)
    const encoded = compressGbaLz77(intended)
    expect(encoded.length).toBeLessThan(stored.length)

    const bytes = new Uint8Array(0x1000)
    bytes.set(stored, sourceOffset)
    new DataView(bytes.buffer).setUint32(pointerOffset, GBA_ROM_BASE + sourceOffset, true)
    new DataView(bytes.buffer).setUint32(palettePointerOffset, GBA_ROM_BASE + paletteOffset, true)
    const rom = RomImage.from(bytes)
    const palette = new Uint8Array(32).fill(0x1f)

    const plan = planTitleScreenStreams(
      rom,
      [
        {
          assetId: 'rayquaza',
          part: 'tiles',
          label: 'Rayquaza graphics',
          source: {
            offset: sourceOffset,
            length: stored.length,
            ownerOffsets: [pointerOffset]
          },
          encoded,
          intended,
          decode: decompressGbaLz77
        }
      ],
      [
        {
          assetId: 'rayquaza',
          part: 'palette',
          label: 'Title background palette',
          offset: paletteOffset,
          originalLength: palette.length,
          ownerOffsets: [palettePointerOffset],
          bytes: palette
        }
      ],
      { claims: [] }
    )

    expect(plan.streams.map((stream) => stream.strategy)).toEqual(['in-place', 'in-place'])
    expect(decompressGbaLz77(plan.candidate, sourceOffset)).toEqual(intended)
    expect(plan.candidate.readBytes(paletteOffset, palette.length)).toEqual(palette)
    expect(plan.changeSet.patches).toHaveLength(2)
  })

  it('relocates a growing stream and follows its declared owner', () => {
    const sourceOffset = 0x100
    const pointerOffset = 0x20
    const original = new Uint8Array(256).fill(3)
    const intended = Uint8Array.from({ length: 256 }, (_, index) => (index * 37) & 0xff)
    const stored = compressGbaLz77(original)
    const encoded = compressGbaLz77(intended)
    expect(encoded.length).toBeGreaterThan(stored.length)

    const bytes = new Uint8Array(0x1000)
    bytes.fill(0xff, 0x800)
    bytes.set(stored, sourceOffset)
    new DataView(bytes.buffer).setUint32(pointerOffset, GBA_ROM_BASE + sourceOffset, true)
    // Four bytes in an unrelated profiled data blob can coincidentally look
    // like an aligned interior pointer. Title profiles record those exact,
    // source-proven sites so they do not make every growth impossible.
    new DataView(bytes.buffer).setUint32(0x40, GBA_ROM_BASE + sourceOffset + 3, true)
    const rom = RomImage.from(bytes)

    const plan = planTitleScreenStreams(
      rom,
      [
        {
          assetId: 'clouds',
          part: 'tiles',
          label: 'Cloud graphics',
          source: {
            offset: sourceOffset,
            length: stored.length,
            ownerOffsets: [pointerOffset],
            knownNonReferenceOffsets: [0x40]
          },
          encoded,
          intended,
          decode: decompressGbaLz77
        }
      ],
      [],
      { claims: [] }
    )

    const stream = plan.streams[0]
    expect(stream.strategy).toBe('relocated')
    expect(stream.destinationOffset).toBeGreaterThanOrEqual(0x800)
    expect(plan.candidate.readU32LE(pointerOffset)).toBe(GBA_ROM_BASE + stream.destinationOffset)
    expect(decompressGbaLz77(plan.candidate, stream.destinationOffset)).toEqual(intended)
    expect(plan.candidate.readBytes(sourceOffset, stored.length)).toEqual(stored)
  })

  it('rejects an undeclared referrer even when a compressed edit fits in place', () => {
    const sourceOffset = 0x100
    const ownerOffset = 0x20
    const unknownOffset = 0x40
    const original = Uint8Array.from({ length: 256 }, (_, index) => index)
    const intended = new Uint8Array(256).fill(7)
    const stored = compressGbaLz77(original)
    const encoded = compressGbaLz77(intended)
    expect(encoded.length).toBeLessThan(stored.length)

    const bytes = new Uint8Array(0x1000)
    bytes.set(stored, sourceOffset)
    new DataView(bytes.buffer).setUint32(ownerOffset, GBA_ROM_BASE + sourceOffset, true)
    new DataView(bytes.buffer).setUint32(unknownOffset, GBA_ROM_BASE + sourceOffset + 4, true)

    expect(() =>
      planTitleScreenStreams(
        RomImage.from(bytes),
        [
          {
            assetId: 'rayquaza',
            part: 'tiles',
            label: 'Rayquaza graphics',
            source: {
              offset: sourceOffset,
              length: stored.length,
              ownerOffsets: [ownerOffset]
            },
            encoded,
            intended,
            decode: decompressGbaLz77
          }
        ],
        [],
        { claims: [] }
      )
    ).toThrow(/something points.*nothing declared/s)
  })

  it('allows the exact source claim but rejects a partially overlapping foreign claim', () => {
    const sourceOffset = 0x100
    const ownerOffset = 0x20
    const original = Uint8Array.from({ length: 256 }, (_, index) => index)
    const intended = new Uint8Array(256).fill(7)
    const stored = compressGbaLz77(original)
    const encoded = compressGbaLz77(intended)
    const bytes = new Uint8Array(0x1000)
    bytes.set(stored, sourceOffset)
    new DataView(bytes.buffer).setUint32(ownerOffset, GBA_ROM_BASE + sourceOffset, true)
    const change = {
      assetId: 'rayquaza' as const,
      part: 'tiles' as const,
      label: 'Rayquaza graphics',
      source: {
        offset: sourceOffset,
        length: stored.length,
        ownerOffsets: [ownerOffset]
      },
      encoded,
      intended,
      decode: decompressGbaLz77
    }

    const exact = planTitleScreenStreams(RomImage.from(bytes), [change], [], {
      claims: [
        {
          span: { start: sourceOffset, length: stored.length },
          owner: 'Rayquaza graphics'
        }
      ]
    })
    expect(exact.streams[0]).toMatchObject({ strategy: 'in-place' })

    expect(() =>
      planTitleScreenStreams(RomImage.from(bytes), [change], [], {
        claims: [
          {
            span: { start: sourceOffset, length: stored.length },
            owner: 'Rayquaza graphics'
          },
          {
            span: { start: sourceOffset + stored.length - 4, length: 8 },
            owner: 'foreign hacked payload'
          }
        ]
      })
    ).toThrow(/overlaps.*foreign hacked payload/)
  })

  it('validates fixed palette owners and blocks an undeclared palette referrer', () => {
    const paletteOffset = 0x500
    const ownerOffset = 0x20
    const unknownOffset = 0x40
    const palette = new Uint8Array(32).fill(0x1f)
    const bytes = new Uint8Array(0x1000)
    new DataView(bytes.buffer).setUint32(ownerOffset, GBA_ROM_BASE + paletteOffset, true)
    new DataView(bytes.buffer).setUint32(unknownOffset, GBA_ROM_BASE + paletteOffset, true)

    expect(() =>
      planTitleScreenStreams(
        RomImage.from(bytes),
        [],
        [
          {
            assetId: null,
            part: 'palette',
            label: 'Title background palette',
            offset: paletteOffset,
            originalLength: palette.length,
            ownerOffsets: [ownerOffset],
            bytes: palette
          }
        ],
        { claims: [] }
      )
    ).toThrow(/something points.*nothing declared/s)

    const allowed = planTitleScreenStreams(
      RomImage.from(bytes),
      [],
      [
        {
          assetId: null,
          part: 'palette',
          label: 'Title background palette',
          offset: paletteOffset,
          originalLength: palette.length,
          ownerOffsets: [ownerOffset],
          knownNonReferenceOffsets: [unknownOffset],
          bytes: palette
        }
      ],
      { claims: [] }
    )
    expect(allowed.streams[0]).toMatchObject({ strategy: 'in-place' })
  })

  it('relocates growth beyond a shortened baseline stream without writing its old tail', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    bytes.fill(0xff, 0x00f0_0000)
    const root = EMERALD_US_TITLE_SCREEN_PROFILE.assets.rayquaza.root
    const sourceOffset = root.baselineAddress - GBA_ROM_BASE
    const measured = measureGbaLz77(RomImage.from(bytes), sourceOffset)
    if (measured === null) throw new Error('synthetic Rayquaza stream did not measure')
    expect(measured).toBeLessThan(root.baselineStoredLength)
    bytes.fill(0x5a, sourceOffset + measured, sourceOffset + root.baselineStoredLength)
    const rom = RomImage.from(bytes)

    const read = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!read.model) throw new Error(read.issues.map((issue) => issue.detail).join('\n'))
    expect(read.model.assets.rayquaza.source.storedLength).toBe(measured)
    const titleClaim = collectClaimedSpans(rom, {
      mapProfile: EMERALD_US_MAP_PROFILE,
      tableProfile: EMERALD_US_TABLE_PROFILE
    }).claims.find((claim) => claim.owner === 'Rayquaza silhouette title graphics')
    expect(titleClaim?.span).toEqual({ start: sourceOffset, length: measured })

    const draft = draftFromTitleScreen(read.model)
    const noisy = new Uint8Array(draft.assets.rayquaza.length)
    let value = 0x1234_5678
    for (let index = 0; index < noisy.length; index += 1) {
      value ^= value << 13
      value ^= value >>> 17
      value ^= value << 5
      noisy[index] = value >>> 24
    }
    const intended = withTitleAssetReplacement(draft, 'rayquaza', noisy)
    const diff = diffTitleScreenDraft(rom, read.model, intended)
    const entry = diff.entries.find(
      (candidate) => candidate.assetId === 'rayquaza' && candidate.part === 'tiles'
    )!
    expect(entry.source.length).toBe(measured)
    expect(entry.encoded.length).toBeGreaterThan(measured)

    const plan = planTitleScreenStreams(
      rom,
      [
        {
          assetId: 'rayquaza',
          part: 'tiles',
          label: 'Rayquaza graphics',
          source: {
            offset: entry.source.offset,
            length: entry.source.length,
            ownerOffsets: entry.source.ownerOffsets,
            knownNonReferenceOffsets: entry.source.knownNonReferenceSites
          },
          encoded: entry.encoded,
          intended: entry.intendedDecoded,
          decode: decompressGbaLz77
        }
      ],
      [],
      { claims: [] }
    )

    expect(plan.streams[0]).toMatchObject({ strategy: 'relocated', originalSpan: measured })
    expect(plan.candidate.readBytes(sourceOffset, measured)).toEqual(
      rom.readBytes(sourceOffset, measured)
    )
    expect(plan.candidate.readBytes(sourceOffset + measured, 32)).toEqual(
      new Uint8Array(32).fill(0x5a)
    )
  })

  it('relocates, reopens, and verifies a complete 512-tile Rayquaza expansion', () => {
    const synthetic = makeSyntheticTitleRom()
    const bytes = synthetic.bytes.slice()
    bytes.fill(0xff, 0x00f0_0000)
    const rom = RomImage.from(bytes)
    const read = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!read.model) throw new Error(read.issues.map((issue) => issue.detail).join('\n'))

    const draft = draftFromTitleScreen(read.model)
    const expandedTiles = new Uint8Array(0x4000)
    expandedTiles.fill(0x11, 0x2000)
    const intended = withTitleAssetReplacement(draft, 'rayquaza', expandedTiles)
    const diff = diffTitleScreenDraft(rom, read.model, intended)
    expect(diff.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'asset-size-mismatch'
    )
    const entry = diff.entries.find(
      (candidate) => candidate.assetId === 'rayquaza' && candidate.part === 'tiles'
    )!
    expect(entry.intendedDecoded).toHaveLength(0x4000)
    expect(entry.encoded.length).toBeGreaterThan(entry.source.length)

    const plan = planTitleScreenStreams(
      rom,
      [
        {
          assetId: 'rayquaza',
          part: 'tiles',
          label: 'Expanded Rayquaza graphics',
          source: {
            offset: entry.source.offset,
            length: entry.source.length,
            ownerOffsets: entry.source.ownerOffsets,
            knownNonReferenceOffsets: entry.source.knownNonReferenceSites
          },
          encoded: entry.encoded,
          intended: entry.intendedDecoded,
          decode: decompressGbaLz77
        }
      ],
      [],
      { claims: [] }
    )
    expect(plan.streams[0]).toMatchObject({ strategy: 'relocated' })

    const readBack = readTitleScreen(plan.candidate, EMERALD_US_TITLE_SCREEN_PROFILE)
    if (!readBack.model) throw new Error(readBack.issues.map((issue) => issue.detail).join('\n'))
    expect(readBack.model.assets.rayquaza).toMatchObject({
      tileCount: 512,
      tileCapacity: 512,
      source: { decodedLength: 0x4000, relocated: true }
    })
    expect(firstTitleScreenDifference(draftFromTitleScreen(readBack.model), intended)).toBeNull()
  })

  it.skipIf(!process.env.GEN3_EMERALD_ROM)(
    'validates every retail palette and accepts the source-proven mon-icon coincidences',
    () => {
      const rom = RomImage.from(readFileSync(process.env.GEN3_EMERALD_ROM!))
      const read = readTitleScreen(rom, EMERALD_US_TITLE_SCREEN_PROFILE)
      if (!read.model) throw new Error(read.issues.map((issue) => issue.detail).join('\n'))
      const draft = draftFromTitleScreen(read.model)
      for (const paletteId of ['combined', 'version', 'prompt'] as const) {
        const intended = withTitlePaletteColor(
          draft,
          paletteId,
          1,
          draft.palettes[paletteId][1] ^ 1
        )
        const diff = diffTitleScreenDraft(rom, read.model, intended)
        const entry = diff.entries.find((candidate) => candidate.paletteId === paletteId)!
        if (paletteId === 'combined') {
          expect(entry.source.knownNonReferenceSites).toEqual([
            0x0057_c558, 0x0057_c560, 0x0057_c568
          ])
        }

        const plan = planTitleScreenStreams(
          rom,
          [],
          [
            {
              assetId: null,
              part: 'palette',
              label: `${paletteId} title palette`,
              offset: entry.source.offset,
              originalLength: entry.source.length,
              ownerOffsets: entry.source.ownerOffsets,
              knownNonReferenceOffsets: entry.source.knownNonReferenceSites,
              bytes: entry.encoded
            }
          ],
          { claims: [] }
        )

        expect(plan.streams[0]).toMatchObject({ strategy: 'in-place' })
        expect(plan.candidate.readBytes(entry.source.offset, entry.source.length)).toEqual(
          entry.encoded
        )
      }
    }
  )
})
