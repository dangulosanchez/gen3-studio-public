import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  decodeMetatileAttributes,
  decodeTilemapEntry,
  withAttributes,
  withEntry
} from '@gen3/rom-maps'
import { readTileset, type TilesetSource } from './tilesets'
import {
  applyTilesetWrite,
  draftFromProjectTileset,
  invertTilesetWrite,
  planTilesetMetatileWrite,
  planTilesetPaletteWrite,
  TilesetWriteError
} from './tileset-write'

/**
 * A minimal on-disk tileset, shaped exactly like the ones `readTileset`
 * already parses — two metatiles, two palettes, no tile sheet. The absence of
 * `tiles.png` is deliberate: nothing under test touches pixels, and a fixture
 * that skipped the sheet is what a bare-metatile hack tileset looks like too.
 */
function writeFixtureTileset(rootPath: string): TilesetSource {
  const relativePath = 'primary/testset'
  const directory = join(rootPath, 'data/tilesets', relativePath)
  mkdirSync(directory, { recursive: true })
  mkdirSync(join(directory, 'palettes'), { recursive: true })

  // Metatile 0: every slot at tile 0, palette 0, no flips. Metatile 1: slot 2
  // is tile 9, palette 1, vertically flipped — the one entry the tests change.
  const metatiles = new Uint8Array(2 * 16)
  const entry = (tileId: number, palette: number, flipH: boolean, flipV: boolean): number =>
    (tileId & 0x3ff) | (flipH ? 0x400 : 0) | (flipV ? 0x800 : 0) | ((palette & 0xf) << 12)
  const write16 = (buffer: Uint8Array, at: number, value: number): void => {
    buffer[at] = value & 0xff
    buffer[at + 1] = (value >> 8) & 0xff
  }
  for (let slot = 0; slot < 8; slot += 1) write16(metatiles, slot * 2, entry(0, 0, false, false))
  for (let slot = 0; slot < 8; slot += 1) {
    write16(
      metatiles,
      16 + slot * 2,
      slot === 2 ? entry(9, 1, false, true) : entry(0, 0, false, false)
    )
  }
  writeFileSync(join(directory, 'metatiles.bin'), metatiles)

  // Attributes: metatile 0 is behavior 0 / layer 0; metatile 1 is behavior
  // 0x05 / layer 0, with bits 8-11 set to something a naive re-encode would
  // clobber if it did not preserve `raw`.
  const attributes = new Uint8Array(2 * 2)
  write16(attributes, 0, 0x0000)
  write16(attributes, 2, 0x0305) // layer 0, preserved bits 0x300, behavior 0x05
  writeFileSync(join(directory, 'metatile_attributes.bin'), attributes)

  for (const bank of [0, 1]) {
    const lines = ['JASC-PAL', '0100', '16']
    for (let index = 0; index < 16; index += 1) lines.push(`${index} ${index} ${index}`)
    writeFileSync(
      join(directory, 'palettes', `${String(bank).padStart(2, '0')}.pal`),
      lines.join('\r\n') + '\r\n'
    )
  }

  return { symbol: 'gTileset_Testset', relativePath, isSecondary: false }
}

const roots: string[] = []
function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'gen3-tileset-write-'))
  roots.push(root)
  return root
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

describe('draftFromProjectTileset', () => {
  it('decodes metatile entries and attributes the same way the ROM draft does', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)

    const draft = draftFromProjectTileset(data)

    expect(draft.isSecondary).toBe(false)
    expect(draft.metatiles).toHaveLength(2)
    expect(draft.metatiles[1][2]).toEqual(decodeTilemapEntry(0x1809))
    expect(draft.attributes[1]).toEqual(decodeMetatileAttributes(0x0305))
    // Always the full 256-colour table, padded, matching draftFromGraphics.
    expect(draft.palettes).toHaveLength(256)
  })
})

