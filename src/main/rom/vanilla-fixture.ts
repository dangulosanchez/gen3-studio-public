import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

/**
 * Which ROM a measured fixture is describing.
 *
 * Several tests assert exact counts taken from a clean US Emerald — 1,313
 * warps, 46 objects on the busiest map, 134 reciprocal connection pairs. Those
 * numbers are the point of those tests: they say "this is what the cartridge
 * does", so a change in them means the reading is wrong, not that the number
 * should be relaxed into `toBeGreaterThan(0)`.
 *
 * The failure mode is pointing `GEN3_EMERALD_ROM` at a hack. The assertions
 * then fail with a bare numeric diff that reads like a regression and is not
 * one. This says so instead.
 *
 * The digest is of the retail US image the whole repository is calibrated
 * against — the same build the reference decomp compiles to byte-for-byte.
 */
const CLEAN_EMERALD_US_SHA256 = 'a9dec84dfe7f62ab2220bafaef7479da0929d066ece16a6885f6226db19085af'

let cached: { readonly path: string; readonly clean: boolean } | null = null

/** True when `GEN3_EMERALD_ROM` points at a clean US Emerald. */
export function romIsCleanEmerald(): boolean {
  const path = process.env['GEN3_EMERALD_ROM']
  if (!path) return false
  if (cached?.path === path) return cached.clean

  let clean = false
  try {
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
    clean = digest === CLEAN_EMERALD_US_SHA256
  } catch {
    clean = false
  }
  cached = { path, clean }
  return clean
}

/**
 * The sentence a skipped fixture suite should carry.
 *
 * Printed rather than silently skipped, because "0 tests ran" and "these tests
 * describe a different ROM" look identical in a summary line.
 */
export function whyNotClean(): string {
  const path = process.env['GEN3_EMERALD_ROM']
  if (!path) return 'GEN3_EMERALD_ROM is not set.'
  return (
    `GEN3_EMERALD_ROM points at ${path}, which is not a clean US Emerald. These assertions are ` +
    'measurements of the retail cartridge — counts of its warps, objects and connections — so ' +
    'against an edited ROM they would fail with a numeric diff that reads like a regression and ' +
    'is not one. Point the variable at a clean image to run them.'
  )
}
