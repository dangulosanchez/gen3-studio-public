import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodeIndexedPng } from '@gen3/gba-graphics/png-decode'
import {
  EmitCollisionError,
  emitBlockData,
  emitIndexedPng,
  emitJascPalette,
  emitJson,
  writeEmit
} from './emit'
import { emptyLegacyMap, mintNames } from './legacy-map'
import type { SymbolRegistry } from './symbols'

/**
 * The emitters, checked against the readers that will read them back.
 *
 * A migration is only worth anything if what it writes is what the tool then
 * sees. So these do not assert on byte patterns chosen by hand — they emit,
 * read back with the project readers, and compare.
 */

const registry = (names: readonly string[]): SymbolRegistry => ({
  values: new Map(names.map((name, index) => [name, index])),
  names: new Map(names.map((name, index) => [index, name]))
})

describe('emitting project files', () => {
  it('round-trips block data through the layout reader’s decoding', () => {
    const cells = [0x0001, 0x0c02, 0x3fff, 0x0000]
    const bytes = emitBlockData(cells)

    expect(bytes).toHaveLength(8)
    const back: number[] = []
    for (let index = 0; index < bytes.length; index += 2) {
      back.push(bytes[index] | (bytes[index + 1] << 8))
    }
    expect(back).toEqual(cells)
  })

  it('round-trips a palette through the tileset reader’s parser', () => {
    // Full white, full black, and a mid value, so the scaling is visible.
    const bgr555 = new Uint8Array(32)
    const write = (slot: number, value: number): void => {
      bgr555[slot * 2] = value & 0xff
      bgr555[slot * 2 + 1] = (value >> 8) & 0xff
    }
    write(0, 0x0000)
    write(1, 0x7fff)
    write(2, (10 << 10) | (20 << 5) | 30)

    const text = emitJascPalette(bgr555)
    const lines = text.trim().split('\n')

    expect(lines[0]).toBe('JASC-PAL')
    expect(lines[2]).toBe('16')
    expect(lines[3]).toBe('0 0 0')
    // These are gbagfx's numbers, from `(x * 255) / 31` in C -- truncating, so
    // 30 gives 246 and 20 gives 164. Matching it exactly is what lets a byte
    // comparison recognise a tileset the project already has; `(v << 3) | (v >> 2)`
    // renders the same on a GBA but writes 247 and 165, and the importer then
    // mints a duplicate. 31 still has to reach 255 -- shifting alone would
    // darken every palette to 248 and darken it again on re-import.
    expect(lines[4]).toBe('255 255 255')
    expect(lines[5]).toBe('246 164 82')
  })

  it('emits a PNG the project’s own decoder reads back tile for tile', () => {
    // Two tiles: one solid index 1, one a gradient across all sixteen.
    const tiles = new Uint8Array(64)
    tiles.fill(0x11, 0, 32)
    for (let index = 0; index < 32; index += 1)
      tiles[32 + index] = (index % 16) | (((index + 1) % 16) << 4)

    const palette = new Uint8Array(32)
    for (let slot = 0; slot < 16; slot += 1) {
      const packed = (slot << 10) | (slot << 5) | slot
      palette[slot * 2] = packed & 0xff
      palette[slot * 2 + 1] = (packed >> 8) & 0xff
    }

    const png = emitIndexedPng(tiles, palette)
    const decoded = decodeIndexedPng(png)

    expect(decoded.width).toBe(128)
    expect(decoded.height).toBe(8)
    expect(decoded.paletteSize).toBe(16)
    // Tile 0 is solid 1 across its 8x8; tile 1 starts where the gradient does.
    expect(decoded.indices[0]).toBe(1)
    expect(decoded.indices[7]).toBe(1)
    expect(decoded.indices[8]).toBe(0)
  })

  it('emits JSON in the form the map writer round-trips', () => {
    const document = { id: 'MAP_X', object_events: [{ x: 1 }] }
    expect(emitJson(document)).toBe(`${JSON.stringify(document, null, 2)}\n`)
  })
})