describe('planTilesetMetatileWrite', () => {
  it('writes only the changed entry and preserves attribute bits it did not touch', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)
    let draft = draftFromProjectTileset(data)

    draft = withEntry(draft, 1, 2, {
      tileId: 20,
      palette: 3,
      flipHorizontal: true,
      flipVertical: false,
      raw: 0
    })
    // Only the layer type changes; behavior and the untouched high bits must
    // come through via `raw`, exactly like the ROM handler's own call.
    draft = withAttributes(draft, 1, {
      behavior: draft.attributes[1].behavior,
      layerType: 2,
      raw: draft.attributes[1].raw
    })

    const [metatilesPlan, attributesPlan] = planTilesetMetatileWrite(
      root,
      source,
      data,
      draft,
      'test edit'
    )

    expect(metatilesPlan.unchanged).toBe(false)
    expect(attributesPlan.unchanged).toBe(false)

    // Metatile 0 and every other slot of metatile 1 are untouched.
    expect(metatilesPlan.after.subarray(0, 16)).toEqual(metatilesPlan.before.subarray(0, 16))
    for (let slot = 0; slot < 8; slot += 1) {
      if (slot === 2) continue
      const at = 16 + slot * 2
      expect(metatilesPlan.after.subarray(at, at + 2)).toEqual(
        metatilesPlan.before.subarray(at, at + 2)
      )
    }
    const changedEntry =
      metatilesPlan.after[16 + 2 * 2] | (metatilesPlan.after[16 + 2 * 2 + 1] << 8)
    expect(decodeTilemapEntry(changedEntry)).toEqual(
      decodeTilemapEntry((20 & 0x3ff) | 0x400 | (3 << 12))
    )

    const changedAttr = attributesPlan.after[2] | (attributesPlan.after[3] << 8)
    const decoded = decodeMetatileAttributes(changedAttr)
    expect(decoded.layerType).toBe(2)
    expect(decoded.behavior).toBe(0x05)
    // Bits 8-11 (0x300) came from the fixture's `raw` and must survive.
    expect(changedAttr & 0x0f00).toBe(0x0300)

    expect(metatilesPlan.path.endsWith('metatiles.bin')).toBe(true)
    expect(attributesPlan.path.endsWith('metatile_attributes.bin')).toBe(true)
  })

  it('reports both files unchanged when the draft matches what is on disk', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)
    const draft = draftFromProjectTileset(data)

    const [metatilesPlan, attributesPlan] = planTilesetMetatileWrite(
      root,
      source,
      data,
      draft,
      'noop'
    )
    expect(metatilesPlan.unchanged).toBe(true)
    expect(attributesPlan.unchanged).toBe(true)
  })

  it('refuses a draft with the wrong metatile count', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)
    const draft = draftFromProjectTileset(data)

    expect(() =>
      planTilesetMetatileWrite(
        root,
        source,
        data,
        { ...draft, metatiles: draft.metatiles.slice(0, 1) },
        'bad'
      )
    ).toThrow(TilesetWriteError)
  })
})

describe('applyTilesetWrite / invertTilesetWrite', () => {
  it('writes, then undoes, back to byte-identical files', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)
    let draft = draftFromProjectTileset(data)
    draft = withEntry(draft, 0, 0, {
      tileId: 42,
      palette: 2,
      flipHorizontal: false,
      flipVertical: true,
      raw: 0
    })

    const [metatilesPlan] = planTilesetMetatileWrite(root, source, data, draft, 'edit')
    const originalBytes = readFileSync(metatilesPlan.path)

    applyTilesetWrite(metatilesPlan)
    const written = readFileSync(metatilesPlan.path)
    expect(Buffer.compare(written, Buffer.from(originalBytes))).not.toBe(0)

    const inverse = invertTilesetWrite(metatilesPlan)
    applyTilesetWrite(inverse)
    const restored = readFileSync(metatilesPlan.path)
    expect(Buffer.compare(restored, Buffer.from(originalBytes))).toBe(0)
  })

  it('refuses to write when the file moved since the plan was made', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    const data = readTileset(root, source)
    let draft = draftFromProjectTileset(data)
    draft = withEntry(draft, 0, 0, {
      tileId: 1,
      palette: 0,
      flipHorizontal: false,
      flipVertical: false,
      raw: 0
    })
    const [metatilesPlan] = planTilesetMetatileWrite(root, source, data, draft, 'edit')

    // Something else touches the file between planning and applying.
    writeFileSync(metatilesPlan.path, Buffer.from(new Uint8Array(metatilesPlan.before.length)))

    expect(() => applyTilesetWrite(metatilesPlan)).toThrow(/changed since this edit was planned/)
  })
})

