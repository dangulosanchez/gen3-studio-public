import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RomImage } from '@gen3/rom-core'
import { readSongTable } from '@gen3/expansion'
import type { SongDetailsDefinition } from '@gen3/rom-tables'

export interface ProjectMusicBuild {
  readonly image: RomImage
  readonly details: SongDetailsDefinition
  readonly symbols: ReadonlyMap<string, number>
  readonly builtAt: string
}

/** Resolve the project's own linked addresses, and refuse a mismatched ROM/ELF pair. */
export function decodeMusicBuild(
  elf: Buffer,
  bytes: Buffer
): {
  symbols: Map<string, number>
  image: RomImage
} {
  if (
    elf.length < 52 ||
    elf.subarray(0, 7).toString('hex') !== '7f454c46010101' ||
    elf.readUInt16LE(18) !== 40
  ) {
    throw new Error('Music playback needs a little-endian ARM ELF32 build.')
  }
  const checked = (offset: number, length: number): Buffer => {
    if (offset < 0 || length < 0 || offset + length > elf.length)
      throw new Error('Truncated project ELF.')
    return elf.subarray(offset, offset + length)
  }
  const sectionOffset = elf.readUInt32LE(32)
  const sectionSize = elf.readUInt16LE(46)
  const count = elf.readUInt16LE(48)
  if (sectionSize < 40 || count === 0) throw new Error('Project ELF has no section table.')
  const sections = Array.from({ length: count }, (_, i) =>
    checked(sectionOffset + i * sectionSize, 40)
  )
  const programOffset = elf.readUInt32LE(28)
  const programSize = elf.readUInt16LE(42)
  const programCount = elf.readUInt16LE(44)
  if (programSize < 32 || !programCount) throw new Error('Project ELF has no load segments.')
  let compared = 0
  for (let index = 0; index < programCount; index++) {
    const segment = checked(programOffset + index * programSize, 32)
    const address = segment.readUInt32LE(12)
    const size = segment.readUInt32LE(16)
    // Physical addresses include ROM data copied into IWRAM/EWRAM at boot.
    if (segment.readUInt32LE(0) !== 1 || !size || address < 0x08000000 || address >= 0x0a000000)
      continue
    const offset = address - 0x08000000
    if (
      offset + size > bytes.length ||
      !checked(segment.readUInt32LE(4), size).equals(bytes.subarray(offset, offset + size))
    ) {
      throw new Error(
        'The project ROM and ELF do not match. Rebuild the project before playing its music.'
      )
    }
    compared += size
  }
  if (!compared) throw new Error('Project ELF contains no comparable ROM segments.')
  const symbols = new Map<string, number>()
  for (const section of sections) {
    if (section.readUInt32LE(4) !== 2) continue
    const namesSection = sections[section.readUInt32LE(24)]
    if (!namesSection) throw new Error('Invalid ELF symbol string table.')
    const names = checked(namesSection.readUInt32LE(16), namesSection.readUInt32LE(20))
    const entries = checked(section.readUInt32LE(16), section.readUInt32LE(20))
    const stride = section.readUInt32LE(36)
    if (stride < 16 || entries.length % stride) throw new Error('Invalid ELF symbol table.')
    for (let i = 0; i < entries.length; i += stride) {
      const start = entries.readUInt32LE(i)
      const end = names.indexOf(0, start)
      if (start >= names.length || end < 0) throw new Error('Invalid ELF symbol name.')
      if (entries.readUInt16LE(i + 14) !== 0)
        symbols.set(names.toString('utf8', start, end), entries.readUInt32LE(i + 4))
    }
  }
  return { symbols, image: RomImage.from(bytes) }
}

