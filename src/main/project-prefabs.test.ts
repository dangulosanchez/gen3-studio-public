import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MapPrefab } from '@gen3/contracts'
import {
  readProjectHeightAnswers,
  readProjectPrefabs,
  writeProjectHeightAnswers,
  writeProjectPrefab
} from './project-prefabs'

let settings = ''

vi.mock('electron', () => ({
  app: { getPath: (): string => settings }
}))

const prefab = (name: string): MapPrefab => ({
  name,
  width: 1,
  height: 1,
  cells: [{ metatileId: 7, collision: 0, elevation: 3 }],
  primaryTileset: 0,
  secondaryTileset: 0
})

describe('prefabs saved for a source project', () => {
  beforeEach(() => {
    settings = mkdtempSync(join(tmpdir(), 'gen3-prefab-'))
  })

  it('keeps each project’s prefabs apart', () => {
    writeProjectPrefab('/a', 'Two trees', prefab('Two trees'))
    writeProjectPrefab('/b', 'A pond', prefab('A pond'))

    expect(readProjectPrefabs('/a').map((entry) => entry.name)).toEqual(['Two trees'])
    expect(readProjectPrefabs('/b').map((entry) => entry.name)).toEqual(['A pond'])
    // A project nobody has saved one for is empty, not an error.
    expect(readProjectPrefabs('/c')).toEqual([])
  })

  it('replaces by name rather than collecting duplicates, and removes on null', () => {
    writeProjectPrefab('/a', 'Ledge', prefab('Ledge'))
    const replaced = writeProjectPrefab('/a', 'Ledge', { ...prefab('Ledge'), width: 4 })

    expect(replaced).toHaveLength(1)
    expect(replaced[0]?.width).toBe(4)
    expect(writeProjectPrefab('/a', 'Ledge', null)).toEqual([])
  })

  it('survives a store written by something else', () => {
    // Half-written or from a newer shape. A prefab missing its cells would
    // stamp a hole, so the whole store is discarded rather than partly read.
    writeFileSync(join(settings, 'project-prefabs.json'), '{"/a":[{"name":"broken"}]}', 'utf8')
    expect(readProjectPrefabs('/a')).toEqual([])

    writeFileSync(join(settings, 'project-prefabs.json'), 'not json at all', 'utf8')
    expect(readProjectPrefabs('/a')).toEqual([])
  })

  it('hands back copies, so a caller cannot edit the store in place', () => {
    writeProjectPrefab('/a', 'Ledge', prefab('Ledge'))
    const read = readProjectPrefabs('/a')
    read[0]!.cells[0]!.metatileId = 999

    expect(readProjectPrefabs('/a')[0]?.cells[0]?.metatileId).toBe(7)
    expect(readFileSync(join(settings, 'project-prefabs.json'), 'utf8')).toContain(
      '"metatileId": 7'
    )
  })

  it('keeps Heights answers per project and layout, beside the prefabs', () => {
    writeProjectPrefab('/a', 'Ledge', prefab('Ledge'))
    writeProjectHeightAnswers('/a', 'LAYOUT_ROUTE_X', [{ x: 3, y: 4, high: 'N' }])
    writeProjectHeightAnswers('/b', 'LAYOUT_ROUTE_X', [{ x: 1, y: 1, high: 'W' }])
    expect(readProjectHeightAnswers('/a', 'LAYOUT_ROUTE_X')).toEqual([{ x: 3, y: 4, high: 'N' }])
    expect(readProjectHeightAnswers('/a', 'LAYOUT_OTHER')).toEqual([])
    // Prefabs survive the answers being written into the same store.
    expect(readProjectPrefabs('/a').map((entry) => entry.name)).toEqual(['Ledge'])
    writeProjectHeightAnswers('/a', 'LAYOUT_ROUTE_X', [])
    expect(readProjectHeightAnswers('/a', 'LAYOUT_ROUTE_X')).toEqual([])
    expect(readProjectHeightAnswers('/b', 'LAYOUT_ROUTE_X')).toHaveLength(1)
  })
})