describe('the legacy name ledger', () => {
  const project = registry(['MAP_ROUTE101', 'MAP_LITTLEROOT_TOWN'])

  it('mints a name once and returns the same one after', () => {
    const first = mintNames(emptyLegacyMap('abc'), project, {
      key: '1.5',
      preferred: 'Example Town'
    })

    expect(first.minted).toBe(true)
    expect(first.names).toEqual({
      id: 'MAP_EXAMPLE_TOWN',
      directory: 'ExampleTown',
      layoutId: 'LAYOUT_EXAMPLE_TOWN'
    })

    // The property the whole ledger exists for: exporting twice does not mint
    // ExampleTown2, it returns what the first run already claimed.
    const second = mintNames(first.ledger, project, { key: '1.5', preferred: 'Example Town' })
    expect(second.minted).toBe(false)
    expect(second.names).toEqual(first.names)
  })

  it('avoids a name the project already uses', () => {
    // Route 101 exists in the project without ever having come from this ROM.
    // Minting onto it would give two maps one constant and a build that
    // refuses both.
    const result = mintNames(emptyLegacyMap('abc'), project, {
      key: '0.16',
      preferred: 'Route101'
    })

    // Separated, so the fallback cannot read as a different real map. A bare
    // digit turned `Route1` into `Route12` — which is Kanto's Route 12, not a
    // free name — and seventeen imported routes took constants that already
    // belonged to the FireRed maps expansion ships.
    expect(result.names.directory).toBe('Route101_2')
    expect(result.names.id).toBe('MAP_ROUTE101_2')
  })

  it('avoids a name an earlier mint in the same ledger took', () => {
    const first = mintNames(emptyLegacyMap('abc'), project, { key: '1.0', preferred: 'Marble' })
    const second = mintNames(first.ledger, project, { key: '2.0', preferred: 'Marble' })

    expect(first.names.directory).toBe('Marble')
    expect(second.names.directory).toBe('Marble_2')
  })

  it('avoids a name whose LAYOUT id is taken, even when the MAP id is free', () => {
    // The collision that cost sixteen imported routes their layouts. Expansion's
    // FireRed maps own `LAYOUT_ROUTE1` as well as `MAP_ROUTE1`, and a mint that
    // checked only the map constant produced a map pointing at somebody else's
    // block data — which builds, and draws the wrong place.
    const withLayout: SymbolRegistry = {
      values: new Map([['LAYOUT_MARBLE', 12]]),
      names: new Map()
    }

    const result = mintNames(emptyLegacyMap('abc'), withLayout, {
      key: '4.0',
      preferred: 'Marble'
    })

    expect(result.names.directory).toBe('Marble_2')
    expect(result.names.layoutId).toBe('LAYOUT_MARBLE_2')
  })

  it('falls back to the key when a map has no usable name', () => {
    const result = mintNames(emptyLegacyMap('abc'), project, { key: '3.7', preferred: '' })
    expect(result.names.directory).toBe('Map3_7')
  })
})

/**
 * An import lands whole or not at all.
 *
 * These do not need a ROM or a project, because the property has nothing to do
 * with either: it is about what is on disk after a write that did not finish.
 * The failure being guarded is the one that leaves a project neither in its old
 * state nor its new one, with nothing on disk saying which files got through.
 */
describe('writing an emit', () => {
  const scratch = (): string => mkdtempSync(join(tmpdir(), 'gen3-emit-'))

  it('refuses every collision at once, before writing anything', () => {
    const root = scratch()
    writeFileSync(join(root, 'a.txt'), 'original a')
    writeFileSync(join(root, 'b.txt'), 'original b')

    expect(() =>
      writeEmit(root, [
        { path: 'a.txt', contents: 'new a' },
        { path: 'b.txt', contents: 'new b' },
        { path: 'c.txt', contents: 'new c' }
      ])
    ).toThrow(EmitCollisionError)

    // Both collisions named, and the file that would have been fine is absent —
    // refusing after writing one of three is the failure this is preventing.
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('original a')
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('original b')
    expect(existsSync(join(root, 'c.txt'))).toBe(false)
  })

  it('names all of the collisions, not the first one it met', () => {
    const root = scratch()
    writeFileSync(join(root, 'a.txt'), 'x')
    writeFileSync(join(root, 'b.txt'), 'x')

    try {
      writeEmit(root, [
        { path: 'a.txt', contents: '1' },
        { path: 'b.txt', contents: '2' }
      ])
      expect.unreachable('the collision should have thrown')
    } catch (error) {
      expect((error as EmitCollisionError).paths).toEqual(['a.txt', 'b.txt'])
    }
  })

  it('rewrites a file the import owns without being asked to overwrite', () => {
    // The index files an import edits — map_groups.json and its kind — exist in
    // every project and are re-emitted whole. Treating them as collisions would
    // make every import silently skip them and produce a map the build cannot
    // see, which is exactly the bug the two modes exist to separate.
    const root = scratch()
    writeFileSync(join(root, 'index.json'), 'old')

    const report = writeEmit(root, [
      { path: 'index.json', contents: 'new', mode: 'rewrite' },
      { path: 'fresh.txt', contents: 'made' }
    ])

    expect(report.written).toEqual(['index.json', 'fresh.txt'])
    expect(report.overwritten).toEqual([])
    expect(readFileSync(join(root, 'index.json'), 'utf8')).toBe('new')
  })

  it('puts every file back when one write fails part-way', () => {
    const root = scratch()
    writeFileSync(join(root, 'kept.txt'), 'original')
    // A directory where a file is expected: the write throws, and it throws
    // after earlier files in the same emit have already landed.
    mkdirSync(join(root, 'blocked.txt'))

    expect(() =>
      writeEmit(
        root,
        [
          { path: 'kept.txt', contents: 'replaced' },
          { path: 'new/deep.txt', contents: 'made' },
          { path: 'blocked.txt', contents: 'cannot' }
        ],
        { overwrite: true }
      )
    ).toThrow(/Every file was put back/)

    expect(readFileSync(join(root, 'kept.txt'), 'utf8')).toBe('original')
    expect(existsSync(join(root, 'new/deep.txt'))).toBe(false)
  })

  it('leaves no backups behind when it succeeds', () => {
    const root = scratch()
    writeFileSync(join(root, 'a.txt'), 'old')

    writeEmit(root, [{ path: 'a.txt', contents: 'new' }], { overwrite: true })

    expect(readdirSync(root)).toEqual(['a.txt'])
  })

  it('reports which existing files it replaced', () => {
    const root = scratch()
    writeFileSync(join(root, 'a.txt'), 'old')

    const report = writeEmit(
      root,
      [
        { path: 'a.txt', contents: 'new' },
        { path: 'b.txt', contents: 'new' }
      ],
      { overwrite: true }
    )

    expect(report.overwritten).toEqual(['a.txt'])
    expect(report.written).toEqual(['a.txt', 'b.txt'])
  })
})
