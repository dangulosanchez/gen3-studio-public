import { expect, it } from 'vitest'
import { paintSolver } from '@gen3/rom-maps'
import { testPaintCatalog } from '../../../../packages/rom-maps/src/paint-solver.fixture'
import { learnSliced, startStroke, strokeEdits } from './paint-solver-view'

it('uses the catalog returned with the learning layouts', async () => {
  const catalog = testPaintCatalog.map((entry, id) =>
    id === 1 ? { ...entry, cls: 'sand@0' } : entry
  )
  const blocksBase64 = Buffer.from([0, 0, 1, 0, 0, 0, 1, 0]).toString('base64')
  const context = await learnSliced({
    catalog,
    skip: 'EDITED',
    maps: [{ name: 'REFERENCE', width: 2, height: 2, blocksBase64 }]
  })
  expect(context?.catalog).toBe(catalog)
  expect(context?.table).toEqual(
    paintSolver.learn(new Map([['REFERENCE', [2, 2, [0, 1, 0, 1]]]]), catalog)
  )
  const shown = Uint16Array.of(0, 1, 0, 1)
  expect(strokeEdits(startStroke(shown, 2, 2, context!, 'sand@0').blocks, shown)).toEqual([])
})
