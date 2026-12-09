import { describe, expect, it } from 'vitest'
import type { EdgeDirectionLabel } from './connections'
import { REACH_FOOT, REACH_NONE, REACH_SURF, areasCutOff, findReach, type MapReach } from './reach'

/**
 * Scenes drawn in text, one character a square:
 * `.` ground (3) · `4` ground at level 4 · `0` stairs (Transition) · `=` a
 * bridge (15) · `#` blocked · `~` sea (1) · `v` a ledge jumped going south ·
 * `W` a waterfall · `@` where the player arrives (ground).
 */
const BEHAVIOR = ['MB_NORMAL', 'MB_OCEAN_WATER', 'MB_JUMP_SOUTH', 'MB_WATERFALL']
function scene(
  rows: string[],
  edges: EdgeDirectionLabel[] = []
): MapReach & { at: (x: number, y: number) => number; cells: Uint16Array } {
  const height = rows.length
  const width = rows[0].length
  const cells = new Uint16Array(width * height)
  const arrivals: { x: number; y: number }[] = []
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      const [id, collision, level] =
        ch === '#'
          ? [0, 1, 0]
          : ch === '~'
            ? [1, 0, 1]
            : ch === 'W'
              ? [3, 0, 1]
              : ch === 'v'
                ? [2, 1, 3]
                : ch === '4'
                  ? [0, 0, 4]
                  : ch === '0'
                    ? [0, 0, 0]
                    : ch === '='
                      ? [0, 0, 15]
                      : [0, 0, 3]
      if (ch === '@') arrivals.push({ x, y })
      cells[y * width + x] = id | (collision << 10) | (level << 12)
    })
  )
  const reach = findReach(
    { width, height, cells, behaviorOf: (id) => BEHAVIOR[id] ?? '', arrivals, edges },
    1
  )
  const at = (x: number, y: number): number => reach.reach[y * width + x]
  return { ...reach, at, cells }
}

describe('findReach', () => {
  it('jumps a ledge going down and never climbs it', () => {
    const down = scene(['@....', '#vvv#', '.....'])
    expect(down.at(2, 2)).toBe(REACH_FOOT)
    expect(down.areas).toEqual([])
    const up = scene(['.....', '#vvv#', '..@..'])
    expect(up.at(2, 0)).toBe(REACH_NONE)
    expect(up.areas).toHaveLength(1)
    expect(up.areas[0]).toMatchObject({ kind: 'none' })
    expect(up.areas[0].cells).toHaveLength(5)
  })

  it('needs a Transition square between two levels; a bridge does not join them', () => {
    expect(scene(['@..44']).at(4, 0)).toBe(REACH_NONE)
    expect(scene(['@..044']).at(5, 0)).toBe(REACH_FOOT)
    // 3 onto 15 keeps the walker at 3, so the 4 beyond is still a mismatch.
    expect(scene(['@..=44']).at(5, 0)).toBe(REACH_NONE)
    // A bridge crosses between two stretches of the same level.
    const bridge = scene(['@.#.', '..=.', '..#.'])
    expect(bridge.at(3, 0)).toBe(REACH_FOOT)
  })

  it('stairs run both ways, unlike a ledge', () => {
    const stairs = scene(['44444', '##0##', '..@..'])
    expect(stairs.at(0, 0)).toBe(REACH_FOOT)
    const back = scene(['44@44', '##0##', '.....'])
    expect(back.at(0, 2)).toBe(REACH_FOOT)
  })

  it('reports land across water as needing Surf, separately from land nothing reaches', () => {
    const island = scene(['@.~~..', '..~~..', '####44'])
    expect(island.at(4, 0)).toBe(REACH_SURF)
    expect(island.at(4, 2)).toBe(REACH_NONE)
    expect(island.areas.map((a) => [a.kind, a.cells.length])).toEqual([
      ['surf', 4],
      ['none', 2]
    ])
    // Water itself is never an area.
    expect(island.areas.flatMap((a) => a.cells).some((i) => island.cells[i] >> 12 === 1)).toBe(
      false
    )
  })

  it('lands only on level 3, and climbs a waterfall only with Waterfall', () => {
    expect(scene(['4@~~44']).at(4, 0)).toBe(REACH_NONE)
    expect(scene(['4@~~..']).at(4, 0)).toBe(REACH_SURF)
    const fall = scene(['.~..', '#W##', '#~##', '@.##'])
    expect(fall.at(0, 0)).toBe(REACH_NONE)
    const descend = scene(['@~..', '#W##', '#~##', '..##'])
    expect(descend.at(0, 3)).toBe(REACH_SURF)
  })

  it('walks in across an edge a connection leads in on, and not across one that has none', () => {
    expect(scene(['...#...'], ['West']).at(6, 0)).toBe(REACH_NONE)
    expect(scene(['...#...'], ['West', 'East']).at(6, 0)).toBe(REACH_FOOT)
    // A sea edge is crossed surfing.
    expect(scene(['~~..'], ['West']).at(3, 0)).toBe(REACH_SURF)
  })

  it('leaves small areas out, and counts what a change would cut off', () => {
    const rows = ['@..#....', '........']
    const open = scene(rows)
    const sealed = scene(['@..#....', '...#....'])
    expect(open.areas).toEqual([])
    expect(areasCutOff(open, sealed)).toHaveLength(1)
    const width = 8
    const cells = sealed.cells
    const big = findReach(
      {
        width,
        height: 2,
        cells,
        behaviorOf: () => 'MB_NORMAL',
        arrivals: [{ x: 0, y: 0 }],
        edges: []
      },
      9
    )
    expect(big.areas).toEqual([])
  })

  it('walks a map nothing leads onto from its largest stretch of ground', () => {
    const unlinked = scene(['.....#..', '.....#..'])
    expect(unlinked.fromLargestGround).toBe(true)
    expect(unlinked.at(0, 0)).toBe(REACH_FOOT)
    expect(unlinked.at(7, 0)).toBe(REACH_NONE)
  })

  it('tells a pocket walled in by scenery from one beside walkable ground', () => {
    // Walled in: reported only when big (REACH_MIN_SEALED).
    expect(scene(['@.#..#']).areas[0]).toMatchObject({ kind: 'none', sealed: true })
    // Beside the walk, a level up with no stairs: the mistake to show.
    expect(scene(['@.44']).areas[0]).toMatchObject({ kind: 'none', sealed: false })
  })
})
