import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import type { MapRender } from '@gen3/contracts'
import { EMERALD_US_NEW_GAME_CODE_RESTORES, readCodeValues } from '../rom/new-game-code-edit'
import {
  cellRefusal,
  playtestMainMenu,
  playtestNewGame,
  playtestOverworld,
  playtestRom,
  syncPlaytestCopy
} from './play-from-here'

const scratch: string[] = []
function directory(): string {
  const path = mkdtempSync(join(tmpdir(), 'gen3-play-here-'))
  scratch.push(path)
  return path
}
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

const NEW_GAME = `void NewGameInitData(void)
{
    ResetPokedex();
    WarpToTruck();
}

static void WarpToTruck(void)
{
    if (IS_FRLG)
        SetWarpDestination(MAP_GROUP(MAP_PALLET_TOWN_PLAYERS_HOUSE_2F), MAP_NUM(MAP_PALLET_TOWN_PLAYERS_HOUSE_2F), WARP_ID_NONE, 6, 6);
    else
        SetWarpDestination(MAP_GROUP(MAP_INSIDE_OF_TRUCK), MAP_NUM(MAP_INSIDE_OF_TRUCK), WARP_ID_NONE, 2, 2);
    WarpIntoMap();
}
`

function projectRoot(): string {
  const root = directory()
  mkdirSync(join(root, 'include/constants'), { recursive: true })
  writeFileSync(
    join(root, 'include/constants/map_groups.h'),
    [
      '#define MAP_ROUTE101 (16 | (0 << 8))',
      '#define MAP_INSIDE_OF_TRUCK (40 | (25 << 8))',
      '#define MAP_PALLET_TOWN_PLAYERS_HOUSE_2F (1 | (44 << 8))'
    ].join('\n')
  )
  writeFileSync(join(root, 'Makefile'), 'GAME_VERSION ?= EMERALD\n')
  return root
}

describe('the playtest new game', () => {
  it('moves only the start this build compiles, to the cell', () => {
    const root = projectRoot()
    const after = playtestNewGame(root, NEW_GAME, {
      mapId: 'MAP_ROUTE101',
      group: 0,
      number: 16,
      x: 7,
      y: 9
    })
    const changed = after.split('\n').filter((line, i) => line !== NEW_GAME.split('\n')[i])
    expect(changed).toEqual([
      '        SetWarpDestination(MAP_GROUP(MAP_ROUTE101), MAP_NUM(MAP_ROUTE101), WARP_ID_NONE, 7, 9);'
    ])
    // The text in is the text out everywhere else, and nothing was written.
    expect(after.split('\n').length).toBe(NEW_GAME.split('\n').length)
    expect(existsSync(join(root, 'src/new_game.c'))).toBe(false)
  })

  it('accepts a map made since the last build, from the session’s own list', () => {
    const after = playtestNewGame(projectRoot(), NEW_GAME, {
      mapId: 'MAP_BRAND_NEW',
      group: 3,
      number: 2,
      x: 1,
      y: 1
    })
    expect(after).toContain('MAP_GROUP(MAP_BRAND_NEW), MAP_NUM(MAP_BRAND_NEW), WARP_ID_NONE, 1, 1')
  })

  it('refuses when the start is not found exactly once', () => {
    const root = projectRoot()
    const start = { mapId: 'MAP_ROUTE101', group: 0, number: 16, x: 1, y: 1 }
    const none = NEW_GAME.replace(/SetWarpDestination/g, 'SetWarpDestinationLater')
    expect(() => playtestNewGame(root, none, start)).toThrow(/no SetWarpDestination call/)
    const twice = NEW_GAME.replace('if (IS_FRLG)', '').replace('    else\n', '')
    expect(() => playtestNewGame(root, twice, start)).toThrow(/2 of WarpToTruck/)
  })
})

describe('the playtest arrival and menu', () => {
  it('rewrites one line, and refuses absent or ambiguous text', () => {
    const line = '    gFieldCallback = ExecuteTruckSequence;\n'
    expect(playtestOverworld(`a\n${line}b`)).toBe(
      'a\n    gFieldCallback = FieldCB_WarpExitFadeFromBlack;\nb'
    )
    expect(playtestOverworld('a')).toBeNull()
    expect(playtestOverworld(line + line)).toBeNull()

    const menu = 'gTasks[taskId].func = Task_NewGameBirchSpeech_Init;'
    expect(playtestMainMenu(`x ${menu} y`)).toContain('SetMainCallback2(CB2_NewGame)')
    expect(playtestMainMenu(`x ${menu} y`)).not.toContain('Task_NewGameBirchSpeech_Init')
    expect(playtestMainMenu(menu + menu)).toBeNull()
  })
})

describe('the cell', () => {
  const cells = new Uint16Array([0x0001, 0x0401, 0x0c01, 0x0001])
  const render = {
    status: 'ready',
    reason: '',
    width: 2,
    height: 2,
    cellsBase64: Buffer.from(cells.buffer).toString('base64')
  } as MapRender

  it('is walkable only with collision 0, inside the map', () => {
    expect(cellRefusal(render, 0, 0)).toBeNull()
    expect(cellRefusal(render, 1, 1)).toBeNull()
    expect(cellRefusal(render, 1, 0)).toMatch(/blocked \(collision 1\)/)
    expect(cellRefusal(render, 0, 1)).toMatch(/blocked \(collision 3\)/)
    expect(cellRefusal(render, 2, 0)).toMatch(/outside/)
  })
})

