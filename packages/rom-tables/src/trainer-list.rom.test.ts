import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { RomImage } from '@gen3/rom-core'
import { EMERALD_US_TABLE_PROFILE } from './profiles/emerald-us'
import { resolveAnchoredOffsets } from './anchors'
import { RomTableReader } from './index'
import { TrainerTableReader } from './trainers'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * The trainer list decorates every row with the trainer's class, because
 * dozens of Emerald's trainers are literally named GRUNT and a list of
 * bare names cannot tell them apart.
 */
describe.skipIf(!romPath)('trainer list summaries', () => {
  let reader: TrainerTableReader
  let total: number

  beforeAll(() => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
    const profile = resolveAnchoredOffsets(
      rom,
      EMERALD_US_TABLE_PROFILE,
      EMERALD_US_TABLE_PROFILE.anchors ?? {}
    ).value
    reader = new TrainerTableReader(
      rom,
      new RomTableReader(rom, profile.tables.trainers),
      profile.trainerDetails!
    )
    total = profile.tables.trainers.entityCount
  })

  it('carries the class on every row', () => {
    const page = reader.list({ search: '', offset: 0, limit: total })
    expect(page.total).toBe(total)
    // "#12 · CLASSNAME" — the index the base already reported, then the class.
    for (const item of page.items) {
      expect(item.description, item.id).toMatch(/^#\d+ · .+/u)
    }
    // The decoration means something: rows sharing a name differ by class.
    const grunts = page.items.filter((item) => item.label.trim() === 'GRUNT')
    expect(grunts.length).toBeGreaterThan(10)
    expect(new Set(grunts.map((item) => item.description?.split('·')[1])).size).toBeGreaterThan(1)
  })

  it('finds trainers by class, not just by name', () => {
    const page = reader.list({ search: 'aqua', offset: 0, limit: total })
    expect(page.total).toBeGreaterThan(10)
    for (const item of page.items) {
      const haystack = `${item.label} ${item.description}`.toLocaleLowerCase()
      expect(haystack, item.id).toContain('aqua')
    }
    // Grunts have no "aqua" in their name — only the class finds them.
    expect(page.items.some((item) => item.label.trim() === 'GRUNT')).toBe(true)
  })

  it('paginates the filtered set consistently', () => {
    const first = reader.list({ search: 'leader', offset: 0, limit: 3 })
    const second = reader.list({ search: 'leader', offset: 3, limit: 3 })
    expect(first.total).toBe(second.total)
    const firstIds = new Set(first.items.map((item) => item.id))
    for (const item of second.items) expect(firstIds.has(item.id)).toBe(false)
  })
})