/** Recognize the compiled Thumb literal argument to m4aSoundMode in init. */
function soundModeLiteral(
  image: RomImage,
  symbols: ReadonlyMap<string, number>
): number | undefined {
  const init = symbols.get('m4aSoundInit')
  const mode = symbols.get('m4aSoundMode')
  if (init === undefined || mode === undefined) return undefined
  const start = (init & ~1) - 0x08000000
  if (start < 0) return undefined
  for (let offset = start; offset + 6 <= Math.min(image.size, start + 256); offset += 2) {
    const load = image.readU16LE(offset)
    const hi = image.readU16LE(offset + 2)
    const lo = image.readU16LE(offset + 4)
    if ((load & 0xff00) !== 0x4800 || (hi & 0xf800) !== 0xf000 || (lo & 0xf800) !== 0xf800) continue
    const displacement = ((((hi & 0x7ff) << 12) | ((lo & 0x7ff) << 1)) << 9) >> 9
    if (0x08000000 + offset + 6 + displacement !== (mode & ~1)) continue
    const literal = ((offset + 4) & ~3) + (load & 255) * 4
    if (literal + 4 <= image.size) return literal
  }
  return undefined
}

/** Where a disposable copy of the source song table goes: the ROM's trailing padding. */
function sourceTableOffset(image: RomImage): number {
  let tail = image.size
  while (tail > 0 && image.readU8(tail - 1) === 0xff) tail--
  return (tail + 7) & ~3
}

/**
 * An audition image whose song table is the source's, so a song created since
 * the last build has a slot before the next build gives it one. Built songs
 * keep their compiled entries; a new one starts as the empty `mus_dummy`
 * until its draft compiles into it. Never a ROM write: a copy for playback.
 */
function withSourceTable(
  image: RomImage,
  offset: number,
  table: ReturnType<typeof readSongTable>,
  symbols: ReadonlyMap<string, number>
): RomImage {
  const bytes = image.exportBytes()
  const at = sourceTableOffset(image)
  if (at + table.entries.length * 8 > bytes.length)
    throw new Error('The build has no padding for a new song. Rebuild the project.')
  let slot = 0
  table.entries.forEach((entry, id) => {
    const from = offset + (symbols.has(entry.symbol) ? slot++ : 0) * 8
    bytes.copyWithin(at + id * 8, from, from + 8)
  })
  return RomImage.from(bytes)
}

const cache = new Map<string, { signature: string; build: ProjectMusicBuild }>()
export function projectMusicBuild(root: string): ProjectMusicBuild {
  const paths = ['pokeemerald.elf', 'pokeemerald.gba', 'sound/song_table.inc'].map((file) =>
    join(root, file)
  )
  let signature: string
  try {
    signature = paths
      .map((path) => {
        const s = statSync(path)
        return `${s.size}:${s.mtimeMs}:${s.ctimeMs}`
      })
      .join('/')
  } catch {
    throw new Error(
      'Build this project to produce pokeemerald.gba and pokeemerald.elf, then reopen its song. The source song list is available without a build.'
    )
  }
  const held = cache.get(root)
  if (held?.signature === signature) return held.build
  const { image, symbols } = decodeMusicBuild(readFileSync(paths[0]), readFileSync(paths[1]))
  const address = symbols.get('gSongTable')
  if (address === undefined || address < 0x08000000)
    throw new Error('The project ELF does not locate gSongTable.')
  const table = readSongTable(root)
  const offset = address - 0x08000000
  // A song created since the last build is in the source table but not the
  // ELF. Every other entry must sit in the built table, in the same order.
  const built = table.entries.filter((entry) => symbols.has(entry.symbol))
  if (offset + built.length * 8 > image.size)
    throw new Error('The compiled song table is outside the ROM.')
  built.forEach((entry, slot) => {
    if (symbols.get(entry.symbol) !== image.readU32LE(offset + slot * 8)) {
      throw new Error(
        'The source song table differs from this build. Rebuild the project before playing music.'
      )
    }
  })
  const build = {
    image:
      built.length === table.entries.length
        ? image
        : withSourceTable(image, offset, table, symbols),
    symbols,
    details: {
      soundModeOffset: soundModeLiteral(image, symbols),
      tableOffset: built.length === table.entries.length ? offset : sourceTableOffset(image),
      slotCount: table.entries.length,
      symbols: table.entries.map((entry) => entry.symbol)
    },
    builtAt: statSync(paths[1]).mtime.toISOString()
  }
  cache.set(root, { signature, build })
  return build
}