describe('the playtest copy', () => {
  it('copies changes only, keeps mtimes, and owns what its build made', async () => {
    const root = directory()
    const copy = join(directory(), 'project')
    mkdirSync(join(root, 'src'))
    mkdirSync(join(root, 'build'))
    writeFileSync(join(root, 'src/a.c'), 'a')
    writeFileSync(join(root, 'src/new_game.c'), 'original')
    writeFileSync(join(root, 'src/gone.c'), 'gone')
    writeFileSync(join(root, 'gfx.4bpp'), 'project-made')
    writeFileSync(join(root, 'build/x.o'), 'never copied')
    utimesSync(join(root, 'src/a.c'), 1_000_000, 1_000_000)
    const policy = {
      excludedDirectories: ['build'],
      generatedFiles: ['gfx.4bpp', 'rom.gba'],
      coverage: ''
    }
    const overrides = new Map([
      ['src/new_game.c', 'rewritten'],
      ['.histignore', '']
    ])

    expect((await syncPlaytestCopy(root, copy, policy, overrides)).copied).toBe(5)
    expect(statSync(join(copy, 'src/a.c')).mtimeMs).toBe(1_000_000_000)
    expect(readFileSync(join(copy, 'src/new_game.c'), 'utf8')).toBe('rewritten')
    expect(readFileSync(join(root, 'src/new_game.c'), 'utf8')).toBe('original')
    expect(existsSync(join(copy, 'build'))).toBe(false)

    // The copy's build regenerates a graphic, rewrites a header and makes the ROM.
    writeFileSync(join(copy, 'gfx.4bpp'), 'copy-made')
    writeFileSync(join(copy, 'src/a.c'), 'rewritten by the build')
    writeFileSync(join(copy, 'rom.gba'), 'rom')
    rmSync(join(root, 'src/gone.c'))
    expect((await syncPlaytestCopy(root, copy, policy, overrides)).copied).toBe(0)
    expect(readFileSync(join(copy, 'gfx.4bpp'), 'utf8')).toBe('copy-made')
    expect(readFileSync(join(copy, 'src/a.c'), 'utf8')).toBe('rewritten by the build')
    expect(existsSync(join(copy, 'rom.gba'))).toBe(true)
    expect(existsSync(join(copy, 'src/gone.c'))).toBe(false)
    expect(existsSync(join(copy, '.histignore'))).toBe(true)

    // The project changing a file is what brings it across again.
    writeFileSync(join(root, 'src/a.c'), 'edited in the project')
    expect((await syncPlaytestCopy(root, copy, policy, overrides)).copied).toBe(1)
    expect(readFileSync(join(copy, 'src/a.c'), 'utf8')).toBe('edited in the project')
  })
})

/** Just the bytes the guards read, at their retail offsets. */
function retailWindow(): RomImage {
  const bytes = new Uint8Array(0x9_0000)
  const warp = EMERALD_US_NEW_GAME_CODE_RESTORES.find((entry) => entry.id === 'warp-to-truck')!
  bytes.set(warp.retailBytes, warp.offset)
  for (const guard of warp.guards) bytes.set(guard.bytes, guard.offset)
  bytes.set([0xac, 0x5d, 0x00, 0x03, 0xe1, 0xb4, 0x0f, 0x08, 0xb0, 0x5d, 0x00, 0x03], 0x8_5f40)
  bytes.set([0x00, 0xb5], 0x8_5ef8)
  return RomImage.from(bytes)
}

function landing(image: RomImage): Record<string, number> {
  return Object.fromEntries(readCodeValues(image).map((value) => [value.id, value.value]))
}

describe('the playtest ROM', () => {
  it('lands on the cell, skips the truck, and leaves the open image alone', () => {
    const image = retailWindow()
    const before = image.exportBytes()
    const { bytes, notes } = playtestRom(image, { group: 0, number: 16, x: 7, y: 9 })
    expect(notes).toEqual([])
    expect(landing(RomImage.from(bytes))).toMatchObject({
      'starting-map-group': 0,
      'starting-map-number': 16,
      'starting-spawn-x': 7,
      'starting-spawn-y': 9
    })
    expect([...bytes.subarray(0x8_5f44, 0x8_5f48)]).toEqual([0xc9, 0xf3, 0x0a, 0x08])
    expect(image.exportBytes()).toEqual(before)
    // Changing the landing again works from the rewritten shape too.
    const again = playtestRom(RomImage.from(bytes), { group: 1, number: 1, x: 1, y: 4 })
    expect(landing(RomImage.from(again.bytes))['starting-spawn-y']).toBe(4)
  })

  it('refuses a WarpToTruck it does not recognise, and keeps the truck when CB2_NewGame moved', () => {
    const moved = retailWindow().exportBytes()
    moved[0x8_4451] = 0x24
    expect(() => playtestRom(RomImage.from(moved), { group: 0, number: 0, x: 1, y: 1 })).toThrow(
      /not a rewrite this panel recognises/
    )
    const recompiled = retailWindow().exportBytes()
    recompiled[0x8_5f40] = 0
    expect(
      playtestRom(RomImage.from(recompiled), { group: 0, number: 0, x: 1, y: 1 }).notes
    ).toHaveLength(1)
  })

  const romPath = process.env['GEN3_EMERALD_ROM']
  it.skipIf(!romPath)('patches the real retail ROM the same way', () => {
    const image = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const { bytes, notes } = playtestRom(image, { group: 0, number: 16, x: 7, y: 9 })
    expect(notes).toEqual([])
    expect(landing(RomImage.from(bytes))['starting-map-number']).toBe(16)
    // 28 bytes of WarpToTruck and one literal word, nothing else.
    const original = image.exportBytes()
    let differing = 0
    for (let i = 0; i < bytes.length; i++) if (bytes[i] !== original[i]) differing++
    expect(differing).toBeLessThanOrEqual(28 + 4)
  })
})
