import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  EMPTY_PROJECT_SIDECAR,
  projectSidecarPath,
  readProjectSidecar,
  writeProjectSidecar,
  type ProjectSidecar
} from './project-sidecar'

let dir: string
let romPath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gen3-sidecar-'))
  romPath = join(dir, 'example.gba')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('projectSidecarPath', () => {
  it('names the sidecar after the ROM, next to it', () => {
    expect(projectSidecarPath('/roms/example.gba')).toBe('/roms/example.gen3studio.json')
  })

  it('is case-insensitive about the .gba extension', () => {
    expect(projectSidecarPath('/roms/example.GBA')).toBe('/roms/example.gen3studio.json')
  })
})

describe('readProjectSidecar', () => {
  it('resolves to empty when nothing has been written yet', async () => {
    expect(await readProjectSidecar(romPath)).toEqual(EMPTY_PROJECT_SIDECAR)
  })

  it('resolves to empty rather than throwing on invalid JSON', async () => {
    await writeFile(projectSidecarPath(romPath), '{ not json', 'utf8')
    expect(await readProjectSidecar(romPath)).toEqual(EMPTY_PROJECT_SIDECAR)
  })

  it('resolves to empty rather than throwing on a JSON value that is not an object', async () => {
    await writeFile(projectSidecarPath(romPath), '"just a string"', 'utf8')
    expect(await readProjectSidecar(romPath)).toEqual(EMPTY_PROJECT_SIDECAR)
  })

  it('ignores entries with a non-integer key or a non-string, empty name', async () => {
    await writeFile(
      projectSidecarPath(romPath),
      JSON.stringify({ flags: { notAnId: 'X', '5': '', '6': 7, '12': 'FLAG_OK' } }),
      'utf8'
    )
    const sidecar = await readProjectSidecar(romPath)
    expect(Array.from(sidecar.flags.entries())).toEqual([[12, 'FLAG_OK']])
  })

  it('round-trips exactly what was written', async () => {
    const sidecar: ProjectSidecar = {
      flags: new Map([[2304, 'FLAG_MY_THING']]),
      variables: new Map([[0x8010, 'VAR_MY_COUNTER']]),
      specials: new Map([[700, 'MySpecialFunction']]),
      scripts: new Map([[0x8f6eafc, 'brenda_gate_check']]),
      prefabs: [],
      allocationFloor: null,
      releasedSpans: [],
      extraReferences: []
    }

    await writeProjectSidecar(romPath, sidecar)
    const read = await readProjectSidecar(romPath)

    expect(Array.from(read.flags.entries())).toEqual(Array.from(sidecar.flags.entries()))
    expect(Array.from(read.variables.entries())).toEqual(Array.from(sidecar.variables.entries()))
    expect(Array.from(read.specials.entries())).toEqual(Array.from(sidecar.specials.entries()))
    expect(Array.from(read.scripts.entries())).toEqual(Array.from(sidecar.scripts.entries()))
  })

  it('overwrites rather than merging with what was there before', async () => {
    await writeProjectSidecar(romPath, {
      flags: new Map([[1, 'FIRST']]),
      variables: new Map(),
      specials: new Map(),
      scripts: new Map(),
      prefabs: [],
      allocationFloor: null,
      releasedSpans: [],
      extraReferences: []
    })
    await writeProjectSidecar(romPath, {
      flags: new Map([[2, 'SECOND']]),
      variables: new Map(),
      specials: new Map(),
      scripts: new Map(),
      prefabs: [],
      allocationFloor: null,
      releasedSpans: [],
      extraReferences: []
    })

    const read = await readProjectSidecar(romPath)
    expect(Array.from(read.flags.entries())).toEqual([[2, 'SECOND']])
  })
})
