import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { readMidiSource } from '@gen3/rom-audio'
import { RomImage } from '@gen3/rom-core'
import type { ProjectMusicBuild } from './project-music-build'

/** mid2agb emits parts in source-track/channel order, including unpaired notes. */
export function midiSourceParts(
  bytes: Uint8Array
): { track: number; channel: number; voice: number }[] {
  return readMidiSource(bytes).tracks.flatMap((track, index) =>
    [
      ...new Set(
        track.events
          .filter((event) => event.message[0] >> 4 === 9 && event.message[2] > 0)
          .map((event) => event.message[0] & 15)
      )
    ]
      .sort((a, b) => a - b)
      .map((channel) => ({
        track: index,
        channel,
        voice: track.events.find((event) => event.message[0] === (0xc0 | channel))?.message[1] ?? 0
      }))
  )
}

/**
 * The parts a person writes into: every part mid2agb emits, plus a channel
 * that a note-less track only gives a program change. That is how an added or
 * brand-new part looks before it has notes; the converter skips it until then.
 * None of the 546 MIDIs in the hack has such a track, so no song's parts move.
 */
export function midiDeclaredParts(
  bytes: Uint8Array
): { track: number; channel: number; voice: number }[] {
  const declared = readMidiSource(bytes).tracks.flatMap((track, index) =>
    track.events.some((event) => event.message[0] >> 4 === 9 && event.message[2] > 0)
      ? []
      : [
          ...new Map(
            track.events
              .filter((event) => event.message[0] >> 4 === 0xc)
              .reverse()
              .map((event) => [event.message[0] & 15, event.message[1]] as const)
          )
        ].map(([channel, voice]) => ({ track: index, channel, voice }))
  )
  return [...midiSourceParts(bytes), ...declared].sort(
    (a, b) => a.track - b.track || a.channel - b.channel
  )
}

/** The song's first tempo, in beats per minute, from the conductor track. */
export function sourceTempo(bytes: Uint8Array): number | null {
  const tempo = readMidiSource(bytes).tracks[0]?.events.find(
    (event) => event.message[0] === 0xff && event.message[1] === 0x51
  )?.message
  return tempo ? 60_000_000 / ((tempo[3] << 16) | (tempo[4] << 8) | tempo[5]) : null
}