describe('planTilesetPaletteWrite', () => {
  it('rewrites only the targeted colour line, truncating with palFileChannel', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)

    // BGR555 red=31,green=0,blue=0 -> palFileChannel(31)=255, others 0.
    const plan = planTilesetPaletteWrite(root, source, 0, 3, 0x001f, 'colour edit')
    expect(plan.unchanged).toBe(false)

    const before = Buffer.from(plan.before).toString('utf8').split(/\r\n/)
    const after = Buffer.from(plan.after).toString('utf8').split(/\r\n/)

    expect(after[3 + 3]).toBe('255 0 0')
    // Every other line, including the header, is untouched.
    for (let index = 0; index < before.length; index += 1) {
      if (index === 3 + 3) continue
      expect(after[index]).toBe(before[index])
    }
  })

  it('reports unchanged when the colour already matches', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    // Fixture slot 0 of bank 0 is RGB "0 0 0" already, which is exactly what
    // palFileChannel(0) produces for every channel of a black BGR555 colour.
    const plan = planTilesetPaletteWrite(root, source, 0, 0, 0x0000, 'noop')
    expect(plan.unchanged).toBe(true)
  })

  it('refuses a bank the tileset does not supply', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    expect(() => planTilesetPaletteWrite(root, source, 9, 0, 0, 'x')).toThrow(TilesetWriteError)
  })

  it('refuses a colour index past what the file declares', () => {
    const root = fixtureRoot()
    const source = writeFixtureTileset(root)
    expect(() => planTilesetPaletteWrite(root, source, 0, 99, 0, 'x')).toThrow(TilesetWriteError)
  })
})

describe('nested tileset inheritance', () => {
  it('writes a metatile edit to the parent file a nested tileset borrows', () => {
    const root = fixtureRoot()
    const parentSource = writeFixtureTileset(root)
    // A nested variant with its own directory but no metatiles/attributes of
    // its own — the `secondary/secret_base/red_cave` shape.
    const nestedRelative = 'primary/testset/variant'
    mkdirSync(join(root, 'data/tilesets', nestedRelative, 'palettes'), { recursive: true })
    for (const bank of [0]) {
      writeFileSync(
        join(
          root,
          'data/tilesets',
          nestedRelative,
          'palettes',
          `${String(bank).padStart(2, '0')}.pal`
        ),
        'JASC-PAL\r\n0100\r\n16\r\n' +
          Array.from({ length: 16 }, () => '1 1 1').join('\r\n') +
          '\r\n'
      )
    }
    const nestedSource: TilesetSource = {
      symbol: 'gTileset_TestsetVariant',
      relativePath: nestedRelative,
      isSecondary: false
    }
    const nestedData = readTileset(root, nestedSource)
    const draft = withEntry(draftFromProjectTileset(nestedData), 0, 0, {
      tileId: 7,
      palette: 1,
      flipHorizontal: false,
      flipVertical: false,
      raw: 0
    })

    const [metatilesPlan] = planTilesetMetatileWrite(
      root,
      nestedSource,
      nestedData,
      draft,
      'nested edit'
    )
    expect(metatilesPlan.path).toBe(
      join(root, 'data/tilesets', parentSource.relativePath, 'metatiles.bin')
    )
  })
})
