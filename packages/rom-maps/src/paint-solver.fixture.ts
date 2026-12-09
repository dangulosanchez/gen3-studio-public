import type { PaintCatalog } from './paint-solver'

export const testPaintCatalog = Array.from({ length: 512 }, (_, id) => ({
  cls: id === 1 ? 'pond@0' : 'ground@0',
  family: id === 1 ? 'pond' : 'ground',
  part: 'interior',
  name: `fixture-${id}`,
  tierQuads: ['ground', 'ground', 'ground', 'ground'],
  phaseCol: -1,
  phaseRow: -1,
  role: -1,
  canon: id,
  background: 'ground',
  sameTopLayerAs: [],
  tlLipN: false,
  status: 'ok'
})) satisfies PaintCatalog