/** Compile only a draft song. Every generated file lives outside the project. */
export function compileProjectSong(
  build: ProjectMusicBuild,
  root: string,
  symbol: string,
  options: string,
  bytes: Uint8Array,
  parts = midiSourceParts(bytes)
): { payload: Uint8Array; start: number; header: number; channels: number[] } {
  if (!/^\w+$/.test(symbol)) throw new Error('Unsupported song symbol')
  const flags = options.trim().split(/\s+/).filter(Boolean)
  if (flags.some((flag) => !/^-(?:[ENX]|[PRV]\d+|G\w+)$/.test(flag)))
    throw new Error('This song has converter options the draft compiler does not support yet')
  const group = flags.find((flag) => flag.startsWith('-G'))?.slice(2) ?? '_dummy'
  const bankName = `voicegroup${group}`
  const bank = build.symbols.get(bankName)
  if (bank === undefined) throw new Error(`Rebuild the project to resolve ${bankName}`)
  const tool = (name: string): string => {
    for (const directory of [
      process.env.DEVKITARM ? join(process.env.DEVKITARM, 'bin') : '',
      '/opt/devkitpro/devkitARM/bin'
    ]) {
      if (directory && existsSync(join(directory, `arm-none-eabi-${name}`)))
        return join(directory, `arm-none-eabi-${name}`)
    }
    return `arm-none-eabi-${name}`
  }
  const directory = mkdtempSync(join(tmpdir(), 'studio-song-draft-'))
  const run = (path: string, args: string[]): string => {
    try {
      return execFileSync(path, args, {
        cwd: directory,
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 2 * 1024 * 1024
      })
    } catch (error) {
      throw new Error(
        `Draft song compilation failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  try {
    const image = build.image.exportBytes()
    // This is a disposable audio image, never a ROM write plan. Only its
    // trailing padding is used and the compiled payload must fit entirely.
    let tail = image.length
    while (tail > 0 && image[tail - 1] === 0xff) tail--
    const start = (tail + 4099) & ~3
    if (start >= image.length)
      throw new Error('The build has no trailing padding for draft audition')
    writeFileSync(join(directory, 'draft.mid'), bytes)
    run(join(root, 'tools/mid2agb/mid2agb'), ['draft.mid', 'draft.s', ...flags, `-L${symbol}`])
    let assembly = readFileSync(join(directory, 'draft.s'), 'utf8')
    const present = midiSourceParts(bytes)
    const emitted = [...assembly.matchAll(/Track (\d+) \(Midi-Chn\.(\d+)\)/g)]
    if (
      emitted.length !== present.length ||
      emitted.some((match, index) => Number(match[2]) - 1 !== present[index].channel)
    )
      throw new Error('The converter emitted an unexpected MIDI part layout')
    // Keep logical parts stable even when a part is emptied. These silent
    // pointers exist only in the disposable audition image, never in source MIDI.
    const pointers = parts.map((part, index) => {
      const active = present.findIndex(
        (item) => item.track === part.track && item.channel === part.channel
      )
      return active < 0 ? `${symbol}_studio_empty_${index}` : `${symbol}_${active + 1}`
    })
    const headerAt = assembly.indexOf(`\n${symbol}:\n`)
    if (headerAt < 0) throw new Error('Missing compiler song header')
    let footer = assembly
      .slice(headerAt)
      .replace(/\.byte\s+\d+\s+@ NumTrks/, `.byte\t${parts.length}\t@ NumTrks`)
    footer = footer.replace(new RegExp(`^\\s*\\.word\\s+${symbol}_\\d+\\s*$`, 'gm'), '')
    footer = footer.replace(
      /\s*\.end\s*$/,
      `\n${pointers.map((pointer) => `\t.word\t${pointer}`).join('\n')}\n\t.end\n`
    )
    // With no part sounding yet, mid2agb emits no track to carry the tempo,
    // so the first silent part carries it: a new song records at its tempo.
    const bpm = present.length === 0 ? sourceTempo(bytes) : null
    const empty = pointers
      .flatMap((pointer, index) =>
        pointer.includes('_studio_empty_')
          ? [
              `${pointer}:\n${index === 0 && bpm ? `\t.byte TEMPO, ${Math.round(bpm / 2)}\n` : ''}\t.byte VOICE, ${parts[index].voice}\n\t.byte FINE\n`
            ]
          : []
      )
      .join('')
    assembly = assembly.slice(0, headerAt) + empty + '\n\t.align 2\n' + footer
    writeFileSync(join(directory, 'draft.s'), assembly)
    const channels = parts.map((part) => part.channel)
    run(tool('as'), ['-I', join(root, 'sound'), '-o', 'draft.o', 'draft.s'])
    writeFileSync(
      join(directory, 'draft.ld'),
      `SECTIONS { . = 0x${(0x08000000 + start).toString(16)}; .rodata : { *(.rodata) } }`
    )
    run(tool('ld'), [
      '-T',
      'draft.ld',
      `--defsym=${bankName}=0x${bank.toString(16)}`,
      '-o',
      'draft.elf',
      'draft.o'
    ])
    const symbols = run(tool('nm'), ['--defined-only', 'draft.elf'])
    const header = new RegExp(`^([0-9a-fA-F]+) \\w ${symbol}$`, 'm').exec(symbols)
    if (!header) throw new Error('The converter did not emit the expected song header')
    run(tool('objcopy'), ['-O', 'binary', 'draft.elf', 'draft.bin'])
    const payload = readFileSync(join(directory, 'draft.bin'))
    if (start + payload.length > image.length)
      throw new Error('The draft song exceeds available audition padding')
    return { payload, start, header: Number.parseInt(header[1], 16), channels }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Only the small compiled payload is retained in a draft, not a 32 MiB ROM per song. */
export function materializeProjectSong(
  build: ProjectMusicBuild,
  songId: number,
  compiled: ReturnType<typeof compileProjectSong>
): RomImage {
  const bytes = build.image.exportBytes()
  bytes.set(compiled.payload, compiled.start)
  new DataView(bytes.buffer).setUint32(
    build.details.tableOffset + songId * 8,
    compiled.header,
    true
  )
  return RomImage.from(bytes)
}
